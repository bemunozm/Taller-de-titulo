"""Mejor foto del rostro de cada persona seguida por el Guardian (modulo de rostro, niveles `bestshot` y `shadow`).

    cuadro procesado + cajas de persona por track_id
        -> (hilo PROPIO) SCRFD en la caja de la persona -> alineado + calidad -> `BestShotCollector`
    al emitir el paso de un track -> `take(track_id)` = el mejor rostro como JPEG + su calidad
                                  -> `take_shots(track_id)` = ademas los recortes alineados de los K candidatos

El colector NO identifica a nadie, no calcula vectores y no carga AdaFace: solo guarda el recorte del rostro
mas nitido/frontal visto mientras la persona estaba seguida, para adjuntarlo al paso peatonal. En el nivel
`shadow` quien vectoriza y compara es `processor/face_identity.py`, a partir de los recortes de `take_shots`.

Reglas que este modulo garantiza (estan cubiertas por tests):

* Nada de rostro corre en el hilo del bucle de captura ni en el camino de `gate_safety`: el trabajo
  va a un `ThreadPoolExecutor(max_workers=1)` PROPIO. `submit` solo mira si hay un trabajo en curso
  y, si lo hay, DESCARTA el cuadro para rostro (nunca encola, nunca espera).
* El detector es el COMPARTIDO por el proceso (`lpr/face/shared_models.py`): una sola sesion de ONNX
  Runtime para todas las camaras, cargada perezosamente en ese hilo al primer trabajo y con la inferencia
  serializada. Si faltan los pesos (`FaceModelsUnavailable`) se avisa y el rostro de este colector queda
  en espera `retry_seconds` (30): el paso se envia como siempre y, pasada la espera, se REINTENTA (los
  pesos pueden montarse tarde: no hace falta reiniciar el worker). Cualquier otra excepcion del
  detector se registra (con tope de frecuencia) y tampoco rompe nada.
* Limite conocido: por cuadro solo se procesan las `MAX_PEOPLE_PER_FRAME` (4) personas de caja
  mas grande; las demas se ven en un cuadro posterior.
* La memoria esta acotada: `BestShotCollector` conserva K candidatos por track, expira los tracks
  inactivos y evicta el mas antiguo si hay demasiados; `take` libera el track al emitir su paso.
"""
import base64
import logging
import threading
import time
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import dataclass
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

import cv2
import numpy as np

from lpr.face.align import align_face
from lpr.face.best_shot import BestShotCollector, FaceCandidate
from lpr.face.detector import DEFAULT_BOX_MARGIN, DEFAULT_MIN_SCORE, crop_with_margin, pick_face
from lpr.face.models import FaceModelsUnavailable
from lpr.face.quality import compute_quality

# Niveles del modulo de rostro, de menor a mayor: cada uno incluye lo del anterior. `shadow` agrega la
# comparacion con la galeria (no muestra ni decide nada). `identify` llegaria despues (basta agregarlo
# aqui, a `settings.LPR_FACE_MODE` y al backend).
FACE_MODE_OFF = 'off'
FACE_MODE_BESTSHOT = 'bestshot'
FACE_MODE_SHADOW = 'shadow'
FACE_MODES: Tuple[str, ...] = (FACE_MODE_OFF, FACE_MODE_BESTSHOT, FACE_MODE_SHADOW)

# Calidad minima (0..1) por defecto para que un rostro sea candidato (`LPR_FACE_MIN_QUALITY`).
DEFAULT_MIN_FACE_QUALITY = 0.25
# Fraccion superior de la caja de la persona donde se busca el rostro (1 = cuerpo completo).
DEFAULT_HEAD_FRACTION = 1.0
# Margen alrededor de la caja del rostro para el recorte que se envia (fraccion de su ancho/alto).
FACE_CROP_MARGIN = 0.35
# Lado mayor maximo del recorte que se envia (contrato: `contracts/pedestrian-passage.json`).
FACE_CROP_MAX_SIDE = 320
FACE_JPEG_QUALITY = 88
# Cuantas personas (las de caja mas grande) se miran por cuadro: acota el costo de un cuadro con
# mucha gente; las demas se ven en el cuadro siguiente.
MAX_PEOPLE_PER_FRAME = 4
# Un fallo repetido del detector se registra a lo sumo cada tanto (no una traza por cuadro).
ERROR_LOG_INTERVAL_S = 60.0
# Tras un fallo de carga del detector, espera antes de reintentar (los pesos pueden montarse tarde).
DEFAULT_RETRY_SECONDS = 30.0

PersonTrack = Tuple[int, Tuple[float, float, float, float], float]


def min_face_mode(*modes: str) -> str:
    """El nivel mas bajo de los dados (el efectivo de una camara = minimo entre el techo global y el
    de la camara). Un nivel desconocido cuenta como `off`."""
    ranks = [FACE_MODES.index(m) if m in FACE_MODES else 0 for m in modes]
    return FACE_MODES[min(ranks)] if ranks else FACE_MODE_OFF


def face_mode_at_least(mode: str, level: str) -> bool:
    """True si `mode` es `level` o uno superior (`shadow` implica todo lo de `bestshot`). Un nivel
    desconocido cuenta como `off`."""
    rank = FACE_MODES.index(mode) if mode in FACE_MODES else 0
    return rank >= FACE_MODES.index(level)


def parse_face_mode(raw: Any) -> Optional[str]:
    """`faceMode` del backend -> nivel valido, o None si no es uno que este worker conozca."""
    return raw if isinstance(raw, str) and raw in FACE_MODES else None


@dataclass(frozen=True)
class FaceShot:
    """El rostro elegido de un track: JPEG del recorte (del cuadro ORIGINAL, con margen) y calidad."""
    jpeg: bytes
    quality: float

    def b64(self) -> str:
        return base64.b64encode(self.jpeg).decode('ascii')


@dataclass(frozen=True)
class FaceShots:
    """Lo que se lleva un track al cerrar su paso: el mejor rostro como JPEG (o None) y COPIAS de los
    recortes alineados 112x112 BGR de los K candidatos (el mejor primero), para vectorizarlos.

    `detecting` distingue "no hubo rostro utilizable" (el detector corrio: True) de "el detector no estaba
    disponible" (pesos sin montar / modelo sin cargar / modulo apagado: False). En el segundo caso no se sabe
    si la persona mostro el rostro, asi que el paso no debe llevar `identity` (ni `no_frames`)."""
    best: Optional[FaceShot]
    aligned: List[np.ndarray]
    detecting: bool = True


def encode_face_crop(frame_bgr: np.ndarray, face_box: Sequence[float], *, margin: float = FACE_CROP_MARGIN,
                     max_side: int = FACE_CROP_MAX_SIDE, jpeg_quality: int = FACE_JPEG_QUALITY) -> Optional[bytes]:
    """JPEG del rostro tomado del cuadro original con `margin`, con lado mayor <= `max_side` (solo se
    reduce, nunca se agranda). None si el recorte queda vacio."""
    crop, _ = crop_with_margin(frame_bgr, face_box, margin)
    if crop is None:
        return None
    side = max(crop.shape[:2])
    if side > max_side:
        ratio = max_side / float(side)
        crop = cv2.resize(crop, (max(1, int(round(crop.shape[1] * ratio))), max(1, int(round(crop.shape[0] * ratio)))),
                          interpolation=cv2.INTER_AREA)
    ok, buf = cv2.imencode('.jpg', crop, [int(cv2.IMWRITE_JPEG_QUALITY), int(jpeg_quality)])
    return bytes(buf.tobytes()) if ok else None


class FaceCollector:
    """Orquesta detector + calidad + `BestShotCollector` para UN Guardian (una camara)."""

    def __init__(self, detector_loader: Optional[Callable[[], Any]] = None, *,
                 min_quality: float = DEFAULT_MIN_FACE_QUALITY, head_fraction: float = DEFAULT_HEAD_FRACTION,
                 box_margin: float = DEFAULT_BOX_MARGIN, min_face_score: float = DEFAULT_MIN_SCORE,
                 name: str = 'cam', best_shots: Optional[BestShotCollector] = None,
                 retry_seconds: float = DEFAULT_RETRY_SECONDS, clock: Callable[[], float] = time.monotonic) -> None:
        self._loader = detector_loader or _default_loader
        self._retry_seconds = float(retry_seconds)
        self._clock = clock
        self.min_quality = float(min_quality)
        self.head_fraction = float(head_fraction)
        self.box_margin = float(box_margin)
        self.min_face_score = float(min_face_score)
        self._name = name
        self._shots = best_shots or BestShotCollector()
        self._lock = threading.Lock()              # protege `_shots` (job y hilo de envio del paso)
        self._executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix=f'face-{name}')
        self._future: Optional[Future] = None
        self._detector: Any = None
        self._retry_at = float('-inf')             # hasta cuando espera tras un fallo de carga
        self._last_error_log = float('-inf')

    # ------------------------------------------------------------------ estado
    @property
    def disabled(self) -> bool:
        """True mientras dura la espera tras un fallo de carga (pesos no disponibles): el rostro de esta camara
        esta en pausa, se reintentara solo."""
        return self._clock() < self._retry_at

    @property
    def busy(self) -> bool:
        future = self._future
        return future is not None and not future.done()

    def pending_tracks(self) -> int:
        with self._lock:
            return len(self._shots)

    # ------------------------------------------------------------------ entrada
    def submit(self, frame: np.ndarray, now: float, tracks: Sequence[PersonTrack]) -> bool:
        """Ofrece un cuadro procesado. NUNCA espera ni encola: True si el trabajo se acepto; False si
        el modulo esta apagado, no hay personas, o ya hay un trabajo en curso (el cuadro se descarta).
        El cuadro se copia solo cuando se acepta: quien captura puede reutilizar su buffer."""
        if self.disabled or frame is None:
            return False
        if not tracks:
            self._expire_idle(now)
            return False
        if self.busy:
            return False
        ordered = sorted(tracks, key=lambda t: -_area(t[1]))[:MAX_PEOPLE_PER_FRAME]
        try:
            self._future = self._executor.submit(self._run, frame.copy(), float(now), list(ordered))
        except RuntimeError:   # el executor ya se cerro (apagado)
            return False
        return True

    def _expire_idle(self, now: float) -> None:
        """Suelta los candidatos de tracks inactivos cuando llega un cuadro sin personas (el trabajo en hilo
        propio solo corre con personas). Barato y sin bloquear el bucle de cuadros: si el hilo propio tiene
        el candado en ese instante, se omite y lo hace el siguiente cuadro."""
        if not self._lock.acquire(blocking=False):
            return
        try:
            self._shots.expire(float(now))
        finally:
            self._lock.release()

    def take(self, track_id: int) -> Optional[FaceShot]:
        """El mejor rostro del track (o None) y LIBERA sus candidatos. Se llama al emitir el paso."""
        return self.take_shots(track_id).best

    def take_shots(self, track_id: int) -> FaceShots:
        """Como `take`, y ademas los recortes alineados de los K candidatos (copias, el mejor primero) para
        vectorizarlos en el nivel `shadow`. LIBERA el track. El candado del colector se suelta antes de copiar:
        nunca queda tomado durante la vectorizacion (que ocurre despues, fuera de este modulo)."""
        with self._lock:
            shots = self._shots.finish(track_id)     # el track ya no esta en el colector: `shots` es nuestro
        best: Optional[FaceShot] = None
        for shot in shots:                       # el mejor primero
            jpeg = shot.info.get('jpeg')
            if isinstance(jpeg, (bytes, bytearray)) and jpeg:
                best = FaceShot(jpeg=bytes(jpeg), quality=float(shot.quality))
                break
        aligned = [shot.aligned.copy() for shot in shots if isinstance(shot.aligned, np.ndarray)]
        return FaceShots(best=best, aligned=aligned, detecting=self._detector is not None and not self.disabled)

    def reset(self) -> None:
        """Suelta todos los candidatos (el nivel de la camara paso a `off`)."""
        with self._lock:
            self._shots.finish_all()

    def shutdown(self) -> None:
        self._executor.shutdown(wait=False)
        self.reset()

    # ------------------------------------------------------------------ trabajo (hilo propio)
    def _run(self, frame: np.ndarray, now: float, tracks: List[PersonTrack]) -> None:
        try:
            detector = self._get_detector()
            if detector is None:
                return
            for track_id, box, _conf in tracks:
                with self._lock:
                    self._shots.touch(track_id, now)
                candidate = self._candidate(detector, frame, now, box)
                if candidate is not None:
                    with self._lock:
                        self._shots.offer(track_id, candidate)
            with self._lock:
                self._shots.expire(now)   # tracks inactivos / evictados: se sueltan solos
        except FaceModelsUnavailable as exc:
            self._pause_for_missing_weights(exc)
        except Exception:
            self._log_failure()

    def _get_detector(self) -> Any:
        if self._detector is None:
            try:
                self._detector = self._loader()
            except Exception as exc:
                # Pesos sin montar, sha256 distinto u onnxruntime roto: no es definitivo (pueden corregirse sin
                # reiniciar el worker), pero tampoco se reintenta en cada cuadro: se espera `retry_seconds`.
                self._pause_for_missing_weights(exc)
                return None
        return self._detector

    def _pause_for_missing_weights(self, reason: Exception) -> None:
        if not self.disabled:
            self._retry_at = self._clock() + self._retry_seconds
            logging.warning('[FACE] %s: modulo de rostro en PAUSA en este worker (%s). Los pasos se envian sin '
                            'rostro; se reintenta en %.0f s. Revisa LPR_FACE_MODELS_DIR / onnxruntime',
                            self._name, reason, self._retry_seconds)

    def _log_failure(self) -> None:
        now = time.monotonic()
        if now - self._last_error_log >= ERROR_LOG_INTERVAL_S:
            self._last_error_log = now
            logging.exception('[FACE] %s: error buscando el rostro (el paso se envia sin el)', self._name)

    def _candidate(self, detector: Any, frame: np.ndarray, now: float, person_box: Sequence[float]
                   ) -> Optional[FaceCandidate]:
        x1, y1, x2, y2 = (float(v) for v in person_box)
        region = (x1, y1, x2, y1 + (y2 - y1) * self.head_fraction)
        faces = detector.detect_in_box(frame, region, self.box_margin, self.min_face_score)
        face = pick_face(faces, region)
        if face is None:
            return None
        aligned = align_face(frame, face.landmarks)
        quality = compute_quality(face.landmarks, face.score, aligned)
        if quality.score < self.min_quality:
            return None
        jpeg = encode_face_crop(frame, face.box)
        if jpeg is None:
            return None
        info: Dict[str, Any] = {'jpeg': jpeg, **quality.as_dict()}
        return FaceCandidate(aligned=aligned, quality=quality.score, timestamp=now, box=face.box, info=info)


def _area(box: Sequence[float]) -> float:
    return max(0.0, float(box[2]) - float(box[0])) * max(0.0, float(box[3]) - float(box[1]))


def _default_loader() -> Any:
    """El detector COMPARTIDO del proceso (una sola sesion para todas las camaras)."""
    from lpr.face.shared_models import get_shared_models   # perezoso: importar el modulo no toca onnxruntime
    models = get_shared_models()
    detector = models.get_detector()
    if detector is None:
        raise FaceModelsUnavailable(models.failure('detector') or 'detector de rostro no disponible')
    return detector
