"""Presencia en vivo en la puerta peatonal junto al portón (interlock `gate-safety`).

El portón vehicular corre su hoja hacia la puerta peatonal: si hay una persona ahí, el backend
retiene la apertura automática por patente. Este módulo es la parte del worker Guardián:

* `box_touches_zone` / `zone_occupied`: ¿alguna persona toca la zona? Test GENEROSO a
  propósito (una persona vista a través de la reja puede tener los pies tapados): pies, centro
  o una fracción significativa de la caja dentro del polígono. Cuenta desde la PRIMERA detección
  (sin `min_hits` ni track estable).
* `GateSafetyMonitor`: máquina de estados. Pasar a ocupada es inmediato; pasar a libre exige un
  intervalo sostenido CON INFERENCIA corriendo y sin personas en la zona. Mientras no esté
  confirmada como libre, el pipeline debe seguir infiriendo aunque no haya movimiento
  (`must_infer`): MOG2 funde con el fondo a una persona quieta.
* `GateSafetyReporter`: hilo de fondo que informa al backend (`POST /gate-safety/presence`).
  Cada cambio sale al instante y, si no, un latido por segundo. SIN cuadros procesados no hay
  latido: el backend ve la señal vencida y no asume "libre".

Puro y testeable: relojes e `send` inyectados, sin red ni cámara.
"""
import logging
import math
import threading
import time
from typing import Callable, Iterable, List, Optional, Sequence, Tuple

import cv2
import numpy as np

from lpr.utils.zones import point_in_polygon

BBox = Tuple[float, float, float, float]

# Fracción de la caja de la persona que debe caer dentro de la zona para contarla aunque ni
# los pies ni el centro estén dentro (p. ej. una persona de pie al borde, vista de lado).
DEFAULT_MIN_OVERLAP = 0.15
# Entre dos inferencias consecutivas no puede haber más que esto para que el intervalo "sin
# personas" cuente como sostenido; con un hueco mayor la cuenta de "libre" se reinicia.
MAX_CLEAR_GAP_SECONDS = 3.0
# Si pasan más de esto sin evaluar ningún cuadro (stream trabado o reconectando), el estado
# "libre" ya no es de fiar: se vuelve a "sin confirmar" y se re-confirma con inferencia real.
RESUME_GAP_SECONDS = 5.0
# Separación mínima entre dos envíos del reportero (un estado que parpadea no puede disparar
# un POST por cuadro); con latido >= 0,5 s son como mucho 4 envíos/s por cámara.
MIN_SEND_INTERVAL_SECONDS = 0.25


def overlap_fraction(bbox: BBox, polygon_px: np.ndarray) -> float:
    """Fracción (0-1) del área de la caja que cae dentro del polígono (píxeles)."""
    x1, y1, x2, y2 = (float(v) for v in bbox)
    area = (x2 - x1) * (y2 - y1)
    if area <= 0 or polygon_px.size == 0:
        return 0.0
    pmin = polygon_px.min(axis=0)
    pmax = polygon_px.max(axis=0)
    # Solo se rasteriza la intersección de la caja con la envolvente del polígono.
    ix1, iy1 = max(x1, float(pmin[0])), max(y1, float(pmin[1]))
    ix2, iy2 = min(x2, float(pmax[0])), min(y2, float(pmax[1]))
    if ix2 <= ix1 or iy2 <= iy1:
        return 0.0
    ox, oy = int(math.floor(ix1)), int(math.floor(iy1))
    width, height = int(math.ceil(ix2)) - ox, int(math.ceil(iy2)) - oy
    if width <= 0 or height <= 0:
        return 0.0
    mask = np.zeros((height, width), dtype=np.uint8)
    shifted = (polygon_px.astype(np.int64) - np.array([ox, oy], dtype=np.int64)).astype(np.int32)
    cv2.fillPoly(mask, [shifted], 1)
    return min(1.0, float(np.count_nonzero(mask)) / area)


def box_touches_zone(bbox: BBox, polygon_px: np.ndarray, min_overlap: float = DEFAULT_MIN_OVERLAP) -> bool:
    """¿La persona toca la zona? Centro inferior (pies) O centro de la caja dentro del
    polígono, O al menos `min_overlap` de la caja dentro."""
    x1, y1, x2, y2 = (float(v) for v in bbox)
    cx = (x1 + x2) / 2.0
    if point_in_polygon((cx, y2), polygon_px) or point_in_polygon((cx, (y1 + y2) / 2.0), polygon_px):
        return True
    return overlap_fraction((x1, y1, x2, y2), polygon_px) >= min_overlap


def zone_occupied(boxes: Iterable[BBox], polygons_px: Sequence[np.ndarray],
                  min_overlap: float = DEFAULT_MIN_OVERLAP) -> bool:
    """¿Alguna persona toca alguna de las zonas `gate-safety`?"""
    for bbox in boxes:
        for poly in polygons_px:
            if box_touches_zone(bbox, poly, min_overlap):
                return True
    return False


class GateSafetyMonitor:
    """Estado de la puerta peatonal: `True` ocupada, `False` libre CONFIRMADA, `None` sin
    confirmar (arranque, tras perder el modelo o al reiniciar). Reloj inyectado (`now`)."""

    def __init__(self, clear_seconds: float = 2.0, max_gap_seconds: float = MAX_CLEAR_GAP_SECONDS,
                 resume_gap_seconds: float = RESUME_GAP_SECONDS) -> None:
        self.clear_seconds = float(clear_seconds)
        self.max_gap_seconds = float(max_gap_seconds)
        self.resume_gap_seconds = float(resume_gap_seconds)
        self._state: Optional[bool] = None
        self._clear_since: Optional[float] = None
        self._last_observed: Optional[float] = None
        self._last_touch: Optional[float] = None

    def touch(self, now: float) -> bool:
        """Se llama con CADA cuadro evaluado (con o sin inferencia). Si pasó más de
        `resume_gap_seconds` desde el cuadro anterior (el stream se trabó o se reconectó), lo que
        se creía de la puerta caducó: vuelve a "sin confirmar". Devuelve True si reinició."""
        previous, self._last_touch = self._last_touch, now
        if previous is not None and now - previous > self.resume_gap_seconds and self._state is not None:
            self.reset()
            return True
        return False

    @property
    def state(self) -> Optional[bool]:
        return self._state

    def must_infer(self) -> bool:
        """El pipeline debe correr YOLO aunque no haya movimiento: la puerta no está
        confirmada como libre (ocupada, esperando confirmar la salida, o sin confirmar)."""
        return self._state is not False

    def observe(self, now: float, occupied: bool) -> bool:
        """Registra el resultado de UNA inferencia. Devuelve True si el estado confirmado cambió."""
        previous_observed, self._last_observed = self._last_observed, now
        if occupied:
            self._clear_since = None
            if self._state is True:
                return False
            self._state = True
            return True
        if self._state is False:
            return False
        if (self._clear_since is None or previous_observed is None
                or now - previous_observed > self.max_gap_seconds):
            # Primera inferencia sin personas (o hubo un hueco): arranca el intervalo.
            self._clear_since = now
        if now - self._clear_since >= self.clear_seconds:
            self._state = False
            self._clear_since = None
            return True
        return False

    def mark_blind(self) -> bool:
        """No hay forma de ver (modelo inutilizable): el estado deja de estar confirmado.
        Devuelve True si cambió."""
        changed = self._state is not None
        self.reset()
        return changed

    def reset(self) -> None:
        self._state = None
        self._clear_since = None
        self._last_observed = None


# (occupied, observed_at_ms) -> ¿el backend lo aceptó (2xx)?
PresenceSender = Callable[[bool, int], bool]


class GateSafetyReporter:
    """Envía la presencia al backend desde un hilo de fondo (el bucle de captura/inferencia
    nunca espera al HTTP).

    `report(occupied)` solo anota el último valor (un único casillero: lo viejo se reemplaza,
    nada se encola). El hilo envía de inmediato cuando el valor cambió y, si no, un latido cada
    `heartbeat_seconds`. Si `report` dejó de llamarse hace más de `frame_stale_seconds` (cámara
    caída, Guardián apagado) el hilo NO envía: el backend debe ver la señal vencida, nunca un
    "libre" repetido por inercia."""

    def __init__(self, send: PresenceSender, heartbeat_seconds: float = 1.0,
                 frame_stale_seconds: Optional[float] = None, clock: Callable[[], float] = time.time,
                 name: str = 'gate-safety', start_thread: bool = True,
                 min_send_interval: float = MIN_SEND_INTERVAL_SECONDS) -> None:
        self.min_send_interval = float(min_send_interval)
        self._last_attempt_at = -math.inf
        self._send = send
        self.heartbeat_seconds = max(0.1, float(heartbeat_seconds))
        self.frame_stale_seconds = float(frame_stale_seconds) if frame_stale_seconds is not None \
            else 3.0 * self.heartbeat_seconds
        self._clock = clock
        self._name = name
        self._start_thread = start_thread
        self._lock = threading.Lock()
        self._latest: Optional[Tuple[bool, float]] = None   # (occupied, instante del último cuadro)
        self._last_sent_state: Optional[bool] = None
        self._last_sent_at = -math.inf
        self._wake = threading.Event()
        self._stop = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self._delivery_failing = False
        self._stalled_logged = False

    # -- hilo de procesado ------------------------------------------------
    def report(self, occupied: bool) -> None:
        now = self._clock()
        with self._lock:
            changed = self._latest is None or self._latest[0] != occupied
            self._latest = (bool(occupied), now)
        self._ensure_thread()
        if changed:
            self._wake.set()

    def clear(self) -> None:
        """Zona quitada o Guardián deshabilitado: nada que informar hasta el próximo `report`."""
        with self._lock:
            self._latest = None
            self._last_sent_state = None
            self._last_sent_at = -math.inf

    def stop(self) -> None:
        self._stop.set()
        self._wake.set()
        thread = self._thread
        if thread is not None and thread is not threading.current_thread():
            thread.join(timeout=3.0)

    # -- hilo de envío ----------------------------------------------------
    def _ensure_thread(self) -> None:
        if not self._start_thread or self._thread is not None or self._stop.is_set():
            return
        self._thread = threading.Thread(target=self._run, name=f'{self._name}-presence', daemon=True)
        self._thread.start()

    def _run(self) -> None:
        while not self._stop.is_set():
            self._wake.wait(self.heartbeat_seconds)
            self._wake.clear()
            if self._stop.is_set():
                break
            try:
                self.tick()
            except Exception:
                logging.exception('Error enviando la presencia de la puerta peatonal')

    def tick(self) -> bool:
        """Un ciclo del hilo (público para los tests). True si se intentó un envío."""
        now = self._clock()
        with self._lock:
            latest, last_state, last_at = self._latest, self._last_sent_state, self._last_sent_at
        if latest is None:
            return False
        occupied, observed = latest
        if now - observed > self.frame_stale_seconds:
            if not self._stalled_logged:
                self._stalled_logged = True
                logging.warning('[GATE-SAFETY] %s sin cuadros procesados hace %.1f s: se deja de informar la '
                                'presencia (el backend verá la señal vencida)', self._name, now - observed)
            return False
        self._stalled_logged = False
        if occupied == last_state and now - last_at < self.heartbeat_seconds * 0.9:
            return False   # ni cambió ni toca el latido
        if now - self._last_attempt_at < self.min_send_interval:
            return False   # un estado que parpadea no dispara un POST por cuadro
        self._last_attempt_at = now
        ok = False
        try:
            ok = bool(self._send(occupied, int(observed * 1000)))
        except Exception:
            logging.exception('No se pudo enviar la presencia de la puerta peatonal')
        if ok:
            if self._delivery_failing:
                logging.info('[GATE-SAFETY] %s: el reporte de presencia al backend se restableció', self._name)
            self._delivery_failing = False
            with self._lock:
                self._last_sent_state = occupied
                self._last_sent_at = now
        elif not self._delivery_failing:
            self._delivery_failing = True
            logging.warning('[GATE-SAFETY] %s: el backend no aceptó el reporte de presencia; se reintenta '
                            'en el próximo latido', self._name)
        return True

