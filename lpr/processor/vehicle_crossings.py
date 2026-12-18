"""Cruces de VEHICULO (con o sin patente leida) y su envio al backend.

La patente solo se lee en algunos cuadros, pero el vehiculo es un objeto grande y estable:
su track (`VehicleTracker`, ByteTrack) existe aunque ninguna patente se lea. Este modulo evalua,
sobre ese track, si el vehiculo CRUZO la linea de direccion de la camara (la misma geometria que
usa `PlateTracker._crossing_problem` via `utils/direction.detect_line_crossing`) y emite UN cruce
por vehiculo. Con el total de cruces contados el backend calcula el porcentaje de lectura de
patentes (`contracts/vehicle-crossings.json`, `contracts/metrics-lpr.json`).

Dos piezas:

* `VehicleCrossingTracker` (puro, sin cv2): por cuadro recibe los vehiculos vivos y sus
  trayectorias y devuelve los cruces nuevos. Ademas lleva, por vehiculo, los instantes que
  alimentan la metrica del tiempo de respuesta (`firstSeenAt` = primer cuadro dentro de la zona,
  `wokeAt` = despertar del modo reposo que lo cubrio, `crossedAt`), que la lectura de patente
  envia en `meta.timing`. Una camara SIN linea valida no emite cruces (si lleva los instantes).
  Antirrebote: un vehiculo cruza una sola vez por id canonico, y un id nuevo (relink fallido de
  ByteTrack) que "cruza" en el mismo sentido y lugar justo despues de un cruce no se vuelve a emitir.

* `VehicleCrossingSender`: cola ACOTADA + un hilo propio que codifica las fotos y hace el POST.
  Nunca bloquea el pipeline: si la cola se llena descarta el cruce y lo cuenta. Antes de enviar
  espera una gracia corta y consulta la patente que el worker emitio para ese vehiculo (`plate_for`):
  una patente emitida despues del cruce tambien viaja en el evento.

Todos los instantes son epoch en SEGUNDOS (float) del reloj de pared del worker; el backend los
recibe en milisegundos. Hilos: `update` lo llama un solo hilo (la etapa V del pipeline); `timing_of`
puede leerse desde otro (bajo `_lock`).
"""
import logging
import math
import queue
import threading
import time
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

from lpr.utils.direction import DirectionLine, PathPoint, detect_line_crossing
from lpr.utils.zones import point_in_any

Box = Tuple[float, float, float, float]

# Despertar del modo reposo que "cubre" a un vehiculo: el vehiculo nace como mucho esta cantidad de
# segundos DESPUES del despertar (el anillo de catch-up entrega cuadros ANTERIORES al despertar, de ahi
# la holgura hacia atras, que se suma al largo del anillo).
WOKE_AFTER_SECONDS = 20.0
WOKE_BEFORE_MARGIN_SECONDS = 2.0
# Un vehiculo muerto conserva sus instantes este tiempo: una patente puede emitirse al CERRAR su track.
STATE_TTL_SECONDS = 30.0
MAX_STATES = 256
# Antirrebote entre ids distintos: mismo sentido, dentro de este tiempo y a menos de una diagonal de la caja.
DEBOUNCE_SECONDS = 3.0
MAX_RECENT = 16
# Cola de envio y gracia antes de enviar (para adjuntar la patente que se emita justo despues del cruce).
SENDER_QUEUE_SIZE = 8
SENDER_GRACE_SECONDS = 3.0
# Reintentos del POST (es idempotente: el backend dedupe por camara + vehiculo + instante).
SENDER_MAX_ATTEMPTS = 3
SENDER_RETRY_BACKOFF_SECONDS = 0.5


@dataclass
class VehicleCrossing:
    """Un vehiculo que cruzo la linea. Instantes en segundos epoch (reloj de pared)."""
    vehicle_uid: int
    direction: str
    crossed_at: float
    first_seen_at: float
    woke_at: Optional[float]
    box: Box
    plate: Optional[str] = None


@dataclass
class VehicleTiming:
    """Instantes de un vehiculo (epoch s): lo que `meta.timing` de una lectura necesita."""
    first_seen_at: float
    woke_at: Optional[float] = None
    crossed_at: Optional[float] = None


@dataclass
class _State:
    first_seen_at: float
    woke_at: Optional[float]
    last_seen_wall: float
    crossed_at: Optional[float] = None
    crossed: bool = False   # ya evaluado (emitido o suprimido por antirrebote): no se vuelve a emitir


@dataclass
class _Recent:
    wall: float
    direction: str
    bottom: Tuple[float, float]


def _bottom_center(box: Box) -> Tuple[float, float]:
    return (box[0] + box[2]) / 2.0, box[3]


class VehicleCrossingTracker:
    def __init__(self, debounce_seconds: float = DEBOUNCE_SECONDS, woke_before_seconds: float = 7.0,
                 woke_after_seconds: float = WOKE_AFTER_SECONDS) -> None:
        self.debounce_seconds = float(debounce_seconds)
        self.woke_before_seconds = float(woke_before_seconds)
        self.woke_after_seconds = float(woke_after_seconds)
        self._states: Dict[int, _State] = {}
        self._recent: List[_Recent] = []
        self._lock = threading.Lock()
        self.crossings_total = 0
        self.suppressed_total = 0

    # ------------------------------------------------------------------
    def update(self, vehicles: Sequence[Tuple[int, Box]], paths: Optional[Dict[int, Sequence[PathPoint]]],
               line: Optional[DirectionLine], frame_size: Tuple[int, int],
               zone_polygons: Sequence[Any], wall_now: float,
               woke_at: Optional[float] = None) -> List[VehicleCrossing]:
        """Un cuadro. `vehicles` = `[(id canonico, caja)]` vistos en ESTE cuadro; `paths` = trayectorias
        por id canonico (los ids vivos); `zone_polygons` = poligonos de la zona en pixeles (vacio = todo el
        cuadro); `wall_now` = hora de pared del cuadro (epoch s); `woke_at` = ultimo despertar del reposo
        (epoch s, None si la camara no usa reposo). Devuelve los cruces NUEVOS de este cuadro."""
        found: List[VehicleCrossing] = []
        w, h = int(frame_size[0]), int(frame_size[1])
        with self._lock:
            for uid, box in vehicles:
                inside = (not zone_polygons) or point_in_any(_bottom_center(box), zone_polygons)
                state = self._states.get(uid)
                if state is None:
                    if not inside:
                        continue   # solo cuenta desde que pisa la zona
                    state = self._states[uid] = _State(
                        first_seen_at=wall_now, woke_at=self._covering_wake(woke_at, wall_now),
                        last_seen_wall=wall_now)
                state.last_seen_wall = wall_now
                if state.crossed or line is None or w <= 0 or h <= 0:
                    continue
                path = paths.get(uid) if paths is not None else None
                direction = detect_line_crossing(path, line, w, h) if path else None
                if direction is None:
                    continue
                state.crossed = True
                state.crossed_at = wall_now
                if self._is_bounce(direction, box, wall_now):
                    self.suppressed_total += 1
                    logging.debug('Cruce de vehiculo %s suprimido por antirrebote (%s)', uid, direction)
                    continue
                self._remember(direction, box, wall_now)
                self.crossings_total += 1
                found.append(VehicleCrossing(
                    vehicle_uid=uid, direction=direction, crossed_at=wall_now,
                    first_seen_at=min(state.first_seen_at, wall_now), woke_at=state.woke_at, box=box))
            self._prune(wall_now, {uid for uid, _box in vehicles} if paths is None else set(paths))
        return found

    def timing_of(self, vehicle_uid: Optional[int]) -> Optional[VehicleTiming]:
        """Instantes conocidos del vehiculo (None si no se le siguio dentro de la zona)."""
        if vehicle_uid is None:
            return None
        with self._lock:
            state = self._states.get(vehicle_uid)
            if state is None:
                return None
            return VehicleTiming(state.first_seen_at, state.woke_at, state.crossed_at)

    def reset(self) -> None:
        with self._lock:
            self._states.clear()
            self._recent.clear()

    # ------------------------------------------------------------------
    def _covering_wake(self, woke_at: Optional[float], first_seen: float) -> Optional[float]:
        if woke_at is None:
            return None
        delta = first_seen - woke_at
        if -self.woke_before_seconds <= delta <= self.woke_after_seconds:
            return woke_at
        return None

    def _is_bounce(self, direction: str, box: Box, wall: float) -> bool:
        diag = math.hypot(box[2] - box[0], box[3] - box[1])
        bx, by = _bottom_center(box)
        for r in self._recent:
            if (r.direction == direction and wall - r.wall <= self.debounce_seconds
                    and math.hypot(bx - r.bottom[0], by - r.bottom[1]) <= diag):
                return True
        return False

    def _remember(self, direction: str, box: Box, wall: float) -> None:
        self._recent.append(_Recent(wall, direction, _bottom_center(box)))
        del self._recent[:-MAX_RECENT]

    def _prune(self, wall_now: float, alive: set) -> None:
        self._recent = [r for r in self._recent if wall_now - r.wall <= self.debounce_seconds]
        if len(self._states) <= MAX_STATES and not any(
                uid not in alive and wall_now - st.last_seen_wall > STATE_TTL_SECONDS
                for uid, st in self._states.items()):
            return
        for uid in [uid for uid, st in self._states.items()
                    if uid not in alive and wall_now - st.last_seen_wall > STATE_TTL_SECONDS]:
            del self._states[uid]
        while len(self._states) > MAX_STATES:   # tope duro: el mas viejo
            del self._states[min(self._states, key=lambda k: self._states[k].last_seen_wall)]


# ----------------------------------------------------------------------------
# Envio asincrono
# ----------------------------------------------------------------------------
@dataclass
class CrossingJob:
    crossing: VehicleCrossing
    crop: Any = None            # recorte BGR del vehiculo (copia) o None
    frame: Any = None           # cuadro completo BGR con la caja dibujada (copia) o None
    send_not_before: float = 0.0   # time.monotonic()


class VehicleCrossingSender:
    """Cola acotada + hilo propio: codifica las fotos y envia el cruce. `post(payload)` devuelve el
    estado HTTP; `encode(image, what)` el JPEG base64 o None; `plate_for(uid)` la patente emitida."""

    def __init__(self, camera_id: str, post: Callable[[dict], int], encode: Callable[[Any, str], Optional[str]],
                 plate_for: Callable[[int], Optional[str]], maxsize: int = SENDER_QUEUE_SIZE,
                 grace_seconds: float = SENDER_GRACE_SECONDS, name: Optional[str] = None) -> None:
        self.camera_id = camera_id
        self._post = post
        self._encode = encode
        self._plate_for = plate_for
        self._queue: 'queue.Queue[Optional[CrossingJob]]' = queue.Queue(maxsize=max(1, int(maxsize)))
        self.grace_seconds = max(0.0, float(grace_seconds))
        self._thread: Optional[threading.Thread] = None
        self._stop = threading.Event()
        self._name = name or f'crossings-{camera_id}'
        self._start_lock = threading.Lock()
        self.sent = 0
        self.failed = 0
        self.dropped = 0

    @property
    def full(self) -> bool:
        return self._queue.full()

    def submit(self, job: CrossingJob) -> bool:
        """Encola sin bloquear. False (y `dropped += 1`) si la cola esta llena."""
        self._ensure_thread()
        job.send_not_before = time.monotonic() + self.grace_seconds
        try:
            self._queue.put_nowait(job)
            return True
        except queue.Full:
            self.dropped += 1
            logging.warning('Cola de cruces de vehiculo llena (%s): cruce descartado [descartados=%d]',
                            self.camera_id, self.dropped)
            return False

    def _ensure_thread(self) -> None:
        if self._thread is not None:
            return
        with self._start_lock:
            if self._thread is None:
                self._thread = threading.Thread(target=self._run, name=self._name, daemon=True)
                self._thread.start()

    def stop(self, timeout: float = 10.0) -> None:
        """Vacia lo encolado (sin esperar la gracia) y detiene el hilo."""
        self._stop.set()
        thread = self._thread
        if thread is None:
            return
        try:
            self._queue.put_nowait(None)
        except queue.Full:
            pass
        thread.join(timeout)

    def _run(self) -> None:
        while True:
            job = self._queue.get()
            if job is None:
                return
            try:
                if not self._stop.is_set():
                    delay = job.send_not_before - time.monotonic()
                    if delay > 0:
                        self._stop.wait(delay)
                self._send(job)
            except Exception:
                self.failed += 1
                logging.exception('No se pudo enviar el cruce de vehiculo (%s)', self.camera_id)

    def _send(self, job: CrossingJob) -> None:
        crossing = job.crossing
        plate = crossing.plate or self._plate_for(crossing.vehicle_uid)
        payload: Dict[str, Any] = {
            'cameraId': self.camera_id,
            'vehicleUid': int(crossing.vehicle_uid),
            'direction': crossing.direction,
            'crossedAt': int(crossing.crossed_at * 1000),
            'firstSeenAt': int(min(crossing.first_seen_at, crossing.crossed_at) * 1000),
        }
        if crossing.woke_at is not None:
            payload['wokeAt'] = int(crossing.woke_at * 1000)
        if plate:
            payload['plate'] = plate
        if job.crop is not None:
            crop_b64 = self._encode(job.crop, 'el recorte del vehiculo')
            if crop_b64 is not None:
                payload['snapshot_jpeg_b64'] = crop_b64
        if job.frame is not None:
            frame_b64 = self._encode(job.frame, 'el cuadro del cruce')
            if frame_b64 is not None:
                payload['full_frame_jpeg_b64'] = frame_b64
        status = self._post_with_retries(payload)
        if 200 <= int(status) < 300:
            self.sent += 1
        else:
            self.failed += 1
            logging.warning('El backend no acepto el cruce de vehiculo de %s (estado %s) [fallidos=%d]',
                            self.camera_id, status, self.failed)

    @staticmethod
    def _retryable(status: int) -> bool:
        """5xx y 'sin respuesta' (negativos de `client`) se reintentan; un 4xx no (el cuerpo no cambiaria)."""
        return int(status) < 0 or int(status) >= 500

    def _post_with_retries(self, payload: dict) -> int:
        """POST con hasta `SENDER_MAX_ATTEMPTS` intentos y backoff corto, sin bloquear el pipeline (hilo propio)."""
        status = -1
        for attempt in range(1, SENDER_MAX_ATTEMPTS + 1):
            try:
                status = int(self._post(payload))
            except Exception:
                logging.exception('Error enviando el cruce de vehiculo (%s, intento %d)', self.camera_id, attempt)
                status = -1
            if not self._retryable(status) or attempt == SENDER_MAX_ATTEMPTS:
                break
            self._stop.wait(SENDER_RETRY_BACKOFF_SECONDS * attempt)
        return status

    def summary(self) -> str:
        return (f'Cruces de vehiculo ({self.camera_id}): enviados={self.sent} fallidos={self.failed} '
                f'descartados={self.dropped}')
