"""Cruces de vehiculo (con o sin patente): detector, envio asincrono, cliente y worker.

Contrato: `contracts/vehicle-crossings.json` y `contracts/plate-track-meta.json` (`timing`).
"""
import importlib
import json
import sys
import threading
import time
import types
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

from lpr.api import client
from lpr.ocr.fast_ocr_adapter import OCRResult
from lpr.processor.vehicle_crossings import (
    CrossingJob, VehicleCrossing, VehicleCrossingSender, VehicleCrossingTracker,
)
from lpr.settings import settings
from lpr.utils.direction import DirectionLine

ROOT = Path(__file__).resolve().parents[2] / 'contracts'
CROSSINGS_CONTRACT = json.loads((ROOT / 'vehicle-crossings.json').read_text(encoding='utf-8'))
TRACK_CONTRACT = json.loads((ROOT / 'plate-track-meta.json').read_text(encoding='utf-8'))

W, H = 640, 480
# Linea horizontal a media altura; `exitSide: right` = SALIR es hacia abajo (y crece).
LINE = DirectionLine(0.1, 0.5, 0.9, 0.5, 'right')
BOX = (200.0, 100.0, 400.0, 300.0)
FULL_ZONE = []   # sin zona = todo el cuadro


def box_at(bottom_y, x=300.0):
    return (x - 100.0, bottom_y - 300.0, x + 100.0, bottom_y)


def drive(tracker, uid, ys, t0=1000.0, step=0.125, polygons=FULL_ZONE, line=LINE, woke_at=None):
    """Mueve un vehiculo por las alturas `ys` (borde inferior) y devuelve todos los cruces emitidos."""
    path, out = [], []
    for i, y in enumerate(ys):
        t = t0 + i * step
        path.append((t, 300.0, float(y)))
        out += tracker.update([(uid, box_at(y))], {uid: list(path)}, line, (W, H), polygons, t, woke_at)
    return out


DOWN = [100, 150, 200, 250, 300, 350, 400]       # cruza la linea (y=240) hacia abajo = exit
UP = list(reversed(DOWN))                         # hacia arriba = entry


# --------------------------------------------------------------------------
# VehicleCrossingTracker
# --------------------------------------------------------------------------
def test_un_vehiculo_sin_patente_emite_un_solo_cruce_con_su_sentido():
    tracker = VehicleCrossingTracker()
    out = drive(tracker, 7, DOWN + [420, 440, 460])
    assert len(out) == 1
    crossing = out[0]
    assert (crossing.vehicle_uid, crossing.direction, crossing.plate) == (7, 'exit', None)
    assert drive(tracker, 8, UP, t0=2000.0)[0].direction == 'entry'


def test_el_cruce_es_unico_por_vehiculo_aunque_vuelva_a_cruzar():
    tracker = VehicleCrossingTracker()
    out = drive(tracker, 7, DOWN + UP + DOWN)
    assert len(out) == 1


def test_tiempos_monotonos_primer_cuadro_en_zona_hasta_el_cruce():
    tracker = VehicleCrossingTracker()
    out = drive(tracker, 7, DOWN, t0=1000.0)
    c = out[0]
    assert c.first_seen_at == 1000.0                      # primer cuadro
    assert c.first_seen_at <= c.crossed_at
    assert c.crossed_at > 1000.0
    timing = tracker.timing_of(7)
    assert (timing.first_seen_at, timing.crossed_at) == (c.first_seen_at, c.crossed_at)


def test_first_seen_es_el_primer_cuadro_dentro_de_la_zona_no_antes():
    # Zona = mitad inferior del cuadro (y >= 0.4 H = 192): el borde inferior entra en y=200.
    zone = [np.array([[0, 0.4 * H], [W, 0.4 * H], [W, H], [0, H]], dtype=np.float32)]
    tracker = VehicleCrossingTracker()
    drive(tracker, 7, DOWN, t0=1000.0, polygons=zone)
    assert tracker.timing_of(7).first_seen_at == pytest.approx(1000.0 + 2 * 0.125)   # y=200 es el 3er cuadro


def test_un_vehiculo_que_nunca_pisa_la_zona_no_tiene_tiempos_ni_cruza():
    zone = [np.array([[0, 0.9 * H], [W, 0.9 * H], [W, H], [0, H]], dtype=np.float32)]
    tracker = VehicleCrossingTracker()
    assert drive(tracker, 7, [100, 150, 200, 250, 300], polygons=zone) == []
    assert tracker.timing_of(7) is None


def test_sin_linea_no_emite_cruces_pero_si_lleva_los_tiempos():
    tracker = VehicleCrossingTracker()
    assert drive(tracker, 7, DOWN, line=None) == []
    assert tracker.timing_of(7).first_seen_at == 1000.0


def test_woke_at_solo_si_el_despertar_cubre_al_vehiculo():
    tracker = VehicleCrossingTracker(woke_before_seconds=7.0, woke_after_seconds=20.0)
    assert drive(tracker, 1, DOWN, t0=1000.0, woke_at=995.0)[0].woke_at == 995.0      # despertar 5 s antes
    assert drive(tracker, 2, DOWN, t0=2000.0, woke_at=1999.0)[0].woke_at == 1999.0
    assert drive(tracker, 3, DOWN, t0=3000.0, woke_at=2000.0)[0].woke_at is None      # despertar de hace 1000 s
    assert drive(tracker, 4, DOWN, t0=4000.0, woke_at=4010.0)[0].woke_at is None      # despertar posterior al vehiculo
    assert drive(tracker, 5, DOWN, t0=5000.0, woke_at=None)[0].woke_at is None


def test_antirrebote_un_id_nuevo_en_el_mismo_lugar_y_sentido_no_se_emite_otra_vez():
    tracker = VehicleCrossingTracker(debounce_seconds=3.0)
    assert len(drive(tracker, 1, DOWN, t0=1000.0)) == 1
    # ByteTrack abrio un id nuevo para el MISMO auto, justo despues: cruza otra vez en el mismo sitio.
    assert drive(tracker, 2, DOWN, t0=1001.0) == []
    assert tracker.suppressed_total == 1
    # Pasados los 3 s es otro vehiculo.
    assert len(drive(tracker, 3, DOWN, t0=1010.0)) == 1


def test_antirrebote_no_suprime_un_vehiculo_en_sentido_contrario():
    tracker = VehicleCrossingTracker()
    assert len(drive(tracker, 1, DOWN, t0=1000.0)) == 1
    assert len(drive(tracker, 2, UP, t0=1000.5)) == 1


def test_los_estados_de_vehiculos_muertos_se_olvidan_pasado_el_ttl():
    tracker = VehicleCrossingTracker()
    drive(tracker, 1, DOWN, t0=1000.0)
    assert tracker.timing_of(1) is not None
    # 100 s despues otro vehiculo vive y el 1 ya no esta entre los vivos.
    tracker.update([(2, box_at(150))], {2: [(1100.0, 300.0, 150.0)]}, LINE, (W, H), FULL_ZONE, 1100.0)
    assert tracker.timing_of(1) is None and tracker.timing_of(2) is not None


# --------------------------------------------------------------------------
# VehicleCrossingSender
# --------------------------------------------------------------------------
def make_crossing(uid=7, plate=None):
    return VehicleCrossing(uid, 'entry', crossed_at=1002.5, first_seen_at=1000.0, woke_at=999.4,
                           box=BOX, plate=plate)


def test_el_sender_envia_ms_enteros_y_la_patente_que_se_emitio_despues_del_cruce():
    sent = []
    sender = VehicleCrossingSender('cam-1', post=lambda p: sent.append(p) or 201,
                                   encode=lambda img, what: f'b64:{what}', plate_for={7: 'ABCD12'}.get,
                                   grace_seconds=0.0)
    assert sender.submit(CrossingJob(make_crossing(), crop=np.zeros((4, 4, 3)), frame=np.zeros((8, 8, 3))))
    sender.stop(5.0)
    assert len(sent) == 1
    payload = sent[0]
    assert payload == {
        'cameraId': 'cam-1', 'vehicleUid': 7, 'direction': 'entry', 'crossedAt': 1002500, 'firstSeenAt': 1000000,
        'wokeAt': 999400, 'plate': 'ABCD12',
        'snapshot_jpeg_b64': 'b64:el recorte del vehiculo', 'full_frame_jpeg_b64': 'b64:el cuadro del cruce',
    }
    assert sender.sent == 1 and sender.failed == 0


def test_el_sender_nunca_bloquea_cola_llena_descarta_y_cuenta():
    gate = threading.Event()
    started = threading.Event()

    def slow_post(_payload):
        started.set()
        gate.wait(5.0)
        return 201

    sender = VehicleCrossingSender('cam-1', post=slow_post, encode=lambda *_: None, plate_for=lambda _u: None,
                                   maxsize=2, grace_seconds=0.0)
    try:
        assert sender.submit(CrossingJob(make_crossing(1)))
        assert started.wait(2.0)                      # el hilo ya tomo el primero y esta bloqueado en el POST
        assert sender.submit(CrossingJob(make_crossing(2)))
        assert sender.submit(CrossingJob(make_crossing(3)))
        begun = time.monotonic()
        assert sender.submit(CrossingJob(make_crossing(4))) is False
        assert time.monotonic() - begun < 0.5          # no espero
        assert sender.dropped == 1 and sender.full
    finally:
        gate.set()
        sender.stop(5.0)


@pytest.fixture
def fast_retries(monkeypatch):
    from lpr.processor import vehicle_crossings as module
    monkeypatch.setattr(module, 'SENDER_RETRY_BACKOFF_SECONDS', 0.0)


def _sender(post):
    return VehicleCrossingSender('cam-1', post=post, encode=lambda *_: None, plate_for=lambda _u: None,
                                 grace_seconds=0.0)


def test_5xx_y_errores_de_red_se_reintentan_hasta_que_el_backend_acepta(fast_retries):
    statuses = iter([503, -1, 201])
    calls = []
    sender = _sender(lambda p: calls.append(p['vehicleUid']) or next(statuses))
    sender.submit(CrossingJob(make_crossing(1)))
    sender.stop(5.0)
    assert calls == [1, 1, 1] and sender.sent == 1 and sender.failed == 0


def test_se_rinde_tras_el_tope_de_intentos_y_cuenta_el_fallo(fast_retries):
    calls = []
    sender = _sender(lambda p: calls.append(1) or 500)
    sender.submit(CrossingJob(make_crossing(1)))
    sender.stop(5.0)
    assert len(calls) == 3 and sender.failed == 1 and sender.sent == 0
    assert 'fallidos=1' in sender.summary() and 'descartados=0' in sender.summary()


@pytest.mark.parametrize('status', [400, 401, 403, 404, 409])
def test_un_4xx_no_se_reintenta(fast_retries, status):
    calls = []
    sender = _sender(lambda p: calls.append(1) or status)
    sender.submit(CrossingJob(make_crossing(1)))
    sender.stop(5.0)
    assert len(calls) == 1 and sender.failed == 1


def test_un_fallo_de_red_o_de_codificacion_no_mata_el_hilo(fast_retries):
    calls = []

    def post(payload):
        calls.append(payload['vehicleUid'])
        if payload['vehicleUid'] == 1:
            raise RuntimeError('boom')
        return 201

    sender = VehicleCrossingSender('cam-1', post=post, encode=lambda *_: None, plate_for=lambda _u: None,
                                   grace_seconds=0.0)
    sender.submit(CrossingJob(make_crossing(1)))
    sender.submit(CrossingJob(make_crossing(2)))
    sender.stop(5.0)
    assert calls == [1, 1, 1, 2] and sender.failed == 1 and sender.sent == 1


# --------------------------------------------------------------------------
# Cliente HTTP
# --------------------------------------------------------------------------
def test_el_dto_del_cruce_solo_lleva_las_claves_del_contrato(monkeypatch):
    posted = []
    monkeypatch.setattr(client, '_post_request', lambda url, dto, dry_run=True: posted.append((url, dto)) or 201)
    payload = {'cameraId': 'cam', 'vehicleUid': 3, 'direction': 'exit', 'crossedAt': 2, 'firstSeenAt': 1,
               'wokeAt': None, 'plate': None, 'extra': 'x', 'snapshot_jpeg_b64': '/9j/a'}
    status = client.post_vehicle_crossing('http://b/api/v1/detections', payload, dry_run=False)
    assert status == 201
    url, dto = posted[0]
    assert url == 'http://b/api/v1/detections/vehicle-crossings'
    assert dto == {'cameraId': 'cam', 'vehicleUid': 3, 'direction': 'exit', 'crossedAt': 2, 'firstSeenAt': 1,
                   'snapshot_jpeg_b64': '/9j/a'}
    declared = set(CROSSINGS_CONTRACT['ingest']['body'])
    assert set(client.VEHICLE_CROSSING_DTO_KEYS) == declared


def test_un_400_reintenta_sin_el_cuadro_y_luego_sin_el_recorte(monkeypatch):
    bodies = []

    def fake_post(_url, dto, dry_run=True):
        bodies.append(set(dto))
        return 400 if ('full_frame_jpeg_b64' in dto or 'snapshot_jpeg_b64' in dto) else 201

    monkeypatch.setattr(client, '_post_request', fake_post)
    payload = {'cameraId': 'c', 'vehicleUid': 1, 'direction': 'exit', 'crossedAt': 2, 'firstSeenAt': 1,
               'snapshot_jpeg_b64': '/9j/a', 'full_frame_jpeg_b64': '/9j/b'}
    assert client.post_vehicle_crossing('http://b/api/v1', payload, dry_run=False) == 201
    assert 'full_frame_jpeg_b64' in bodies[0] and 'full_frame_jpeg_b64' not in bodies[1]
    assert 'snapshot_jpeg_b64' not in bodies[2]


def test_un_400_de_un_backend_viejo_reintenta_la_patente_sin_meta_timing(monkeypatch):
    bodies = []

    def fake_post(_url, dto, dry_run=True):
        bodies.append(dto)
        return 400 if 'timing' in dto.get('meta', {}) else 201

    monkeypatch.setattr(client, '_post_request', fake_post)
    payload = {'cameraId': 'c', 'plate': 'BBCD12', 'detectionTimestamp': 5,
               'meta': {'direction': 'entry', 'timing': {'firstSeenAt': 1, 'firstPlateReadAt': 2},
                        'full_frame_jpeg_b64': '/9j/b', 'snapshot_jpeg_b64': '/9j/a'}}
    assert client.post_event('http://b/api/v1', payload, dry_run=False) == 201
    assert 'timing' in bodies[0]['meta']
    assert 'timing' not in bodies[-1]['meta'] and bodies[-1]['meta']['direction'] == 'entry'
    assert 'full_frame_jpeg_b64' not in bodies[-1]['meta']      # los escalones previos tambien se aplicaron


def test_dry_run_no_envia_ni_loguea_las_fotos(caplog):
    caplog.set_level('INFO')
    payload = {'cameraId': 'c', 'vehicleUid': 1, 'direction': 'exit', 'crossedAt': 2, 'firstSeenAt': 1,
               'plate': 'ABCD12', 'snapshot_jpeg_b64': '/9j/a', 'full_frame_jpeg_b64': '/9j/b'}
    assert client.post_vehicle_crossing('http://b/api/v1', payload, dry_run=True) == 200
    text = caplog.text
    assert 'ABCD12' not in text and '/9j/' not in text


# --------------------------------------------------------------------------
# LprWorker de punta a punta (dobles deterministas, como test_worker_two_stages)
# --------------------------------------------------------------------------
T0 = 1_000_000.0
STEP = 0.125
PLATE_BOX = (230, 60, 370, 100)


def _stub_missing_module(monkeypatch, name, **attrs):
    try:
        importlib.import_module(name)
    except ImportError:
        module = types.ModuleType(name)
        for key, value in attrs.items():
            setattr(module, key, value)
        monkeypatch.setitem(sys.modules, name, module)


class ScriptedVehicles:
    """Doble de `VehicleTracker`: un vehiculo (id 1) con borde inferior `ys[i]` en el cuadro i; cuadros >= len(ys): ninguno."""
    available = True

    def __init__(self, ys, uid=1):
        self.ys = ys
        self.uid = uid
        self._points = []
        self._now = None
        self.last_boxes = []

    def sync_line(self, _line):
        pass

    def update(self, image, offset=(0, 0), now=None):
        index = int(image[0, 0, 0]) - 1
        self._now = now
        if index >= len(self.ys):
            self.last_boxes = []
            return []
        y = self.ys[index]
        self._points.append((now, 300.0, float(y)))
        found = [(self.uid, box_at(y))]
        self.last_boxes = [b for _v, b in found]
        return found

    def paths(self):
        return {self.uid: self._points} if self._points else {}

    def paths_snapshot(self):
        return {k: list(v) for k, v in self.paths().items()}

    def raw_ids(self):
        return {self.uid: (self.uid,)}

    def current(self, now):
        if self._points and self._points[-1][0] == now:
            return [(self.uid, box_at(self._points[-1][2]))]
        return []

    def mark_consumed(self, _vid):
        pass


@pytest.fixture
def wenv(tmp_path, monkeypatch):
    _stub_missing_module(monkeypatch, 'ultralytics', YOLO=object)
    _stub_missing_module(monkeypatch, 'huggingface_hub', hf_hub_download=lambda **_: None)
    worker_module = importlib.import_module('lpr.processor.worker')
    for key, value in (('LPR_DEDUP_SECONDS', 120.0), ('LPR_PLATE_REGEX', None), ('LPR_INCLUDE_SNAPSHOT', False),
                       ('LPR_DIRECTION_WAIT_SECONDS', 0.0), ('LPR_PLATE_SEARCH', 'zone'),
                       ('LPR_PIPELINE_STAGES', 1), ('LPR_EMIT_VEHICLE_CROSSINGS', True)):
        monkeypatch.setattr(settings, key, value)
    plates, crossings = [], []
    monkeypatch.setattr(worker_module, 'post_event', lambda _u, payload, dry_run=False: plates.append(payload) or 200)
    monkeypatch.setattr(worker_module, 'post_vehicle_crossing',
                        lambda _u, payload, dry_run=False: crossings.append(payload) or 201)
    workers = []

    def make(vehicles, plate_text='BBCD12', line=True, stages=1, **cfg_over):
        monkeypatch.setattr(settings, 'LPR_PIPELINE_STAGES', stages)
        cfg = SimpleNamespace(
            camera_id='cam-1', backend_url='http://backend.test', dry_run=True, min_det_conf=0.1, min_crop_w=1,
            max_crop_w=None, min_crop_h=1, min_crop_area=1, min_crop_ratio=0.1, max_crop_ratio=20.0, zone=None,
            detector_imgsz=640, confirm_reads=3, track_max_gap_seconds=1.5, direction='both', save_crops_dir=None,
            detections_dir=str(tmp_path), poll_interval=STEP, sample_fps=8.0,
            direction_line=LINE.to_settings() if line else None, emit_on='read')
        for key, value in cfg_over.items():
            setattr(cfg, key, value)

        def detector(frame, _min_conf, imgsz=None):
            if plate_text is None:
                return []
            return [SimpleNamespace(x1=PLATE_BOX[0], y1=PLATE_BOX[1], x2=PLATE_BOX[2], y2=PLATE_BOX[3],
                                    confidence=0.95)]

        def ocr(arr):
            text = plate_text or ''
            return OCRResult(text, 0.95, [0.95] * len(text))

        worker = worker_module.LprWorker(cfg, detector, SimpleNamespace(recognize=ocr))
        worker.vehicle_tracker = vehicles
        # sin gracia: el test no espera 3 s por cruce
        worker._ensure_crossing_sender().grace_seconds = 0.0
        workers.append(worker)
        return worker

    yield SimpleNamespace(make=make, plates=plates, crossings=crossings, module=worker_module)
    for worker in workers:
        worker._close_stages()
        worker.executor.shutdown(wait=False)


def make_frame(index):
    frame = np.zeros((H, W, 3), dtype=np.uint8)
    frame[0, 0, :] = index + 1
    return frame


def run(worker, count):
    for i in range(count):
        worker._process_frame(make_frame(i), T0 + i * STEP, T0 + i * STEP)
    worker._crossing_sender.stop(5.0)


def test_el_worker_emite_un_cruce_sin_patente_y_ninguna_lectura(wenv):
    worker = wenv.make(ScriptedVehicles(DOWN + [420, 440]), plate_text=None)
    run(worker, 9)
    assert wenv.plates == []
    assert len(wenv.crossings) == 1
    c = wenv.crossings[0]
    assert (c['cameraId'], c['vehicleUid'], c['direction']) == ('cam-1', 1, 'exit')
    assert 'plate' not in c
    assert c['firstSeenAt'] <= c['crossedAt'] and c['firstSeenAt'] == int(T0 * 1000)
    assert set(c) <= set(CROSSINGS_CONTRACT['ingest']['body'])


def test_el_worker_emite_el_cruce_con_la_patente_del_vehiculo_y_timing_monotono_en_la_lectura(wenv):
    worker = wenv.make(ScriptedVehicles(DOWN + [420, 440]), plate_text='BBCD12')
    run(worker, 9)
    assert [p['plate'] for p in wenv.plates] == ['BBCD12']
    assert len(wenv.crossings) == 1 and wenv.crossings[0]['plate'] == 'BBCD12'
    timing = wenv.plates[0]['meta']['timing']
    assert set(timing) <= set(TRACK_CONTRACT['timing']['keys'])
    assert {'firstSeenAt', 'firstPlateReadAt'} <= set(timing)
    emitted = wenv.plates[0]['detectionTimestamp']
    assert timing['firstSeenAt'] <= timing['firstPlateReadAt'] <= emitted
    assert all(isinstance(v, int) for v in timing.values())
    if 'crossedAt' in timing:
        assert timing['firstSeenAt'] <= timing['crossedAt'] <= emitted


def test_sin_linea_no_hay_cruces_pero_la_lectura_lleva_timing(wenv):
    worker = wenv.make(ScriptedVehicles(DOWN), plate_text='BBCD12', line=False)
    run(worker, 7)
    assert wenv.crossings == []
    assert 'timing' in wenv.plates[0]['meta']


def test_apagado_por_entorno_no_emite_cruces(wenv, monkeypatch):
    monkeypatch.setattr(settings, 'LPR_EMIT_VEHICLE_CROSSINGS', False)
    worker = wenv.make(ScriptedVehicles(DOWN + [420]), plate_text=None)
    run(worker, 8)
    assert wenv.crossings == []


def test_un_relink_del_mismo_auto_no_duplica_el_cruce(wenv):
    """El mismo auto cambia de id canonico justo despues de cruzar y 'vuelve' a cruzar: un solo evento."""
    class Relinking(ScriptedVehicles):
        def update(self, image, offset=(0, 0), now=None):
            index = int(image[0, 0, 0]) - 1
            if index == len(DOWN):    # al siguiente cuadro cambia de id y reaparece arriba de la linea
                self.uid, self._points = 2, []
                self.ys = [0] * index + [100, 150, 200, 250, 300, 350, 400]
            return super().update(image, offset, now)

    worker = wenv.make(Relinking(DOWN + [410]), plate_text=None)
    run(worker, len(DOWN) + 8)
    assert len(wenv.crossings) == 1


def test_con_dos_etapas_tambien_emite_un_solo_cruce(wenv):
    worker = wenv.make(ScriptedVehicles(DOWN + [420, 440]), plate_text=None, stages=2)
    for i in range(9):
        worker.submit_frame(make_frame(i), now_ts=T0 + i * STEP, track_now=T0 + i * STEP, block=True, max_wait=5.0)
    assert worker._stages.drain(5.0)
    worker._crossing_sender.stop(5.0)
    assert len(wenv.crossings) == 1


def test_wokeat_viaja_cuando_el_reposo_desperto_para_el_vehiculo(wenv):
    worker = wenv.make(ScriptedVehicles(DOWN + [420]), plate_text=None)
    worker._woke_at = T0 - 0.5
    run(worker, 8)
    assert wenv.crossings[0]['wokeAt'] == int((T0 - 0.5) * 1000)


def test_la_cola_llena_nunca_frena_el_cuadro(wenv):
    worker = wenv.make(ScriptedVehicles(DOWN + [420]), plate_text=None)
    sender = worker._ensure_crossing_sender()
    gate = threading.Event()
    sender._post = lambda payload: gate.wait(5.0) or 201
    try:
        started = time.monotonic()
        for k in range(30):
            worker._submit_crossing(make_frame(0), make_crossing(uid=100 + k))
        assert time.monotonic() - started < 2.0
        assert sender.dropped > 0
    finally:
        gate.set()
        sender.stop(5.0)
