"""Mejor foto del rostro de cada persona seguida por el Guardian (modulo de rostro, niveles `bestshot` y `shadow`).

    cuadro procesado + cajas de persona por identidad de persona (ver mas abajo)
        -> (hilo PROPIO) SCRFD en la FRANJA DE CABEZA de cada persona -> asignacion exclusiva rostro<->persona
           (`lpr/face/association.py`) -> alineado + calidad (robusta a rejas) -> POOL de candidatos por persona
    al emitir el paso de una persona -> `take(person)` = el mejor rostro como JPEG + su calidad
                                     -> `take_shots(person, crossed_at, limit)` = ademas los recortes alineados
                                        de los mejores candidatos de la ventana del cruce, con sus metadatos

IDENTIDAD. El colector guarda por la identidad CANONICA de la persona que le da el worker
(`GuardianRules.person_ids`: el id del primer track, heredado por el motor de reglas en cada re-enlace), no por
el `track_id` crudo de ByteTrack: si ByteTrack cambia el id a mitad del recorrido el pool sigue siendo de la
misma persona, y el paso (`PassageDecision.person_id`) toma exactamente ese pool.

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
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

import cv2
import numpy as np

from lpr.face.align import align_face
from lpr.face.association import (
    DEFAULT_AMBIGUITY_RATIO,
    DEFAULT_HEAD_FRACTION,
    DEFAULT_MAX_WIDTH_RATIO,
    DEFAULT_MIN_WIDTH_RATIO,
    assign_faces,
    head_region,
)
from lpr.face.best_shot import BestShotCollector, FaceCandidate
from lpr.face.detector import DEFAULT_BOX_MARGIN, DEFAULT_MIN_SCORE, crop_with_margin
from lpr.face.models import FaceModelsUnavailable
from lpr.face.quality import compute_quality
from lpr.face.selection import (
    DEFAULT_MIN_SEPARATION_S,
    DEFAULT_WINDOW_S,
    select_around_crossing,
    select_best_of_track,
)

# Niveles del modulo de rostro, de menor a mayor: cada uno incluye lo del anterior. `shadow` agrega la
# comparacion con la galeria (no muestra ni decide nada). `identify` llegaria despues (basta agregarlo
# aqui, a `settings.LPR_FACE_MODE` y al backend).
FACE_MODE_OFF = 'off'
FACE_MODE_BESTSHOT = 'bestshot'
FACE_MODE_SHADOW = 'shadow'
FACE_MODES: Tuple[str, ...] = (FACE_MODE_OFF, FACE_MODE_BESTSHOT, FACE_MODE_SHADOW)

# Calidad minima (0..1) por defecto para que un rostro sea candidato (`LPR_FACE_MIN_QUALITY`).
DEFAULT_MIN_FACE_QUALITY = 0.25
# Cuadros mas recientes que el pool nunca expulsa por calidad (el cruce aun no ocurrio: sin esto una racha de
# buenas tomas tempranas deja vacia la ventana del cruce).
RECENT_RESERVE = 6
# Cuantos candidatos guarda el pool por persona (el cruce aun no ocurrio mientras se la sigue) y cuantos
# recortes lleva el paso al final.
DEFAULT_POOL_SIZE = 16
DEFAULT_SHOTS = 5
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


@dataclass(eq=False)
class ShotInfo:
    """Un recorte elegido para el paso, con todo lo que se necesita para vectorizarlo, auditarlo y
    reordenarlo. `quality` es la calidad FINAL (la barata, o la compuesta con la norma del vector cuando
    `ShadowIdentifier` la midio); `cheap_quality` la que dio `quality.compute_quality`. `dt` = instante del
    cuadro menos instante del cruce (negativo = antes); `in_window` False = del resto del track (completa)."""
    aligned: np.ndarray
    quality: float
    cheap_quality: float
    det_score: float
    dt: float
    in_window: bool = True
    jpeg: Optional[bytes] = None
    norm: Optional[float] = None
    vector: Optional[np.ndarray] = None


@dataclass(frozen=True)
class FaceShots:
    """Lo que se lleva una persona al cerrar su paso: el mejor rostro como JPEG (o None) y COPIAS de los
    recortes alineados 112x112 BGR de los K candidatos (el mejor primero), para vectorizarlos.

    `items` = los mismos recortes con sus metadatos (`ShotInfo`), hasta `limit` (mas que K si el llamador
    quiere reordenar por la norma del vector); `aligned` son los K primeros. `fallback` = algun recorte salio
    de FUERA de la ventana del cruce. Los consumidores que solo conocen `best`/`aligned` siguen funcionando.

    `detecting` distingue "no hubo rostro utilizable" (el detector corrio: True) de "el detector no estaba
    disponible" (pesos sin montar / modelo sin cargar / modulo apagado: False). En el segundo caso no se sabe
    si la persona mostro el rostro, asi que el paso no debe llevar `identity` (ni `no_frames`)."""
    best: Optional[FaceShot]
    aligned: List[np.ndarray]
    detecting: bool = True
    items: List[ShotInfo] = field(default_factory=list)
    fallback: bool = False
    k: int = DEFAULT_SHOTS

    def top(self, k: Optional[int] = None) -> List[ShotInfo]:
        """Los `k` primeros recortes (por defecto los K del paso), segun el orden actual de `items`."""
        return self.items[: self.k if k is None else int(k)]

    def best_now(self) -> Optional[FaceShot]:
        """El mejor rostro segun el orden ACTUAL de `items` (tras reordenar por la norma), o `best`."""
        for item in self.items:
            if item.jpeg:
                return FaceShot(jpeg=item.jpeg, quality=float(item.quality))
        return self.best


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
                 retry_seconds: float = DEFAULT_RETRY_SECONDS, clock: Callable[[], float] = time.monotonic,
                 min_width_ratio: float = DEFAULT_MIN_WIDTH_RATIO, max_width_ratio: float = DEFAULT_MAX_WIDTH_RATIO,
                 ambiguity_ratio: float = DEFAULT_AMBIGUITY_RATIO, pool_size: int = DEFAULT_POOL_SIZE,
                 shots: int = DEFAULT_SHOTS, window_s: float = DEFAULT_WINDOW_S,
                 min_separation_s: float = DEFAULT_MIN_SEPARATION_S) -> None:
        self._loader = detector_loader or _default_loader
        self._retry_seconds = float(retry_seconds)
        self._clock = clock
        self.min_quality = float(min_quality)
        self.head_fraction = float(head_fraction)
        self.box_margin = float(box_margin)
        self.min_face_score = float(min_face_score)
        self.min_width_ratio = float(min_width_ratio)
        self.max_width_ratio = float(max_width_ratio)
        self.ambiguity_ratio = float(ambiguity_ratio)
        self.k = max(1, int(shots))
        self.window_s = float(window_s)
        self.min_separation_s = float(min_separation_s)
        self._name = name
        self._shots = best_shots or BestShotCollector(k=max(self.k, int(pool_size)),
                                                      recent_reserve=RECENT_RESERVE)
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
        """El mejor rostro de la persona (o None) y LIBERA sus candidatos. Se llama al emitir el paso."""
        return self.take_shots(track_id).best

    def take_shots(self, track_id: int, crossed_at: Optional[float] = None,
                   limit: Optional[int] = None) -> FaceShots:
        """Como `take`, y ademas los recortes alineados de los candidatos elegidos (copias, el mejor primero)
        para vectorizarlos en el nivel `shadow`. LIBERA a la persona. El candado del colector se suelta antes
        de copiar: nunca queda tomado durante la vectorizacion (que ocurre despues, fuera de este modulo).

        `crossed_at` (mismo reloj que `submit`) = instante del cruce de la linea: primero los candidatos de la
        ventana `window_s` a su alrededor y, hasta completar `limit`, los mejores del resto del track (la ventana
        es preferencia, no limite), con separacion temporal (ver `lpr/face/selection.py`). Sin el, los mejores del track. `limit` = cuantos candidatos devolver en
        `items` (por defecto K); `aligned` y `best` siguen siendo los K mejores."""
        with self._lock:
            pool = self._shots.finish(track_id)      # la persona ya no esta en el colector: `pool` es nuestro
        want = max(self.k, int(limit)) if limit is not None else self.k
        if crossed_at is None:
            selection = select_best_of_track(pool, limit=want, min_separation_s=self.min_separation_s)
        else:
            selection = select_around_crossing(pool, float(crossed_at), limit=want, window_s=self.window_s,
                                               min_separation_s=self.min_separation_s)
        items = [self._item(shot, in_window, crossed_at)
                 for shot, in_window in zip(selection.shots, selection.in_window)
                 if isinstance(shot.aligned, np.ndarray)]
        best: Optional[FaceShot] = None
        for item in items[: self.k]:                  # el mejor primero
            if item.jpeg:
                best = FaceShot(jpeg=item.jpeg, quality=float(item.quality))
                break
        return FaceShots(best=best, aligned=[item.aligned.copy() for item in items[: self.k]],
                         detecting=self._detector is not None and not self.disabled, items=items,
                         fallback=selection.fallback, k=self.k)

    @staticmethod
    def _item(shot: FaceCandidate, in_window: bool, crossed_at: Optional[float]) -> ShotInfo:
        jpeg = shot.info.get('jpeg')
        return ShotInfo(aligned=shot.aligned.copy(), quality=float(shot.quality), cheap_quality=float(shot.quality),
                        det_score=float(shot.info.get('det_score', shot.info.get('detector', 0.0))),
                        dt=0.0 if crossed_at is None else float(shot.timestamp) - float(crossed_at),
                        in_window=in_window,
                        jpeg=bytes(jpeg) if isinstance(jpeg, (bytes, bytearray)) and jpeg else None)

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
            people: List[Tuple[int, Tuple[float, float, float, float]]] = []
            faces: List[Any] = []
            for track_id, box, _conf in tracks:
                with self._lock:
                    self._shots.touch(track_id, now)
                region = head_region(box, self.head_fraction)
                faces.extend(detector.detect_in_box(frame, region, self.box_margin, self.min_face_score))
                people.append((track_id, box))
            # UN rostro = UNA persona, solo en la franja de cabeza y con ancho plausible; los ambiguos se
            # descartan en este cuadro (ver `lpr/face/association.py`).
            assigned = assign_faces(people, faces, self.head_fraction, self.min_width_ratio, self.max_width_ratio,
                                    self.ambiguity_ratio)
            for track_id, face in assigned.items():
                candidate = self._candidate(frame, now, face)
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

    def _candidate(self, frame: np.ndarray, now: float, face: Any) -> Optional[FaceCandidate]:
        aligned = align_face(frame, face.landmarks)
        quality = compute_quality(face.landmarks, face.score, aligned)
        if quality.score < self.min_quality:
            return None
        jpeg = encode_face_crop(frame, face.box)
        if jpeg is None:
            return None
        info: Dict[str, Any] = {'jpeg': jpeg, **quality.as_dict(), 'det_score': float(face.score)}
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
