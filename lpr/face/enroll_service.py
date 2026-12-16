"""Lazy, shared, idle-released face models for the enrolment endpoint (`POST /face/analyze`).

The manager process never loads face models by itself: the first analysis loads the SCRFD detector
and the AdaFace embedder (`LPR_FACE_THREADS` ONNX threads each), every later request shares them,
and `idle_seconds` after the last use they are dropped so an enrolment that happens twice a month
does not hold ~0.5 GB of RAM all day.

* One lock of its own (NOT the manager's camera `_LOCK`): analyses are serialised, and a slow one
  never blocks `register-camera` / `status`. The idle timer takes the same lock, so it can never
  free the sessions in the middle of an analysis, and no code path holds two locks (no deadlock).
* The wait for that lock is bounded (`lock_timeout`) and so is the request (`deadline`): a request that
  waited too long, or whose deadline passed while the models were loading, answers
  `EnrollmentTimeout` WITHOUT analysing. The load itself is never abandoned: it finishes under the
  lock and the models stay available for the next request.
* A failed load (`FaceModelsUnavailable`: weights not mounted yet, bad sha256, ...) is NOT cached
  forever: it is remembered only for `retry_seconds`, so a burst of requests does not re-hash the
  weights each time, and the next request after that retries (the weights may be mounted later).
* Loaders and the clock are injectable for tests (no onnxruntime, no weights).
"""
import gc
import hashlib
import logging
import threading
import time
from typing import Any, Callable, List, Optional, Sequence, Tuple

import numpy as np

from lpr.face.degrade import DegradeSpec, variants
from lpr.face.enroll import EnrollmentAnalysis, analyze_enrollment_photo
from lpr.face.models import FaceModelsUnavailable

logger = logging.getLogger(__name__)

DEFAULT_IDLE_SECONDS = 300.0
DEFAULT_RETRY_SECONDS = 30.0
MAX_MODEL_ID_LENGTH = 64            # the backend rejects a longer `model`


class EnrollmentUnavailable(RuntimeError):
    """The face models cannot be used right now (the endpoint answers 503)."""


class EnrollmentTimeout(RuntimeError):
    """The request waited too long for its turn or ran out of time (the endpoint answers 503)."""


def model_id(detector_file: str, embedder_file: str) -> str:
    """Stable id of the detector+embedder pair, derived from the weight file names, e.g.
    `scrfd_10g_bnkps.onnx` + `adaface_ir101_webface12m.onnx` -> `scrfd_10g+adaface_ir101_webface12m`.
    Never longer than `MAX_MODEL_ID_LENGTH`: a longer id keeps its head and ends in `~` + 8 hex of
    the sha256 of the full id, so it stays stable and two different pairs do not collide."""
    def stem(name: str) -> str:
        base = name.rsplit('/', 1)[-1].rsplit('\\', 1)[-1]
        return base[:-5] if base.lower().endswith('.onnx') else base
    det = stem(detector_file)
    if det.endswith('_bnkps'):
        det = det[:-len('_bnkps')]
    full = f'{det}+{stem(embedder_file)}'
    if len(full) <= MAX_MODEL_ID_LENGTH:
        return full
    suffix = '~' + hashlib.sha256(full.encode('utf-8')).hexdigest()[:8]
    return full[:MAX_MODEL_ID_LENGTH - len(suffix)] + suffix


class FaceEnrollmentService:
    def __init__(self, load_detector: Callable[[], Any], load_embedder: Callable[[], Any],
                 idle_seconds: float = DEFAULT_IDLE_SECONDS, retry_seconds: float = DEFAULT_RETRY_SECONDS,
                 clock: Callable[[], float] = time.monotonic, use_timer: bool = True):
        self._load_detector = load_detector
        self._load_embedder = load_embedder
        self._idle_seconds = float(idle_seconds)
        self._retry_seconds = float(retry_seconds)
        self._clock = clock
        self._use_timer = use_timer
        self._lock = threading.Lock()
        self._detector: Optional[Any] = None
        self._embedder: Optional[Any] = None
        self._last_used = 0.0
        self._failed_at: Optional[float] = None
        self._failure = ''
        self._timer: Optional[threading.Timer] = None
        self.loads = 0                      # times the models were loaded (tests / diagnostics)

    @property
    def loaded(self) -> bool:
        return self._detector is not None

    def analyze(self, image_bgr: np.ndarray, expected_pose: str, lock_timeout: Optional[float] = None,
                deadline: Optional[float] = None) -> EnrollmentAnalysis:
        """Run the analysis under the service lock.

        `lock_timeout` bounds the wait for the lock and `deadline` (`time.monotonic()` domain) the
        whole request; either one expiring raises `EnrollmentTimeout` before any analysis. Raises
        `EnrollmentUnavailable` without models."""
        return self._with_models(lock_timeout, deadline,
                                 lambda detector, embedder: analyze_enrollment_photo(
                                     image_bgr, expected_pose, detector, embedder))

    def embed_aligned(self, crops: Sequence[np.ndarray], spec: Optional[DegradeSpec] = None,
                      lock_timeout: Optional[float] = None, deadline: Optional[float] = None
                      ) -> Tuple[Tuple[np.ndarray, Optional[np.ndarray]],
                                 Optional[List[Tuple[str, np.ndarray, Optional[np.ndarray]]]]]:
        """AdaFace vectors (and raw-feature norms, or None) of already ALIGNED 112x112 crops, plus, when `spec`
        is given, those of each degraded variant (`lpr/face/degrade.py`): `((vectors, norms), derived)` with
        `derived = [(kind, vectors, norms)]`. Same lock, models, timeouts and errors as `analyze`; the request
        `deadline` is also checked between embedding batches (a degraded request is up to 7x the work)."""
        return self._with_models(lock_timeout, deadline,
                                 lambda _detector, embedder: _embed_all(embedder, list(crops), spec, deadline))

    def _with_models(self, lock_timeout: Optional[float], deadline: Optional[float], work: Callable[[Any, Any], Any]):
        if lock_timeout is not None and deadline is not None:
            lock_timeout = min(lock_timeout, deadline - time.monotonic())
        if lock_timeout is not None and lock_timeout <= 0:
            raise EnrollmentTimeout('face analysis timed out')
        if not self._lock.acquire(timeout=-1 if lock_timeout is None else lock_timeout):
            raise EnrollmentTimeout('face analysis timed out')
        try:
            self._release_if_idle_locked()          # lazy check, in case the timer did not run yet
            try:
                self._ensure_loaded_locked()
                if deadline is not None and time.monotonic() >= deadline:
                    # The load took longer than the request: it stays loaded for the next one.
                    raise EnrollmentTimeout('face analysis timed out')
                return work(self._detector, self._embedder)
            finally:
                self._last_used = self._clock()
                self._arm_timer_locked()
        finally:
            self._lock.release()

    def release_if_idle(self) -> bool:
        """Drop the models if they have been unused for `idle_seconds`. Returns whether it did."""
        with self._lock:
            return self._release_if_idle_locked()

    def close(self) -> None:
        with self._lock:
            if self._timer is not None:
                self._timer.cancel()
                self._timer = None
            self._release_locked()

    # -- internals (the caller holds `_lock`) -------------------------------------------------
    def _ensure_loaded_locked(self) -> None:
        if self._detector is not None and self._embedder is not None:
            return
        now = self._clock()
        if self._failed_at is not None and now - self._failed_at < self._retry_seconds:
            raise EnrollmentUnavailable(self._failure)
        detector = embedder = None
        load_started = time.monotonic()
        try:
            detector = self._load_detector()
            embedder = self._load_embedder()
        except FaceModelsUnavailable as exc:
            self._remember_failure(now, str(exc))
        except Exception as exc:  # a broken ONNX file must not become a 500 that retries every call
            logger.exception('[FACE-ENROLL] unexpected error loading the face models')
            self._remember_failure(now, f'{type(exc).__name__}: {exc}')
        else:
            self._detector, self._embedder = detector, embedder
            self._failed_at = None
            self._failure = ''
            self.loads += 1
            self._last_used = now
            logger.info('[FACE-ENROLL] face models loaded in %d ms',
                        int((time.monotonic() - load_started) * 1000))
            return
        del detector, embedder              # never keep half of the pair
        gc.collect()
        raise EnrollmentUnavailable(self._failure)

    def _remember_failure(self, now: float, message: str) -> None:
        self._failed_at = now
        self._failure = message
        logger.warning('[FACE-ENROLL] face models unavailable (retry in %.0f s): %s', self._retry_seconds, message)

    def _release_if_idle_locked(self) -> bool:
        if self._detector is None:
            return False
        if self._clock() - self._last_used < self._idle_seconds:
            return False
        self._release_locked()
        return True

    def _release_locked(self) -> None:
        if self._detector is None and self._embedder is None:
            return
        # The ONNX sessions are freed when their last reference goes: the detector and the embedder
        # own them, and nothing else keeps them.
        self._detector = None
        self._embedder = None
        gc.collect()
        logger.info('[FACE-ENROLL] face models released')

    def _arm_timer_locked(self) -> None:
        if not self._use_timer or self._idle_seconds <= 0:
            return
        if self._timer is not None:
            self._timer.cancel()
        timer = threading.Timer(self._idle_seconds + 0.5, self._on_timer)
        timer.daemon = True
        self._timer = timer
        timer.start()

    def _on_timer(self) -> None:
        # If a request arrived meanwhile `_last_used` moved and a newer timer is armed: nothing to do.
        self.release_if_idle()


def _embed(embedder: Any, crops: Sequence[np.ndarray]) -> Tuple[np.ndarray, Optional[np.ndarray]]:
    with_norm = getattr(embedder, 'embed_with_norm', None)
    if with_norm is not None:
        vectors, norms = with_norm(list(crops))
        return np.asarray(vectors), None if norms is None else np.asarray(norms)
    return np.asarray(embedder.embed(list(crops))), None


def _embed_all(embedder: Any, crops: List[np.ndarray], spec: Optional[DegradeSpec], deadline: Optional[float]):
    base = _embed(embedder, crops)
    if spec is None:
        return base, None
    per_crop = [variants(crop, spec) for crop in crops]       # [crop][variant] -> (kind, array)
    derived: List[Tuple[str, np.ndarray, Optional[np.ndarray]]] = []
    for j in range(len(per_crop[0]) if per_crop else 0):
        if deadline is not None and time.monotonic() >= deadline:
            raise EnrollmentTimeout('face analysis timed out')
        vectors, norms = _embed(embedder, [row[j][1] for row in per_crop])
        derived.append((per_crop[0][j][0], vectors, norms))
    return base, derived


def build_default_service() -> FaceEnrollmentService:
    """The service wired to the `LPR_FACE_*` settings (loads nothing until the first request)."""
    from lpr.face.detector import load_detector
    from lpr.face.embedder import load_embedder
    from lpr.settings import settings
    threads = int(settings.LPR_FACE_THREADS)
    return FaceEnrollmentService(
        load_detector=lambda: load_detector(threads=threads),
        load_embedder=lambda: load_embedder(threads=threads),
        idle_seconds=float(settings.LPR_FACE_ENROLL_IDLE_SECONDS))
