"""Un unico par detector + embedder de rostro por PROCESO (nivel `shadow` y `bestshot` del Guardian).

Antes cada `FaceCollector` cargaba su propio SCRFD: con varias camaras en un proceso eran N sesiones de
ONNX Runtime (RAM y pools de hilos duplicados) y un fallo de carga apagaba el rostro de esa camara para
siempre. Aqui:

* Carga PEREZOSA bajo candado: el primero que pide el modelo lo carga; los demas esperan y comparten la
  misma instancia (una sola carga por proceso aunque lleguen dos hilos a la vez). Importar el modulo no
  toca onnxruntime ni los pesos.
* Un fallo de carga (pesos sin montar, sha256 distinto, onnxruntime roto) se recuerda SOLO `retry_seconds`
  (30): durante esa ventana se responde `None` sin volver a leer disco ni calcular el hash; pasada la
  ventana se reintenta (los pesos pueden montarse tarde: no hace falta reiniciar el worker). Nunca queda
  "apagado para siempre". El aviso se registra una vez por ventana y, si el motivo no cambia, a lo sumo
  cada `WARN_REPEAT_SECONDS`.
* SERIALIZACION DE LA INFERENCIA. `onnxruntime.InferenceSession.run` es seguro para llamadas
  concurrentes, pero cada sesion ya abre `LPR_FACE_THREADS` hilos propios: dejar que N camaras la usen a
  la vez multiplicaria el consumo de CPU por encima de lo configurado y volveria impredecible la latencia
  del resto del proceso (YOLO, OCR). Se eligio lo mas simple y solido: un candado POR MODELO que envuelve
  cada llamada (`_SerializedDetector` / `_SerializedEmbedder`). Los llamadores ya son hilos propios que
  descartan trabajo cuando estan ocupados, y el unico que espera (la comparacion del paso) tiene un
  presupuesto de tiempo, asi que esperar el candado nunca llega al bucle de cuadros ni al seguro de la puerta.
  Detector y embedder tienen candados distintos: un SCRFD en curso no frena la vectorizacion de un paso.
* El reloj y los cargadores son inyectables (tests sin onnxruntime ni pesos); `set_shared_models` /
  `reset_shared_models` permiten sustituir el singleton del proceso.
"""
import logging
import threading
import time
from typing import Any, Callable, Optional, Sequence, Tuple

import numpy as np

DEFAULT_RETRY_SECONDS = 30.0
# Un fallo que se repite con el mismo motivo se vuelve a avisar a lo sumo cada tanto.
WARN_REPEAT_SECONDS = 600.0

Loader = Callable[[], Any]


class _SerializedDetector:
    """`ScrfdDetector` con la inferencia bajo un candado compartido por todo el proceso."""

    def __init__(self, inner: Any, lock: threading.Lock) -> None:
        self._inner = inner
        self._lock = lock

    def detect(self, image_bgr: np.ndarray, *args: Any, **kwargs: Any) -> Any:
        with self._lock:
            return self._inner.detect(image_bgr, *args, **kwargs)

    def detect_in_box(self, frame_bgr: np.ndarray, box: Sequence[float], *args: Any, **kwargs: Any) -> Any:
        with self._lock:
            return self._inner.detect_in_box(frame_bgr, box, *args, **kwargs)


class _SerializedEmbedder:
    """`AdaFaceEmbedder` con la inferencia bajo un candado compartido por todo el proceso."""

    def __init__(self, inner: Any, lock: threading.Lock) -> None:
        self._inner = inner
        self._lock = lock

    def embed(self, aligned_faces: Sequence[np.ndarray]) -> np.ndarray:
        with self._lock:
            return self._inner.embed(aligned_faces)

    def embed_with_norm(self, aligned_faces: Sequence[np.ndarray]) -> Tuple[np.ndarray, Optional[np.ndarray]]:
        with self._lock:
            inner = getattr(self._inner, 'embed_with_norm', None)
            if inner is None:               # an embedder without the feature norm (older / test double)
                return self._inner.embed(aligned_faces), None
            return inner(aligned_faces)


class _LazyModel:
    """Un modelo: carga perezosa bajo candado + memoria del ultimo fallo por `retry_seconds`."""

    def __init__(self, label: str, loader: Loader, wrap: Callable[[Any, threading.Lock], Any],
                 retry_seconds: float, clock: Callable[[], float]) -> None:
        self.label = label
        self._loader = loader
        self._wrap = wrap
        self._retry_seconds = float(retry_seconds)
        self._clock = clock
        self._load_lock = threading.Lock()         # una sola carga a la vez
        self._infer_lock = threading.Lock()        # serializa la inferencia
        self._model: Any = None
        self._failed_at: Optional[float] = None
        self._failure = ''
        self._last_warn_at = float('-inf')
        self._last_warn_msg = ''
        self.loads = 0                             # tests / diagnostico

    @property
    def loaded(self) -> bool:
        return self._model is not None

    @property
    def failure(self) -> str:
        """Motivo del ultimo fallo de carga ('' si no hay o ya cargo)."""
        return self._failure

    def get(self) -> Any:
        model = self._model
        if model is not None:
            return model
        with self._load_lock:
            if self._model is not None:            # otro hilo lo cargo mientras esperabamos
                return self._model
            now = self._clock()
            if self._failed_at is not None and now - self._failed_at < self._retry_seconds:
                return None
            started = time.monotonic()
            try:
                inner = self._loader()
            except Exception as exc:               # FaceModelsUnavailable u otra: nunca definitivo
                self._remember_failure(now, exc)
                return None
            self._model = self._wrap(inner, self._infer_lock)
            self._failed_at = None
            self._failure = ''
            self.loads += 1
            logging.info('[FACE] modelo de rostro (%s) cargado en %d ms, compartido por el proceso',
                         self.label, int((time.monotonic() - started) * 1000))
            return self._model

    def _remember_failure(self, now: float, exc: Exception) -> None:
        self._failed_at = now
        message = f'{type(exc).__name__}: {exc}'
        self._failure = message
        if message != self._last_warn_msg or now - self._last_warn_at >= WARN_REPEAT_SECONDS:
            self._last_warn_msg, self._last_warn_at = message, now
            logging.warning('[FACE] modelo de rostro (%s) no disponible, se reintenta en %.0f s: %s',
                            self.label, self._retry_seconds, message)


class SharedFaceModels:
    """Detector + embedder compartidos. `get_*` devuelve el modelo o `None` si no esta disponible ahora."""

    def __init__(self, detector_loader: Loader, embedder_loader: Loader,
                 retry_seconds: float = DEFAULT_RETRY_SECONDS,
                 clock: Callable[[], float] = time.monotonic) -> None:
        self._detector = _LazyModel('detector', detector_loader, _SerializedDetector, retry_seconds, clock)
        self._embedder = _LazyModel('embedder', embedder_loader, _SerializedEmbedder, retry_seconds, clock)

    def get_detector(self) -> Optional[_SerializedDetector]:
        return self._detector.get()

    def get_embedder(self) -> Optional[_SerializedEmbedder]:
        return self._embedder.get()

    def failure(self, which: str) -> str:
        """Motivo del ultimo fallo de carga de 'detector' o 'embedder' ('' si no hay)."""
        return (self._detector if which == 'detector' else self._embedder).failure

    @property
    def detector_loads(self) -> int:
        return self._detector.loads

    @property
    def embedder_loads(self) -> int:
        return self._embedder.loads


def _load_detector() -> Any:
    from lpr.face.detector import load_detector    # perezoso: no toca onnxruntime al importar este modulo
    return load_detector()                          # hilos = LPR_FACE_THREADS


def _load_embedder() -> Any:
    from lpr.face.embedder import load_embedder
    return load_embedder()


_shared: Optional[SharedFaceModels] = None
_shared_lock = threading.Lock()


def get_shared_models() -> SharedFaceModels:
    """El par del proceso (se construye vacio; no carga nada hasta el primer `get_*`)."""
    global _shared
    if _shared is None:
        with _shared_lock:
            if _shared is None:
                _shared = SharedFaceModels(_load_detector, _load_embedder)
    return _shared


def set_shared_models(models: Optional[SharedFaceModels]) -> None:
    """Sustituye el singleton (tests). `None` lo descarta y se reconstruye en el proximo `get_shared_models`."""
    global _shared
    with _shared_lock:
        _shared = models


def reset_shared_models() -> None:
    set_shared_models(None)
