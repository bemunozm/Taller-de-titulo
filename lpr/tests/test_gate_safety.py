"""Interlock del portón: presencia en la puerta peatonal (zona `gate-safety`).

Sin GPU ni ultralytics ni red: el modelo es un doble que devuelve cajas con la forma de
`model.track`, MOG2 se reemplaza por un sustractor falso donde hay que controlar el movimiento
y el HTTP por dobles. Cubre: parseo de la zona, geometría de ocupación, máquina de estados
(ocupada al instante / libre tras un intervalo sostenido), inferencia que no se apaga con una
persona quieta, la zona que nunca emite anomalías, el reportero (sin cuadros no hay latido) y el
contrato del POST.
"""
import importlib
import sys
import threading
import time
import types
from types import SimpleNamespace

import numpy as np
import pytest

from lpr.api import client
from lpr.processor import gate_safety as gs
from lpr.processor import guardian_pipeline as gp
from lpr.processor.guardian_rules import (
    GuardianConfig,
    GuardianRules,
    LegacyRules,
    ZONE_GATE_SAFETY,
    parse_guardian_zones,
)

FRAME = np.zeros((1000, 1000, 3), dtype=np.uint8)
# Puerta peatonal: cuadrado 400..600 px en un cuadro de 1000x1000.
GATE = [{'x': 0.4, 'y': 0.4}, {'x': 0.6, 'y': 0.4}, {'x': 0.6, 'y': 0.6}, {'x': 0.4, 'y': 0.6}]
GATE_ZONE = {'points': GATE, 'type': 'gate-safety'}
# Otra zona, lejos de la puerta.
FAR = [{'x': 0.7, 'y': 0.7}, {'x': 0.9, 'y': 0.7}, {'x': 0.9, 'y': 0.9}, {'x': 0.7, 'y': 0.9}]
INSIDE = (480.0, 420.0, 520.0, 580.0)
OUTSIDE = (50.0, 50.0, 90.0, 200.0)
GATE_PX = np.array([[400, 400], [600, 400], [600, 600], [400, 600]], dtype=np.int32)


# ----------------------------------------------------------------------------
# Dobles (mismo estilo que test_guardian_pipeline.py)
# ----------------------------------------------------------------------------
class FakeSubtractor:
    """Máscara con `motion_pixels` píxeles blancos en 450..: dentro de la puerta (400..600)."""

    def __init__(self):
        self.motion_pixels = 0

    def apply(self, frame):
        mask = np.zeros(frame.shape[:2], dtype=np.uint8)
        if self.motion_pixels:
            scale = frame.shape[1] / 1000.0
            side = max(1, int(round((int(self.motion_pixels ** 0.5) + 1) * scale)))
            start = int(round(450 * scale))
            mask[start:start + side, start:start + side] = 255
        return mask


class FakeBoxes:
    def __init__(self, items):
        self.items = items

    def __len__(self):
        return len(self.items)

    def __iter__(self):
        return iter(self.items)


def fake_box(tid, bbox, conf=0.9):
    return SimpleNamespace(
        id=None if tid is None else SimpleNamespace(item=lambda: tid),
        xyxy=np.array([list(bbox)]),
        conf=SimpleNamespace(item=lambda: conf),
    )


class FakeModel:
    def __init__(self):
        self.people = []   # [(tid | None, bbox)]
        self.calls = 0

    def track(self, frame, **kwargs):
        self.calls += 1
        return [SimpleNamespace(boxes=FakeBoxes([fake_box(t, b) for t, b in self.people]))]


def make_pipeline(zones, retention=0.0, clear_seconds=2.0):
    """Pipeline con interlock. `retention=0` aísla la regla nueva de la retención histórica."""
    sub = FakeSubtractor()
    model = FakeModel()
    rules = GuardianRules(GuardianConfig())
    rules.set_zones(parse_guardian_zones(zones))
    monitor = gs.GateSafetyMonitor(clear_seconds=clear_seconds)
    pipe = gp.GuardianPipeline(model, rules, gp.MotionGate(retention_seconds=retention, subtractor=sub),
                               imgsz=960, safety=monitor)
    return pipe, model, sub, rules


# ----------------------------------------------------------------------------
# Parseo de la zona
# ----------------------------------------------------------------------------
def test_parse_keeps_the_gate_safety_type_and_unknown_types_still_fall_back_to_intrusion():
    zones = parse_guardian_zones([GATE_ZONE,
                                  {'points': FAR, 'type': 'loitering', 'loiterSeconds': 30},
                                  {'points': FAR, 'type': 'intrusion'},
                                  FAR,
                                  {'points': FAR, 'type': 'inventado'}])
    assert [z.type for z in zones] == [ZONE_GATE_SAFETY, 'loitering', 'intrusion', 'intrusion', 'intrusion']
    assert ZONE_GATE_SAFETY == 'gate-safety'
    assert zones[0].points == tuple((p['x'], p['y']) for p in GATE)


def test_a_malformed_gate_safety_zone_is_dropped_not_fatal():
    assert parse_guardian_zones([{'points': GATE[:2], 'type': 'gate-safety'},
                                 {'points': [{'x': 'a', 'y': 1}] * 3, 'type': 'gate-safety'}]) == []


def test_rules_expose_the_gate_polygons_only_for_gate_safety_zones():
    rules = GuardianRules()
    rules.set_zones(parse_guardian_zones([GATE_ZONE, {'points': FAR, 'type': 'intrusion'}]))
    assert rules.has_gate_safety is True
    polys = rules.gate_safety_pixel_polygons((1000, 1000))
    assert len(polys) == 1 and polys[0].tolist() == GATE_PX.tolist()
    rules.set_zones(parse_guardian_zones([{'points': FAR, 'type': 'intrusion'}]))
    assert rules.has_gate_safety is False and rules.gate_safety_pixel_polygons((1000, 1000)) == []


def test_legacy_rules_ignore_gate_safety_zones():
    legacy = LegacyRules()
    legacy.set_zones(parse_guardian_zones([GATE_ZONE]))
    assert legacy.zones == () and legacy.has_gate_safety is False


# ----------------------------------------------------------------------------
# Geometría de ocupación (generosa a propósito)
# ----------------------------------------------------------------------------
def test_feet_inside_counts_even_if_the_rest_of_the_body_is_outside():
    assert gs.box_touches_zone((480, 300, 520, 450), GATE_PX)   # pies (500,450) dentro, centro (500,375) fuera


def test_center_inside_counts_even_if_the_feet_are_outside():
    assert gs.box_touches_zone((480, 450, 520, 650), GATE_PX)   # centro (500,550) dentro, pies (500,650) fuera


def test_a_meaningful_overlap_counts_when_neither_feet_nor_center_are_inside():
    box = (350, 350, 448, 500)   # pies (399,500) y centro (399,425) fuera, 33 % de la caja dentro
    assert not gs.point_in_polygon((399, 500), GATE_PX) and not gs.point_in_polygon((399, 425), GATE_PX)
    assert gs.overlap_fraction(box, GATE_PX) == pytest.approx(48 * 100 / (98 * 150), rel=0.05)
    assert gs.box_touches_zone(box, GATE_PX)


def test_a_sliver_of_overlap_or_a_far_person_does_not_count():
    assert not gs.box_touches_zone((590, 300, 790, 420), GATE_PX)   # <1 % de la caja
    assert not gs.box_touches_zone(OUTSIDE, GATE_PX)
    assert gs.overlap_fraction((0, 0, 10, 10), GATE_PX) == 0.0
    assert gs.overlap_fraction((5, 5, 5, 5), GATE_PX) == 0.0   # caja degenerada


def test_min_overlap_is_configurable():
    box = (590, 300, 790, 420)
    assert gs.box_touches_zone(box, GATE_PX, min_overlap=0.005)
    assert not gs.box_touches_zone(box, GATE_PX, min_overlap=0.5)


def test_zone_occupied_checks_every_box_against_every_polygon():
    other = np.array([[0, 0], [100, 0], [100, 100], [0, 100]], dtype=np.int32)
    assert gs.zone_occupied([OUTSIDE, INSIDE], [GATE_PX])
    assert gs.zone_occupied([(10, 10, 40, 90)], [GATE_PX, other])
    assert not gs.zone_occupied([(800, 800, 900, 990)], [GATE_PX, other])
    assert not gs.zone_occupied([], [GATE_PX])


# ----------------------------------------------------------------------------
# Máquina de estados
# ----------------------------------------------------------------------------
def test_monitor_starts_unconfirmed_and_wants_inference():
    monitor = gs.GateSafetyMonitor()
    assert monitor.state is None and monitor.must_infer() is True


def test_becoming_occupied_is_immediate_from_the_first_detection():
    monitor = gs.GateSafetyMonitor(clear_seconds=2.0)
    assert monitor.observe(0.0, True) is True
    assert monitor.state is True
    assert monitor.observe(0.5, True) is False   # sin cambio


def test_becoming_clear_needs_a_sustained_interval_without_people():
    monitor = gs.GateSafetyMonitor(clear_seconds=2.0)
    monitor.observe(0.0, True)
    assert monitor.observe(1.0, False) is False and monitor.state is True
    assert monitor.observe(1.9, False) is False and monitor.state is True
    assert monitor.must_infer() is True              # mientras tanto sigue infiriendo
    assert monitor.observe(3.0, False) is True and monitor.state is False
    assert monitor.must_infer() is False
    assert monitor.observe(3.5, False) is False


def test_a_person_reappearing_resets_the_clear_interval():
    monitor = gs.GateSafetyMonitor(clear_seconds=2.0)
    monitor.observe(0.0, True)
    monitor.observe(1.0, False)
    monitor.observe(2.0, True)      # volvió
    assert monitor.observe(3.0, False) is False
    assert monitor.observe(4.9, False) is False and monitor.state is True
    assert monitor.observe(5.0, False) is True and monitor.state is False


def test_a_gap_between_inferences_does_not_count_as_a_sustained_interval():
    monitor = gs.GateSafetyMonitor(clear_seconds=2.0, max_gap_seconds=3.0)
    monitor.observe(0.0, True)
    monitor.observe(1.0, False)
    # 9 s sin inferir (cámara trabada): esa ventana no se puede dar por "libre".
    assert monitor.observe(10.0, False) is False and monitor.state is True
    assert monitor.observe(12.0, False) is True and monitor.state is False


def test_the_first_confirmation_after_start_also_needs_the_interval():
    monitor = gs.GateSafetyMonitor(clear_seconds=2.0)
    assert monitor.observe(0.0, False) is False and monitor.state is None
    assert monitor.observe(1.0, False) is False and monitor.state is None
    assert monitor.observe(2.0, False) is True and monitor.state is False


def test_losing_the_model_unconfirms_the_state_and_reset_forgets_it():
    monitor = gs.GateSafetyMonitor(clear_seconds=0.5)
    monitor.observe(0.0, False)
    monitor.observe(1.0, False)
    assert monitor.state is False
    assert monitor.mark_blind() is True and monitor.state is None and monitor.must_infer() is True
    assert monitor.mark_blind() is False
    monitor.observe(2.0, True)
    monitor.reset()
    assert monitor.state is None


# ----------------------------------------------------------------------------
# Pipeline: la inferencia no se apaga con una persona quieta
# ----------------------------------------------------------------------------
def test_a_still_person_in_the_door_keeps_inference_running_without_any_motion():
    pipe, model, sub, _rules = make_pipeline([GATE_ZONE], retention=0.0)
    sub.motion_pixels = 400
    model.people = [(1, INSIDE)]
    assert pipe.process(FRAME, 0.0).gate_state is True
    sub.motion_pixels = 0   # se queda quieta: MOG2 la absorbe y la retención histórica está en 0
    for t in range(1, 60):
        res = pipe.process(FRAME, float(t))
        assert res.ran_inference is True and res.motion is False
        assert res.gate_active is True and res.gate_state is True
    assert model.calls == 60


def test_the_person_without_a_stable_track_id_counts_from_the_first_detection():
    pipe, model, sub, _rules = make_pipeline([GATE_ZONE])
    sub.motion_pixels = 400
    model.people = [(None, INSIDE)]   # caja aún sin id de track
    res = pipe.process(FRAME, 0.0)
    assert res.gate_state is True and res.gate_changed is True


def test_it_keeps_inferring_through_the_clear_confirmation_then_goes_back_to_idle():
    pipe, model, sub, _rules = make_pipeline([GATE_ZONE], clear_seconds=2.0)
    sub.motion_pixels = 400
    model.people = [(1, INSIDE)]
    pipe.process(FRAME, 0.0)
    sub.motion_pixels = 0
    model.people = []
    results = [pipe.process(FRAME, float(t)) for t in (1, 2, 3)]
    assert all(r.ran_inference for r in results)
    assert [r.gate_state for r in results] == [True, True, False]
    assert results[-1].gate_changed is True
    idle = pipe.process(FRAME, 4.0)   # confirmada libre y sin movimiento: no gasta YOLO
    assert idle.ran_inference is False and idle.gate_active is True and idle.gate_state is False


def test_motion_inside_the_gate_zone_wakes_the_detector_when_other_zones_restrict_the_mask():
    pipe, model, sub, _rules = make_pipeline([{'points': FAR, 'type': 'intrusion'}, GATE_ZONE])
    for t in (0.0, 1.0, 2.0):
        pipe.process(FRAME, t)          # confirma "libre"
    assert pipe.process(FRAME, 3.0).ran_inference is False
    sub.motion_pixels = 400             # movimiento SOLO en la puerta (450..), lejos de la otra zona
    assert pipe.process(FRAME, 4.0).ran_inference is True


def test_without_the_gate_zone_that_same_motion_is_ignored_as_before():
    pipe, model, sub, _rules = make_pipeline([{'points': FAR, 'type': 'intrusion'}])
    sub.motion_pixels = 400
    res = pipe.process(FRAME, 0.0)
    assert res.ran_inference is False and res.motion is False and res.gate_active is False


def test_a_gate_only_camera_keeps_looking_at_the_whole_frame_like_a_camera_without_zones():
    rules = GuardianRules()
    rules.set_zones(parse_guardian_zones([GATE_ZONE]))
    assert rules.zone_pixel_polygons((1000, 1000)) == []
    rules.set_zones(parse_guardian_zones([GATE_ZONE, {'points': FAR, 'type': 'intrusion'}]))
    assert len(rules.zone_pixel_polygons((1000, 1000))) == 2   # la puerta suma a la máscara


def test_no_gate_zone_or_no_monitor_means_the_pipeline_is_exactly_what_it_was():
    for zones, monitor in (([{'points': FAR, 'type': 'intrusion'}], gs.GateSafetyMonitor()), ([GATE_ZONE], None)):
        sub, model = FakeSubtractor(), FakeModel()
        rules = GuardianRules()
        rules.set_zones(parse_guardian_zones(zones))
        pipe = gp.GuardianPipeline(model, rules, gp.MotionGate(retention_seconds=0.0, subtractor=sub), safety=monitor)
        res = pipe.process(FRAME, 0.0)
        assert res.ran_inference is False and res.gate_active is False and res.gate_state is None
        assert model.calls == 0


def test_losing_the_model_reports_an_unconfirmed_state():
    pipe, model, sub, _rules = make_pipeline([GATE_ZONE])
    sub.motion_pixels = 400
    model.people = [(1, INSIDE)]
    assert pipe.process(FRAME, 0.0).gate_state is True

    def broken(frame, **kwargs):
        raise gp.ModelUnavailable('sin modelo')

    model.track = broken
    res = pipe.process(FRAME, 1.0)
    assert res.ran_inference is False and res.gate_active is True and res.gate_state is None
    assert res.gate_changed is True


def test_removing_the_zone_resets_the_monitor():
    pipe, model, sub, rules = make_pipeline([GATE_ZONE])
    sub.motion_pixels = 400
    model.people = [(1, INSIDE)]
    pipe.process(FRAME, 0.0)
    rules.set_zones([])
    res = pipe.process(FRAME, 1.0)
    assert res.gate_active is False and pipe.safety.state is None


def test_extract_person_boxes_keeps_boxes_without_a_track_id():
    results = [SimpleNamespace(boxes=FakeBoxes([fake_box(None, INSIDE), fake_box(3, OUTSIDE)]))]
    assert gp.extract_person_boxes(results) == [INSIDE, OUTSIDE]
    assert gp.extract_person_boxes([]) == [] and gp.extract_person_boxes([SimpleNamespace(boxes=None)]) == []


# ----------------------------------------------------------------------------
# La zona gate-safety NUNCA produce anomalías (ni cambia las demás)
# ----------------------------------------------------------------------------
def _run(zones, person_box, seconds=70, tid=7):
    rules = GuardianRules(GuardianConfig())
    rules.set_zones(parse_guardian_zones(zones))
    decisions = []
    for t in range(seconds):
        decisions += rules.update(float(t), [(tid, person_box, 0.9)], (1000, 1000))
    return [(d.type, d.zone_index) for d in decisions]


def test_a_person_in_the_gate_zone_never_triggers_intrusion_or_loitering():
    # Con otra zona de anomalías en otra parte: la puerta no genera nada, ni merodeo.
    assert _run([GATE_ZONE, {'points': FAR, 'type': 'intrusion'}], INSIDE) == []
    assert _run([GATE_ZONE, {'points': FAR, 'type': 'loitering', 'loiterSeconds': 5}], INSIDE) == []


def test_adding_a_gate_zone_does_not_change_what_a_camera_without_it_emits():
    # Cámara sin zonas: el merodeo histórico (visible > 20 s) sigue igual con la puerta dibujada.
    assert _run([], INSIDE) == _run([GATE_ZONE], INSIDE) != []
    # Otras zonas: idénticas con o sin la puerta (los índices de zona no se mueven si va al final).
    base = [{'points': GATE, 'type': 'intrusion'}, {'points': FAR, 'type': 'loitering', 'loiterSeconds': 10}]
    assert _run(base, INSIDE) == _run(base + [GATE_ZONE], INSIDE) != []


def test_an_intrusion_zone_drawn_over_the_same_place_still_alerts():
    assert ('intrusion', 1) in _run([GATE_ZONE, {'points': GATE, 'type': 'intrusion'}], INSIDE)


# ----------------------------------------------------------------------------
# Reportero
# ----------------------------------------------------------------------------
class Clock:
    def __init__(self, start=1000.0):
        self.now = start

    def __call__(self):
        return self.now


def make_reporter(sent, ok=True, **kwargs):
    clock = Clock()

    def send(occupied, observed_ms):
        sent.append((occupied, observed_ms))
        if isinstance(ok, Exception):
            raise ok
        return ok

    reporter = gs.GateSafetyReporter(send, heartbeat_seconds=1.0, clock=clock, start_thread=False, **kwargs)
    return reporter, clock


def test_a_state_change_is_sent_immediately_and_then_only_as_a_heartbeat():
    sent = []
    reporter, clock = make_reporter(sent)
    reporter.report(True)
    assert reporter.tick() is True and sent == [(True, 1_000_000)]

    clock.now += 0.2
    reporter.report(True)
    assert reporter.tick() is False and len(sent) == 1          # ni cambió ni toca el latido

    clock.now += 0.8
    reporter.report(True)
    assert reporter.tick() is True and len(sent) == 2           # latido al segundo

    clock.now += 0.3
    reporter.report(False)                                       # cambio: sale sin esperar al latido
    assert reporter.tick() is True and sent[-1][0] is False and len(sent) == 3


def test_a_flapping_state_cannot_fire_a_post_per_frame():
    sent = []
    reporter, clock = make_reporter(sent)
    for i in range(40):                      # 40 cambios en 2 s (20 por segundo)
        reporter.report(i % 2 == 0)
        reporter.tick()
        clock.now += 0.05
    assert len(sent) <= 9                    # >= 0,25 s entre envíos: 4 por segundo como máximo


def test_with_no_frames_processed_there_is_no_heartbeat_the_backend_sees_a_stale_signal():
    sent = []
    reporter, clock = make_reporter(sent)
    reporter.report(False)
    assert reporter.tick() is True
    for _ in range(120):   # dos minutos de reloj sin ningún cuadro procesado
        clock.now += 1.0
        reporter.tick()
    # Solo salió lo de los primeros 3 s tras el último cuadro (el inicial + 3 latidos): después, nada.
    assert len(sent) == 4
    count = len(sent)
    for _ in range(30):
        clock.now += 1.0
        assert reporter.tick() is False
    assert len(sent) == count

    reporter.report(False)   # vuelven los cuadros: vuelve el latido
    assert reporter.tick() is True and len(sent) == count + 1


def test_clear_drops_the_state_so_nothing_is_sent_until_the_next_report():
    sent = []
    reporter, clock = make_reporter(sent)
    reporter.report(True)
    reporter.clear()
    assert reporter.tick() is False and sent == []
    reporter.report(True)
    assert reporter.tick() is True and len(sent) == 1


def test_a_rejected_or_failing_send_is_retried_and_never_raises():
    sent = []
    reporter, clock = make_reporter(sent, ok=False)
    reporter.report(True)
    assert reporter.tick() is True
    clock.now += 0.3
    reporter.report(True)
    assert reporter.tick() is True and len(sent) == 2           # sigue "pendiente": reintenta

    reporter2, _ = make_reporter([], ok=RuntimeError('red caída'))
    reporter2.report(True)
    assert reporter2.tick() is True                              # el hilo no muere


def test_the_background_thread_sends_without_blocking_the_caller_and_stops():
    started, release = threading.Event(), threading.Event()
    sent = []

    def slow_send(occupied, observed_ms):
        sent.append(occupied)
        started.set()
        release.wait(5.0)
        return True

    reporter = gs.GateSafetyReporter(slow_send, heartbeat_seconds=0.2)
    t0 = time.perf_counter()
    reporter.report(True)
    assert started.wait(2.0), 'el cambio de estado debe salir de inmediato por el hilo de fondo'
    # Con el envío trabado, el hilo de procesado sigue sin esperar y no se encola nada.
    for i in range(2000):
        reporter.report(i % 2 == 0)
    assert time.perf_counter() - t0 < 1.0
    release.set()
    reporter.stop()
    assert reporter._thread is not None and not reporter._thread.is_alive()
    assert len(sent) <= 4   # un casillero: lo viejo se reemplaza, jamás una cola de miles


# ----------------------------------------------------------------------------
# Worker
# ----------------------------------------------------------------------------
@pytest.fixture
def guardian_module(monkeypatch):
    try:
        importlib.import_module('ultralytics')
    except ImportError:
        module = types.ModuleType('ultralytics')
        module.YOLO = object
        monkeypatch.setitem(sys.modules, 'ultralytics', module)
    return importlib.import_module('lpr.processor.guardian_worker')


def make_cfg(**over):
    base = dict(backend_url='http://backend.test/api/v1/detections', camera_id='cam-1_guardia',
                rtsp_url='rtsp://x', poll_interval=1.0, dry_run=True, include_snapshot=False, device=None)
    base.update(over)
    return SimpleNamespace(**base)


class RecordingReporter:
    def __init__(self):
        self.reports, self.cleared = [], 0

    def report(self, occupied):
        self.reports.append(occupied)

    def clear(self):
        self.cleared += 1

    def stop(self):
        pass


def make_worker(gw, monkeypatch, payload, **cfg):
    monkeypatch.setattr(gw, 'fetch_camera_json', lambda *a, **k: payload)
    worker = gw.GuardianWorker(make_cfg(**cfg), model=FakeModel(), start_zones_thread=False)
    worker._gate_reporter = RecordingReporter()
    return worker


def test_worker_loads_the_gate_zone_and_samples_fast_enough_to_confirm_it(guardian_module, monkeypatch):
    monkeypatch.setattr(guardian_module.settings, 'LPR_GATE_SAFETY_FPS', 2.0)
    worker = make_worker(guardian_module, monkeypatch, {'enableGuardian': True, 'guardianZones': [GATE_ZONE]})
    assert [z.type for z in worker.guardian_zones] == ['gate-safety']
    assert worker._sampling_interval() == pytest.approx(0.5)

    # Cámara de 10 s de intervalo: la puerta manda (2 fps); una cámara ya más rápida no baja.
    slow = make_worker(guardian_module, monkeypatch, {'enableGuardian': True, 'guardianZones': [GATE_ZONE]},
                       poll_interval=10.0)
    assert slow._sampling_interval() == pytest.approx(0.5)
    fast = make_worker(guardian_module, monkeypatch, {'enableGuardian': True, 'guardianZones': [GATE_ZONE]},
                       poll_interval=0.25)
    assert fast._sampling_interval() == pytest.approx(0.25)

    plain = make_worker(guardian_module, monkeypatch, {'enableGuardian': True, 'guardianZones': [
        {'points': FAR, 'type': 'intrusion'}]}, poll_interval=10.0)
    assert plain._sampling_interval() == pytest.approx(10.0)   # sin puerta, como siempre


def test_worker_reports_presence_only_for_a_confirmed_state(guardian_module, monkeypatch):
    worker = make_worker(guardian_module, monkeypatch, {'enableGuardian': True, 'guardianZones': [GATE_ZONE]})
    worker.pipeline.gate = gp.MotionGate(retention_seconds=0.0, subtractor=FakeSubtractor())
    model = worker.model

    # Primera inferencia sin personas: todavía sin confirmar -> no se informa "libre".
    worker._report_gate_safety(worker.pipeline.process(FRAME, 0.0))
    assert worker._gate_reporter.reports == []

    model.people = [(1, INSIDE)]
    worker.pipeline.gate._sub.motion_pixels = 400
    worker._report_gate_safety(worker.pipeline.process(FRAME, 1.0))
    assert worker._gate_reporter.reports == [True]

    model.people = []
    for t in (2.0, 3.0, 4.0):
        worker._report_gate_safety(worker.pipeline.process(FRAME, t))
    assert worker._gate_reporter.reports == [True, True, True, False]   # latido ocupado y luego libre


def test_worker_logs_state_changes_at_info_level(guardian_module, monkeypatch, caplog):
    worker = make_worker(guardian_module, monkeypatch, {'enableGuardian': True, 'guardianZones': [GATE_ZONE]})
    worker.pipeline.gate = gp.MotionGate(retention_seconds=0.0, subtractor=FakeSubtractor())
    worker.pipeline.gate._sub.motion_pixels = 400
    worker.model.people = [(1, INSIDE)]
    with caplog.at_level('INFO'):
        worker._report_gate_safety(worker.pipeline.process(FRAME, 0.0))
    assert any('[GATE-SAFETY]' in r.getMessage() and 'OCUPADA' in r.getMessage()
               and r.levelname == 'INFO' for r in caplog.records)


def test_worker_without_a_gate_zone_reports_nothing(guardian_module, monkeypatch):
    worker = make_worker(guardian_module, monkeypatch, {'enableGuardian': True, 'guardianZones': [
        {'points': FAR, 'type': 'intrusion'}]})
    worker._report_gate_safety(worker.pipeline.process(FRAME, 0.0))
    assert worker._gate_reporter.reports == [] and worker._gate_reporter.cleared == 1


def test_a_disabled_guardian_stops_reporting_so_the_backend_sees_no_signal(guardian_module, monkeypatch):
    worker = make_worker(guardian_module, monkeypatch, {'enableGuardian': False, 'guardianZones': [GATE_ZONE]})
    worker._process_frame(FRAME)
    assert worker._gate_reporter.reports == [] and worker._gate_reporter.cleared >= 1
    assert worker.model.calls == 0


def test_worker_sends_the_real_camera_id_without_the_guardia_suffix(guardian_module, monkeypatch):
    sent = []
    monkeypatch.setattr(guardian_module, 'post_gate_safety_presence',
                        lambda url, payload, dry_run=True: sent.append((url, payload, dry_run)) or 200)
    worker = make_worker(guardian_module, monkeypatch, {'enableGuardian': True, 'guardianZones': [GATE_ZONE]},
                         dry_run=False)
    assert worker._send_gate_presence(True, 1_765_000_000_123) is True
    assert sent == [('http://backend.test/api/v1/detections',
                     {'cameraId': 'cam-1', 'occupied': True, 'observedAt': 1_765_000_000_123}, False)]
    monkeypatch.setattr(guardian_module, 'post_gate_safety_presence', lambda *a, **k: 503)
    assert worker._send_gate_presence(False, 1) is False


# ----------------------------------------------------------------------------
# Cliente HTTP y ajustes
# ----------------------------------------------------------------------------
def test_post_gate_safety_presence_contract(monkeypatch):
    calls = []

    def fake_post(url, json=None, headers=None, timeout=None, allow_redirects=True):
        calls.append({'url': url, 'json': json, 'headers': headers, 'timeout': timeout, 'redirects': allow_redirects})
        return SimpleNamespace(status_code=200)

    monkeypatch.setattr(client.requests, 'post', fake_post)
    monkeypatch.setattr(client.settings, 'LPR_SERVICE_API_KEY', 'svc-key')
    status = client.post_gate_safety_presence(
        'http://backend.test/api/v1/detections',
        {'cameraId': 'cam-1', 'occupied': True, 'observedAt': 123, 'ignored': 'x'}, dry_run=False)

    assert status == 200 and len(calls) == 1
    call = calls[0]
    assert call['url'] == 'http://backend.test/api/v1/gate-safety/presence'
    assert call['json'] == {'cameraId': 'cam-1', 'occupied': True, 'observedAt': 123}   # cuerpo cerrado
    assert call['headers']['x-api-key'] == 'svc-key'
    assert call['redirects'] is False and call['timeout'] == client.GATE_PRESENCE_TIMEOUT
    assert max(call['timeout']) <= 2.0   # corto: nunca el de 10 s de la ingesta


def test_post_gate_safety_presence_never_raises_never_retries_never_sleeps(monkeypatch):
    attempts = []

    def boom(*args, **kwargs):
        attempts.append(1)
        raise client.requests.exceptions.ConnectionError('caído')

    monkeypatch.setattr(client.requests, 'post', boom)
    monkeypatch.setattr(client.time, 'sleep', lambda s: pytest.fail('no debe dormir'))
    assert client.post_gate_safety_presence('http://b/api/v1', {'cameraId': 'c', 'occupied': False, 'observedAt': 1},
                                            dry_run=False) == client.STATUS_NOT_SENT
    assert attempts == [1]


def test_post_gate_safety_presence_dry_run_sends_nothing(monkeypatch):
    monkeypatch.setattr(client.requests, 'post', lambda *a, **k: pytest.fail('dry_run no debe enviar'))
    assert client.post_gate_safety_presence('http://b/api/v1', {'cameraId': 'c', 'occupied': True,
                                                                'observedAt': 1}, dry_run=True) == 200


def test_settings_defaults_and_ranges():
    from lpr.settings import Settings
    fields = Settings.model_fields
    assert fields['LPR_GATE_SAFETY_CLEAR_SECONDS'].default == 2.0
    assert fields['LPR_GATE_SAFETY_HEARTBEAT_SECONDS'].default == 1.0
    assert fields['LPR_GATE_SAFETY_FPS'].default == 2.0
    assert fields['LPR_GATE_SAFETY_MIN_OVERLAP'].default == 0.15
    with pytest.raises(ValueError):
        Settings(LPR_GATE_SAFETY_HEARTBEAT_SECONDS=5.0)   # un latido de 5 s vencería la señal del backend
    with pytest.raises(ValueError):
        Settings(LPR_GATE_SAFETY_HEARTBEAT_SECONDS=0.4)   # < 0,5 s rebasaría el tope del endpoint
    assert Settings(LPR_GATE_SAFETY_HEARTBEAT_SECONDS=0.5).LPR_GATE_SAFETY_HEARTBEAT_SECONDS == 0.5


# ----------------------------------------------------------------------------
# Revisión: reconexión / congelamiento, validez de zonas, capacidad
# ----------------------------------------------------------------------------
def test_a_long_gap_without_frames_invalidates_a_confirmed_clear():
    monitor = gs.GateSafetyMonitor(clear_seconds=2.0, resume_gap_seconds=5.0)
    for t in (0.0, 1.0, 2.0):
        monitor.touch(t)
        monitor.observe(t, False)
    assert monitor.state is False
    assert monitor.touch(3.0) is False and monitor.state is False     # cadencia normal: sigue libre
    assert monitor.touch(20.0) is True                               # 17 s sin cuadros
    assert monitor.state is None and monitor.must_infer() is True


def test_after_a_stall_the_pipeline_infers_without_motion_until_clear_is_reconfirmed():
    pipe, model, sub, _rules = make_pipeline([GATE_ZONE], clear_seconds=2.0)
    for t in (0.0, 1.0, 2.0):
        pipe.process(FRAME, t)
    assert pipe.safety.state is False and pipe.process(FRAME, 3.0).ran_inference is False
    calls = model.calls
    # El stream se trabó 60 s y reanuda: sin movimiento, igual debe inferir y NO decir "libre" aún.
    res = pipe.process(FRAME, 63.0)
    assert res.ran_inference is True and res.gate_state is None
    assert pipe.process(FRAME, 64.0).gate_state is None
    assert pipe.process(FRAME, 65.0).gate_state is False             # recién tras el intervalo completo
    assert model.calls == calls + 3


def test_a_person_standing_there_when_the_stream_resumes_is_reported_occupied():
    pipe, model, sub, _rules = make_pipeline([GATE_ZONE])
    for t in (0.0, 1.0, 2.0):
        pipe.process(FRAME, t)
    model.people = [(1, INSIDE)]
    res = pipe.process(FRAME, 100.0)
    assert res.gate_state is True


def test_worker_resets_the_gate_after_a_reconnect_or_freeze_request(guardian_module, monkeypatch):
    worker = make_worker(guardian_module, monkeypatch, {'enableGuardian': True, 'guardianZones': [GATE_ZONE]})
    for t in (0.0, 1.0, 2.0):
        worker.pipeline.safety.observe(t, False)
    assert worker.pipeline.safety.state is False
    worker._gate_reset_requested = True
    worker._process_frame(FRAME)
    assert worker._gate_reset_requested is False
    assert worker._gate_reporter.cleared >= 1
    assert worker.pipeline.safety.state is None                       # y no se reporta "libre" por inercia
    assert worker._gate_reporter.reports == []


def test_a_frozen_repeated_frame_is_not_evaluated_for_the_gate():
    gw = importlib.import_module('lpr.processor.guardian_worker')
    assert gw.frozen_gate_frame(True, gw.GATE_FROZEN_FRAME_SECONDS + 0.1) is True
    assert gw.frozen_gate_frame(True, 1.0) is False        # una repetición corta no es congelamiento
    assert gw.frozen_gate_frame(False, 60.0) is False      # un cuadro nuevo siempre se evalúa


def test_the_reporter_goes_silent_when_the_frames_stop_being_evaluated_even_if_alive():
    sent = []
    reporter, clock = make_reporter(sent)
    reporter.report(False)
    reporter.tick()
    count = len(sent)
    for _ in range(60):                    # hilo vivo, captura pegada: nadie llama a report()
        clock.now += 1.0
        reporter.tick()
    assert len(sent) <= count + 3


def _contract_cases():
    import json
    from pathlib import Path
    path = Path(__file__).resolve().parents[2] / 'contracts' / 'guardian-zones.cases.json'
    return json.loads(path.read_text(encoding='utf-8'))['cases']


@pytest.mark.parametrize('case', _contract_cases(), ids=lambda c: c['name'])
def test_gate_zone_validity_agrees_with_the_backend_contract(case):
    zones = parse_guardian_zones(case['guardianZones'])
    assert any(z.type == ZONE_GATE_SAFETY for z in zones) is case['gateSafety']


def test_worker_logs_an_error_when_it_discards_a_gate_safety_zone(guardian_module, monkeypatch, caplog):
    bad = {'type': 'gate-safety', 'points': GATE[:2]}
    worker = make_worker(guardian_module, monkeypatch, {'enableGuardian': True, 'guardianZones': [bad]})
    caplog.clear()
    with caplog.at_level('ERROR'):
        worker._apply_zones({'enableGuardian': True, 'guardianZones': [bad, {'points': FAR, 'type': 'intrusion'}]})
        worker._apply_zones({'enableGuardian': True, 'guardianZones': [bad, {'points': FAR, 'type': 'intrusion'}]})
    errors = [r for r in caplog.records if r.levelname == 'ERROR' and 'DESCARTADA' in r.getMessage()]
    assert len(errors) == 1 and 'cam-1_guardia' in errors[0].getMessage()   # una vez por payload, no por refetch
    with caplog.at_level('ERROR'):
        caplog.clear()
        worker._apply_zones({'enableGuardian': True, 'guardianZones': [GATE_ZONE]})
    assert not [r for r in caplog.records if 'DESCARTADA' in r.getMessage()]
