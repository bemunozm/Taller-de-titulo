"""Mejor foto del rostro de cada persona seguida por el Guardian (modulo de rostro, nivel `bestshot`).

    cuadro procesado + cajas de persona por track_id
        -> (hilo PROPIO) SCRFD en la caja de la persona -> alineado + calidad -> `BestShotCollector`
    al emitir el paso de un track -> `take(track_id)` = el mejor rostro como JPEG + su calidad

NO identifica a nadie, no calcula vectores y no carga AdaFace: solo guarda el recorte del rostro mas
nitido/frontal visto mientras la persona estaba seguida, para adjuntarlo al paso peatonal.

Reglas que este modulo garantiza (estan cubiertas por tests):

* Nada de rostro corre en el hilo del bucle de captura ni en el camino de `gate_safety`: el trabajo
  va a un `ThreadPoolExecutor(max_workers=1)` PROPIO. `submit` solo mira si hay un trabajo en curso
  y, si lo hay, DESCARTA el cuadro para rostro (nunca encola, nunca espera).
* Los pesos se cargan perezosamente, en ese hilo, al primer trabajo. Si faltan
  (`FaceModelsUnavailable`) se avisa UNA vez y el rostro queda desactivado en este worker: el paso
  se envia como siempre. Cualquier otra excepcion del detector se registra (con tope de frecuencia)
  y tampoco rompe nada.
* Limites conocidos: (1) por cuadro solo se procesan las `MAX_PEOPLE_PER_FRAME` (4) personas de caja
  mas grande; las demas se ven en un cuadro posterior. (2) El apagado por fallo de carga dura TODO el
  proceso y no se reintenta: si los pesos se montan (o se corrigen) despues de arrancar el worker,
  hay que reiniciarlo.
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

# Niveles del modulo de rostro, de menor a mayor. Hoy solo estos dos; `shadow`/`identify` llegan en
# una fase posterior (basta agregarlos aqui, a `settings.LPR_FACE_MODE` y al backend).
FACE_MODE_OFF = 'off'
FACE_MODE_BESTSHOT = 'bestshot'
FACE_MODES: Tuple[str, ...] = (FACE_MODE_OFF, FACE_MODE_BESTSHOT)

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

PersonTrack = Tuple[int, Tuple[float, float, float, float], float]


def min_face_mode(*modes: str) -> str:
    """El nivel mas bajo de los dados (el efectivo de una camara = minimo entre el techo global y el
    de la camara). Un nivel desconocido cuenta como `off`."""
    ranks = [FACE_MODES.index(m) if m in FACE_MODES else 0 for m in modes]
    return FACE_MODES[min(ranks)] if ranks else FACE_MODE_OFF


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
                 name: str = 'cam', best_shots: Optional[BestShotCollector] = None) -> None:
        self._loader = detector_loader or _default_loader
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
        self._disabled = False
        self._last_error_log = float('-inf')

    # ------------------------------------------------------------------ estado
    @property
    def disabled(self) -> bool:
        """True si los pesos no estan disponibles: el rostro quedo apagado en este worker."""
        return self._disabled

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
        if self._disabled or frame is None:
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
        with self._lock:
            shots = self._shots.finish(track_id)
        for shot in shots:                       # el mejor primero
            jpeg = shot.info.get('jpeg')
            if isinstance(jpeg, (bytes, bytearray)) and jpeg:
                return FaceShot(jpeg=bytes(jpeg), quality=float(shot.quality))
        return None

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
            self._disable_for_missing_weights(exc)
        except Exception:
            self._log_failure()

    def _get_detector(self) -> Any:
        if self._detector is None:
            try:
                self._detector = self._loader()
            except FaceModelsUnavailable as exc:
                self._disable_for_missing_weights(exc)
                return None
            except Exception as exc:
                # Un loader que falla de otra forma (onnxruntime roto, pesos corruptos) tampoco se
                # arreglara solo: es definitivo, no se reintenta construir la sesion en cada trabajo.
                self._disable_for_missing_weights(exc)
                return None
        return self._detector

    def _disable_for_missing_weights(self, reason: Exception) -> None:
        if not self._disabled:
            self._disabled = True
            logging.warning('[FACE] %s: modulo de rostro DESACTIVADO en este worker (%s). Los pasos se envian sin '
                            'rostro; revisa LPR_FACE_MODELS_DIR / onnxruntime', self._name, reason)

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
    from lpr.face.detector import load_detector   # perezoso: importar el modulo no toca onnxruntime
    return load_detector()
