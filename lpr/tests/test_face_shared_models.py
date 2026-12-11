"""Modelos de rostro compartidos por proceso (`lpr/face/shared_models.py`): una sola carga, reintento tras la
espera, concurrencia y serializacion de la inferencia. Sin pesos ni onnxruntime: cargadores falsos."""
import logging
import subprocess
import sys
import threading
import time
from pathlib import Path

import numpy as np
import pytest
from test_face_collector import FRAME, PERSON, QueueDetector, face_at, run_one

from lpr.face import shared_models as sm
from lpr.face.models import FaceModelsUnavailable
from lpr.face.shared_models import SharedFaceModels
from lpr.processor.face_collector import FaceCollector

REPO_ROOT = Path(__file__).resolve().parents[2]


class Clock:
    def __init__(self):
        self.now = 500.0

    def __call__(self):
        return self.now


@pytest.fixture(autouse=True)
def _clean_singleton():
    sm.reset_shared_models()
    yield
    sm.reset_shared_models()


def test_two_collectors_share_one_detector_load():
    loads = []

    def loader():
        loads.append(threading.current_thread().name)
        return QueueDetector([face_at(80)])

    models = SharedFaceModels(loader, lambda: object())
    sm.set_shared_models(models)
    first = FaceCollector(name='a', min_quality=0.0)       # sin loader: usa el compartido
    second = FaceCollector(name='b', min_quality=0.0)
    run_one(first, 1.0, [(1, PERSON, 0.9)])
    run_one(second, 1.0, [(2, PERSON, 0.9)])
    run_one(first, 2.0, [(1, PERSON, 0.9)])
    assert len(loads) == 1 and models.detector_loads == 1
    assert first.take(1) is not None and second.take(2) is not None
    assert first._detector is second._detector                # la MISMA instancia
    assert models.embedder_loads == 0                          # el embedder no se carga si nadie lo pide


def test_importing_the_modules_never_imports_onnxruntime():
    code = ('import sys; import lpr.face.shared_models, lpr.face.gallery, lpr.processor.face_identity; '
            'assert "onnxruntime" not in sys.modules')
    result = subprocess.run([sys.executable, '-c', code], cwd=str(REPO_ROOT), capture_output=True, text=True,
                            timeout=60)
    assert result.returncode == 0, result.stderr


def test_a_load_failure_is_remembered_only_for_the_wait_and_then_retried(caplog):
    clock = Clock()
    state = {'calls': 0, 'ok': False}

    def loader():
        state['calls'] += 1
        if not state['ok']:
            raise FaceModelsUnavailable('face models directory not found: /nope')
        return QueueDetector([])

    models = SharedFaceModels(loader, lambda: object(), retry_seconds=30.0, clock=clock)
    with caplog.at_level(logging.WARNING):
        assert models.get_detector() is None
        assert models.get_detector() is None                  # dentro de la espera: ni toca el cargador
        clock.now += 29.0
        assert models.get_detector() is None
    assert state['calls'] == 1
    assert 'face models directory not found' in models.failure('detector')
    warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warnings) == 1
    state['ok'] = True                                          # los pesos se montaron tarde
    clock.now += 2.0
    assert models.get_detector() is not None and state['calls'] == 2
    assert models.failure('detector') == ''
    assert models.get_detector() is models.get_detector() and state['calls'] == 2


def test_the_same_failure_is_not_logged_again_inside_the_repeat_window(caplog):
    clock = Clock()

    def loader():
        raise FaceModelsUnavailable('sin pesos')

    models = SharedFaceModels(loader, lambda: object(), retry_seconds=30.0, clock=clock)
    with caplog.at_level(logging.WARNING):
        for _ in range(5):                                      # 5 ventanas de 30 s = 150 s
            models.get_detector()
            clock.now += 31.0
    assert len([r for r in caplog.records if r.levelno == logging.WARNING]) == 1


def test_concurrent_callers_load_once_and_wait_for_the_same_instance():
    gate = threading.Event()
    loads = []

    def loader():
        loads.append(1)
        gate.wait(5.0)
        return QueueDetector([])

    models = SharedFaceModels(loader, lambda: object())
    results = []
    threads = [threading.Thread(target=lambda: results.append(models.get_detector())) for _ in range(8)]
    for thread in threads:
        thread.start()
    time.sleep(0.2)                                             # todos llegaron mientras el primero carga
    gate.set()
    for thread in threads:
        thread.join(5.0)
    assert len(loads) == 1 and len(results) == 8 and len({id(r) for r in results}) == 1


def test_inference_on_a_shared_model_is_serialised_per_model():
    state = {'now': 0, 'max': 0}
    guard = threading.Lock()

    class Inner:
        def detect_in_box(self, frame, box, margin, min_score):
            with guard:
                state['now'] += 1
                state['max'] = max(state['max'], state['now'])
            time.sleep(0.03)
            with guard:
                state['now'] -= 1
            return []

        def detect(self, image, *a, **k):
            return self.detect_in_box(image, None, None, None)

    models = SharedFaceModels(lambda: Inner(), lambda: object())
    detector = models.get_detector()
    threads = [threading.Thread(target=detector.detect_in_box, args=(FRAME, PERSON, 0.1, 0.5)) for _ in range(6)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(5.0)
    assert state['max'] == 1                                     # nunca dos inferencias a la vez sobre la sesion


def test_the_detector_lock_does_not_block_the_embedder():
    started, release = threading.Event(), threading.Event()

    class SlowDetector:
        def detect_in_box(self, *a, **k):
            started.set()
            release.wait(5.0)
            return []

    class QuickEmbedder:
        def embed(self, faces):
            return np.zeros((len(faces), 512), np.float32)

    models = SharedFaceModels(lambda: SlowDetector(), lambda: QuickEmbedder())
    thread = threading.Thread(target=models.get_detector().detect_in_box, args=(FRAME, PERSON, 0.1, 0.5))
    thread.start()
    try:
        assert started.wait(2.0)
        t0 = time.perf_counter()
        assert models.get_embedder().embed([np.zeros((112, 112, 3), np.uint8)]).shape == (1, 512)
        assert time.perf_counter() - t0 < 0.5
    finally:
        release.set()
        thread.join(5.0)


def test_the_default_singleton_is_built_once_and_replaceable():
    first = sm.get_shared_models()
    assert sm.get_shared_models() is first
    fake = SharedFaceModels(lambda: object(), lambda: object())
    sm.set_shared_models(fake)
    assert sm.get_shared_models() is fake
    sm.reset_shared_models()
    assert sm.get_shared_models() is not fake


def test_a_collector_without_weights_through_the_shared_models_pauses_then_recovers():
    clock = Clock()
    state = {'ok': False}

    def loader():
        if not state['ok']:
            raise FaceModelsUnavailable('sin pesos')
        return QueueDetector([face_at(80)])

    models = SharedFaceModels(loader, lambda: object(), retry_seconds=30.0, clock=clock)
    sm.set_shared_models(models)
    collector = FaceCollector(name='a', min_quality=0.0, clock=clock, retry_seconds=30.0)
    run_one(collector, 1.0, [(1, PERSON, 0.9)])
    assert collector.disabled is True and collector.take(1) is None
    state['ok'] = True
    clock.now += 31.0
    run_one(collector, 2.0, [(1, PERSON, 0.9)])
    assert collector.disabled is False and collector.take(1) is not None
