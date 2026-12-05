"""Bitácora peatonal del Guardián: línea de paso, regla de cruce, muestreo y envío.

Sin red ni pesos. La geometría usa un cuadro de 1000x1000 y la línea horizontal
y=0.5 con `exitSide='left'`: mirando de `from` (0.2) a `to` (0.8) la izquierda es
ARRIBA, así que cruzar de abajo hacia arriba es `exit` y de arriba hacia abajo,
`entry`. El margen anti-ruido es 2 % de la diagonal = ~28 px.
"""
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
    return worker, post


def drive(worker, ys, t0=None, tid=1):
    """Cuadros por `rules.update` + `_trigger_passage`, como `_process_frame` pero sin YOLO.
    El reloj de las reglas es `time.monotonic()` (como en el worker)."""
    t0 = time.monotonic() if t0 is None else t0
    for i, y in enumerate(ys):
        t = t0 + i * STEP
        worker.rules.update(t, [(tid, person(y), 0.9)], WH)
        for p in worker.rules.take_passages():
            worker._trigger_passage(FRAME, p)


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
    now = time.monotonic()
    worker.rules.update(now, [(1, person(440), 0.9)], WH)
    worker.rules.update(now + 0.2, [(1, person(560), 0.9)], WH)
    for p in worker.rules.take_passages():
        worker._trigger_passage(FRAME, p)
    drive(worker, [570, 580, 590, 600], t0=now + 0.4)
    assert len(post.calls) == 1


def test_an_hd_frame_is_downscaled_for_the_passage_photo(gw, monkeypatch):
    import base64
    import cv2
    worker, post = passage_worker(gw, monkeypatch, [201], snapshot=True)
    hd = np.zeros((1080, 1920, 3), dtype=np.uint8)
    decision = SimpleNamespace(track_id=3, direction='entry', bbox=(900.0, 400.0, 1000.0, 700.0),
                               conf=0.9, crossed_at=time.monotonic())
    worker._trigger_passage(hd, decision)
    raw = base64.b64decode(post.calls[0]['json']['snapshot_jpeg_b64'])
    photo = cv2.imdecode(np.frombuffer(raw, dtype=np.uint8), cv2.IMREAD_COLOR)
    assert photo.shape[:2] == (720, 1280)


def test_a_photo_over_the_backend_cap_is_dropped_but_the_passage_is_still_sent(gw, monkeypatch, caplog):
    """El backend responde 400 a una foto mas larga que su tope y un 400 no se reintenta:
    sin esto el paso se perderia entero."""
    worker, post = passage_worker(gw, monkeypatch, [201], snapshot=True)
    monkeypatch.setattr(gw, 'PASSAGE_SNAPSHOT_MAX_CHARS', 10)
    with caplog.at_level('WARNING'):
        drive(worker, ramp(300, 700, 21))
    assert len(post.calls) == 1 and 'snapshot_jpeg_b64' not in post.calls[0]['json']
    assert post.calls[0]['json']['direction'] in ('entry', 'exit')
    assert any('sin foto' in r.getMessage() for r in caplog.records)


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
def test_not_delivered_returns_the_cooldown_so_the_next_frame_retries(gw, monkeypatch, status):
    worker, post = passage_worker(gw, monkeypatch, [status, 201])
    now = time.monotonic()
    worker.rules.update(now, [(1, person(440), 0.9)], WH)
    worker.rules.update(now + 0.2, [(1, person(560), 0.9)], WH)
    for p in worker.rules.take_passages():
        worker._trigger_passage(FRAME, p)
    assert len(post.calls) == 1
    drive(worker, [570, 580, 590, 600], t0=now + 0.4)
    assert len(post.calls) == 2   # reintento entregado; después manda el cooldown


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
    worker = gw.GuardianWorker(make_cfg(dry_run=False), model=_WalkingModel([400, 450, 480, 540, 600, 620]),
                               start_zones_thread=False)
    monkeypatch.setattr(worker.pipeline.gate, 'check',
                        lambda *a, **k: SimpleNamespace(run=True, motion=True, retained=False))
    base = time.monotonic()
    clock = iter([base + 0.2 * i for i in range(100)])  # 5 fps (el reloj real de Windows es grueso)
    monkeypatch.setattr(time, 'monotonic', lambda: next(clock))
    for _ in range(6):
        worker._process_frame(FRAME)
    assert [c['url'].rsplit('/', 1)[1] for c in post.calls] == ['pedestrian-passages']
    assert post.calls[0]['json']['direction'] == 'entry' and post.calls[0]['json']['trackId'] == 4
