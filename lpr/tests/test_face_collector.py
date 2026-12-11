"""Modulo de rostro del Guardian, nivel `bestshot` (Fase 2): `FaceCollector`, su enganche en el worker
y el contrato de `contracts/pedestrian-passage.json`. Sin pesos ni onnxruntime: detectores falsos."""
import base64
import logging
import threading
import time
from types import SimpleNamespace

import cv2
import numpy as np
import pytest
import requests
from face_doubles import frontal_landmarks
from test_gate_safety import FakeModel as GateModel
from test_gate_safety import FakeSubtractor, GATE_ZONE, INSIDE, guardian_module  # noqa: F401  (fixture)
from test_gate_safety import make_worker as make_gate_worker
from test_guardian_passage import (  # noqa: F401  (gw es un fixture)
    CONTRACT,
    RAW_LINE,
    FakePost,
    drive,
    gw,
    make_worker,
    passage_worker,
    ramp,
)

from lpr.api import client
from lpr.face.align import align_face
from lpr.face.detector import FaceDetection
from lpr.face.models import FaceModelsUnavailable
from lpr.face.quality import compute_quality
from lpr.processor import face_collector as fc
from lpr.processor import guardian_pipeline as gp
from lpr.processor.face_collector import FaceCollector, FaceShot, encode_face_crop, min_face_mode, parse_face_mode

RNG = np.random.default_rng(3)
# Ruido: el Laplaciano del recorte alineado es alto (nitido) y la calidad la manda el tamano del rostro.
FRAME = RNG.integers(0, 255, (720, 1280, 3), dtype=np.uint8)
PERSON = (400.0, 100.0, 700.0, 700.0)


def face_at(width, score=0.95, center=(550.0, 220.0)):
    """Un rostro frontal DENTRO de la caja de la persona, en coordenadas del cuadro."""
    cx, cy = center
    return FaceDetection(box=(cx - width / 2, cy - width / 2, cx + width / 2, cy + width / 2), score=score,
                         landmarks=frontal_landmarks(center, width))


class QueueDetector:
    """Responde con la lista de rostros dada para cada llamada (la ultima se repite)."""

    def __init__(self, *per_call):
        self.per_call = list(per_call)
        self.calls = []
        self.threads = []

    def detect_in_box(self, frame, box, margin, min_score):
        self.calls.append((tuple(box), frame))
        self.threads.append(threading.current_thread().name)
        faces = self.per_call.pop(0) if len(self.per_call) > 1 else (self.per_call[0] if self.per_call else [])
        return list(faces)


def make_collector(detector, **kw):
    kw.setdefault('min_quality', 0.0)
    return FaceCollector(lambda: detector, name='t', **kw)


def run_one(collector, now, tracks, frame=FRAME):
    """Ofrece un cuadro y espera a que el hilo propio termine."""
    assert collector.submit(frame, now, tracks) is True
    collector._future.result(timeout=5)


def decode_jpeg(data):
    return cv2.imdecode(np.frombuffer(data, dtype=np.uint8), cv2.IMREAD_COLOR)


# ---------------------------------------------------------------------------
# Niveles
# ---------------------------------------------------------------------------
@pytest.mark.parametrize('global_mode, camera_mode, expected', [
    ('off', 'off', 'off'), ('off', 'bestshot', 'off'), ('bestshot', 'off', 'off'),
    ('bestshot', 'bestshot', 'bestshot'), ('bestshot', 'inventado', 'off'), ('inventado', 'bestshot', 'off'),
    ('shadow', 'bestshot', 'bestshot'), ('bestshot', 'shadow', 'bestshot'), ('shadow', 'shadow', 'shadow'),
    ('shadow', 'off', 'off'), ('off', 'shadow', 'off'), ('shadow', 'inventado', 'off'),
])
def test_effective_level_is_the_minimum_of_global_and_camera(global_mode, camera_mode, expected):
    assert min_face_mode(global_mode, camera_mode) == expected


def test_parse_face_mode_only_knows_the_contract_levels():
    assert parse_face_mode('off') == 'off' and parse_face_mode('bestshot') == 'bestshot'
    assert parse_face_mode('shadow') == 'shadow'
    for raw in ('identify', 'BESTSHOT', 'SHADOW', '', None, 1, True):
        assert parse_face_mode(raw) is None
    assert list(fc.FACE_MODES) == CONTRACT['workerConfig']['faceModes']


def test_levels_are_ordered_and_shadow_includes_bestshot():
    assert fc.FACE_MODES == ('off', 'bestshot', 'shadow')
    at_least = fc.face_mode_at_least
    assert at_least('shadow', 'bestshot') and at_least('shadow', 'shadow') and at_least('bestshot', 'bestshot')
    assert not at_least('bestshot', 'shadow') and not at_least('off', 'bestshot')
    assert not at_least('inventado', 'bestshot') and at_least('inventado', 'off')    # desconocido = off


def test_settings_default_is_off_and_an_unknown_level_falls_back_to_off():
    from lpr.settings import Settings
    assert Settings.model_fields['LPR_FACE_MODE'].default == 'off'
    assert Settings(LPR_FACE_MODE='bestshot').LPR_FACE_MODE == 'bestshot'
    assert Settings(LPR_FACE_MODE=' Shadow ').LPR_FACE_MODE == 'shadow'
    # A typo must not stop the worker (see test_face_mode_setting.py): it falls back to `off`.
    assert Settings(LPR_FACE_MODE='identify').LPR_FACE_MODE == 'off'


# ---------------------------------------------------------------------------
# FaceCollector
# ---------------------------------------------------------------------------
def test_keeps_the_best_face_of_a_track_as_a_jpeg_of_the_original_frame():
    small, big = face_at(40, score=0.8), face_at(90, score=0.95)
    detector = QueueDetector([small], [big], [small])
    collector = make_collector(detector)
    for i in range(3):
        run_one(collector, 10.0 + i, [(1, PERSON, 0.9)])

    shot = collector.take(1)

    big_quality = compute_quality(big.landmarks, big.score, align_face(FRAME, big.landmarks)).score
    assert isinstance(shot, FaceShot)
    assert shot.quality == pytest.approx(big_quality)
    image = decode_jpeg(shot.jpeg)
    assert max(image.shape[:2]) <= fc.FACE_CROP_MAX_SIDE
    # recorte del cuadro ORIGINAL con margen (no el alineado de 112 px): del tamano del rostro grande + margen
    assert image.shape[0] > 90 and image.shape[1] > 90
    assert base64.b64decode(shot.b64()) == shot.jpeg


def test_take_frees_the_track_and_an_unknown_track_has_no_face():
    collector = make_collector(QueueDetector([face_at(80)]))
    run_one(collector, 1.0, [(7, PERSON, 0.9)])
    assert collector.pending_tracks() == 1

    assert collector.take(7) is not None
    assert collector.pending_tracks() == 0
    assert collector.take(7) is None and collector.take(99) is None


def test_faces_below_the_minimum_quality_are_not_candidates():
    collector = make_collector(QueueDetector([face_at(12, score=0.5)]), min_quality=0.9)
    run_one(collector, 1.0, [(1, PERSON, 0.9)])
    assert collector.take(1) is None


def test_a_face_outside_the_person_box_is_not_that_persons_face():
    neighbour = face_at(80, center=(900.0, 220.0))     # fuera de PERSON (x 400..700)
    collector = make_collector(QueueDetector([neighbour]))
    run_one(collector, 1.0, [(1, PERSON, 0.9)])
    assert collector.take(1) is None


def test_no_face_found_leaves_no_candidates_but_does_not_disable():
    collector = make_collector(QueueDetector([]))
    run_one(collector, 1.0, [(1, PERSON, 0.9)])
    assert collector.take(1) is None and collector.disabled is False


def test_crop_is_capped_at_320_px_and_never_upscaled():
    big = encode_face_crop(FRAME, (100.0, 100.0, 700.0, 700.0))
    assert max(decode_jpeg(big).shape[:2]) == fc.FACE_CROP_MAX_SIDE
    small = encode_face_crop(FRAME, (100.0, 100.0, 140.0, 140.0))
    side = max(decode_jpeg(small).shape[:2])
    assert side <= 40 * (1 + 2 * fc.FACE_CROP_MARGIN) + 1 and side < fc.FACE_CROP_MAX_SIDE
    assert encode_face_crop(FRAME, (5000.0, 5000.0, 5010.0, 5010.0)) is None   # fuera del cuadro: recorte vacio


def test_busy_frames_are_dropped_never_queued_or_waited_for():
    started, release = threading.Event(), threading.Event()

    class Blocking:
        def __init__(self):
            self.calls = 0

        def detect_in_box(self, frame, box, margin, min_score):
            self.calls += 1
            started.set()
            release.wait(5.0)
            return [face_at(80)]

    detector = Blocking()
    collector = make_collector(detector)
    t0 = time.perf_counter()
    assert collector.submit(FRAME, 1.0, [(1, PERSON, 0.9)]) is True
    assert started.wait(2.0) and collector.busy
    # con un trabajo en curso, los cuadros nuevos se descartan al instante
    assert [collector.submit(FRAME, 1.2 + i, [(1, PERSON, 0.9)]) for i in range(5)] == [False] * 5
    assert time.perf_counter() - t0 < 1.0
    release.set()
    collector._future.result(timeout=5)
    assert detector.calls == 1
    assert collector.submit(FRAME, 3.0, [(1, PERSON, 0.9)]) is True    # libre otra vez
    collector._future.result(timeout=5)
    assert detector.calls == 2


def test_the_accepted_frame_is_a_private_copy():
    seen = {}
    release = threading.Event()

    class Peek:
        def detect_in_box(self, frame, box, margin, min_score):
            release.wait(5.0)
            seen['pixel'] = int(frame[0, 0, 0])
            return []

    collector = make_collector(Peek())
    frame = np.full((100, 100, 3), 10, dtype=np.uint8)
    assert collector.submit(frame, 1.0, [(1, (0.0, 0.0, 50.0, 50.0), 0.9)])
    frame[0, 0, 0] = 99                       # el captor reutiliza su buffer
    release.set()
    collector._future.result(timeout=5)
    assert seen['pixel'] == 10


def test_nothing_to_do_without_people_or_after_shutdown():
    detector = QueueDetector([face_at(80)])
    collector = make_collector(detector)
    assert collector.submit(FRAME, 1.0, []) is False and detector.calls == []
    collector.shutdown()
    assert collector.submit(FRAME, 1.0, [(1, PERSON, 0.9)]) is False


def test_only_the_largest_people_of_a_frame_are_looked_at():
    detector = QueueDetector([])
    collector = make_collector(detector)
    people = [(i, (0.0, 0.0, 10.0 * (i + 1), 10.0 * (i + 1)), 0.9) for i in range(7)]
    run_one(collector, 1.0, people)
    assert len(detector.calls) == fc.MAX_PEOPLE_PER_FRAME
    assert [c[0][2] for c in detector.calls] == [70.0, 60.0, 50.0, 40.0]   # las mas grandes primero


def test_head_fraction_limits_the_search_region_to_the_top_of_the_person():
    detector = QueueDetector([])
    collector = make_collector(detector, head_fraction=0.5)
    run_one(collector, 1.0, [(1, (100.0, 100.0, 200.0, 500.0), 0.9)])
    assert detector.calls[0][0] == (100.0, 100.0, 200.0, 300.0)


def test_idle_tracks_are_expired_so_memory_is_bounded():
    collector = make_collector(QueueDetector([face_at(80)]))
    run_one(collector, 1.0, [(1, PERSON, 0.9)])
    assert collector.pending_tracks() == 1
    run_one(collector, 1.0 + 60.0, [(2, PERSON, 0.9)])    # el track 1 lleva 60 s sin verse
    assert collector.pending_tracks() == 1 and collector.take(1) is None


def test_a_frame_without_people_also_expires_idle_tracks():
    collector = make_collector(QueueDetector([face_at(80)]))
    run_one(collector, 1.0, [(1, PERSON, 0.9)])
    assert collector.pending_tracks() == 1
    assert collector.submit(FRAME, 1.0 + 5.0, []) is False       # aun no vence: se conserva
    assert collector.pending_tracks() == 1
    assert collector.submit(FRAME, 1.0 + 60.0, []) is False      # nadie mas aparece, pero el track vencio
    assert collector.pending_tracks() == 0 and collector.take(1) is None


def test_an_empty_frame_never_blocks_on_the_collector_lock():
    collector = make_collector(QueueDetector([face_at(80)]))
    run_one(collector, 1.0, [(1, PERSON, 0.9)])
    with collector._lock:                                        # el hilo propio esta dentro de una seccion
        t0 = time.perf_counter()
        assert collector.submit(FRAME, 1.0 + 60.0, []) is False
        assert time.perf_counter() - t0 < 0.5
    assert collector.pending_tracks() == 1                       # se omitio; el siguiente cuadro lo hace


def test_a_frame_without_people_also_expires_idle_tracks():
    collector = make_collector(QueueDetector([face_at(80)]))
    run_one(collector, 1.0, [(1, PERSON, 0.9)])
    assert collector.pending_tracks() == 1
    assert collector.submit(FRAME, 1.0 + 5.0, []) is False       # aun no vence: se conserva
    assert collector.pending_tracks() == 1
    assert collector.submit(FRAME, 1.0 + 60.0, []) is False      # nadie mas aparece, pero el track vencio
    assert collector.pending_tracks() == 0 and collector.take(1) is None


def test_an_empty_frame_never_blocks_on_the_collector_lock():
    collector = make_collector(QueueDetector([face_at(80)]))
    run_one(collector, 1.0, [(1, PERSON, 0.9)])
    with collector._lock:                                        # el hilo propio esta dentro de una seccion
        t0 = time.perf_counter()
        assert collector.submit(FRAME, 1.0 + 60.0, []) is False
        assert time.perf_counter() - t0 < 0.5
    assert collector.pending_tracks() == 1                       # se omitio; el siguiente cuadro lo hace


def test_reset_releases_every_candidate():
    collector = make_collector(QueueDetector([face_at(80)]))
    run_one(collector, 1.0, [(1, PERSON, 0.9), (2, (0.0, 0.0, 600.0, 600.0), 0.9)])
    collector.reset()
    assert collector.pending_tracks() == 0


class Clock:
    """Reloj manual para la espera de reintento."""

    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


def test_missing_weights_warn_once_and_pause_the_collector(caplog):
    calls = []
    clock = Clock()

    def loader():
        calls.append(1)
        raise FaceModelsUnavailable('face models directory not found: /nope')

    collector = FaceCollector(loader, name='t', clock=clock, retry_seconds=30.0)
    with caplog.at_level(logging.WARNING):
        assert collector.submit(FRAME, 1.0, [(1, PERSON, 0.9)]) is True
        collector._future.result(timeout=5)
        assert collector.disabled is True
        # en pausa: no vuelve a intentar ni a avisar
        assert collector.submit(FRAME, 2.0, [(1, PERSON, 0.9)]) is False
    warnings = [r for r in caplog.records if r.levelno == logging.WARNING and '[FACE]' in r.getMessage()]
    assert len(warnings) == 1 and 'face models directory not found' in warnings[0].getMessage()
    assert calls == [1]
    assert collector.take(1) is None


def test_the_collector_retries_after_the_wait_when_the_weights_appear_later():
    clock = Clock()
    detector = QueueDetector([face_at(80)])
    state = {'mounted': False, 'calls': 0}

    def loader():
        state['calls'] += 1
        if not state['mounted']:
            raise FaceModelsUnavailable('sin pesos')
        return detector

    collector = FaceCollector(loader, name='t', min_quality=0.0, clock=clock, retry_seconds=30.0)
    run_one(collector, 1.0, [(1, PERSON, 0.9)])
    assert collector.disabled is True and collector.take(1) is None
    state['mounted'] = True
    clock.now += 29.0
    assert collector.submit(FRAME, 2.0, [(1, PERSON, 0.9)]) is False        # aun dentro de la espera
    assert state['calls'] == 1
    clock.now += 2.0                                                          # vencio: reintenta, ya no es definitivo
    run_one(collector, 3.0, [(1, PERSON, 0.9)])
    assert collector.disabled is False and state['calls'] == 2
    assert collector.take(1) is not None


def test_a_loader_failing_with_any_other_error_is_paused_not_final_and_warns_once(caplog):
    calls = []
    clock = Clock()

    def loader():
        calls.append(1)
        raise RuntimeError('onnxruntime roto')

    collector = FaceCollector(loader, name='t', clock=clock, retry_seconds=30.0)
    with caplog.at_level(logging.WARNING):
        assert collector.submit(FRAME, 1.0, [(1, PERSON, 0.9)]) is True
        collector._future.result(timeout=5)
        assert collector.disabled is True
        assert collector.submit(FRAME, 2.0, [(1, PERSON, 0.9)]) is False     # no reconstruye la sesion en cada cuadro
    warnings = [r for r in caplog.records if r.levelno == logging.WARNING and '[FACE]' in r.getMessage()]
    assert len(warnings) == 1 and 'onnxruntime roto' in warnings[0].getMessage()
    assert calls == [1] and collector.take(1) is None
    clock.now += 31.0
    assert collector.disabled is False                                        # tras la espera se reintenta


def test_weights_are_loaded_lazily_in_the_collector_thread_and_only_once():
    loads = []

    def loader():
        loads.append(threading.current_thread().name)
        return QueueDetector([])

    collector = FaceCollector(loader, name='cam9', min_quality=0.0)
    assert loads == []                                     # construir no carga nada
    run_one(collector, 1.0, [(1, PERSON, 0.9)])
    run_one(collector, 2.0, [(1, PERSON, 0.9)])
    assert loads == [loads[0]] and loads[0].startswith('face-cam9')


def test_a_detector_exception_is_logged_and_never_breaks_anything(caplog):
    class Boom:
        def detect_in_box(self, *a, **k):
            raise RuntimeError('onnx exploto')

    collector = make_collector(Boom())
    with caplog.at_level(logging.ERROR):
        for i in range(3):
            run_one(collector, float(i), [(1, PERSON, 0.9)])
    assert collector.disabled is False                    # un fallo de inferencia no apaga el modulo
    assert collector.take(1) is None
    # tope de frecuencia: UN registro aunque falle en cada cuadro
    assert sum('[FACE]' in r.getMessage() for r in caplog.records) == 1


# ---------------------------------------------------------------------------
# Enganche en el worker
# ---------------------------------------------------------------------------
class StubCollector:
    """Colector falso para probar el payload del paso."""

    def __init__(self, shot=None):
        self.shot, self.taken, self.resets, self.submits = shot, [], 0, []

    def take(self, track_id):
        self.taken.append(track_id)
        return self.shot

    def submit(self, frame, now, tracks):
        self.submits.append((now, list(tracks)))
        return True

    def reset(self):
        self.resets += 1

    def shutdown(self):
        pass


SHOT = FaceShot(jpeg=b'\xff\xd8\xff\xe0face', quality=0.4321)


def passage_with_face(gw, monkeypatch, statuses=(201,), shot=SHOT, global_mode='bestshot', camera_mode='bestshot'):
    monkeypatch.setattr(gw.settings, 'LPR_FACE_MODE', global_mode)
    worker, post = passage_worker(gw, monkeypatch, list(statuses), snapshot=True)
    worker._apply_face_mode(camera_mode)
    worker._face_collector = StubCollector(shot)
    return worker, post


def test_passage_carries_the_best_face_and_its_quality(gw, monkeypatch):
    worker, post = passage_with_face(gw, monkeypatch)
    drive(worker, ramp(300, 700, 21))
    body = post.calls[0]['json']
    assert body['face_jpeg_b64'] == SHOT.b64() and body['face_quality'] == pytest.approx(0.4321)
    assert set(body) <= set(CONTRACT['ingest']['keys'])               # el backend rechaza claves extra
    assert worker._face_collector.taken == [1]                         # el track del paso


def test_passage_without_a_face_is_sent_as_always(gw, monkeypatch):
    worker, post = passage_with_face(gw, monkeypatch, shot=None)
    drive(worker, ramp(300, 700, 21))
    body = post.calls[0]['json']
    assert 'face_jpeg_b64' not in body and 'face_quality' not in body and body['direction'] == 'entry'


@pytest.mark.parametrize('global_mode, camera_mode', [('off', 'bestshot'), ('bestshot', 'off'), ('off', 'off')])
def test_passage_has_no_face_unless_both_levels_allow_it(gw, monkeypatch, global_mode, camera_mode):
    worker, post = passage_with_face(gw, monkeypatch, global_mode=global_mode, camera_mode=camera_mode)
    drive(worker, ramp(300, 700, 21))
    body = post.calls[0]['json']
    assert 'face_jpeg_b64' not in body and 'face_quality' not in body
    assert worker.face_mode == 'off'


def test_effective_mode_follows_the_zones_pull(gw, monkeypatch):
    monkeypatch.setattr(gw.settings, 'LPR_FACE_MODE', 'bestshot')
    worker = make_worker(gw, monkeypatch, {'enableGuardian': True, 'guardianZones': [], 'faceMode': 'bestshot'})
    assert worker.face_mode == 'bestshot'
    stub = worker._face_collector = StubCollector()
    worker._apply_zones({'enableGuardian': True, 'guardianZones': [], 'faceMode': 'off'})
    assert worker.face_mode == 'off' and stub.resets == 1          # al apagarse suelta los candidatos
    worker._apply_zones({'enableGuardian': True, 'guardianZones': []})   # backend viejo: sin la clave
    assert worker.face_mode == 'off'
    monkeypatch.setattr(gw.settings, 'LPR_FACE_MODE', 'off')           # techo global
    worker._apply_zones({'enableGuardian': True, 'guardianZones': [], 'faceMode': 'bestshot'})
    assert worker.face_mode == 'off'


def test_unknown_face_mode_is_off_with_one_warning_per_value(gw, monkeypatch, caplog):
    monkeypatch.setattr(gw.settings, 'LPR_FACE_MODE', 'bestshot')
    worker = make_worker(gw, monkeypatch, {'enableGuardian': True, 'guardianZones': []})
    with caplog.at_level(logging.WARNING):
        for _ in range(3):
            worker._apply_zones({'enableGuardian': True, 'guardianZones': [], 'faceMode': 'identify'})
        worker._apply_zones({'enableGuardian': True, 'guardianZones': [], 'faceMode': 'raro'})
    assert worker.face_mode == 'off'
    warnings = [r.getMessage() for r in caplog.records if 'faceMode desconocido' in r.getMessage()]
    assert len(warnings) == 2 and "'identify'" in warnings[0] and "'raro'" in warnings[1]
    # un valor valido borra la memoria del invalido (vuelve a avisar si reaparece)
    worker._apply_zones({'enableGuardian': True, 'guardianZones': [], 'faceMode': 'bestshot'})
    assert worker.face_mode == 'bestshot'


def test_absent_face_mode_is_off_without_a_warning(gw, monkeypatch, caplog):
    monkeypatch.setattr(gw.settings, 'LPR_FACE_MODE', 'bestshot')
    with caplog.at_level(logging.WARNING):
        worker = make_worker(gw, monkeypatch, {'enableGuardian': True, 'guardianZones': []})
    assert worker.face_mode == 'off'
    assert not [r for r in caplog.records if 'faceMode' in r.getMessage()]


def test_a_failing_collector_never_breaks_the_passage(gw, monkeypatch):
    worker, post = passage_with_face(gw, monkeypatch)

    def boom(track_id):
        raise RuntimeError('colector roto')

    worker._face_collector.take = boom
    drive(worker, ramp(300, 700, 21))
    assert len(post.calls) == 1 and 'face_jpeg_b64' not in post.calls[0]['json']


def test_frames_are_offered_with_their_person_tracks_only_when_the_level_is_on(gw, monkeypatch):
    stub = StubCollector()
    worker = make_worker(gw, monkeypatch, {'enableGuardian': True, 'guardianZones': [], 'passageLine': RAW_LINE})
    worker._face_collector = stub
    result = SimpleNamespace(person_tracks=[(1, PERSON, 0.9)])
    worker._offer_faces(FRAME, 5.0, result)
    assert stub.submits == []                                    # nivel off
    monkeypatch.setattr(gw.settings, 'LPR_FACE_MODE', 'bestshot')
    worker._apply_face_mode('bestshot')
    worker._offer_faces(FRAME, 5.0, result)
    worker._offer_faces(FRAME, 6.0, SimpleNamespace(person_tracks=[]))   # sin personas tambien: expira
    assert stub.submits == [(5.0, [(1, PERSON, 0.9)]), (6.0, [])]


def test_without_a_passage_line_no_frame_is_offered_and_candidates_are_released(gw, monkeypatch):
    monkeypatch.setattr(gw.settings, 'LPR_FACE_MODE', 'bestshot')
    worker = make_worker(gw, monkeypatch, {'enableGuardian': True, 'guardianZones': [], 'faceMode': 'bestshot'})
    assert worker.rules.passage_line is None and worker.face_mode == 'bestshot'
    result = SimpleNamespace(person_tracks=[(1, PERSON, 0.9)])
    worker._offer_faces(FRAME, 5.0, result)
    assert worker._face_collector is None                        # sin linea nunca hay paso: ni se crea
    stub = worker._face_collector = StubCollector()
    worker._apply_zones({'enableGuardian': True, 'guardianZones': [], 'faceMode': 'bestshot',
                         'passageLine': RAW_LINE})
    worker._offer_faces(FRAME, 6.0, result)
    assert stub.submits == [(6.0, [(1, PERSON, 0.9)])] and stub.resets == 0
    # la linea se quita en caliente: se sueltan los candidatos y se deja de ofrecer
    worker._apply_zones({'enableGuardian': True, 'guardianZones': [], 'faceMode': 'bestshot'})
    assert stub.resets == 1
    worker._offer_faces(FRAME, 7.0, result)
    assert len(stub.submits) == 1


def test_face_never_creates_the_collector_when_the_level_is_off(gw, monkeypatch):
    worker = make_worker(gw, monkeypatch, {'enableGuardian': True, 'guardianZones': []})
    worker._offer_faces(FRAME, 1.0, SimpleNamespace(person_tracks=[(1, PERSON, 0.9)]))
    assert worker._face_collector is None


# ---------------------------------------------------------------------------
# El rostro NO corre en el hilo de cuadros ni frena gate_safety
# ---------------------------------------------------------------------------
def test_a_slow_face_detector_does_not_delay_frames_nor_the_gate_presence_report(guardian_module, monkeypatch):
    monkeypatch.setattr(guardian_module.settings, 'LPR_FACE_MODE', 'bestshot')
    release = threading.Event()
    started = threading.Event()
    detector_threads = []

    class Sleepy:
        def detect_in_box(self, frame, box, margin, min_score):
            detector_threads.append(threading.current_thread().name)
            started.set()
            release.wait(5.0)
            return []

    worker = make_gate_worker(guardian_module, monkeypatch, {'enableGuardian': True, 'guardianZones': [GATE_ZONE],
                                                              'faceMode': 'bestshot', 'passageLine': RAW_LINE})
    worker._face_collector = FaceCollector(lambda: Sleepy(), name='gate', min_quality=0.0)
    worker.pipeline.gate = gp.MotionGate(retention_seconds=0.0, subtractor=FakeSubtractor())
    worker.pipeline.gate._sub.motion_pixels = 400
    worker.model.people = [(1, INSIDE)]
    frame = np.zeros((1000, 1000, 3), dtype=np.uint8)
    try:
        started_at = time.perf_counter()
        worker._process_frame(frame)             # lanza el trabajo de rostro y sigue
        first = time.perf_counter() - started_at
        assert started.wait(2.0) and worker._face_collector.busy
        for _ in range(3):                       # con el detector DORMIDO los cuadros siguen fluyendo
            t0 = time.perf_counter()
            worker._process_frame(frame)
            assert time.perf_counter() - t0 < 0.5
        assert first < 0.5
        # el reporte de presencia de la puerta salio en cada cuadro, sin esperar al rostro
        assert worker._gate_reporter.reports == [True] * 4
        assert worker.model.calls == 4
        # y el detector corrio SOLO en el hilo propio del colector
        assert detector_threads == [detector_threads[0]] and detector_threads[0].startswith('face-gate')
        assert threading.current_thread().name not in detector_threads
    finally:
        release.set()
        worker._face_collector.shutdown()


def test_face_code_is_never_called_from_the_gate_safety_module():
    """El camino del interlock (gate_safety.py y su uso en el pipeline) no conoce el modulo de rostro."""
    from pathlib import Path
    root = Path(fc.__file__).resolve().parent
    assert 'face_collector' not in (root / 'gate_safety.py').read_text(encoding='utf-8')
    assert 'face_collector' not in (root / 'guardian_pipeline.py').read_text(encoding='utf-8')


def test_pipeline_exposes_the_person_tracks_without_changing_decisions():
    from test_gate_safety import make_pipeline
    pipe, model, sub, _rules = make_pipeline([GATE_ZONE])
    sub.motion_pixels = 400
    model.people = [(5, INSIDE), (None, (10.0, 10.0, 50.0, 50.0))]
    result = pipe.process(np.zeros((1000, 1000, 3), dtype=np.uint8), 1.0)
    # solo cajas CON id de track (igual que lo que reciben las reglas)
    assert result.person_tracks == [(5, INSIDE, 0.9)]
    assert pipe.process(np.zeros((1000, 1000, 3), dtype=np.uint8), 50.0).person_tracks is not None


# ---------------------------------------------------------------------------
# Cliente HTTP y contrato
# ---------------------------------------------------------------------------
BODY = {'cameraId': 'c', 'direction': 'entry', 'crossedAt': 1796420000000, 'trackId': 3, 'confidence': 0.9,
        'snapshot_jpeg_b64': '/9j/SNAP', 'face_jpeg_b64': '/9j/FACE', 'face_quality': 0.5}


def test_post_helper_sends_the_face_keys_of_the_contract(monkeypatch):
    post = FakePost([201])
    monkeypatch.setattr(requests, 'post', post)
    assert client.post_pedestrian_passage('http://b.test/api/v1/anomalies', dict(BODY, extra='x'), dry_run=False) == 201
    sent = post.calls[0]['json']
    assert sent == BODY and set(sent) <= set(CONTRACT['ingest']['keys'])
    assert set(client.PASSAGE_DTO_KEYS) == set(CONTRACT['ingest']['keys'])


def test_a_zero_quality_is_still_sent(monkeypatch):
    post = FakePost([201])
    monkeypatch.setattr(requests, 'post', post)
    client.post_pedestrian_passage('http://b.test/api/v1', dict(BODY, face_quality=0.0), dry_run=False)
    assert post.calls[0]['json']['face_quality'] == 0.0


def test_on_rejection_the_face_is_dropped_before_the_snapshot(monkeypatch):
    post = FakePost([400, 400, 201])
    monkeypatch.setattr(requests, 'post', post)
    assert client.post_pedestrian_passage('http://b.test/api/v1', dict(BODY), dry_run=False) == 201
    bodies = [c['json'] for c in post.calls]
    assert 'face_jpeg_b64' in bodies[0] and 'snapshot_jpeg_b64' in bodies[0]
    assert 'face_jpeg_b64' not in bodies[1] and 'snapshot_jpeg_b64' in bodies[1]      # primero el rostro
    assert 'face_quality' not in bodies[1]                 # y su calidad: un backend viejo no conoce ninguno
    assert 'face_quality' not in bodies[1]                 # y su calidad: un backend viejo no conoce ninguno
    assert 'snapshot_jpeg_b64' not in bodies[2] and 'face_jpeg_b64' not in bodies[2]


def test_dropping_the_face_alone_is_enough_when_the_backend_accepts_then(monkeypatch):
    post = FakePost([413, 201])
    monkeypatch.setattr(requests, 'post', post)
    assert client.post_pedestrian_passage('http://b.test/api/v1', dict(BODY), dry_run=False) == 201
    assert len(post.calls) == 2 and post.calls[1]['json']['snapshot_jpeg_b64'] == '/9j/SNAP'


def test_the_face_image_is_never_logged(monkeypatch, caplog):
    with caplog.at_level(logging.INFO):
        client.post_pedestrian_passage('http://b.test/api/v1', dict(BODY), dry_run=True)
    text = ' '.join(r.getMessage() for r in caplog.records)
    assert '/9j/FACE' not in text and '/9j/SNAP' not in text


def test_python_side_of_the_contract():
    ingest = CONTRACT['ingest']
    assert {'face_jpeg_b64', 'face_quality'} <= set(ingest['keys'])
    assert not ({'face_jpeg_b64', 'face_quality'} & set(ingest['required']))
    assert set(ingest['example']) == set(ingest['keys'])
    worker_config = CONTRACT['workerConfig']
    assert worker_config['example']['faceMode'] in worker_config['faceModes']
    assert set(worker_config['example']) == {'id', 'enableGuardian', 'guardianZones', 'passageLine', 'faceMode'}
    # el recorte que el worker envia respeta el limite del contrato (lado mayor <= 320 px)
    assert '320' in ingest['rules']['face_jpeg_b64'] and fc.FACE_CROP_MAX_SIDE == 320
    # el tope de caracteres del contrato es mayor que cualquier recorte de 320 px que se pueda producir
    cap = int(ingest['rules']['face_jpeg_b64'].split('hasta ')[1].split(' ')[0].replace('.', ''))
    worst = encode_face_crop(RNG.integers(0, 255, (1080, 1920, 3), dtype=np.uint8), (0.0, 0.0, 1000.0, 1000.0))
    assert len(base64.b64encode(worst)) < cap


def test_documented_known_limits_stay_true():
    """The docstring documents the 4-people cap and that the weights are retried (no restart needed)."""
    from lpr.processor import face_collector as fc

    assert fc.MAX_PEOPLE_PER_FRAME == 4 and fc.DEFAULT_RETRY_SECONDS == 30.0
    doc = fc.__doc__ or ''
    assert 'MAX_PEOPLE_PER_FRAME' in doc and 'REINTENTA' in doc and 'reiniciarlo' not in doc
