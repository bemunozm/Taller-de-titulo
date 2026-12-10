"""`FaceEnrollmentService`: lazy load, sharing, idle release, reload and non-sticky load failures."""
import threading
import time

import numpy as np
import pytest

from lpr.face.embedder import AdaFaceEmbedder
from lpr.face.enroll_service import EnrollmentTimeout, EnrollmentUnavailable, FaceEnrollmentService, model_id
from lpr.face.models import FaceModelsUnavailable
from face_doubles import FakeEmbedderSession
from test_face_enroll import FakeDetector, _face, _sharp_image


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


class Loaders:
    def __init__(self, fail_times=0, error=FaceModelsUnavailable('weights not found')):
        self.detector_loads = 0
        self.embedder_loads = 0
        self.fail_times = fail_times
        self.error = error

    def detector(self):
        if self.fail_times > 0:
            self.fail_times -= 1
            raise self.error
        self.detector_loads += 1
        return FakeDetector([_face()])

    def embedder(self):
        self.embedder_loads += 1
        return AdaFaceEmbedder(FakeEmbedderSession())


def _service(loaders=None, clock=None, **kwargs):
    loaders = loaders or Loaders()
    clock = clock or Clock()
    service = FaceEnrollmentService(loaders.detector, loaders.embedder, clock=clock, use_timer=False,
                                    idle_seconds=300, retry_seconds=30, **kwargs)
    return service, loaders, clock


def test_loads_once_lazily_and_shares_between_requests():
    service, loaders, _ = _service()
    assert loaders.detector_loads == 0 and not service.loaded
    assert service.analyze(_sharp_image(), 'front').accepted
    assert service.analyze(_sharp_image(), 'front').accepted
    assert (loaders.detector_loads, loaders.embedder_loads, service.loads) == (1, 1, 1)


def test_released_after_idle_and_reloaded_on_demand():
    service, loaders, clock = _service()
    service.analyze(_sharp_image(), 'front')
    clock.now += 299
    assert service.release_if_idle() is False and service.loaded
    clock.now += 2
    assert service.release_if_idle() is True and not service.loaded
    assert service._detector is None and service._embedder is None      # no reference keeps the sessions
    assert service.analyze(_sharp_image(), 'front').accepted
    assert loaders.detector_loads == 2


def test_idle_is_also_checked_lazily_by_the_next_request():
    service, loaders, clock = _service()
    service.analyze(_sharp_image(), 'front')
    clock.now += 1000
    service.analyze(_sharp_image(), 'front')
    assert loaders.detector_loads == 2


def test_use_resets_the_idle_clock():
    service, _, clock = _service()
    service.analyze(_sharp_image(), 'front')
    clock.now += 200
    service.analyze(_sharp_image(), 'front')
    clock.now += 200
    assert service.release_if_idle() is False


def test_load_failure_is_not_cached_forever():
    service, loaders, clock = _service(Loaders(fail_times=1))
    with pytest.raises(EnrollmentUnavailable):
        service.analyze(_sharp_image(), 'front')
    clock.now += 5                                         # inside the backoff: no new attempt
    with pytest.raises(EnrollmentUnavailable):
        service.analyze(_sharp_image(), 'front')
    assert loaders.detector_loads == 0 and loaders.fail_times == 0   # the second call never reached the loader
    clock.now += 30                                        # past the backoff: the weights are there now
    assert service.analyze(_sharp_image(), 'front').accepted
    assert loaders.detector_loads == 1


def test_failure_in_the_embedder_leaves_no_half_loaded_pair():
    loaders = Loaders()
    calls = {'n': 0}

    def bad_embedder():
        calls['n'] += 1
        raise FaceModelsUnavailable('embedder missing')

    service = FaceEnrollmentService(loaders.detector, bad_embedder, clock=Clock(), use_timer=False)
    with pytest.raises(EnrollmentUnavailable, match='embedder missing'):
        service.analyze(_sharp_image(), 'front')
    assert not service.loaded and service._detector is None


def test_unexpected_loader_error_is_also_unavailable():
    service, _, _ = _service(Loaders(fail_times=1, error=RuntimeError('corrupt onnx')))
    with pytest.raises(EnrollmentUnavailable, match='corrupt onnx'):
        service.analyze(_sharp_image(), 'front')


def test_concurrent_analyses_are_serialised_without_deadlock():
    loaders = Loaders()
    active, peak, errors = [0], [0], []
    guard = threading.Lock()
    inner = FakeDetector([_face()])
    original = inner.detect

    def slow_detect(image, min_score=0.5):
        with guard:
            active[0] += 1
            peak[0] = max(peak[0], active[0])
        time.sleep(0.05)
        with guard:
            active[0] -= 1
        return original(image, min_score)

    inner.detect = slow_detect
    service = FaceEnrollmentService(lambda: inner, loaders.embedder, clock=Clock(), use_timer=False)

    def work():
        try:
            assert service.analyze(_sharp_image(), 'front').accepted
        except Exception as exc:  # pragma: no cover - reported below
            errors.append(exc)

    threads = [threading.Thread(target=work) for _ in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=10)
    assert not any(t.is_alive() for t in threads) and not errors
    assert peak[0] == 1


def test_real_timer_releases_the_models():
    loaders = Loaders()
    service = FaceEnrollmentService(loaders.detector, loaders.embedder, idle_seconds=0.05)
    try:
        service.analyze(_sharp_image(), 'front')
        assert service.loaded
        deadline = time.monotonic() + 3
        while service.loaded and time.monotonic() < deadline:
            time.sleep(0.05)
        assert not service.loaded
    finally:
        service.close()


def test_close_releases_and_cancels_the_timer():
    loaders = Loaders()
    service = FaceEnrollmentService(loaders.detector, loaders.embedder, idle_seconds=60)
    service.analyze(_sharp_image(), 'front')
    timer = service._timer
    service.close()
    assert not service.loaded and service._timer is None and timer is not None and timer.finished.is_set()


def test_model_id_is_derived_from_the_weight_names():
    assert model_id('scrfd_10g_bnkps.onnx', 'adaface_ir101_webface12m.onnx') == 'scrfd_10g+adaface_ir101_webface12m'
    assert model_id('/m/other.onnx', 'x.ONNX') == 'other+x'


def test_embedding_of_the_same_photo_is_deterministic():
    service, _, _ = _service()
    img = _sharp_image()
    a, b = service.analyze(img, 'front'), service.analyze(img, 'front')
    assert np.array_equal(a.embedding, b.embedding)


def test_load_longer_than_the_deadline_finishes_and_is_reused():
    release = threading.Event()
    loads = []

    def slow_detector():
        loads.append(1)
        assert release.wait(10)
        return FakeDetector([_face()])

    service = FaceEnrollmentService(slow_detector, lambda: AdaFaceEmbedder(FakeEmbedderSession()), use_timer=False)
    outcome = {}

    def first():
        try:
            service.analyze(_sharp_image(), 'front', lock_timeout=5, deadline=time.monotonic() + 0.2)
        except EnrollmentTimeout as exc:
            outcome['error'] = exc

    worker = threading.Thread(target=first)
    worker.start()
    time.sleep(0.5)                                     # past the deadline, still loading
    # a second request cannot get the lock in time: it gives up, it does not start a second load
    with pytest.raises(EnrollmentTimeout):
        service.analyze(_sharp_image(), 'front', lock_timeout=0.2)
    release.set()
    worker.join(timeout=10)
    assert isinstance(outcome.get('error'), EnrollmentTimeout)       # answered 503 without analysing
    assert service.loaded and service.loads == 1
    assert service.analyze(_sharp_image(), 'front', lock_timeout=5).accepted
    assert len(loads) == 1 and service.loads == 1


def test_expired_deadline_never_touches_the_lock_or_the_models():
    service, loaders, _ = _service()
    with pytest.raises(EnrollmentTimeout):
        service.analyze(_sharp_image(), 'front', lock_timeout=5, deadline=time.monotonic() - 1)
    assert loaders.detector_loads == 0


def test_model_load_duration_is_logged(caplog):
    caplog.set_level('INFO', logger='lpr.face.enroll_service')
    service, _, _ = _service()
    service.analyze(_sharp_image(), 'front')
    assert any('face models loaded in ' in r.getMessage() and r.getMessage().endswith(' ms') for r in caplog.records)
