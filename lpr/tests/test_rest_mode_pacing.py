"""Modo reposo: ritmo del pipeline lento (catch-up acotado, vehiculo detenido, ventana idle
vs latencia, desactivacion sin bloqueo, conversion perezosa, telemetria en reposo, hilos
de decode). Sin red, sin PyAV real ni pesos: relojes y dobles inyectables."""
import importlib
import logging
import sys
import threading
import time
import types
from types import SimpleNamespace

import numpy as np
import pytest

from lpr.processor.plate_tracker import PlateTracker, TrackObservation
from lpr.settings import WorkerConfig, settings
from lpr.utils.direction import DirectionLine
from lpr.utils.rest_mode import (
    ACTIVE, IDLE, REASON_IDLE, REASON_MAX_HOLD, ChangeDetector, LatencyEstimator, MotionGate, PacketRing,
    RestController, RestStateMachine, RingOverrun, catchup_frame_count, catchup_wait_budget,
)
from lpr.utils.stream_reader import Frame
from lpr.utils.throughput import ThroughputMeter, format_report

ZONE = [[{'x': 0.2, 'y': 0.2}, {'x': 0.8, 'y': 0.2}, {'x': 0.8, 'y': 1.0}, {'x': 0.2, 'y': 1.0}]]
W, H = 640.0, 360.0


# ----------------------------------------------------------------- fixtures --
def _stub(monkeypatch, name, **attrs):
    try:
        importlib.import_module(name)
    except ImportError:
        module = types.ModuleType(name)
        for k, v in attrs.items():
            setattr(module, k, v)
        monkeypatch.setitem(sys.modules, name, module)


@pytest.fixture
def worker_module(monkeypatch):
    _stub(monkeypatch, 'ultralytics', YOLO=object)
    _stub(monkeypatch, 'huggingface_hub', hf_hub_download=lambda **_: None)
    return importlib.import_module('lpr.processor.worker')


def make_worker(worker_module, tmp_path):
    cfg = WorkerConfig(camera_id='6f1c2a40-0000-4000-8000-000000000001', backend_url='http://b.test/api/v1/d',
                       detections_dir=str(tmp_path), sample_fps=8.0, poll_interval=0.125,
                       rtsp_url='rtsp://relay:8554/porton-hd')
    return worker_module.LprWorker(cfg, lambda _f, _c: [], SimpleNamespace())


def wait_for(cond, timeout=3.0):
    end = time.time() + timeout
    while time.time() < end:
        if cond():
            return True
        time.sleep(0.01)
    return cond()


def car(cx, bottom=300, w=120, h=90):
    return (cx - w / 2, bottom - h, cx + w / 2, bottom)


# ------------------------------------------------- #1 telemetria en reposo --
class Clock:
    def __init__(self):
        self.t = 100.0

    def __call__(self):
        return self.t


def test_reposo_mide_el_deficit_solo_sobre_el_tiempo_activo():
    c = Clock()
    m = ThroughputMeter(interval=60.0, clock=c)
    for _ in range(20):
        m.offered()
        m.processed()
    c.t += 60.0
    # 20 cuadros en 10 s activos = 2 fps de 8 configurados: el pipeline no da abasto
    r = m.poll(8.0, active_total=10.0)
    assert r.active_seconds == pytest.approx(10.0)
    assert r.effective_fps == pytest.approx(2.0)
    assert r.configured_fps == 8.0 and r.low
    assert 'sobre 10s activos' in format_report(r)


def test_reposo_con_el_pipeline_al_dia_no_es_low_aunque_casi_no_haya_actividad():
    c = Clock()
    m = ThroughputMeter(interval=60.0, clock=c)
    for _ in range(72):
        m.processed()
    c.t += 60.0
    r = m.poll(8.0, active_total=10.0)          # 7.2 fps de 8 = 90 %
    assert not r.low
    # sin la correccion el mismo conteo sobre 60 s habria dado 1.2 fps (15 %): falso WARNING


def test_reposo_con_muy_poco_tiempo_activo_no_dispara_el_warning():
    c = Clock()
    m = ThroughputMeter(interval=60.0, clock=c)
    m.processed()
    c.t += 60.0
    assert not m.poll(8.0, active_total=2.0).low  # < MIN_ACTIVE_SECONDS: muestra sin valor


def test_reposo_sin_actividad_no_divide_por_cero_ni_alerta():
    c = Clock()
    m = ThroughputMeter(interval=60.0, clock=c)
    c.t += 60.0
    r = m.poll(8.0, active_total=0.0)
    assert (r.effective_fps, r.low, r.active_seconds) == (0.0, False, 0.0)


def test_reposo_el_tiempo_activo_es_por_ventana_aunque_el_acumulado_crezca():
    c = Clock()
    m = ThroughputMeter(interval=60.0, clock=c)
    c.t += 60.0
    assert m.poll(8.0, active_total=30.0).active_seconds == pytest.approx(30.0)
    for _ in range(40):
        m.processed()
    c.t += 60.0
    r = m.poll(8.0, active_total=40.0)           # acumulado 40, ventana 10
    assert r.active_seconds == pytest.approx(10.0) and r.effective_fps == pytest.approx(4.0) and r.low


def test_sin_active_total_el_comportamiento_es_el_de_siempre():
    c = Clock()
    m = ThroughputMeter(interval=60.0, clock=c)
    for _ in range(300):
        m.processed()
    c.t += 60.0
    r = m.poll(8.0)
    assert r.active_seconds is None and r.effective_fps == pytest.approx(5.0) and r.low
    assert 'activos' not in format_report(r)


def test_worker_reporta_en_reposo_contra_el_sample_fps_real(worker_module, tmp_path, caplog):
    w = make_worker(worker_module, tmp_path)
    c = Clock()
    w._throughput = ThroughputMeter(interval=60.0, clock=c)
    for _ in range(238):
        w._throughput.offered()
    for _ in range(23):
        w._throughput.processed()
    for _ in range(215):
        w._throughput.dropped()
    ctl = SimpleNamespace(active_seconds=lambda: 54.0, poll_window=lambda: None)
    c.t += 60.0
    with caplog.at_level(logging.INFO):
        w._report_rest(SimpleNamespace(controller=ctl))
    warn = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warn) == 1
    msg = warn[0].getMessage()
    assert 'configured=8.00 fps' in msg and 'BAJO el 80%' in msg and 'sobre 54s activos' in msg
    w.executor.shutdown(wait=False)


def test_worker_en_reposo_sin_actividad_no_ensucia_el_log(worker_module, tmp_path, caplog):
    w = make_worker(worker_module, tmp_path)
    c = Clock()
    w._throughput = ThroughputMeter(interval=60.0, clock=c)
    c.t += 60.0
    ctl = SimpleNamespace(active_seconds=lambda: 0.0, poll_window=lambda: None)
    caplog.clear()                                  # el constructor del worker ya logueo
    with caplog.at_level(logging.INFO):
        w._report_rest(SimpleNamespace(controller=ctl))
    assert caplog.records == []
    w.executor.shutdown(wait=False)


# ------------------------------------------- #2 conversion solo si se procesa --
@pytest.mark.usefixtures('sequential_pipeline')
def test_submit_frame_no_convierte_un_cuadro_que_se_descarta_por_ocupado(worker_module, tmp_path):
    w = make_worker(worker_module, tmp_path)
    gate = threading.Event()
    w._process_frame = lambda *a, **k: gate.wait(3)
    conversions = []

    def lazy():
        conversions.append(1)
        return np.zeros((4, 4, 3), np.uint8)

    w.submit_frame(lazy, now_ts=1.0, track_now=1.0)       # libre: se convierte y se procesa
    assert conversions == [1]
    for ts in (2.0, 3.0, 4.0):
        w.submit_frame(lazy, now_ts=ts, track_now=ts)     # ocupado: NO se convierte
    assert conversions == [1]
    assert w._throughput._offered == 4 and w._throughput._dropped == 3
    gate.set()
    w.processing_future.result(3)
    w.executor.shutdown(wait=False)


@pytest.mark.usefixtures('sequential_pipeline')
def test_submit_frame_catchup_convierte_despues_de_esperar_y_no_si_vence_la_espera(worker_module, tmp_path):
    w = make_worker(worker_module, tmp_path)
    gate = threading.Event()
    w._process_frame = lambda *a, **k: gate.wait(3)
    conversions = []

    def lazy():
        conversions.append(1)
        return np.zeros((2, 2, 3), np.uint8)

    w.submit_frame(lazy, now_ts=1.0, track_now=1.0)
    w.submit_frame(lazy, now_ts=2.0, track_now=2.0, block=True, max_wait=0.05)   # vence: ni convierte
    assert conversions == [1] and w._throughput._dropped == 1
    gate.set()
    w.processing_future.result(3)
    w.submit_frame(lazy, now_ts=3.0, track_now=3.0, block=True, max_wait=0.5)    # libre: convierte
    assert conversions == [1, 1]
    w.processing_future.result(3)
    w.executor.shutdown(wait=False)


def test_submit_frame_cancelado_por_la_conversion_no_se_ofrece_ni_se_procesa(worker_module, tmp_path):
    w = make_worker(worker_module, tmp_path)
    seen = []
    w._process_frame = lambda *a, **k: seen.append(1)
    w.submit_frame(lambda: None, now_ts=1.0, track_now=1.0)
    assert seen == [] and w.processing_future is None and w._throughput._offered == 0
    w.executor.shutdown(wait=False)


class HdFake:
    """Lector HD falso con el borde vivo del anillo controlable."""

    def __init__(self, frames, head_ts=None, newest_ts=None, ring_seconds=5.0):
        self._frames = list(frames)
        self.active = True
        self.failed = False
        self.activation_head_ts = head_ts
        self.ring_seconds = ring_seconds
        self._newest = newest_ts

    def newest_ts(self):
        return self._newest

    def next_frames(self, timeout):
        if self._frames:
            out, self._frames = self._frames, []
            return out
        time.sleep(0.01)
        return []


def _frames(start, end, step=0.125, catchup=True, activation=1, counter=None):
    out = []
    t = start
    while t <= end + 1e-9:
        def image(ts=t):
            if counter is not None:
                counter.append(ts)
            return np.zeros((2, 2, 3), np.uint8)
        out.append(Frame(round(t, 6), activation, catchup, image))
        t += step
    return out


def _drive_hd(w, rt, settle=0.4):
    t = threading.Thread(target=w._rest_hd_loop, args=(rt,), daemon=True)
    t.start()
    time.sleep(settle)
    rt.stop.set()
    t.join(3)


def _rt(hd):
    return SimpleNamespace(hd=hd, stop=threading.Event(), controller=SimpleNamespace(hd_decoded=0))


def test_el_hd_no_convierte_los_cuadros_descartados_por_ocupado(worker_module, tmp_path):
    w = make_worker(worker_module, tmp_path)
    gate = threading.Event()
    w._process_frame = lambda *a, **k: gate.wait(3)
    conversions = []
    rt = _rt(HdFake(_frames(10.0, 11.0, catchup=False, counter=conversions)))
    _drive_hd(w, rt)
    gate.set()
    # 9 cuadros muestreados a 8 fps: solo el primero encuentra libre al executor
    assert len(conversions) == 1
    assert w._throughput._dropped == 8
    w.executor.shutdown(wait=False)


# ---------------------------------------------- #3 catch-up acotado por ritmo --
def test_presupuesto_de_espera_y_conteo_de_cuadros():
    # anillo de 5 s: se deja crecer el atraso hasta 4 s (80 %)
    assert catchup_wait_budget(2.0, 5.0, 3.0) == pytest.approx(2.0)
    assert catchup_wait_budget(0.5, 5.0, 3.0) == pytest.approx(3.0)       # tope duro
    assert catchup_wait_budget(4.0, 5.0, 3.0) == 0.0
    assert catchup_wait_budget(6.0, 5.0, 3.0) == 0.0                       # nunca negativo
    assert catchup_frame_count(2.0, 1.0) == 3                              # el 1.o no espera
    assert catchup_frame_count(2.0, 2.5) == 1                              # pipeline lento: el mas reciente
    assert catchup_frame_count(0.0, 0.3) == 1
    assert catchup_frame_count(2.0, None, default_latency=0.5) == 5


def test_catchup_con_pipeline_lento_procesa_solo_los_mas_recientes(worker_module, tmp_path):
    w = make_worker(worker_module, tmp_path)
    w._latency._ema = 2.5                                  # ~2,5 s por cuadro (el log real de prod)
    sent = []
    w.submit_frame = lambda frame, now_ts=None, track_now=None, block=False, max_wait=None, activation=None: sent.append(
        (now_ts, block, max_wait))
    # activacion: keyframe 2 s antes del borde; todo el catch-up son 17 cuadros a 8 fps
    rt = _rt(HdFake(_frames(98.0, 100.0), head_ts=100.0, newest_ts=100.0))
    _drive_hd(w, rt)
    stamps = [s[0] for s in sent]
    # presupuesto 0,8*5-2 = 2 s; latencia 2,5 -> alcanza para 1 cuadro: los ultimos (cut = 100-0.125)
    assert stamps and min(stamps) >= 99.875 - 1e-6 and max(stamps) == pytest.approx(100.0)
    assert len(stamps) <= 2
    w.executor.shutdown(wait=False)


def test_catchup_con_pipeline_rapido_procesa_todo_y_bloquea_acotado(worker_module, tmp_path):
    w = make_worker(worker_module, tmp_path)
    w._latency._ema = 0.05
    sent = []
    w.submit_frame = lambda frame, now_ts=None, track_now=None, block=False, max_wait=None, activation=None: sent.append(
        (now_ts, block, max_wait))
    rt = _rt(HdFake(_frames(98.0, 100.0), head_ts=100.0, newest_ts=100.0))
    _drive_hd(w, rt)
    assert len(sent) == 17 and sent[0][0] == pytest.approx(98.0)       # no se pierde el inicio del paso
    assert all(block for _ts, block, _wait in sent)
    # ninguna espera supera lo que le queda al anillo: 4 s - atraso
    for ts, _block, wait in sent:
        assert wait == pytest.approx(min(3.0, 4.0 - (100.0 - ts)))
    w.executor.shutdown(wait=False)


def test_catchup_sin_margen_en_el_anillo_no_bloquea(worker_module, tmp_path):
    w = make_worker(worker_module, tmp_path)
    sent = []
    w.submit_frame = lambda frame, now_ts=None, track_now=None, block=False, max_wait=None, activation=None: sent.append(
        (block, max_wait))
    # el borde vivo ya esta 5 s adelante del cuadro: cualquier espera lo llevaria al recorte del GOP
    rt = _rt(HdFake(_frames(98.0, 98.25), head_ts=98.25, newest_ts=103.0))
    _drive_hd(w, rt)
    assert sent and all(block is False for block, _w in sent)
    w.executor.shutdown(wait=False)


def test_los_cuadros_en_vivo_nunca_bloquean(worker_module, tmp_path):
    w = make_worker(worker_module, tmp_path)
    sent = []
    w.submit_frame = lambda frame, now_ts=None, track_now=None, block=False, max_wait=None, activation=None: sent.append(
        (block, max_wait))
    rt = _rt(HdFake(_frames(100.0, 101.0, catchup=False), head_ts=99.0, newest_ts=101.0))
    _drive_hd(w, rt)
    assert sent and all(block is False and wait is None for block, wait in sent)
    w.executor.shutdown(wait=False)


class Feed:
    """Demux simulado: 25 paquetes/s con un keyframe cada 2 s (GOP del Hikvision)."""

    FPS, GOP = 25, 50

    def __init__(self, ring):
        self.ring = ring
        self.i = 0

    def advance(self, seconds):
        for _ in range(int(round(seconds * self.FPS))):
            self.ring.append(self.i / self.FPS, self.i % self.GOP == 0, 100, self.i)
            self.i += 1


def _simulate_catchup(ring, feed, latency, wait_fn, step=0.125):
    """Simula el catch-up contra un anillo REAL: cada cuadro que se envia espera (como mucho
    lo que dice `wait_fn`) al pipeline, que tarda `latency` por cuadro; mientras tanto el
    demux sigue llenando el anillo. Devuelve el `RingOverrun` si el cursor lo sufre."""
    key = ring.last_key_seq()
    head_ts = ring.newest_ts()
    seq = key
    ts = ring.get(key).ts
    next_sample = ts
    budget = catchup_wait_budget(head_ts - ts, ring.max_seconds, float('inf'))
    cut = head_ts - catchup_frame_count(budget, latency) * step
    busy = 0.0                                # segundos que le faltan al cuadro en curso (libre al activar)
    try:
        while True:
            item = ring.get(seq)               # el cursor sigue en el anillo? (RingOverrun si no)
            if item is None or item.ts > head_ts:
                return None
            if item.ts >= next_sample - 1e-9:
                next_sample += step
                if item.ts >= cut:
                    stall = min(wait_fn(ring.newest_ts() - item.ts), busy)
                    if stall > 0:
                        feed.advance(stall)    # el demux sigue en vivo mientras se espera
                    busy = latency if busy - stall <= 1e-9 else busy - stall
            seq += 1
    except RingOverrun as exc:
        return exc


def test_catchup_acotado_no_provoca_ringoverrun_con_pipeline_lento():
    """El defecto: con `block=True` y 10 s de espera por cuadro, un pipeline de 2,5 s deja
    al hilo HD tan atras que el anillo recorta el GOP del cursor. Con el presupuesto
    derivado del atraso real, es imposible por construccion."""
    for latency in (0.3, 1.0, 2.5, 6.0):
        for phase in (0.0, 0.7, 1.9):          # el activar cae en distintos puntos del GOP
            ring = PacketRing(5.0)
            feed = Feed(ring)
            feed.advance(30.0 + phase)
            new = _simulate_catchup(ring, feed, latency, lambda lag: catchup_wait_budget(lag, 5.0, 3.0))
            assert new is None, f'RingOverrun con latencia {latency} y fase {phase}'


def test_el_catchup_viejo_si_desbordaba_el_anillo():
    ring = PacketRing(5.0)
    feed = Feed(ring)
    feed.advance(30.0 + 1.9)
    # espera fija de 10 s por cuadro (el diseno anterior) con un pipeline de 2,5 s, sin recorte
    key = ring.last_key_seq()
    head_ts = ring.newest_ts()
    old = _simulate_catchup_sin_plan(ring, feed, 2.5)
    assert isinstance(old, RingOverrun), (key, head_ts)


def _simulate_catchup_sin_plan(ring, feed, latency, step=0.125):
    """El diseno anterior: todos los cuadros del catch-up, cada uno esperando al pipeline
    (hasta 10 s)."""
    seq = ring.last_key_seq()
    head_ts = ring.newest_ts()
    ts = ring.get(seq).ts
    next_sample = ts
    busy = 0.0
    try:
        while True:
            item = ring.get(seq)
            if item is None or item.ts > head_ts:
                return None
            if item.ts >= next_sample - 1e-9:
                next_sample += step
                stall = min(10.0, busy)
                if stall > 0:
                    feed.advance(stall)
                busy = latency if busy - stall <= 1e-9 else busy - stall
            seq += 1
    except RingOverrun as exc:
        return exc


# ------------------------------------ #4 vehiculo detenido y ventana idle --
def test_presencia_mantiene_activo_hasta_el_tope_desde_el_ultimo_movimiento():
    sm = RestStateMachine(4.0, max_hold_seconds=90.0)
    assert sm.observe(0.0, True) == 'activate'
    sm.touch(6.0)                                           # el auto se detiene en t=6
    t = 6.0
    while t + 0.5 < 96.0:                                   # el HD sigue viendolo quieto
        t += 0.5
        sm.hold(t)
        assert sm.tick(t) is None, t
    assert sm.state == ACTIVE
    sm.hold(96.0)
    assert sm.tick(96.0) == 'deactivate'                    # 90 s despues del ultimo movimiento
    assert sm.state == IDLE and sm.last_reason == REASON_MAX_HOLD


def test_sin_presencia_vuelve_a_reposo_por_idle_como_antes():
    sm = RestStateMachine(4.0, max_hold_seconds=90.0)
    sm.observe(0.0, True)
    sm.hold(1.0)
    assert sm.tick(4.9) is None                         # la presencia (de hace < idle) aun cuenta
    assert sm.tick(5.0) == 'deactivate' and sm.last_reason == REASON_IDLE   # ya vencio: no hay tope que cuidar


def test_presencia_ignorada_si_no_hay_tope_configurado():
    sm = RestStateMachine(4.0)
    sm.observe(0.0, True)
    sm.hold(3.9)
    assert sm.tick(4.0) == 'deactivate'


def test_el_tope_no_es_menor_que_la_ventana_idle():
    sm = RestStateMachine(10.0, max_hold_seconds=3.0)
    sm.observe(0.0, True)
    sm.hold(5.0)
    assert sm.tick(9.9) is None                        # la presencia no acorta la ventana idle
    sm.hold(9.9)
    assert sm.tick(10.0) == 'deactivate'               # a partir de ahi rige max(tope, idle)


def test_movimiento_nuevo_reinicia_el_tope():
    sm = RestStateMachine(4.0, max_hold_seconds=90.0)
    sm.observe(0.0, True)
    for t in range(1, 80):
        sm.hold(float(t))
    sm.touch(80.0)                                          # el auto avanza un poco
    for t in range(81, 160):
        sm.hold(float(t))
        assert sm.tick(float(t)) is None
    sm.hold(170.0)
    assert sm.tick(170.0) == 'deactivate'


def test_la_ventana_idle_sube_con_la_latencia_medida():
    clock = [0.0]
    calls = []
    ctl = RestController(4.0, lambda: calls.append('on'), lambda: calls.append('off'),
                         clock=lambda: clock[0], max_hold_seconds=90.0)
    ctl.observe(True)
    ctl.set_idle_floor(2.0 * (2.5 + 0.125))                 # 2 x (latencia + intervalo) = 5,25 s
    clock[0] = 4.5
    assert ctl.tick() is False and ctl.state == ACTIVE      # con 4 s fijos ya se habria dormido
    clock[0] = 5.2
    assert ctl.tick() is False
    clock[0] = 5.3
    assert ctl.tick() is True and calls == ['on', 'off']
    assert ctl.effective_idle == pytest.approx(5.25) and ctl.last_reason == REASON_IDLE


def test_el_piso_idle_del_worker_sigue_a_la_latencia_y_tiene_tope(worker_module, tmp_path):
    w = make_worker(worker_module, tmp_path)
    assert w._rest_idle_floor() == 0.0                      # sin medida: rige LPR_REST_IDLE_SECONDS
    w._latency._ema = 2.5
    assert w._rest_idle_floor() == pytest.approx(2.0 * (2.5 + 0.125))
    w._latency._ema = 500.0
    assert w._rest_idle_floor() == worker_module.REST_IDLE_FLOOR_MAX_SECONDS
    w.executor.shutdown(wait=False)


def test_un_cuadro_atascado_sube_el_piso_antes_de_terminar():
    t = [0.0]
    est = LatencyEstimator(clock=lambda: t[0])
    est.start()
    t[0] = 0.4
    est.finish()
    est.start()
    t[0] = 10.4                                             # el segundo cuadro lleva 10 s corriendo
    assert est.ema == pytest.approx(0.4) and est.effective() == pytest.approx(10.0)
    est.finish()
    assert est.ema == pytest.approx(0.3 * 10.0 + 0.7 * 0.4)


def test_motion_gate_present_ve_al_auto_quieto_dentro_de_la_zona():
    gate = MotionGate(ZONE)
    assert gate.present([car(320)], W, H)
    assert not gate.present([car(30)], W, H)                # fuera de la zona
    assert not gate.present([car(320, h=20)], W, H)         # caja chica
    assert not gate.present([], W, H)
    # no toca el historial ni el movimiento
    assert gate.update([car(320)], W, H, 0.0) is False      # calentamiento


def test_hd_motion_un_auto_quieto_sostiene_la_presencia_sin_tocar_el_movimiento(worker_module, tmp_path):
    w = make_worker(worker_module, tmp_path)
    w.cfg = w.cfg.model_copy(update={'zone': ZONE})
    events = []
    ctl = SimpleNamespace(touch=lambda: events.append('touch'), hold=lambda: events.append('hold'))
    w._rest = SimpleNamespace(hd_gate=MotionGate(ZONE), controller=ctl)
    vt = SimpleNamespace(available=True, current=lambda now: [(1, car(320))])
    frame = np.zeros((360, 640, 3), np.uint8)
    w._rest_hd_motion(vt, frame, 0.0)                       # calentamiento: ni movimiento
    for i in range(1, 6):                                   # ...ni siquiera con el auto quieto
        events.clear()
        w._rest_hd_motion(vt, frame, i * 0.5)
        assert events == ['hold']
    w.executor.shutdown(wait=False)


def test_hd_motion_pistas_de_patente_abiertas_sostienen_la_presencia(worker_module, tmp_path):
    w = make_worker(worker_module, tmp_path)
    events = []
    ctl = SimpleNamespace(touch=lambda: events.append('touch'), hold=lambda: events.append('hold'))
    w._rest = SimpleNamespace(hd_gate=MotionGate(None), controller=ctl)
    frame = np.zeros((360, 640, 3), np.uint8)
    no_vehicles = SimpleNamespace(available=True, current=lambda now: [])
    w._rest_hd_motion(no_vehicles, frame, 1.0, SimpleNamespace(unresolved_tracks=0))
    assert events == []
    w._rest_hd_motion(no_vehicles, frame, 2.0, SimpleNamespace(unresolved_tracks=1))
    assert events == ['hold']
    events.clear()
    w._rest_hd_motion(None, frame, 3.0, SimpleNamespace(unresolved_tracks=2))   # sin VehicleTracker
    assert events == ['hold']
    w.executor.shutdown(wait=False)


def test_auto_detenido_no_reactiva_en_bucle_tras_el_tope():
    """Emulacion completa con las piezas reales del sub-stream (`ChangeDetector` +
    `MotionGate` + red de seguridad) y la maquina de estados: un auto llega, se detiene
    dentro de la zona y se queda. Activo hasta el tope (90 s tras el ultimo movimiento);
    despues vuelve a reposo y NO se reactiva por ese mismo auto quieto."""
    rng = np.random.default_rng(7)
    clock = [0.0]
    ctl = RestController(4.0, lambda: None, lambda: None, clock=lambda: clock[0], max_hold_seconds=90.0)
    gate, change = MotionGate(ZONE), ChangeDetector(ZONE)

    def image_at(t):
        img = np.full((360, 640, 3), 70, np.uint8)
        if 20.0 <= t <= 24.0:                               # el auto entra
            x = int(150 + (t - 20.0) / 4.0 * 170)
        elif t > 24.0:
            x = 320                                         # se detiene dentro de la zona
        else:
            return img + rng.integers(0, 4, img.shape, dtype=np.uint8)
        img[200:300, x - 60:x + 60] = 230
        return img + rng.integers(0, 4, img.shape, dtype=np.uint8)

    def detect(img):
        ys, xs = np.where(img[:, :, 0] > 150)
        return [(float(xs.min()), float(ys.min()), float(xs.max()), float(ys.max()))] if len(xs) > 50 else []

    off_at = None
    t = 0.0
    while t < 600.0:
        clock[0] = t
        img = image_at(t)
        if ctl.tick(t) and off_at is None:
            off_at = t
        moving = gate.update(detect(img), W, H, t) if change.should_detect(img, t) else False
        moving = moving or change.sustained_change
        ctl.observe(moving, t)
        if ctl.state == ACTIVE and t > 24.0:
            ctl.hold(t)                                     # el HD ve al auto quieto en la zona
        t += 0.5
    assert ctl.activations == 1, 'el auto detenido reactivo la camara'
    assert off_at is not None and 90.0 <= off_at - 24.0 <= 100.0
    assert ctl.last_reason == REASON_MAX_HOLD
    assert ctl.state == IDLE


# ------------------------------- #5 desactivacion sin bloquear el bucle del sub --
class FakeTracker:
    def __init__(self, emissions):
        self.emissions = emissions
        self.flushed = []

    def flush(self):
        out, self.emissions = self.emissions, []
        self.flushed.append(len(out))
        return out


@pytest.mark.usefixtures('sequential_pipeline')
def test_desactivar_no_bloquea_aunque_haya_un_cuadro_en_curso_y_libera_los_pendientes(worker_module, tmp_path):
    w = make_worker(worker_module, tmp_path)
    release = threading.Event()
    in_frame = threading.Event()

    def slow_process(*a, **k):
        in_frame.set()
        release.wait(5)

    w._process_frame = slow_process
    w.tracker = FakeTracker(['AB1234', 'CD5678'])
    w._last_frame = np.zeros((2, 2, 3), np.uint8)
    emitted = []
    w._handle_emission = lambda frame, em, ts: emitted.append(em)
    hd_calls = []
    w._rest = SimpleNamespace(hd=SimpleNamespace(deactivate=lambda: hd_calls.append('off')),
                              controller=SimpleNamespace(last_reason=REASON_IDLE))
    w.submit_frame(np.zeros((2, 2, 3), np.uint8), now_ts=1.0, track_now=1.0)   # cuadro en curso
    assert in_frame.wait(2)

    started = time.monotonic()
    w._rest_deactivate()                                    # antes: esperaba hasta 10 s aqui
    assert time.monotonic() - started < 0.5
    assert hd_calls == ['off']
    assert w._rest_lock.acquire(timeout=0.2)                # y no retiene el lock de reposo
    w._rest_lock.release()
    assert emitted == []                                    # todavia espera al cuadro en curso
    release.set()
    w._flush_future.result(5)
    assert emitted == ['AB1234', 'CD5678']                  # la garantia se mantiene
    w.executor.shutdown(wait=False)


def test_el_vaciado_en_segundo_plano_excluye_al_cuadro_que_muta_el_tracker(worker_module, tmp_path, monkeypatch):
    w = make_worker(worker_module, tmp_path)
    order = []
    inside = threading.Event()
    release = threading.Event()

    def slow_pipeline(frame, detector, ocr, cfg, tracker, now, **kw):
        order.append('frame-start')
        inside.set()
        release.wait(3)
        order.append('frame-end')
        return [], []

    monkeypatch.setattr(worker_module, 'process_frame', slow_pipeline)
    monkeypatch.setattr(w, '_ensure_vehicle_tracker', lambda cfg: None)

    class Tracker(FakeTracker):
        def flush(self):
            order.append('flush')
            return super().flush()

    w.tracker = Tracker([])
    frame = np.zeros((2, 2, 3), np.uint8)
    t = threading.Thread(target=w._process_frame, args=(frame, 1.0, 1.0), daemon=True)
    t.start()
    assert inside.wait(2)
    f = threading.Thread(target=w.flush_pending, daemon=True)  # sin processing_future: solo el lock lo frena
    f.start()
    time.sleep(0.2)
    assert order == ['frame-start']                         # el vaciado espera al cuadro
    release.set()
    t.join(3)
    f.join(3)
    assert order == ['frame-start', 'frame-end', 'flush']
    w.executor.shutdown(wait=False)


LINE = DirectionLine(0.2, 0.5, 0.8, 0.5, 'right')
FRAME = (1000, 1000)
BEFORE = [(0.0, 500.0, 300.0), (0.1, 500.0, 350.0), (0.2, 500.0, 400.0)]                 # aun no cruza
CROSSED = BEFORE + [(0.3, 500.0, 550.0), (0.4, 500.0, 600.0)]                            # cruzo hacia abajo


def real_tracker():
    # espera de direccion de 4 s con linea: una placa confirmada queda PENDIENTE hasta cruzar
    return PlateTracker(confirm_reads=3, direction='both', direction_wait_seconds=4.0, direction_line=LINE)


def plate_obs(cx, vehicle_id, text):
    return TrackObservation(box=(cx - 30, 385, cx + 30, 415), text=text, ocr_conf=0.9, det_conf=0.8,
                            vehicle_id=vehicle_id)


def scripted_worker(worker_module, tmp_path, monkeypatch):
    """Worker cuyo pipeline es `PlateTracker.update` REAL alimentado por un guion {hora: (obs, paths)}."""
    w = make_worker(worker_module, tmp_path)
    script = {}
    emitted = []

    def fake_process(frame, detector, ocr, cfg, tracker, now, **kw):
        observations, paths = script[now]
        return [], tracker.update(observations, now=now, paths=paths, frame_size=FRAME)

    monkeypatch.setattr(worker_module, 'process_frame', fake_process)
    monkeypatch.setattr(w, '_ensure_vehicle_tracker', lambda cfg: None)
    monkeypatch.setattr(w, '_handle_emission', lambda frame, em, ts: emitted.append(em))
    w.tracker = real_tracker()
    return w, script, emitted


def feed(w, script, now, observations, paths, activation):
    script[now] = (observations, paths)
    w._process_frame(np.zeros((2, 2, 3), np.uint8), now, now, activation=activation)


@pytest.mark.usefixtures('sequential_pipeline')
def test_el_vaciado_de_una_desactivacion_no_cierra_las_pistas_de_la_activacion_siguiente(
        worker_module, tmp_path, monkeypatch):
    """Auto A sale (activacion 1) y el vaciado queda esperando al cuadro en curso; mientras
    tanto entra B (activacion 2) y llega a `confirm_reads`. El vaciado de A NO debe emitir
    la pista de B: saldria con direccion de respaldo, sin esperar el cruce de la linea."""
    import concurrent.futures

    w, script, emitted = scripted_worker(worker_module, tmp_path, monkeypatch)
    alive = {5: BEFORE}
    for i in range(3):                                           # A confirmada y a la espera de direccion
        feed(w, script, i * 0.1, [plate_obs(500 + i, 5, 'AAAA11')], alive, activation=1)
    assert emitted == [] and w.tracker.unresolved_tracks == 1

    in_flight = concurrent.futures.Future()                      # el cuadro en curso: el vaciado lo espera
    w.processing_future = in_flight
    w._rest = SimpleNamespace(hd=SimpleNamespace(activation=1, deactivate=lambda: None),
                          controller=SimpleNamespace(hold=lambda: None, touch=lambda: None))
    w._rest_deactivate()                                         # t=0: vuelve a reposo

    both = {5: BEFORE, 6: BEFORE}                                # t=2 s: se reactiva y B se confirma
    for i in range(3):
        feed(w, script, 2.0 + i * 0.1, [plate_obs(500, 5, 'AAAA11'), plate_obs(800 + i, 6, 'BBBB22')], both,
             activation=2)
    assert w.tracker.unresolved_tracks == 2

    in_flight.set_result(None)                                   # ahora si corre el vaciado
    w._flush_future.result(3)
    assert [e.text for e in emitted] == ['AAAA11']               # solo la pista que existia al desactivar
    assert w.tracker.unresolved_tracks == 1                      # B sigue esperando su direccion

    feed(w, script, 2.5, [plate_obs(500, 6, 'BBBB22')], {5: BEFORE, 6: CROSSED}, activation=2)
    assert [(e.text, e.direction_source) for e in emitted][1][0] == 'BBBB22'
    assert emitted[1].direction_source != 'fallback'             # salio con la direccion REAL del cruce
    w.executor.shutdown(wait=False)


def test_el_vaciado_antes_de_la_reactivacion_cierra_todo_lo_pendiente(worker_module, tmp_path, monkeypatch):
    w, script, emitted = scripted_worker(worker_module, tmp_path, monkeypatch)
    for i in range(3):
        feed(w, script, i * 0.1, [plate_obs(500 + i, 5, 'AAAA11')], {5: BEFORE}, activation=1)
    w._rest = SimpleNamespace(hd=SimpleNamespace(activation=1, deactivate=lambda: None),
                          controller=SimpleNamespace(hold=lambda: None, touch=lambda: None))
    w._rest_deactivate()
    w._flush_future.result(3)                                    # ningun cuadro de la activacion 2 aun
    assert [e.text for e in emitted] == ['AAAA11']               # no se pierde la placa de A
    w.executor.shutdown(wait=False)


def test_si_el_tracker_se_rehizo_el_vaciado_acotado_no_toca_el_nuevo(worker_module, tmp_path, monkeypatch):
    w, script, emitted = scripted_worker(worker_module, tmp_path, monkeypatch)
    feed(w, script, 0.0, [plate_obs(500, 5, 'AAAA11')], {5: BEFORE}, activation=2)   # registra la frontera
    w.tracker = real_tracker()                                   # cambio de config: tracker nuevo
    for i in range(3):
        script[1.0 + i] = ([plate_obs(500, 7, 'CCCC33')], {7: BEFORE})
        w._process_frame(np.zeros((2, 2, 3), np.uint8), 1.0 + i, 1.0 + i)
    assert w.flush_pending(ended_activation=1) == 0              # pistas de la activacion 2: no se tocan
    assert emitted == [] and w.tracker.unresolved_tracks == 1
    w.executor.shutdown(wait=False)


def test_vaciados_repetidos_son_idempotentes_con_el_tracker_real(worker_module, tmp_path, monkeypatch):
    w, script, emitted = scripted_worker(worker_module, tmp_path, monkeypatch)
    for i in range(3):
        feed(w, script, i * 0.1, [plate_obs(500 + i, 5, 'AAAA11')], {5: BEFORE}, activation=1)
    assert w.tracker.unresolved_tracks == 1
    w._rest = SimpleNamespace(hd=SimpleNamespace(activation=1, deactivate=lambda: None),
                          controller=SimpleNamespace(hold=lambda: None, touch=lambda: None))
    w._rest_deactivate()
    w._rest_deactivate()
    w._flush_future.result(3)
    w._flush_executor.shutdown(wait=True)
    assert [e.text for e in emitted] == ['AAAA11']               # `_finalize` marco la pista: una sola emision
    assert w.tracker.unresolved_tracks == 0
    assert w.flush_pending() == 0 and len(emitted) == 1
    w.executor.shutdown(wait=False)


def test_la_latencia_no_incluye_la_espera_por_el_lock_ni_el_primer_cuadro(worker_module, tmp_path, monkeypatch):
    w, script, _emitted = scripted_worker(worker_module, tmp_path, monkeypatch)
    feed(w, script, 0.0, [], {}, activation=1)                   # 1.o: calentamiento (carga de modelos)
    assert w._latency.ema is None
    held = threading.Event()

    def vaciado_largo():
        with w._pipeline_lock:                                   # p. ej. un POST lento en el vaciado
            held.set()
            time.sleep(0.4)

    threading.Thread(target=vaciado_largo, daemon=True).start()
    assert held.wait(2)
    feed(w, script, 1.0, [], {}, activation=1)                   # espera ~0,4 s por el lock
    assert w._latency.ema is not None and w._latency.ema < 0.1
    w.executor.shutdown(wait=False)


def test_el_primer_cuadro_no_entra_a_la_media_pero_el_en_curso_si_cuenta():
    t = [0.0]
    est = LatencyEstimator(clock=lambda: t[0], warmup_samples=1)
    est.start()
    t[0] = 6.0                                                   # carga de la red: el cuadro en curso sube el piso
    assert est.effective() == pytest.approx(6.0)
    est.finish()
    assert est.ema is None
    est.start()
    t[0] = 6.3
    est.finish()
    assert est.ema == pytest.approx(0.3)


# --------------------------------------------------- #6 hilos de decode del HD --
def _fake_av(monkeypatch):
    ctx = SimpleNamespace(thread_count=0, thread_type=None)
    stream = SimpleNamespace(codec_context=ctx, time_base=None)
    container = SimpleNamespace(streams=SimpleNamespace(video=[stream]), close=lambda: None)
    av = types.ModuleType('av')
    av.open = lambda *a, **k: container
    monkeypatch.setitem(sys.modules, 'av', av)
    return ctx


@pytest.mark.parametrize('threads,count,kind', [(2, 2, 'AUTO'), (3, 3, 'AUTO'), (1, 1, None), (0, 0, 'AUTO')])
def test_avsession_acota_los_hilos_del_decoder(monkeypatch, threads, count, kind):
    from lpr.utils.stream_reader import AvSession

    ctx = _fake_av(monkeypatch)
    AvSession('rtsp://x/y', 1.0, 1.0, decode_threads=threads)
    assert ctx.thread_count == count and ctx.thread_type == kind


def test_el_worker_abre_el_hd_con_el_tope_de_hilos_configurado(worker_module, tmp_path, monkeypatch):
    import lpr.processor.vehicle_presence as vp

    monkeypatch.setattr(vp.VehicleBoxDetector, '__init__', lambda self, **kw: setattr(self, 'available', True))
    made = {}

    class Reader:
        def __init__(self, name, url, **kw):
            made[name] = kw

        def start(self):
            pass

        def stop(self):
            pass

        def wait_first_packet(self, timeout):
            return made.get('hd') is None or False   # el sub abre; el HD no: corta el arranque

    monkeypatch.setattr('lpr.utils.stream_reader.StreamReader', Reader)
    monkeypatch.setattr('lpr.utils.capture.reconnect_capture', lambda url, old=None: object())
    monkeypatch.setattr(settings, 'LPR_REST_HD_DECODE_THREADS', 3)
    w = make_worker(worker_module, tmp_path)
    w._start_rest_loop(SimpleNamespace(release=lambda: None), 'rtsp://relay:8554/porton')
    assert made['hd']['decode_threads'] == 3 and made['sub']['decode_threads'] == 1
    w.executor.shutdown(wait=False)


def test_el_default_de_hilos_del_hd_es_2():
    assert settings.LPR_REST_HD_DECODE_THREADS == 2
    assert settings.LPR_REST_MAX_ACTIVE_SECONDS == 90.0
