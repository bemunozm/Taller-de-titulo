"""`LprWorker` con el pipeline de DOS etapas (`LPR_PIPELINE_STAGES=2`, el default) frente a la ruta secuencial.

Detector, OCR y seguimiento de vehiculos son dobles deterministas: lo que ve cada cuadro depende SOLO de
su contenido (un marcador en el pixel (0, 0) y en la region de la patente), nunca del orden en que los
hilos lo procesen. Asi se compara la emision de ambas rutas sobre la misma secuencia.
"""
import importlib
import sys
import threading
import time
import types
from types import SimpleNamespace

import numpy as np
import pytest

from lpr.ocr.fast_ocr_adapter import OCRResult
from lpr.settings import Settings, settings
from lpr.utils.rest_mode import LatencyEstimator

WAIT = 5.0
T0 = 1_000_000.0
STEP = 0.125
BOX = (100, 100, 260, 140)   # 160x40 px, ratio 4

# Guion por cuadro: (texto de la patente o None, id del vehiculo o None, confianza OCR)
VEH_A, VEH_B, VEH_C = 1, 2, 3
SCRIPT = (
    [('BBCD12', VEH_A, 0.95)] * 2 + [('BBCD13', VEH_A, 0.60)] + [('BBCD12', VEH_A, 0.97)] * 2 +   # 0-4: A (una lectura ruidosa)
    [(None, None, 0.0)] * 2 +                                                                        # 5-6: nada
    [('XYZW34', VEH_B, 0.96)] * 5 +                                                                  # 7-11: B
    [(None, VEH_B, 0.0)] * 2 +                                                                       # 12-13: B sin patente visible
    [('BBCD12', VEH_C, 0.95)] * 5                                                                    # 14-18: A otra vez (dedupe)
)


def stub_modules(monkeypatch):
    for name, attrs in (('ultralytics', {'YOLO': object}), ('huggingface_hub', {'hf_hub_download': lambda **_: None})):
        try:
            importlib.import_module(name)
        except ImportError:
            module = types.ModuleType(name)
            for key, value in attrs.items():
                setattr(module, key, value)
            monkeypatch.setitem(sys.modules, name, module)


def make_frame(index):
    frame = np.zeros((480, 640, 3), dtype=np.uint8)
    frame[0, 0, :] = index + 1                                  # el marcador de cuadro
    x1, y1, x2, y2 = BOX
    frame[y1:y2, x1:x2] = index + 1                             # y la region de la patente
    return frame


def index_of(image):
    return int(image[0, 0, 0]) - 1


class Detector:
    def __init__(self, hook=None):
        self.hook = hook
        self.calls = []

    def __call__(self, frame, _min_conf, imgsz=None):
        index = index_of(frame)
        self.calls.append(index)
        if self.hook is not None:
            self.hook(index)
        text, _vid, _conf = SCRIPT[index % len(SCRIPT)]
        if text is None:
            return []
        return [SimpleNamespace(x1=BOX[0], y1=BOX[1], x2=BOX[2], y2=BOX[3], confidence=0.95)]


def ocr_double(arr):
    index = int(arr[arr.shape[0] // 2, arr.shape[1] // 2, 0]) - 1
    text, _vid, conf = SCRIPT[index % len(SCRIPT)]
    return OCRResult(text or '', conf, [conf] * len(text or ''))


class Vehicles:
    """Doble de `VehicleTracker`: el vehiculo de cada cuadro sale del guion, con trayectoria viva como la real."""
    available = True

    def __init__(self, hook=None):
        self.hook = hook
        self._paths = {}
        self.last_boxes = []
        self.consumed = []
        self.updates = []

    def sync_line(self, _line):
        pass

    def update(self, image, offset=(0, 0), now=None):
        index = index_of(image)
        self.updates.append(index)
        if self.hook is not None:
            self.hook(index)
        _text, vid, _conf = SCRIPT[index % len(SCRIPT)]
        found = []
        if vid is not None:
            box = (50.0, 50.0, 400.0, 300.0)
            self._paths.setdefault(vid, []).append((now, 225.0, 300.0))
            found = [(vid, box)]
        self.last_boxes = [b for _v, b in found]
        return found

    def paths(self):
        return self._paths

    def raw_ids(self):
        return {vid: (vid,) for vid in self._paths}

    def current(self, now):
        return [(vid, (50.0, 50.0, 400.0, 300.0)) for vid, pts in self._paths.items() if pts and pts[-1][0] == now]

    def mark_consumed(self, vid):
        self.consumed.append(vid)


@pytest.fixture
def env(tmp_path, monkeypatch):
    stub_modules(monkeypatch)
    worker_module = importlib.import_module('lpr.processor.worker')
    for key, value in (('LPR_DEDUP_SECONDS', 120.0), ('LPR_PLATE_REGEX', None), ('LPR_INCLUDE_SNAPSHOT', False),
                       ('LPR_DIRECTION_WAIT_SECONDS', 0.0), ('LPR_PLATE_SEARCH', 'zone')):
        monkeypatch.setattr(settings, key, value)
    posted = []
    monkeypatch.setattr(worker_module, 'post_event', lambda _u, payload, dry_run=False: posted.append(payload) or 200)
    workers = []

    def make(stages, detector=None, vehicles=None, **cfg_over):
        monkeypatch.setattr(settings, 'LPR_PIPELINE_STAGES', stages)
        cfg = SimpleNamespace(
            camera_id='cam-1', backend_url='http://backend.test', dry_run=True, min_det_conf=0.1, min_crop_w=1,
            max_crop_w=None, min_crop_h=1, min_crop_area=1, min_crop_ratio=0.1, max_crop_ratio=20.0, zone=None,
            detector_imgsz=640, confirm_reads=3, track_max_gap_seconds=1.5, direction='both', save_crops_dir=None,
            detections_dir=str(tmp_path), poll_interval=STEP, sample_fps=8.0)
        for key, value in cfg_over.items():
            setattr(cfg, key, value)
        worker = worker_module.LprWorker(cfg, detector or Detector(), SimpleNamespace(recognize=ocr_double))
        worker.vehicle_tracker = vehicles or Vehicles()
        workers.append(worker)
        return worker

    yield SimpleNamespace(make=make, posted=posted, module=worker_module)
    for worker in workers:
        worker._close_stages()
        worker.executor.shutdown(wait=False)


def feed_all(worker, count=len(SCRIPT)):
    """Ofrece `count` cuadros esperando a que la etapa V quede libre (nada se descarta) y vacia el pipeline."""
    for i in range(count):
        worker.submit_frame(make_frame(i), now_ts=T0 + i * STEP, track_now=i * STEP, block=True, max_wait=WAIT)
    assert worker._stages.drain(WAIT)


def run_sequential(worker, count=len(SCRIPT)):
    for i in range(count):
        worker._process_frame(make_frame(i), T0 + i * STEP, i * STEP)


def wait_until(predicate, timeout=WAIT):
    deadline = time.monotonic() + timeout
    while not predicate() and time.monotonic() < deadline:
        time.sleep(0.002)
    return predicate()


# --------------------------------------------------------------------------
# Equivalencia con la ruta secuencial
# --------------------------------------------------------------------------
def test_la_emision_de_dos_etapas_es_identica_a_la_secuencial_sobre_la_misma_secuencia(env):
    vehicles_seq = Vehicles()
    sequential = env.make(1, vehicles=vehicles_seq)
    run_sequential(sequential)
    expected = list(env.posted)
    env.posted.clear()

    vehicles_two = Vehicles()
    staged = env.make(2, vehicles=vehicles_two)
    assert staged._stages is not None
    feed_all(staged)

    assert [p['plate'] for p in expected] == ['BBCD12', 'XYZW34']          # el 3er auto repite patente: dedupe
    assert env.posted == expected                                           # payload COMPLETO, mismo orden
    assert vehicles_two.consumed == vehicles_seq.consumed == [VEH_A, VEH_B, VEH_C]
    assert vehicles_two.updates == vehicles_seq.updates == list(range(len(SCRIPT)))
    assert staged._throughput._processed == len(SCRIPT) and staged._throughput._dropped == 0


def test_equivalencia_con_busqueda_por_vehiculo_y_estacionados_en_skip_y_en_zone(env, monkeypatch):
    """Misma secuencia por las dos rutas con `LPR_PLATE_SEARCH=vehicle` (zona poligonal) y las dos politicas."""
    zone = [[{'x': 0.0, 'y': 0.0}, {'x': 1.0, 'y': 0.0}, {'x': 1.0, 'y': 1.0}, {'x': 0.0, 'y': 1.0}]]
    monkeypatch.setattr(settings, 'LPR_PLATE_SEARCH', 'vehicle')
    for policy in ('skip', 'zone'):
        monkeypatch.setattr(settings, 'LPR_PLATE_SEARCH_PARKED', policy)
        env.posted.clear()
        sequential = env.make(1, detector=Detector(), zone=zone)
        run_sequential(sequential)
        expected = list(env.posted)
        env.posted.clear()
        staged = env.make(2, detector=Detector(), zone=zone)
        feed_all(staged)
        assert expected and env.posted == expected, policy
        assert staged.plate_search.parked_policy == policy


# --------------------------------------------------------------------------
# Configuracion
# --------------------------------------------------------------------------
def test_default_dos_etapas_y_uno_conserva_la_ruta_secuencial(env, monkeypatch):
    assert Settings(_env_file=None).LPR_PIPELINE_STAGES == 2
    one = env.make(1)
    assert one._stages is None
    gate = threading.Event()
    one._process_frame = lambda *a, **k: gate.wait(WAIT)
    one.submit_frame(make_frame(0), now_ts=T0, track_now=0.0)
    assert one.processing_future is not None                      # ejecutor + future, como siempre
    one.submit_frame(make_frame(1), now_ts=T0 + STEP, track_now=STEP)    # ocupado: descarte
    assert one._throughput._dropped == 1
    gate.set()
    one.processing_future.result(WAIT)
    assert env.make(2)._stages is not None


@pytest.mark.parametrize('raw,expected', [('', 2), (' 1 ', 1), ('2', 2)])
def test_setting_stages_valores_validos(monkeypatch, raw, expected):
    monkeypatch.setenv('LPR_PIPELINE_STAGES', raw)
    assert Settings(_env_file=None).LPR_PIPELINE_STAGES == expected


@pytest.mark.parametrize('raw', ['0', '3', 'dos'])
def test_setting_stages_rechaza_otros_valores(monkeypatch, raw):
    from pydantic import ValidationError
    monkeypatch.setenv('LPR_PIPELINE_STAGES', raw)
    with pytest.raises(ValidationError):
        Settings(_env_file=None)


# --------------------------------------------------------------------------
# Descarte y metrica de throughput
# --------------------------------------------------------------------------
def test_descarta_con_la_cola_llena_y_la_metrica_de_throughput_es_coherente(env):
    entered, release = threading.Event(), threading.Event()

    def hook(index):
        if index == 0:
            entered.set()
            assert release.wait(WAIT)

    worker = env.make(2, detector=Detector(hook))
    worker.submit_frame(make_frame(0), now_ts=T0, track_now=0.0)
    assert entered.wait(WAIT)                                       # P esta atascada con el cuadro 0
    worker.submit_frame(make_frame(1), now_ts=T0 + STEP, track_now=STEP)       # V libre y cola vacia: entra
    assert wait_until(lambda: worker.vehicle_tracker.updates == [0, 1] and len(worker._stages._mid) == 1)
    worker.submit_frame(make_frame(2), now_ts=T0 + 2 * STEP, track_now=2 * STEP)   # cola llena: descarte
    worker.submit_frame(make_frame(3), now_ts=T0 + 3 * STEP, track_now=3 * STEP)
    release.set()
    assert worker._stages.drain(WAIT)
    meter = worker._throughput
    assert (meter._offered, meter._processed, meter._dropped) == (4, 2, 2)
    assert meter._offered == meter._processed + meter._dropped
    assert worker.vehicle_tracker.updates == [0, 1]                 # los descartados nunca llegaron a V


def test_descarta_con_la_etapa_v_ocupada(env):
    entered, release = threading.Event(), threading.Event()

    def hook(index):
        if index == 0:
            entered.set()
            assert release.wait(WAIT)

    worker = env.make(2, vehicles=Vehicles(hook))
    worker.submit_frame(make_frame(0), now_ts=T0, track_now=0.0)
    assert entered.wait(WAIT)
    converted = []
    worker.submit_frame(lambda: converted.append(1) or make_frame(1), now_ts=T0 + STEP, track_now=STEP)
    assert converted == []                                           # ocupado: ni siquiera se convierte
    release.set()
    assert worker._stages.drain(WAIT)
    assert (worker._throughput._offered, worker._throughput._dropped, worker._throughput._processed) == (2, 1, 1)


def test_catchup_bloqueante_espera_a_que_se_libere_y_el_vencido_no_convierte(env):
    entered, release = threading.Event(), threading.Event()

    def hook(index):
        if index == 0:
            entered.set()
            assert release.wait(WAIT)

    worker = env.make(2, vehicles=Vehicles(hook))
    worker.submit_frame(make_frame(0), now_ts=T0, track_now=0.0)
    assert entered.wait(WAIT)
    converted = []

    def lazy():
        converted.append(1)
        return make_frame(1)

    worker.submit_frame(lazy, now_ts=T0 + STEP, track_now=STEP, block=True, max_wait=0.05)
    assert converted == [] and worker._throughput._dropped == 1       # venció: no convierte y cuenta el descarte
    threading.Timer(0.1, release.set).start()
    worker.submit_frame(lazy, now_ts=T0 + STEP, track_now=STEP, block=True, max_wait=WAIT)   # espera y se procesa
    assert converted == [1]
    assert worker._stages.drain(WAIT) and worker.vehicle_tracker.updates == [0, 1]


def test_conversion_cancelada_no_se_ofrece_ni_se_procesa(env):
    worker = env.make(2)
    worker.submit_frame(lambda: None, now_ts=T0, track_now=0.0)
    assert worker._throughput._offered == 0 and worker._stages.in_flight == 0
    worker.submit_frame(make_frame(0), now_ts=T0, track_now=0.0)      # y la etapa V quedo libre
    assert worker._stages.drain(WAIT) and worker.vehicle_tracker.updates == [0]


# --------------------------------------------------------------------------
# Datos compartidos: copias
# --------------------------------------------------------------------------
def test_p_recibe_copias_de_las_trayectorias_aunque_v_ya_avanzo(env):
    entered, release = threading.Event(), threading.Event()

    def hook(index):
        if index == 0:
            entered.set()
            assert release.wait(WAIT)

    vehicles = Vehicles()
    worker = env.make(2, detector=Detector(hook), vehicles=vehicles)
    seen = []
    real_update = worker.tracker.update

    def spy(observations, now=None, **kwargs):
        seen.append((now, {k: list(v) for k, v in (kwargs['paths'] or {}).items()}, kwargs['paths']))
        return real_update(observations, now, **kwargs)

    worker.tracker.update = spy
    worker.submit_frame(make_frame(0), now_ts=T0, track_now=0.0)
    assert entered.wait(WAIT)
    worker.submit_frame(make_frame(1), now_ts=T0 + STEP, track_now=STEP)
    assert wait_until(lambda: vehicles.updates == [0, 1])               # V ya escribio el 2o punto de la trayectoria viva
    assert len(vehicles._paths[VEH_A]) == 2
    release.set()
    assert worker._stages.drain(WAIT)
    (now0, snap0, paths0), (now1, snap1, _p1) = seen
    assert now0 == 0.0 and len(snap0[VEH_A]) == 1 and len(paths0[VEH_A]) == 1   # P vio SOLO el punto de su cuadro
    assert paths0[VEH_A] is not vehicles._paths[VEH_A]                           # una copia, no la lista viva
    assert len(snap1[VEH_A]) == 2


def test_vehicle_stage_copia_paths_y_raw_ids_y_cajas():
    from lpr.processor.pipeline import vehicle_stage
    vehicles = Vehicles()
    cfg = SimpleNamespace(zone=None, direction_line=None, detection_blocked=False)
    stage = vehicle_stage(make_frame(0), cfg, vehicles, 0.0)
    live = vehicles._paths[VEH_A]
    live.append((9.0, 1.0, 1.0))
    vehicles._paths[99] = [(0.0, 0.0, 0.0)]
    vehicles.last_boxes.append((0.0, 0.0, 1.0, 1.0))
    assert stage.paths == {VEH_A: [(0.0, 225.0, 300.0)]}
    assert stage.paths[VEH_A] is not live
    assert stage.raw_ids == {VEH_A: (VEH_A,)} and stage.vehicle_boxes == [(50.0, 50.0, 400.0, 300.0)]


# --------------------------------------------------------------------------
# Errores en una etapa
# --------------------------------------------------------------------------
def test_error_en_p_o_en_v_se_registra_y_el_resto_de_los_cuadros_sigue(env, caplog):
    def det_hook(index):
        if index == 1:
            raise RuntimeError('el detector falla en el cuadro 1')

    def veh_hook(index):
        if index == 3:
            raise RuntimeError('los vehiculos fallan en el cuadro 3')

    detector, vehicles = Detector(det_hook), Vehicles(veh_hook)
    worker = env.make(2, detector=detector, vehicles=vehicles)
    discarded = []
    real_discard = worker._latency.discard
    worker._latency.discard = lambda key=None: discarded.append(key) or real_discard(key)
    with caplog.at_level('ERROR'):
        feed_all(worker, 8)
    assert len(discarded) == 1                                  # el cuadro que murio en V no es una muestra de latencia
    assert detector.calls == [0, 1, 2, 4, 5, 6, 7]            # el 3 murio en V: P nunca lo vio; el 1 murio en P
    assert vehicles.updates == list(range(8))
    meter = worker._throughput
    assert meter._processed == 8 and meter._dropped == 0       # todo cuadro admitido cierra, tambien los fallidos
    messages = ' '.join(r.getMessage() for r in caplog.records)
    assert 'etapa V' in messages and 'etapa P' in messages
    assert worker._latency._inflight == {}                      # sin muestras colgadas
    feed_extra = worker.submit_frame(make_frame(8), now_ts=T0 + 9, track_now=9.0, block=True, max_wait=WAIT)
    assert feed_extra is None and worker._stages.drain(WAIT)    # sigue vivo


# --------------------------------------------------------------------------
# flush_pending / parada / config en caliente
# --------------------------------------------------------------------------
LINE = {'from': {'x': 0.2, 'y': 0.5}, 'to': {'x': 0.8, 'y': 0.5}, 'exitSide': 'right'}


def test_flush_pending_vacia_ambas_etapas_antes_de_liberar_las_pendientes(env, monkeypatch):
    monkeypatch.setattr(settings, 'LPR_DIRECTION_WAIT_SECONDS', 30.0)

    def slow(_index):
        time.sleep(0.03)

    worker = env.make(2, detector=Detector(slow), vehicles=Vehicles(slow), direction_line=LINE)
    for i in range(5):                                           # A: confirmada, esperando la direccion (nunca cruza)
        worker.submit_frame(make_frame(i), now_ts=T0 + i * STEP, track_now=i * STEP, block=True, max_wait=WAIT)
    assert env.posted == []
    assert worker.flush_pending() == 1                           # sin vaciar antes, esto daria 0
    assert [p['plate'] for p in env.posted] == ['BBCD12']
    assert worker._stages.in_flight == 0


def test_reconstruir_el_tracker_en_caliente_drena_las_etapas_y_los_cuadros_en_vuelo_usan_el_viejo(env):
    entered, release = threading.Event(), threading.Event()

    def hook(index):
        if index == 0:
            entered.set()
            assert release.wait(WAIT)

    worker = env.make(2, detector=Detector(hook))
    old_tracker = worker.tracker
    updates = []
    real = old_tracker.update
    old_tracker.update = lambda *a, **k: updates.append(1) or real(*a, **k)
    worker.submit_frame(make_frame(0), now_ts=T0, track_now=0.0)
    assert entered.wait(WAIT)
    new_cfg = SimpleNamespace(**vars(worker.cfg))
    new_cfg.confirm_reads = 2                                    # cambio que obliga a rehacer el PlateTracker
    done = threading.Event()
    thread = threading.Thread(target=lambda: (worker._publish_config(new_cfg), done.set()))
    thread.start()
    assert wait_until(lambda: worker._stages._pauses == 1)
    assert not done.wait(0.2) and worker.tracker is old_tracker   # espera al cuadro en vuelo: no hay swap a medias
    worker.submit_frame(make_frame(1), now_ts=T0 + STEP, track_now=STEP)    # en pausa: se descarta
    assert worker._throughput._dropped == 1
    release.set()
    assert done.wait(WAIT)
    thread.join(WAIT)
    assert updates == [1]                                        # el cuadro en vuelo termino con el tracker VIEJO
    assert worker.tracker is not old_tracker and worker.cfg is new_cfg
    assert worker._stages._pauses == 0
    worker.submit_frame(make_frame(2), now_ts=T0 + 2 * STEP, track_now=2 * STEP, block=True, max_wait=WAIT)
    assert worker._stages.drain(WAIT) and updates == [1]         # el cuadro siguiente va al tracker nuevo


def test_cambio_de_config_sin_tracker_nuevo_no_pausa_el_pipeline(env):
    worker = env.make(2)
    new_cfg = SimpleNamespace(**vars(worker.cfg))
    new_cfg.detector_imgsz = 1280                                # `_LOGGED_CONFIG_FIELDS` pero no `_TRACKER_FIELDS`
    old_tracker = worker.tracker
    worker._stages.admit()                                       # una reserva abierta bloquearia un quiesce
    worker._publish_config(new_cfg)
    assert worker.tracker is old_tracker and worker.cfg is new_cfg
    worker._stages.cancel()


def test_parada_limpia_vacia_detiene_los_hilos_y_rechaza_cuadros(env):
    worker = env.make(2)
    feed_all(worker, 6)
    worker._close_stages()
    names = {t.name for t in threading.enumerate()}
    assert 'lpr-cam-1-v' not in names and 'lpr-cam-1-p' not in names
    worker.submit_frame(make_frame(7), now_ts=T0, track_now=0.0)
    assert worker._throughput._dropped == 1
    worker._close_stages()                                       # idempotente


# --------------------------------------------------------------------------
# Latencia y modo reposo
# --------------------------------------------------------------------------
def test_latencia_de_punta_a_punta_sin_la_espera_por_el_lock():
    t = [0.0]
    est = LatencyEstimator(clock=lambda: t[0])
    est.start('a')
    t[0] = 1.0
    est.start('b')                       # el cuadro b entra a V mientras a sigue en P
    t[0] = 3.0
    assert est.effective() == 3.0        # el mas viejo en vuelo manda mientras no hay media
    est.finish('a')
    assert est.ema == 3.0
    t[0] = 6.0
    est.finish('b', exclude=1.0)         # 5 s de punta a punta menos 1 s esperando el lock
    assert est.ema == pytest.approx(0.3 * 4.0 + 0.7 * 3.0)
    est.start('c')
    est.discard('c')
    assert est.effective() == est.ema and est._inflight == {}
    est.finish('zz')                     # llave desconocida: no hace nada


def test_la_latencia_del_worker_mide_la_vida_del_cuadro_con_dos_etapas(env):
    worker = env.make(2)
    feed_all(worker, 4)
    assert worker._latency.ema is not None and worker._latency._inflight == {}


def test_modo_reposo_usa_las_cajas_de_v_y_no_consulta_al_tracker_desde_p(env):
    worker = env.make(2)
    calls = []
    controller = SimpleNamespace(touch=lambda: calls.append('touch'), hold=lambda: calls.append('hold'))
    gate = SimpleNamespace(set_zone=lambda _z: None, update=lambda boxes, w, h, now: bool(boxes),
                           present=lambda boxes, w, h: bool(boxes))
    worker._rest = SimpleNamespace(hd_gate=gate, controller=controller)

    class Strict(Vehicles):
        def current(self, now):
            raise AssertionError('P no debe consultar `current`')

    worker._rest_hd_motion(Strict(), make_frame(0), 0.0, None, boxes=[(1.0, 1.0, 5.0, 5.0)])
    assert calls == ['touch', 'hold']
    # Con V real: `_stage_v` captura las cajas del cuadro cuando el modo reposo esta activo.
    worker.vehicle_tracker = Vehicles()
    job = env.module._FrameJob(make_frame(0), T0, 0.0, None, key=1, submitted_at=0.0)
    carry = worker._stage_v(job)
    assert carry.current_boxes == [(50.0, 50.0, 400.0, 300.0)]
    worker._rest = None
    assert worker._stage_v(job).current_boxes is None


def test_en_dos_etapas_las_cajas_del_modo_reposo_las_toma_v_y_p_nunca_consulta_al_tracker(env):
    seen_threads, boxes_seen = [], []

    class Recording(Vehicles):
        def current(self, now):
            seen_threads.append(threading.current_thread().name)
            return super().current(now)

    worker = env.make(2, vehicles=Recording())
    controller = SimpleNamespace(touch=lambda: None, hold=lambda: None)
    gate = SimpleNamespace(set_zone=lambda _z: None, present=lambda boxes, w, h: False,
                           update=lambda boxes, w, h, now: boxes_seen.append(list(boxes)) or False)
    worker._rest = SimpleNamespace(hd_gate=gate, controller=controller)
    feed_all(worker, 3)                                          # frames 0-2: el vehiculo A esta en cada uno
    assert boxes_seen == [[(50.0, 50.0, 400.0, 300.0)]] * 3
    assert seen_threads == ['lpr-cam-1-v'] * 3                   # `current` solo se llamo desde el hilo V
    worker._rest = None


def test_el_seguimiento_de_vehiculos_creado_por_el_worker_recibe_la_barrera_de_reenlace(env, monkeypatch):
    class Stub:
        available = False
        relink_barrier = None

        def __init__(self, **_kw):
            pass

    monkeypatch.setattr(env.module, 'VehicleTracker', Stub)
    worker = env.make(2)
    worker.vehicle_tracker = None
    tracker = worker._ensure_vehicle_tracker(worker.cfg)
    assert callable(tracker.relink_barrier) and tracker.relink_barrier() is True   # fuera de V no espera
    sequential = env.make(1)
    sequential.vehicle_tracker = None
    assert sequential._ensure_vehicle_tracker(sequential.cfg).relink_barrier is None
