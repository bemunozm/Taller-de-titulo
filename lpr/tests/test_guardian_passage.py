"""Bitácora peatonal del Guardián: línea de paso, regla de cruce, muestreo y envío.

Sin red ni pesos. La geometría usa un cuadro de 1000x1000 y la línea horizontal
y=0.5 con `exitSide='left'`: mirando de `from` (0.2) a `to` (0.8) la izquierda es
ARRIBA, así que cruzar de abajo hacia arriba es `exit` y de arriba hacia abajo,
`entry`. El margen anti-ruido es 2 % de la diagonal = ~28 px.
"""
import concurrent.futures
import importlib
import json
import sys
import time
import types
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
import requests

from lpr.api import client
from lpr.utils import images
from lpr.processor.guardian_rules import (
    ANOMALY_INTRUSION,
    ANOMALY_LOITERING,
    GuardianConfig,
    GuardianRules,
    LegacyRules,
    parse_guardian_zones,
)
from lpr.utils.direction import DirectionLine, detect_line_crossing, signed_exit_distance

WH = (1000, 1000)
FRAME = np.zeros((1000, 1000, 3), dtype=np.uint8)
RAW_LINE = {'from': {'x': 0.2, 'y': 0.5}, 'to': {'x': 0.8, 'y': 0.5}, 'exitSide': 'left'}
LINE = DirectionLine.from_settings(RAW_LINE)
CONTRACT = json.loads((Path(__file__).resolve().parents[2] / 'contracts' / 'pedestrian-passage.json')
                      .read_text(encoding='utf-8'))
STEP = 0.2  # 5 fps


def person(feet_y, cx=500.0, height=160.0, width=40.0):
    """Caja de una persona cuyos pies (centro del borde inferior) están en (cx, feet_y)."""
    return (cx - width / 2, feet_y - height, cx + width / 2, feet_y)


def make(line=LINE, zones=(), **cfg):
    rules = GuardianRules(GuardianConfig(**cfg))
    rules.set_zones(zones)
    rules.set_passage_line(line)
    return rules


def walk(rules, ys, t0=0.0, tid=1, conf=0.9, step=STEP, cx=500.0):
    """Un cuadro por y (pies). Devuelve [(t, PassageDecision)]."""
    out = []
    for i, y in enumerate(ys):
        t = t0 + i * step
        rules.update(t, [(tid, person(y, cx), conf)], WH)
        out += [(t, p) for p in rules.take_passages()]
    return out


def ramp(a, b, n):
    return [a + (b - a) * i / (n - 1) for i in range(n)]


# ---------------------------------------------------------------------------
# Regla de cruce
# ---------------------------------------------------------------------------
def test_crossing_downwards_is_entry_and_upwards_is_exit_once_each():
    down = walk(make(), ramp(300, 700, 21))
    up = walk(make(), ramp(700, 300, 21))
    assert [p.direction for _, p in down] == ['entry']
    assert [p.direction for _, p in up] == ['exit']
    assert down[0][1].track_id == 1 and down[0][1].conf == 0.9
    # el cruce se emite en el primer cuadro confiable del otro lado (no antes)
    assert down[0][1].bbox[3] > 500 + 28


def test_direction_follows_exit_side_of_the_line():
    right = DirectionLine.from_settings({**RAW_LINE, 'exitSide': 'right'})
    assert [p.direction for _, p in walk(make(right), ramp(300, 700, 21))] == ['exit']


def test_crossing_uses_the_same_geometry_as_direction_module():
    d_below = signed_exit_distance(LINE, 500, 600, 1000, 1000)
    d_above = signed_exit_distance(LINE, 500, 400, 1000, 1000)
    assert d_above > 0 > d_below  # exitSide=left => arriba es el lado de salida
    path = [(0.0, 500.0, 400.0), (1.0, 500.0, 600.0)]
    assert detect_line_crossing(path, LINE, 1000, 1000) == 'entry'


def test_standing_on_the_line_or_jittering_inside_the_noise_band_never_emits():
    rules = make()
    assert walk(rules, [500.0] * 60) == []
    jitter = [500 + (15 if i % 2 else -15) for i in range(100)]  # +-15 px < margen 28 px
    assert walk(make(), jitter) == []


def test_pacing_across_the_line_is_rate_limited_by_the_track_cooldown():
    # Oscila +-60 px (fuera del margen) a 5 fps durante 8 s: cruza decenas de veces, emite UNA.
    ys = [500 + (60 if i % 2 else -60) for i in range(40)]
    out = walk(make(), ys)
    assert len(out) == 1


def test_person_who_appears_already_on_the_other_side_did_not_cross():
    assert walk(make(), [620.0] * 30) == []
    # aparece dentro de la banda de ruido y sigue de largo: sin lado de origen, no hay paso
    assert walk(make(), [505.0, 600.0, 650.0, 700.0]) == []


def test_noise_tracks_do_not_emit():
    assert walk(make(), [400.0]) == []                       # 1 cuadro
    assert walk(make(), [400.0, 700.0]) == []                # salto de caja: 300 px > 160*(1+3*0.2)
    assert walk(make(), ramp(300, 700, 21), conf=0.2) == []  # confianza baja
    # un cruce plausible en solo 2 cuadros (persona rápida / pocos cuadros) SÍ cuenta
    assert [p.direction for _, p in walk(make(), [470.0, 540.0])] == ['entry']


def test_gap_longer_than_the_continuity_limit_does_not_cross():
    rules = make()
    rules.update(0.0, [(1, person(400), 0.9)], WH)
    rules.update(7.0, [(1, person(600), 0.9)], WH)  # 7 s sin verla > 6 s
    assert rules.take_passages() == []


def test_passing_around_the_end_of_the_segment_does_not_cross():
    # la línea cubre x 200..800; quien cruza la recta por x=950 rodea el extremo
    assert walk(make(), ramp(300, 700, 21), cx=950.0) == []


def test_cross_turn_back_and_cross_after_cooldown_gives_two_opposite_passages():
    ys = ramp(300, 700, 11) + [700.0] * 60 + ramp(700, 300, 11)  # ~12 s abajo
    out = walk(make(), ys)
    assert [p.direction for _, p in out] == ['entry', 'exit']
    assert out[1][0] - out[0][0] >= 10.0


def test_turning_back_inside_the_cooldown_is_not_counted_twice():
    ys = ramp(300, 700, 11) + ramp(700, 300, 11)  # vuelve a los ~4 s
    assert [p.direction for _, p in walk(make(), ys)] == ['entry']


def test_two_people_are_two_passages_and_each_track_has_its_own_cooldown():
    rules = make()
    out = []
    for i, (y1, y2) in enumerate(zip(ramp(300, 700, 21), ramp(300, 700, 21))):
        rules.update(i * STEP, [(1, person(y1, 300), 0.9), (2, person(y2, 700), 0.9)], WH)
        out += rules.take_passages()
    assert sorted(p.track_id for p in out) == [1, 2]


def test_relink_inherits_the_path_so_a_brief_occlusion_at_the_line_keeps_the_crossing():
    def run(relink_seconds):
        rules = make(relink_seconds=relink_seconds)
        out = walk(rules, [400, 440, 470], tid=1)
        # id 1 se pierde al llegar a la banda del umbral; reaparece como id 2 ya del otro lado
        out += walk(rules, [540, 580], t0=1.4, tid=2)
        return out

    assert [(p.direction, p.track_id) for _, p in run(5.0)] == [('entry', 2)]
    assert run(0.0) == []  # control: sin re-enlace el id nuevo no tiene origen


def test_passage_is_independent_of_zones_and_does_not_touch_anomaly_output():
    zone = parse_guardian_zones([[{'x': 0.1, 'y': 0.1}, {'x': 0.9, 'y': 0.1}, {'x': 0.9, 'y': 0.3}]])
    with_zones = walk(make(zones=zone), ramp(300, 700, 21))
    assert [p.direction for _, p in with_zones] == ['entry']
    rules = make()
    decisions = []
    for i, y in enumerate(ramp(300, 700, 21)):
        decisions += rules.update(i * STEP, [(1, person(y), 0.9)], WH)
    assert decisions == []  # sin zonas ni merodeo, un paso NO es anomalía


def test_set_passage_line_is_idempotent_resets_anchors_and_can_be_removed():
    rules = make()
    assert rules.set_passage_line(LINE) is False
    rules.update(0.0, [(1, person(400), 0.9)], WH)
    other = DirectionLine.from_settings({**RAW_LINE, 'exitSide': 'right'})
    assert rules.set_passage_line(other) is True
    rules.update(STEP, [(1, person(540), 0.9)], WH)  # el ancla de la línea vieja ya no vale
    assert rules.take_passages() == []
    assert rules.set_passage_line(None) is True and rules.passage_line is None
    assert walk(rules, ramp(300, 700, 21), t0=5.0, tid=9) == []


def test_forget_passage_returns_the_cooldown_and_the_origin():
    rules = make()
    rules.update(0.0, [(1, person(440), 0.9)], WH)
    rules.update(0.2, [(1, person(560), 0.9)], WH)
    (first,) = rules.take_passages()
    rules.forget_passage(first)
    rules.update(0.4, [(1, person(570), 0.9)], WH)
    assert [p.direction for p in rules.take_passages()] == ['entry']
    rules.update(0.6, [(1, person(580), 0.9)], WH)
    assert rules.take_passages() == []


def test_memory_of_the_passage_is_bounded_with_the_tracks():
    rules = make(track_ttl=5.0)
    walk(rules, ramp(300, 700, 21))
    rules.update(100.0, [], WH)
    assert rules.active_tracks == 0


# ---------------------------------------------------------------------------
# Merodeo sin zonas
# ---------------------------------------------------------------------------
def stand_still(rules, seconds, step=1.0):
    out = []
    t = 0.0
    while t <= seconds:
        out += rules.update(t, [(1, person(300), 0.9)], WH)
        t += step
    return out


def test_no_zones_with_a_passage_line_never_loiters_for_being_in_frame():
    assert stand_still(make(), 60) == []


def test_no_zones_without_a_passage_line_keeps_the_historic_loitering():
    out = stand_still(make(line=None), 60)
    assert out and out[0].type == ANOMALY_LOITERING and out[0].zone_index == -1


def test_with_zones_a_passage_line_does_not_change_loitering_or_intrusion():
    square = [{'x': 0.4, 'y': 0.2}, {'x': 0.6, 'y': 0.2}, {'x': 0.6, 'y': 0.4}, {'x': 0.4, 'y': 0.4}]
    loiter = parse_guardian_zones([{'points': square, 'type': 'loitering', 'loiterSeconds': 5}])
    intrusion = parse_guardian_zones([square])
    assert [d.type for d in stand_still(make(zones=loiter), 30)] == [ANOMALY_LOITERING]
    assert [d.type for d in stand_still(make(zones=intrusion), 5)][:1] == [ANOMALY_INTRUSION]


def test_legacy_rules_have_the_same_api_and_no_passages():
    legacy = LegacyRules()
    assert legacy.set_passage_line(LINE) is False and legacy.take_passages() == []


# ---------------------------------------------------------------------------
# Muestreo: las anomalías conservan su semántica temporal a 5 fps
# ---------------------------------------------------------------------------
def first_emission(rules, step, kind, tid=1, bbox=(480.0, 420.0, 520.0, 580.0), seconds=40.0):
    t = 0.0
    times = []
    while t <= seconds + 1e-9:
        times += [round(t, 3) for d in rules.update(t, [(tid, bbox, 0.9)], WH) if d.type == kind]
        t += step
    return times


SQUARE = [{'x': 0.4, 'y': 0.4}, {'x': 0.6, 'y': 0.4}, {'x': 0.6, 'y': 0.6}, {'x': 0.4, 'y': 0.6}]


def test_required_hits_scale_to_keep_the_same_stability_time():
    assert GuardianConfig().required_hits == 3
    assert GuardianConfig(hits_scale=5.0).required_hits == 11   # 10 intervalos = 2 s a 5 fps
    assert GuardianConfig(hits_scale=0.2).required_hits == 3    # nunca baja de min_hits


def test_intrusion_becomes_stable_at_the_same_time_at_1_and_5_fps():
    zones = parse_guardian_zones([SQUARE])
    slow = GuardianRules()
    slow.set_zones(zones)
    fast = GuardianRules()
    fast.set_zones(zones)
    fast.set_sampling_scale(5.0)
    assert first_emission(slow, 1.0, ANOMALY_INTRUSION)[0] == 2.0
    assert first_emission(fast, 0.2, ANOMALY_INTRUSION)[0] == 2.0


def test_loitering_and_cooldowns_keep_their_seconds_at_5_fps():
    zones = parse_guardian_zones([{'points': SQUARE, 'type': 'loitering', 'loiterSeconds': 5}])
    slow, fast = GuardianRules(), GuardianRules()
    for r in (slow, fast):
        r.set_zones(zones)
    fast.set_sampling_scale(5.0)
    t_slow = first_emission(slow, 1.0, ANOMALY_LOITERING, seconds=70)
    t_fast = first_emission(fast, 0.2, ANOMALY_LOITERING, seconds=70)
    assert abs(t_slow[0] - t_fast[0]) <= 1.0 and 5.0 <= t_fast[0] <= 5.4
    assert abs((t_slow[1] - t_slow[0]) - (t_fast[1] - t_fast[0])) <= 1.0  # cooldown de 60 s


def test_set_sampling_scale_is_idempotent_and_ignores_garbage():
    rules = GuardianRules()
    assert rules.set_sampling_scale(5.0) is True and rules.set_sampling_scale(5.0) is False
    assert rules.set_sampling_scale(float('nan')) is True and rules.config.hits_scale == 1.0
    assert rules.set_sampling_scale(0.1) is False  # < 1 se trata como 1


# ---------------------------------------------------------------------------
# Worker: configuración, muestreo en caliente y envío
# ---------------------------------------------------------------------------
@pytest.fixture
def gw(monkeypatch):
    try:
        importlib.import_module('ultralytics')
    except ImportError:
        module = types.ModuleType('ultralytics')
        module.YOLO = object
        monkeypatch.setitem(sys.modules, 'ultralytics', module)
    return importlib.import_module('lpr.processor.guardian_worker')


class _Model:
    runtime = 'torch'

    def track(self, *a, **k):
        return []


def make_cfg(**over):
    base = dict(backend_url='http://backend.test/api/v1/detections', camera_id='cam-1_guardia',
                rtsp_url='rtsp://x', poll_interval=1.0, dry_run=True, include_snapshot=False, device=None)
    base.update(over)
    return SimpleNamespace(**base)


def make_worker(gw, monkeypatch, payload=None, **cfg):
    monkeypatch.setattr(gw, 'fetch_camera_json', lambda *a, **k: payload)
    monkeypatch.setattr(gw.settings, 'LPR_GUARDIAN_PASSAGE_FPS', 5.0)
    return gw.GuardianWorker(make_cfg(**cfg), model=_Model(), start_zones_thread=False)


def test_default_passage_fps_setting_is_5_with_a_sane_range():
    from lpr.settings import Settings
    assert Settings.model_fields['LPR_GUARDIAN_PASSAGE_FPS'].default == 5.0
    assert Settings(LPR_GUARDIAN_PASSAGE_FPS=1).LPR_GUARDIAN_PASSAGE_FPS == 1.0
    assert Settings(LPR_GUARDIAN_PASSAGE_FPS=15).LPR_GUARDIAN_PASSAGE_FPS == 15.0
    with pytest.raises(Exception):
        Settings(LPR_GUARDIAN_PASSAGE_FPS=0.5)
    with pytest.raises(Exception):
        Settings(LPR_GUARDIAN_PASSAGE_FPS=60)


def test_worker_without_passage_line_samples_as_before(gw, monkeypatch):
    worker = make_worker(gw, monkeypatch, {'enableGuardian': True, 'guardianZones': []})
    assert worker.rules.passage_line is None
    assert worker._sampling_interval() == 1.0 and worker.rules.config.hits_scale == 1.0


def test_worker_with_passage_line_samples_at_passage_fps_and_scales_min_hits(gw, monkeypatch):
    worker = make_worker(gw, monkeypatch, {'enableGuardian': True, 'guardianZones': [], 'passageLine': RAW_LINE})
    assert worker.rules.passage_line == LINE
    assert worker._sampling_interval() == pytest.approx(0.2)
    assert worker.rules.config.hits_scale == pytest.approx(5.0)


def test_sampling_changes_hot_when_the_line_appears_and_disappears(gw, monkeypatch):
    worker = make_worker(gw, monkeypatch, {'enableGuardian': True, 'guardianZones': []})
    worker._apply_zones({'enableGuardian': True, 'guardianZones': [], 'passageLine': RAW_LINE})
    assert worker._sampling_interval() == pytest.approx(0.2)
    worker._apply_zones({'enableGuardian': True, 'guardianZones': [], 'passageLine': RAW_LINE})  # refetch igual
    assert worker.rules.config.hits_scale == pytest.approx(5.0)
    worker._apply_zones({'enableGuardian': True, 'guardianZones': []})  # backend viejo / sin línea
    assert worker.rules.passage_line is None
    assert worker._sampling_interval() == 1.0 and worker.rules.config.hits_scale == 1.0
    worker._apply_zones({'enableGuardian': True, 'guardianZones': [], 'passageLine': RAW_LINE})
    worker._apply_zones({'enableGuardian': True, 'guardianZones': [], 'passageLine': None})
    assert worker.rules.passage_line is None and worker._sampling_interval() == 1.0


def test_a_camera_already_faster_than_passage_fps_is_not_slowed_down(gw, monkeypatch):
    worker = make_worker(gw, monkeypatch, {'enableGuardian': True, 'guardianZones': [], 'passageLine': RAW_LINE},
                         poll_interval=0.1)
    assert worker._sampling_interval() == pytest.approx(0.1) and worker.rules.config.hits_scale == 1.0


@pytest.mark.parametrize('bad', [
    {'from': {'x': 0.5, 'y': 0.5}, 'to': {'x': 0.5, 'y': 0.51}, 'exitSide': 'left'},   # muy corta
    {'from': {'x': 0.2, 'y': 0.5}, 'to': {'x': 1.8, 'y': 0.5}, 'exitSide': 'left'},    # fuera de 0-1
    {'from': {'x': 0.2, 'y': 0.5}, 'to': {'x': 0.8, 'y': 0.5}, 'exitSide': 'up'},
    {'from': {'x': 0.2, 'y': 0.5}, 'to': {'x': 0.8, 'y': 0.5}},
    'basura', 7, [],
])
def test_invalid_passage_line_is_ignored_with_one_warning_and_the_camera_keeps_working(gw, monkeypatch, caplog, bad):
    worker = make_worker(gw, monkeypatch, {'enableGuardian': True, 'guardianZones': [SQUARE_POLY]})
    with caplog.at_level('WARNING'):
        for _ in range(3):  # el refetch trae lo mismo cada pocos segundos
            worker._apply_zones({'enableGuardian': True, 'guardianZones': [SQUARE_POLY], 'passageLine': bad})
    assert worker.rules.passage_line is None and len(worker.guardian_zones) == 1
    assert worker._sampling_interval() == 1.0
    assert sum('passageLine inválida' in r.getMessage() for r in caplog.records) == 1


SQUARE_POLY = [{'x': 0.4, 'y': 0.4}, {'x': 0.6, 'y': 0.4}, {'x': 0.6, 'y': 0.6}]


def test_a_line_that_becomes_invalid_replaces_the_previous_one(gw, monkeypatch):
    worker = make_worker(gw, monkeypatch, {'enableGuardian': True, 'guardianZones': [], 'passageLine': RAW_LINE})
    assert worker.rules.passage_line is not None
    worker._apply_zones({'enableGuardian': True, 'guardianZones': [], 'passageLine': {'from': 1}})
    assert worker.rules.passage_line is None


class FakePost:
    """Reemplaza `requests.post`: registra y responde con los estados dados."""

    def __init__(self, statuses):
        self.statuses, self.calls = list(statuses), []

    def __call__(self, url, json=None, headers=None, timeout=None, allow_redirects=True):
        self.calls.append({'url': url, 'json': json, 'headers': headers})
        status = self.statuses.pop(0) if len(self.statuses) > 1 else self.statuses[0]
        return SimpleNamespace(status_code=status)


def passage_worker(gw, monkeypatch, statuses, snapshot=False, dry_run=False):
    post = FakePost(statuses)
    monkeypatch.setattr(requests, 'post', post)
    monkeypatch.setattr(client.settings, 'LPR_SERVICE_API_KEY', 'svc_key')

    def no_anomaly(*a, **k):
        raise AssertionError('un paso NUNCA se envía por post_anomaly')

    monkeypatch.setattr(gw, 'post_anomaly', no_anomaly)
    worker = make_worker(gw, monkeypatch, {'enableGuardian': True, 'guardianZones': [], 'passageLine': RAW_LINE},
                         include_snapshot=snapshot, dry_run=dry_run)
    worker._passage_executor = _InlineExecutor()   # el envío real va en su hilo; aquí, síncrono
    return worker, post


class _InlineExecutor:
    """Ejecuta el envío en el acto (los tests no esperan hilos)."""

    def submit(self, fn, *args):
        fut = concurrent.futures.Future()
        try:
            fut.set_result(fn(*args))
        except Exception as exc:  # pragma: no cover
            fut.set_exception(exc)
        return fut

    def shutdown(self, wait=True):
        return None


def feed(worker, t, dets, frame=FRAME):
    """Un cuadro: `rules.update` y los eventos de foto al worker, como `_process_frame` sin YOLO."""
    worker.rules.update(t, dets, WH)
    for event in worker.rules.take_passage_events():
        worker._on_passage_event(frame, event)


def drive(worker, ys, t0=None, tid=1, flush=True):
    """Cuadros por `feed`, como `_process_frame` pero sin YOLO. El reloj de las reglas es
    `time.monotonic()` (como en el worker). Al final `flush` cierra las ventanas abiertas
    (equivale a esperar el 1,5 s de la ventana)."""
    t0 = time.monotonic() if t0 is None else t0
    for i, y in enumerate(ys):
        feed(worker, t0 + i * STEP, [(tid, person(y), 0.9)])
    if flush:
        worker._flush_passages()


def test_payload_matches_the_shared_contract(gw, monkeypatch):
    worker, post = passage_worker(gw, monkeypatch, [201], snapshot=True)
    drive(worker, ramp(300, 700, 21))
    assert len(post.calls) == 1
    call = post.calls[0]
    body = call['json']
    ingest = CONTRACT['ingest']
    assert call['url'] == 'http://backend.test/api/v1/pedestrian-passages'
    assert call['headers']['x-api-key'] == 'svc_key'
    assert set(body) <= set(ingest['keys'])                      # el backend rechaza claves extra
    assert set(ingest['required']) <= set(body)
    assert body['direction'] in ingest['directions'] and body['direction'] == 'entry'
    assert body['cameraId'] == 'cam-1'                            # sin el sufijo _guardia
    assert isinstance(body['crossedAt'], int) and not isinstance(body['crossedAt'], bool)
    assert abs(body['crossedAt'] - time.time() * 1000) < 5000     # ms epoch, del momento del cruce
    assert isinstance(body['trackId'], int) and 0 <= body['trackId'] <= 2147483647
    assert 0.0 <= body['confidence'] <= 1.0
    assert body['snapshot_jpeg_b64'] and not body['snapshot_jpeg_b64'].startswith('data:')
    assert body['snapshot_jpeg_b64'].startswith('/9j/')           # JPEG en base64


def test_payload_without_snapshot_omits_the_key(gw, monkeypatch):
    worker, post = passage_worker(gw, monkeypatch, [201], snapshot=False)
    drive(worker, ramp(300, 700, 21))
    assert 'snapshot_jpeg_b64' not in post.calls[0]['json']


def test_dry_run_sends_nothing_and_keeps_the_cooldown(gw, monkeypatch, caplog):
    worker, post = passage_worker(gw, monkeypatch, [201], snapshot=True, dry_run=True)
    with caplog.at_level('INFO'):
        drive(worker, ramp(300, 700, 21))
    assert post.calls == []
    logged = ' '.join(r.getMessage() for r in caplog.records)
    assert 'DRY RUN' in logged and 'pedestrian-passages' in logged
    assert '/9j/' not in logged                                   # la foto no se vuelca al log


def test_a_429_is_settled_and_the_photo_is_not_resent_every_frame(gw, monkeypatch):
    """429 = tope de ingesta del backend: reenviar la foto 5 veces por segundo lo agravaria."""
    worker, post = passage_worker(gw, monkeypatch, [429, 201])
    drive(worker, [440, 560] + [570 + 2 * i for i in range(20)])
    assert len(post.calls) == 1


def _decode(b64):
    import base64
    import cv2
    return cv2.imdecode(np.frombuffer(base64.b64decode(b64), dtype=np.uint8), cv2.IMREAD_COLOR)


def _gradient_hd():
    """1080p suave (se comprime bien, y a 1280 px pesa claramente menos)."""
    xs = np.linspace(0, 255, 1920, dtype=np.uint8)
    return np.repeat(np.tile(xs, (1080, 1))[:, :, None], 3, axis=2)


def _photo(gw, frame):
    decision = SimpleNamespace(track_id=3, direction='entry', conf=0.9, crossed_at=time.monotonic(), passage_id=1)
    return gw._PendingPhoto(decision, frame, (900.0, 400.0, 1000.0, 700.0), 0.9)


def test_the_passage_photo_is_sent_at_native_resolution_when_it_fits(gw, monkeypatch):
    worker, post = passage_worker(gw, monkeypatch, [201], snapshot=True)
    worker._send_passage(_photo(gw, _gradient_hd()))
    assert _decode(post.calls[0]['json']['snapshot_jpeg_b64']).shape[:2] == (1080, 1920)


def test_a_photo_over_the_backend_cap_is_dropped_but_the_passage_is_still_sent(gw, monkeypatch, caplog):
    """El backend responde 400 a una foto mas larga que su tope y un 400 no se reintenta:
    sin esto el paso se perderia entero. (El resguardo de tamaño compartido: test_evidence_images.)"""
    worker, post = passage_worker(gw, monkeypatch, [201], snapshot=True)
    monkeypatch.setattr(images, 'MAX_IMAGE_B64_CHARS', 10)
    with caplog.at_level('WARNING'):
        drive(worker, ramp(300, 700, 21))
    assert len(post.calls) == 1 and 'snapshot_jpeg_b64' not in post.calls[0]['json']
    assert post.calls[0]['json']['direction'] in ('entry', 'exit')
    assert any('sin foto' in r.getMessage() for r in caplog.records)


def test_the_passage_photo_is_hd_quality_90_by_default(gw, monkeypatch):
    worker, post = passage_worker(gw, monkeypatch, [201], snapshot=True)
    seen = []
    real = images._jpeg_bytes
    monkeypatch.setattr(images, '_jpeg_bytes', lambda bgr, quality: seen.append(quality) or real(bgr, quality))
    worker._send_passage(_photo(gw, _gradient_hd()))
    assert seen == [90]


def test_an_old_backend_that_rejects_the_hd_photo_still_gets_the_passage(gw, monkeypatch):
    """Backend sin actualizar: su tope es de 600.000 caracteres y responde 400. El paso se
    reenvia UNA vez sin la foto en vez de perderse."""
    worker, post = passage_worker(gw, monkeypatch, [400, 201], snapshot=True)
    drive(worker, ramp(300, 700, 21))
    assert len(post.calls) == 2
    assert 'snapshot_jpeg_b64' in post.calls[0]['json'] and 'snapshot_jpeg_b64' not in post.calls[1]['json']
    assert post.calls[1]['json']['direction'] == post.calls[0]['json']['direction']


def test_with_a_passage_line_the_motion_gate_looks_at_the_whole_frame(gw, monkeypatch):
    """Con zonas la compuerta solo cuenta movimiento DENTRO de ellas: una zona lejos de la
    puerta dejaria ciega la linea (nadie activaria el YOLO al cruzar)."""
    zone = {'points': [{'x': 0.0, 'y': 0.0}, {'x': 0.1, 'y': 0.0}, {'x': 0.1, 'y': 0.1}, {'x': 0.0, 'y': 0.1}],
            'type': 'intrusion'}
    seen = []

    def spy(frame, now, polygons):
        seen.append(len(polygons))
        return SimpleNamespace(run=False, motion=False, retained=False)

    with_line = make_worker(gw, monkeypatch, {'enableGuardian': True, 'guardianZones': [zone], 'passageLine': RAW_LINE})
    monkeypatch.setattr(with_line.pipeline.gate, 'check', spy)
    with_line.pipeline.process(FRAME, time.monotonic())
    without_line = make_worker(gw, monkeypatch, {'enableGuardian': True, 'guardianZones': [zone]})
    monkeypatch.setattr(without_line.pipeline.gate, 'check', spy)
    without_line.pipeline.process(FRAME, time.monotonic())
    assert seen == [0, 1]   # con linea: todo el cuadro; sin linea: solo la zona, como siempre


@pytest.mark.parametrize('status', [-1, 500, 503])
def test_not_delivered_is_redetected_while_the_person_is_still_in_view(gw, monkeypatch, status):
    """El envio ocurre ~1,5 s despues del cruce: no hay reenvio, el cooldown y el ancla vuelven y
    un cuadro posterior VUELVE A DETECTAR el cruce (con el instante de esa re-deteccion)."""
    worker, post = passage_worker(gw, monkeypatch, [status, 201])
    drive(worker, [440, 560] + [570 + i for i in range(20)])   # 4,4 s con la persona a la vista
    assert len(post.calls) == 2
    assert post.calls[1]['json']['crossedAt'] > post.calls[0]['json']['crossedAt']


def test_not_delivered_is_lost_if_the_person_is_gone(gw, monkeypatch):
    worker, post = passage_worker(gw, monkeypatch, [503])
    drive(worker, [440, 560])             # flush: se envia (falla) y la persona ya no esta
    assert len(post.calls) == 1
    feed(worker, time.monotonic() + 30.0, [])
    assert len(post.calls) == 1           # nada que re-detectar: el paso se pierde (documentado)


@pytest.mark.parametrize('status', [200, 201, -2])
def test_delivered_or_maybe_sent_keep_the_cooldown(gw, monkeypatch, status):
    worker, post = passage_worker(gw, monkeypatch, [status])
    drive(worker, ramp(300, 700, 21))
    assert len(post.calls) == 1


@pytest.mark.parametrize('status', [400, 401, 403])
def test_definitive_4xx_is_not_retried(gw, monkeypatch, status, caplog):
    worker, post = passage_worker(gw, monkeypatch, [status])
    with caplog.at_level('WARNING'):
        drive(worker, ramp(300, 700, 21))
    assert len(post.calls) == 1
    assert any('rechazado' in r.getMessage() for r in caplog.records)


def test_404_from_an_old_backend_warns_once_and_does_not_hammer(gw, monkeypatch, caplog):
    worker, post = passage_worker(gw, monkeypatch, [404])
    with caplog.at_level('WARNING'):
        drive(worker, ramp(300, 700, 21))                                  # entry
        drive(worker, [700.0] * 60 + ramp(700, 300, 21), t0=time.monotonic() + 5.0)           # exit tras el cooldown
    assert len(post.calls) == 2                                            # un POST por paso, sin reintentos
    assert sum('404' in r.getMessage() for r in caplog.records) == 1


def test_post_helper_builds_a_closed_dto_and_derives_the_api_root(monkeypatch):
    post = FakePost([201])
    monkeypatch.setattr(requests, 'post', post)
    status = client.post_pedestrian_passage(
        'http://b.test/api/v1/anomalies',
        {'cameraId': 'c', 'direction': 'exit', 'crossedAt': 1796420000000, 'trackId': None,
         'snapshot_jpeg_b64': None, 'extra': 'x'}, dry_run=False)
    assert status == 201
    assert post.calls[0]['url'] == 'http://b.test/api/v1/pedestrian-passages'
    assert post.calls[0]['json'] == {'cameraId': 'c', 'direction': 'exit', 'crossedAt': 1796420000000}


@pytest.mark.parametrize('status, settled', [(200, True), (201, True), (-2, True), (404, True), (400, True),
                                             (403, True), (-1, False), (500, False), (503, False),
                                             (408, False), (429, True)])
def test_passage_delivery_settled(status, settled):
    assert client.passage_delivery_settled(status) is settled


def test_replay_loads_and_validates_the_passage_line(tmp_path):
    from lpr.tools import guardian_replay as gr
    f = tmp_path / 'line.json'
    f.write_text(json.dumps(RAW_LINE), encoding='utf-8')
    assert gr.load_passage_line(str(f)) == LINE
    f.write_text(json.dumps({'passageLine': RAW_LINE, 'guardianZones': []}), encoding='utf-8')
    assert gr.load_passage_line(str(f)) == LINE
    f.write_text(json.dumps({'from': 1}), encoding='utf-8')
    with pytest.raises(ValueError):
        gr.load_passage_line(str(f))
    assert gr.load_passage_line(None) is None
    rules = gr.build_rules('current', [], 0.2, LINE)
    assert rules.passage_line == LINE and rules.config.hits_scale == pytest.approx(5.0)
    assert gr.build_rules('current', [], 1.0).passage_line is None


class _WalkingModel:
    """Una persona que avanza por la lista de `y` (pies) en cada `model.track`."""

    runtime = 'torch'

    def __init__(self, ys):
        self.ys = list(ys)

    def track(self, *a, **k):
        y = self.ys.pop(0)
        x1, y1, x2, y2 = person(y)
        box = SimpleNamespace(id=SimpleNamespace(item=lambda: 4), xyxy=np.array([[x1, y1, x2, y2]]),
                              conf=SimpleNamespace(item=lambda: 0.8))
        return [SimpleNamespace(boxes=[box])]


def test_end_to_end_through_process_frame_the_passage_goes_to_its_endpoint_only(gw, monkeypatch):
    post = FakePost([201])
    monkeypatch.setattr(requests, 'post', post)
    monkeypatch.setattr(client.settings, 'LPR_SERVICE_API_KEY', 'svc_key')
    monkeypatch.setattr(gw, 'fetch_camera_json', lambda *a, **k: {
        'enableGuardian': True, 'guardianZones': [], 'passageLine': RAW_LINE})
    worker = gw.GuardianWorker(make_cfg(dry_run=False), model=_WalkingModel([400, 450, 480, 540] + [600] * 9),
                               start_zones_thread=False)
    monkeypatch.setattr(worker.pipeline.gate, 'check',
                        lambda *a, **k: SimpleNamespace(run=True, motion=True, retained=False))
    base = time.monotonic()
    clock = iter([base + 0.2 * i for i in range(100)])  # 5 fps (el reloj real de Windows es grueso)
    monkeypatch.setattr(time, 'monotonic', lambda: next(clock))
    for _ in range(13):
        worker._process_frame(FRAME)
    worker._passage_executor.shutdown(wait=True)   # el envio va en su hilo
    assert [c['url'].rsplit('/', 1)[1] for c in post.calls] == ['pedestrian-passages']
    assert post.calls[0]['json']['direction'] == 'entry' and post.calls[0]['json']['trackId'] == 4


# ---------------------------------------------------------------------------
# Ventana de "mejor cuadro" para la foto del paso
# ---------------------------------------------------------------------------
from lpr.processor.guardian_rules import photo_quality  # noqa: E402


def crossing_then(rules, later, t0=100.0, step=STEP):
    """Cruce hacia abajo en t0+0,2 (id 1, caja de 160 px, conf 0,5) y luego `later`:
    lista de (dt desde t0, [(id, caja, conf)])."""
    events = []

    def push(t, dets):
        rules.update(t, dets, WH)
        events.extend(rules.take_passage_events())

    push(t0, [(1, person(440), 0.5)])
    push(t0 + step, [(1, person(560), 0.5)])
    for dt, dets in later:
        push(t0 + dt, dets)
    return events


def kinds(events):
    return [(e.kind, e.decision.passage_id) for e in events]


def test_photo_window_defaults():
    cfg = GuardianConfig()
    assert (cfg.pass_photo_window_seconds, cfg.pass_max_pending) == (1.5, 4)


def test_the_crossing_frame_is_the_first_candidate_and_a_clearly_better_one_replaces_it():
    rules = make()
    better = person(640, height=260.0)   # mas alto (mas cerca) y mas seguro
    events = crossing_then(rules, [(0.6, [(1, better, 0.9)]), (1.0, [(1, person(645, height=262.0), 0.9)]),
                                   (1.8, [(1, person(700), 0.99)])])
    assert kinds(events) == [('candidate', 1), ('candidate', 1), ('ready', 1)]
    assert events[0].bbox == person(560) and events[1].bbox == better    # 2 -> el mas alto
    # +1 % de altura no es "mejor" (5 % de histeresis); y despues de cerrar no hay candidatos
    assert rules.pending_passages == 0


def test_without_a_better_candidate_the_crossing_frame_is_used_and_the_passage_is_never_lost():
    rules = make()
    events = crossing_then(rules, [(0.6, [(1, person(570), 0.5)]), (1.8, [(1, person(600), 0.5)])])
    assert kinds(events) == [('candidate', 1), ('ready', 1)]
    assert events[0].bbox == person(560)


def test_the_passage_is_not_ready_before_the_window_closes_and_is_ready_once():
    rules = make()
    events = crossing_then(rules, [(1.6, [(1, person(570), 0.5)])])   # t0+0,2+1,5 = 1,7 s: aun abierta
    assert not any(e.kind == 'ready' for e in events) and rules.pending_passages == 1
    rules.update(101.8, [(1, person(570), 0.5)], WH)
    rules.update(102.5, [(1, person(570), 0.5)], WH)
    assert [e.kind for e in rules.take_passage_events()].count('ready') == 1


def test_a_lost_track_still_sends_the_passage_when_the_window_closes():
    rules = make()
    events = crossing_then(rules, [(0.6, []), (1.0, []), (2.0, [])])   # nadie a la vista
    assert kinds(events) == [('candidate', 1), ('ready', 1)]


def test_idle_frames_without_inference_close_the_window_too():
    rules = make()
    crossing_then(rules, [])
    rules.purge(103.0)                       # el pipeline solo purga cuando la compuerta no corre YOLO
    assert [e.kind for e in rules.take_passage_events()] == ['ready']


def test_flush_closes_every_open_window():
    rules = make()
    crossing_then(rules, [])
    rules.flush_passages()
    assert [e.kind for e in rules.take_passage_events()] == ['ready'] and rules.pending_passages == 0


def test_zero_window_sends_at_the_crossing_frame():
    rules = make(pass_photo_window_seconds=0.0)
    assert kinds(crossing_then(rules, [])) == [('candidate', 1), ('ready', 1)]


def test_the_window_follows_the_same_person_through_a_relink():
    def run(relink_seconds):
        rules = make(relink_seconds=relink_seconds)
        better = person(640, height=260.0)
        # el id 1 se pierde y reaparece como id 2 pegado a donde estaba, mas grande
        return crossing_then(rules, [(0.4, []), (0.8, [(2, better, 0.9)]), (1.8, [(2, better, 0.9)])])

    events = run(5.0)
    assert kinds(events) == [('candidate', 1), ('candidate', 1), ('ready', 1)]
    assert events[1].bbox == person(640, height=260.0)
    assert kinds(run(0.0)) == [('candidate', 1), ('ready', 1)]   # control: sin re-enlace es otro track


def test_pending_passages_are_capped_and_the_oldest_is_closed_first():
    rules = make(pass_max_pending=2)
    events = []
    for k, cx in enumerate((300.0, 500.0, 700.0)):
        t = 100.0 + k * 0.4
        rules.update(t, [(k + 1, person(440, cx), 0.9)], WH)
        rules.update(t + 0.2, [(k + 1, person(560, cx), 0.9)], WH)
        events += rules.take_passage_events()
    assert rules.pending_passages == 2
    assert [(e.kind, e.decision.passage_id) for e in events if e.kind == 'ready'] == [('ready', 1)]


def test_photo_quality_prefers_complete_and_unoccluded_then_size_times_confidence():
    full = photo_quality((400, 300, 440, 460), 0.9, [], WH)
    edge = photo_quality((400, 300, 440, 999), 0.9, [], WH)                    # toca el borde inferior
    covered = photo_quality((400, 300, 440, 460), 0.9, [(390, 300, 450, 460)], WH)
    both = photo_quality((0, 300, 40, 460), 0.9, [(0, 300, 60, 460)], WH)
    assert full[0] == 2 and edge[0] == 1 and covered[0] == 1 and both[0] == 0
    assert full > edge and full > covered      # una caja enorme pero cortada no gana a una completa
    assert photo_quality((400, 300, 440, 460), 0.9, [], WH)[1] > photo_quality((400, 300, 440, 460), 0.5, [], WH)[1]
    assert photo_quality((400, 200, 440, 460), 0.5, [], WH)[1] > photo_quality((400, 300, 440, 460), 0.5, [], WH)[1]


def test_a_better_but_occluded_frame_does_not_replace_a_clean_crossing_frame():
    rules = make()
    covered = person(640, height=260.0)
    other = (covered[0] - 5, covered[1], covered[2] + 5, covered[3])     # otra persona encima
    events = crossing_then(rules, [(0.6, [(1, covered, 0.95), (2, other, 0.9)])])
    assert [e.kind for e in events] == ['candidate']


def test_the_cooldown_still_counts_from_the_crossing_not_from_the_photo():
    rules = make()
    events = crossing_then(rules, [(1.8, [(1, person(570), 0.5)])])      # ventana cerrada a t0+1,7
    assert 'ready' in [e.kind for e in events]
    rules.update(104.0, [(1, person(300), 0.9)], WH)                      # vuelve a cruzar 3,8 s despues
    rules.update(104.2, [(1, person(300), 0.9)], WH)
    assert rules.take_passages() == []                                    # sigue en cooldown (10 s)


# -- worker -----------------------------------------------------------------
def marked(value):
    frame = np.zeros((1000, 1000, 3), dtype=np.uint8)
    frame[0, 0, 0] = value
    return frame


class _Recorder:
    """Sustituye `_snapshot_b64` para ver con que cuadro y caja se armo la foto."""

    def __init__(self):
        self.calls = []

    def __call__(self, frame, bbox, label, what):
        self.calls.append((int(frame[0, 0, 0]), tuple(bbox), label))
        return 'FOTO'


def photo_worker(gw, monkeypatch, statuses=(201,)):
    worker, post = passage_worker(gw, monkeypatch, list(statuses), snapshot=True)
    rec = _Recorder()
    monkeypatch.setattr(worker, '_snapshot_b64', rec)
    return worker, post, rec


def test_the_photo_is_the_best_frame_of_the_window_with_its_own_box(gw, monkeypatch):
    worker, post, rec = photo_worker(gw, monkeypatch)
    t0 = time.monotonic()
    better = person(640, height=260.0)
    feed(worker, t0, [(1, person(440), 0.5)], marked(10))
    feed(worker, t0 + 0.2, [(1, person(560), 0.5)], marked(20))      # cuadro del cruce
    assert post.calls == [] and worker.rules.pending_passages == 1    # no se envia al cruzar
    feed(worker, t0 + 0.6, [(1, better, 0.9)], marked(30))            # mejor cuadro
    feed(worker, t0 + 1.0, [(1, person(600), 0.4)], marked(40))       # peor
    assert post.calls == []
    feed(worker, t0 + 1.8, [(1, person(610), 0.4)], marked(50))       # cierra la ventana
    assert len(post.calls) == 1
    assert rec.calls == [(30, tuple(better), 'P-1 entry')]            # cuadro y caja del elegido
    assert worker._photos == {}


def test_without_a_better_frame_the_photo_is_the_crossing_one(gw, monkeypatch):
    worker, post, rec = photo_worker(gw, monkeypatch)
    t0 = time.monotonic()
    feed(worker, t0, [(1, person(440), 0.5)], marked(10))
    feed(worker, t0 + 0.2, [(1, person(560), 0.5)], marked(20))
    feed(worker, t0 + 2.0, [(1, person(570), 0.5)], marked(30))
    assert len(post.calls) == 1 and rec.calls[0][0] == 20 and rec.calls[0][1] == person(560)


def test_crossed_at_is_the_crossing_instant_not_the_photo_instant(gw, monkeypatch):
    worker, post, rec = photo_worker(gw, monkeypatch)
    t0 = time.monotonic()
    cross_t = t0 + 0.2

    def wall(mono):
        return (time.time() - (time.monotonic() - mono)) * 1000

    feed(worker, t0, [(1, person(440), 0.5)])
    feed(worker, cross_t, [(1, person(560), 0.5)])
    feed(worker, t0 + 0.8, [(1, person(640, height=260.0), 0.9)])   # la foto es de t0+0,8
    feed(worker, t0 + 2.0, [])
    sent = post.calls[0]['json']['crossedAt']
    assert abs(sent - wall(cross_t)) < 50
    assert abs(sent - wall(t0 + 0.8)) > 500


def test_a_lost_track_sends_the_passage_with_the_best_frame_so_far(gw, monkeypatch):
    worker, post, rec = photo_worker(gw, monkeypatch)
    t0 = time.monotonic()
    feed(worker, t0, [(1, person(440), 0.5)], marked(10))
    feed(worker, t0 + 0.2, [(1, person(560), 0.5)], marked(20))
    feed(worker, t0 + 0.6, [(1, person(640, height=260.0), 0.9)], marked(30))
    feed(worker, t0 + 0.8, [], marked(40))        # se pierde
    assert post.calls == []
    feed(worker, t0 + 2.0, [], marked(50))
    assert len(post.calls) == 1 and rec.calls[0][0] == 30


def test_shutdown_with_pending_passages_sends_them(gw, monkeypatch):
    worker, post, rec = photo_worker(gw, monkeypatch)
    t0 = time.monotonic()
    feed(worker, t0, [(1, person(440), 0.5)])
    feed(worker, t0 + 0.2, [(1, person(560), 0.5)])
    assert post.calls == []
    worker._flush_passages(wait=True)
    assert len(post.calls) == 1 and post.calls[0]['json']['direction'] == 'entry'
    assert worker.rules.pending_passages == 0


def test_a_disabled_guardian_flushes_pending_passages(gw, monkeypatch):
    worker, post, rec = photo_worker(gw, monkeypatch)
    t0 = time.monotonic()
    feed(worker, t0, [(1, person(440), 0.5)])
    feed(worker, t0 + 0.2, [(1, person(560), 0.5)])
    worker.guardian_enabled = False
    worker._process_frame(FRAME)
    assert len(post.calls) == 1


def test_one_frame_copy_per_pending_passage_and_the_copy_is_independent(gw, monkeypatch):
    worker, post, rec = photo_worker(gw, monkeypatch)
    t0 = time.monotonic()
    frame = marked(10)
    feed(worker, t0, [(1, person(440), 0.5)], frame)
    feed(worker, t0 + 0.2, [(1, person(560), 0.5)], frame)
    frame[0, 0, 0] = 99                                     # el captor reutiliza el buffer
    (photo,) = worker._photos.values()
    assert int(photo.frame[0, 0, 0]) == 10 and photo.frame is not frame
    for k in range(6):                                      # mejoras sucesivas reemplazan, no acumulan
        feed(worker, t0 + 0.4 + 0.1 * k, [(1, person(600 + 40 * k, height=200.0 + 40 * k), 0.9)], marked(k))
    assert len(worker._photos) == 1


def test_passage_sending_does_not_block_frame_processing(gw, monkeypatch):
    """El POST va en su propio hilo: un backend lento no frena los cuadros ni las anomalias."""
    import threading
    started, release = threading.Event(), threading.Event()

    def slow_post(url, payload, dry_run=True):
        started.set()
        release.wait(5.0)
        return 201

    monkeypatch.setattr(gw, 'post_pedestrian_passage', slow_post)
    monkeypatch.setattr(gw, 'fetch_camera_json', lambda *a, **k: {
        'enableGuardian': True, 'guardianZones': [], 'passageLine': RAW_LINE})
    worker = gw.GuardianWorker(make_cfg(), model=_WalkingModel([]), start_zones_thread=False)
    t0 = time.monotonic()
    feed(worker, t0, [(1, person(440), 0.5)])
    feed(worker, t0 + 0.2, [(1, person(560), 0.5)])
    t_close = time.monotonic()
    started_at = time.perf_counter()
    feed(worker, t_close + 5.0, [])                        # cierra la ventana: el envio queda en su hilo
    assert time.perf_counter() - started_at < 1.0          # no esperó al POST bloqueado
    assert started.wait(2.0)
    release.set()
    worker._passage_executor.shutdown(wait=True)


def test_a_frame_arriving_after_the_deadline_cannot_become_the_photo():
    rules = make()
    # el primer cuadro tras la ventana llega tarde (YOLO no corrio): ya no es "dentro de la ventana"
    events = crossing_then(rules, [(3.0, [(1, person(640, height=260.0), 0.9)])])
    assert kinds(events) == [('candidate', 1), ('ready', 1)]
    assert events[0].bbox == person(560)


def test_the_anomaly_photo_is_the_annotated_full_frame_in_hd_quality_90(gw, monkeypatch):
    """Anomalía: mismo cuadro completo anotado, resolución nativa y calidad 90 (antes q70)."""
    sent = []
    monkeypatch.setattr(gw, 'post_anomaly', lambda url, payload, dry_run=True: sent.append(payload) or 201)
    worker = make_worker(gw, monkeypatch, {'enableGuardian': True, 'guardianZones': []}, include_snapshot=True)
    seen = []
    real = images._jpeg_bytes
    monkeypatch.setattr(images, '_jpeg_bytes', lambda bgr, q: seen.append((q, bgr.shape[:2])) or real(bgr, q))
    decision = SimpleNamespace(type='loitering', bbox=(900.0, 400.0, 1000.0, 700.0), conf=0.8,
                               duration_seconds=12.0, track_id=3, zone_index=0)
    worker._trigger_anomaly(_gradient_hd(), decision)
    assert seen == [(90, (1080, 1920))]
    assert _decode(sent[0]['meta']['snapshot_jpeg_b64']).shape[:2] == (1080, 1920)
