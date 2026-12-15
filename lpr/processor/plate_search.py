"""Busqueda de la patente DENTRO de las cajas de los vehiculos (`LPR_PLATE_SEARCH`).

Hoy el detector de patentes mira todo el rectangulo de la zona a escala nativa (1.0-1.8 MP,
~79 % del tiempo por cuadro). Una patente solo existe sobre un vehiculo: en modo `vehicle` se
busca unicamente en las cajas de los vehiculos (ya calculadas por el seguimiento), a la MISMA
escala por pixel, con ~5x menos pixeles.

- `zone`    (default): sin cambios, este modulo ni se instancia.
- `vehicle`: cada caja -> ROI (+margen, recortado a la zona) -> ROIs que se solapan se
  fusionan -> cada ROI va al mas chico de los lienzos fijos de `PLATE_ROI_BUCKETS`, ampliando
  la ventana con pixeles REALES del cuadro (relleno gris solo si el cuadro no alcanza). Sin
  vehiculos, con un ROI que no entra en el lienzo mayor, con cobertura >= 70 % de la zona o tras
  `fallback_frames` cuadros seguidos sin ninguna patente, si la red de algun lienzo aun no existe
  (nunca se carga torch por un lienzo) o pasado `full_every_seconds` desde el ultimo cuadro de
  zona completa (red de seguridad para lo que el modelo de vehiculos no ve), ese cuadro usa la
  busqueda de zona.
  Politica de estacionados (`parked_policy`, `LPR_PLATE_SEARCH_PARKED`): cuando TODOS los vehiculos que
  tocan la zona estan estacionados (motivo `parked_only`), `skip` (default del entorno) no busca patentes en
  ese cuadro (lista vacia: un auto estacionado ya no da lecturas nuevas y la zona completa costaba ~un cuadro
  entero); `zone` conserva el comportamiento anterior (zona completa en cada cuadro). Lo demas (sin
  vehiculos, ROI que no cabe, cobertura, lienzo no listo, escala, cuadros vacios seguidos y la revision
  periodica de zona completa) no cambia: un auto que llega en movimiento se sigue buscando, y uno que se
  detiene CON patente leida sigue siendo candidato (solo se estaciona tras `PARKED_AFTER_FRAMES` cuadros
  detenido y sin patente en su ROI).
- `shadow`: publica lo que publica `zone` y ademas corre la busqueda por ROI sobre el mismo
  cuadro, solo para comparar (contadores, sin patentes ni imagenes en el log).

Los lienzos tienen forma fija porque NCNN aborta el proceso con otra forma (ver `runtime.py`).
"""
import logging
import math
import statistics
import threading
import time
from collections import Counter
from typing import Any, Callable, Iterable, List, Optional, Sequence, Tuple

import numpy as np

from lpr.detector.plate_buckets import PLATE_ROI_BUCKETS, Shape
from lpr.processor.pipeline import Box, ZoneView, scaled_imgsz
from lpr.utils.zones import point_in_any, point_in_polygon

MODE_ZONE = 'zone'
MODE_VEHICLE = 'vehicle'
MODE_SHADOW = 'shadow'
PLATE_SEARCH_MODES = (MODE_ZONE, MODE_VEHICLE, MODE_SHADOW)

# Politica cuando solo hay vehiculos estacionados (`LPR_PLATE_SEARCH_PARKED`).
PARKED_SKIP = 'skip'
PARKED_ZONE = 'zone'
PARKED_POLICIES = (PARKED_SKIP, PARKED_ZONE)

Rect = Tuple[int, int, int, int]
FloatBox = Tuple[float, float, float, float]

MIN_MARGIN_PX = 32           # margen minimo por lado (cajas chicas)
MAX_COVERAGE = 0.70          # area de lienzos / area de la zona: desde aqui no hay beneficio
DEDUPE_IOMIN = 0.6           # misma patente vista desde dos lienzos (interseccion / area de la menor)
MATCH_IOU = 0.5              # zona vs ROI (shadow)
MAX_VEHICLE_BOXES = 16       # mas cajas candidatas: no se planifican ROI (costo O(n^2) por cuadro)
MAX_POLYGON_VERTICES = 200   # poligono con mas vertices: idem (el test caja-poligono es O(vertices))
PARKED_AFTER_FRAMES = 5      # cuadros detenido y sin patente en su ROI para considerarlo estacionado
STATIC_IOU = 0.9             # caja casi igual a una del cuadro anterior = vehiculo detenido
PAD_VALUE = 114              # gris neutro del relleno (el de ultralytics)
MAX_SAMPLES = 4000           # tope de muestras de tiempo por ventana de reporte

# Motivos por los que un cuadro usa la busqueda de zona completa.
REASON_NO_VEHICLE = 'no_vehicle'
REASON_OVERSIZE = 'oversize'
REASON_COVERAGE = 'coverage'
REASON_SCALE = 'scale'
REASON_NO_ZONE = 'no_zone'
REASON_NOT_READY = 'not_ready'
REASON_PARKED_ONLY = 'parked_only'   # solo hay vehiculos estacionados y la politica es `zone`: zona completa
REASON_PERIODIC = 'periodic'
REASON_EMPTY_RETRY = 'empty_retry'
REASON_ERROR = 'error'


# ---------------------------------------------------------------------------
# Geometria (pura)
# ---------------------------------------------------------------------------
def expand_rect(box: FloatBox, ratio: float, bounds: Rect, min_margin: int = MIN_MARGIN_PX) -> Optional[Rect]:
    """`box` crecida `max(min_margin, ratio * lado)` por cada lado y recortada a `bounds`.
    None si, recortada, no queda area (vehiculo fuera de la zona)."""
    x1, y1, x2, y2 = box
    mx = max(float(min_margin), (x2 - x1) * ratio)
    my = max(float(min_margin), (y2 - y1) * ratio)
    bx1, by1, bx2, by2 = bounds
    rect = (int(math.floor(max(bx1, x1 - mx))), int(math.floor(max(by1, y1 - my))),
            int(math.ceil(min(bx2, x2 + mx))), int(math.ceil(min(by2, y2 + my))))
    return rect if rect[2] > rect[0] and rect[3] > rect[1] else None


def _overlaps(a: Rect, b: Rect) -> bool:
    return a[0] < b[2] and b[0] < a[2] and a[1] < b[3] and b[1] < a[3]


def _union(a: Rect, b: Rect) -> Rect:
    return min(a[0], b[0]), min(a[1], b[1]), max(a[2], b[2]), max(a[3], b[3])


def _area(rect: Sequence[float]) -> float:
    return max(0.0, rect[2] - rect[0]) * max(0.0, rect[3] - rect[1])


def merge_rects(rects: Iterable[Rect], fits: Callable[[Rect], bool]) -> List[Rect]:
    """Fusiona los ROI que se solapan (los mismos pixeles no se procesan dos veces) mientras
    la union siga cabiendo en un lienzo (`fits`); si no cabe se quedan separados (las patentes
    vistas desde los dos lienzos se deduplican despues). Determinista: ordenado por posicion."""
    pending = sorted(set(rects))
    changed = True
    while changed:
        changed = False
        out: List[Rect] = []
        for rect in pending:
            for i, other in enumerate(out):
                if _overlaps(rect, other) and fits(_union(rect, other)):
                    out[i] = _union(rect, other)
                    changed = True
                    break
            else:
                out.append(rect)
        pending = sorted(out)
    return pending


def pick_bucket(height: int, width: int, buckets: Sequence[Shape]) -> Optional[Shape]:
    """El lienzo de menor area donde cabe un ROI de `height` x `width` (None si en ninguno)."""
    for bucket in sorted(buckets, key=lambda b: (b[0] * b[1], b)):
        if height <= bucket[0] and width <= bucket[1]:
            return bucket
    return None


def canvas_window(roi: Rect, bucket: Shape, frame_hw: Tuple[int, int]) -> Rect:
    """Ventana del CUADRO (x1, y1, x2, y2) que se copia al lienzo: del tamano del lienzo
    (o del cuadro, si es menor), centrada en el ROI y corrida para caber en el cuadro, de modo
    que el ROI siempre queda dentro y el resto son pixeles reales."""
    bh, bw = bucket
    fh, fw = frame_hw
    ww, wh = min(bw, fw), min(bh, fh)

    def place(lo_roi: int, hi_roi: int, size: int, limit: int) -> int:
        start = int(round((lo_roi + hi_roi) / 2.0 - size / 2.0))
        low, high = max(0, hi_roi - size), min(lo_roi, limit - size)
        return min(max(start, low), high)

    x1, y1 = place(roi[0], roi[2], ww, fw), place(roi[1], roi[3], wh, fh)
    return x1, y1, x1 + ww, y1 + wh


def build_canvas(frame: np.ndarray, window: Rect, bucket: Shape) -> np.ndarray:
    """Lienzo `bucket` con la ventana en la esquina (0, 0) a escala 1:1; lo que falta
    (cuadro mas chico que el lienzo) se rellena de gris. Las coordenadas del lienzo y las de la
    ventana difieren solo por el origen de la ventana."""
    x1, y1, x2, y2 = window
    crop = frame[y1:y2, x1:x2]
    bh, bw = bucket
    if crop.shape[0] == bh and crop.shape[1] == bw:
        return np.ascontiguousarray(crop)
    canvas = np.full((bh, bw) + crop.shape[2:], PAD_VALUE, dtype=frame.dtype)
    canvas[:crop.shape[0], :crop.shape[1]] = crop
    return canvas


def iou(a: Sequence[float], b: Sequence[float]) -> float:
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    union = _area(a) + _area(b) - inter
    return inter / union if union > 0 else 0.0


def _bbox(box: Any) -> Tuple[float, float, float, float]:
    return float(box.x1), float(box.y1), float(box.x2), float(box.y2)


def iomin(a: Sequence[float], b: Sequence[float]) -> float:
    """Interseccion sobre el area de la MENOR: una patente cortada por el borde de un lienzo
    queda casi contenida en la completa vista desde otro (IoU bajo, esto cerca de 1)."""
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    smaller = min(_area(a), _area(b))
    return (ix * iy) / smaller if smaller > 0 else 0.0


def dedupe_boxes(boxes: Sequence[Any], threshold: float = DEDUPE_IOMIN) -> List[Any]:
    """Una caja por patente: de las que se solapan (interseccion/area menor >= `threshold`) gana
    la de mayor area (la completa, no la cortada); a igual area, la de mayor confianza."""
    kept: List[Any] = []
    for box in sorted(boxes, key=lambda b: (-_area(_bbox(b)), -float(b.confidence))):
        if all(iomin(_bbox(box), _bbox(k)) < threshold for k in kept):
            kept.append(box)
    return kept


def _segments_cross(p1, p2, p3, p4) -> bool:
    """Los segmentos p1-p2 y p3-p4 se cortan o se tocan (test de orientaciones, exacto)."""
    def orient(a, b, c) -> float:
        return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])

    def on_segment(a, b, c) -> bool:  # c es colineal con a-b: ¿cae dentro?
        return min(a[0], b[0]) <= c[0] <= max(a[0], b[0]) and min(a[1], b[1]) <= c[1] <= max(a[1], b[1])

    d1, d2, d3, d4 = orient(p3, p4, p1), orient(p3, p4, p2), orient(p1, p2, p3), orient(p1, p2, p4)
    if ((d1 > 0) != (d2 > 0) and d1 != 0 and d2 != 0) and ((d3 > 0) != (d4 > 0) and d3 != 0 and d4 != 0):
        return True
    return ((d1 == 0 and on_segment(p3, p4, p1)) or (d2 == 0 and on_segment(p3, p4, p2))
            or (d3 == 0 and on_segment(p1, p2, p3)) or (d4 == 0 and on_segment(p1, p2, p4)))


def box_intersects_polygon(box: FloatBox, polygon_px: np.ndarray) -> bool:
    """La caja y el poligono comparten area (o al menos un punto): exacto, tambien con poligonos
    concavos. Caso a caso: un vertice del poligono dentro de la caja, una esquina de la caja dentro
    del poligono, o un borde del poligono que corta un borde de la caja."""
    x1, y1, x2, y2 = box
    pts = [(float(p[0]), float(p[1])) for p in np.asarray(polygon_px).reshape(-1, 2)]
    if not pts:
        return False
    if any(x1 <= px <= x2 and y1 <= py <= y2 for px, py in pts):
        return True
    corners = [(x1, y1), (x2, y1), (x2, y2), (x1, y2)]
    if any(point_in_polygon(c, polygon_px) for c in corners):
        return True
    edges = list(zip(corners, corners[1:] + corners[:1]))
    return any(_segments_cross(pts[i], pts[(i + 1) % len(pts)], a, b)
               for i in range(len(pts)) for a, b in edges)


def match_counts(zone: Sequence[Any], roi: Sequence[Any], threshold: float = MATCH_IOU) -> Tuple[int, int, int]:
    """(solo zona, solo ROI, ambas) emparejando 1 a 1 por IoU >= `threshold` (mayor IoU primero)."""
    pairs = sorted(((iou(_bbox(z), _bbox(r)), i, j) for i, z in enumerate(zone) for j, r in enumerate(roi)),
                   reverse=True)
    used_z: set = set()
    used_r: set = set()
    for value, i, j in pairs:
        if value < threshold:
            break
        if i in used_z or j in used_r:
            continue
        used_z.add(i)
        used_r.add(j)
    both = len(used_z)
    return len(zone) - both, len(roi) - both, both


class _Source:
    """Una caja de vehiculo candidata a ROI, seguida entre cuadros procesados (`PlateSearch._entries`).
    `static`: IoU >= `STATIC_IOU` con una caja del cuadro anterior. `barren`: cuadros DETENIDA seguidos
    cuyo ROI se busco sin encontrar patente (0 si se movio o si dio una). `parked`: `barren` llego al
    umbral y sigue detenida: sin ROI hasta que se mueva."""
    __slots__ = ('box', 'static', 'barren', 'parked', 'roi')

    def __init__(self, box: FloatBox, static: bool, barren: int) -> None:
        self.box = box
        self.static = static
        self.barren = barren
        self.parked = static and barren >= PARKED_AFTER_FRAMES
        self.roi: Optional[Rect] = None


# ---------------------------------------------------------------------------
# Busqueda
# ---------------------------------------------------------------------------
class PlateSearch:
    """Estado por camara de la busqueda de patentes (modo, racha de cuadros vacios, contadores).
    Se usa desde el hilo del pipeline; `summary` (reporte cada 60 s) corre en otro hilo."""

    def __init__(self, mode: str = MODE_VEHICLE, margin: float = 0.15, fallback_frames: int = 3,
                 buckets: Sequence[Shape] = PLATE_ROI_BUCKETS, full_every_seconds: float = 1.0,
                 clock: Callable[[], float] = time.perf_counter, parked_policy: str = PARKED_ZONE) -> None:
        if mode not in PLATE_SEARCH_MODES:
            raise ValueError(f'LPR_PLATE_SEARCH invalido: {mode!r} (usa {", ".join(PLATE_SEARCH_MODES)})')
        if parked_policy not in PARKED_POLICIES:
            raise ValueError(f'LPR_PLATE_SEARCH_PARKED invalido: {parked_policy!r} (usa {", ".join(PARKED_POLICIES)})')
        self.mode = mode
        # El default del constructor es el comportamiento anterior (`zone`); el del ENTORNO es `skip`
        # (`make_plate_search`). Asi un uso directo de la clase no cambia sin pedirlo.
        self.parked_policy = parked_policy
        self._skipped = False                    # este cuadro no busco patentes (solo estacionados, politica `skip`)
        self.margin = max(0.0, float(margin))
        self.fallback_frames = max(1, int(fallback_frames))
        self.full_every_seconds = max(0.0, float(full_every_seconds))
        self._last_full: Optional[float] = None  # hora (del cuadro) del ultimo cuadro de zona completa
        self._entries: List[_Source] = []       # cajas (en zona) del cuadro anterior: detenidas / estacionadas
        self._searched: List[_Source] = []      # las que este cuadro SI busca (no estacionadas)
        self._frame_static = False              # todas las cajas de ROI de ESTE cuadro estaban detenidas
        self._frame_parked = False              # este cuadro excluyo al menos una caja estacionada
        self.buckets = tuple(sorted(buckets, key=lambda b: (b[0] * b[1], b)))
        self._clock = clock
        self._empty_streak = 0
        self._error_logged = False
        self._lock = threading.Lock()
        self._since = time.monotonic()
        self._reset_counters()

    @property
    def enabled(self) -> bool:
        return self.mode != MODE_ZONE

    # -- punto de entrada -----------------------------------------------------
    def detect(self, detector: Callable[..., Iterable[Any]], frame: np.ndarray, cfg: Any, view: ZoneView,
               vehicle_boxes: Sequence[FloatBox], full_search: Callable[[], List[Any]],
               now: Optional[float] = None) -> List[Any]:
        """Cajas de patente del cuadro (en coordenadas del cuadro, ya filtradas por la zona).
        `full_search()` es la busqueda de zona de siempre (`detect_plates`). `now` es la hora del
        cuadro (el reloj del pipeline: reproducible en un replay); sin ella, el reloj monotonico."""
        if getattr(cfg, 'detection_blocked', False):
            return full_search()  # fail-closed: no hay nada que mirar (devuelve [])
        now = time.monotonic() if now is None else float(now)
        if self.mode == MODE_SHADOW:
            return self._shadow(detector, frame, cfg, view, vehicle_boxes, full_search, now)
        start = self._clock()
        boxes, reason = self._roi_safe(detector, frame, cfg, view, vehicle_boxes, now)
        if boxes is None:
            boxes = full_search()
            # La zona completa tambien es evidencia: sin ella, un cuadro que cae a la zona por cobertura
            # (los propios estacionados) nunca los llegaria a marcar como tales.
            self._note_yield(boxes)
        self._note_vehicle_frame(reason, (self._clock() - start) * 1000.0, self._skipped)
        return boxes

    def _shadow(self, detector, frame, cfg, view, vehicle_boxes, full_search, now) -> List[Any]:
        start = self._clock()
        zone_boxes = full_search()
        zone_ms = (self._clock() - start) * 1000.0
        # Lo de abajo NUNCA puede alterar ni romper lo publicado: solo mide.
        try:
            start = self._clock()
            roi_boxes, reason = self._roi(detector, frame, cfg, view, vehicle_boxes, now)
            roi_ms = (self._clock() - start) * 1000.0
        except Exception:
            self._log_error()
            self._mark_full(now)
            roi_boxes, reason, roi_ms = None, REASON_ERROR, 0.0
        if roi_boxes is None and reason != REASON_ERROR:
            self._note_yield(zone_boxes)  # como en `vehicle`: la zona completa es la evidencia de ese cuadro
        self._note_shadow_frame(zone_boxes, roi_boxes, reason, zone_ms, roi_ms)
        return zone_boxes

    def _roi_safe(self, detector, frame, cfg, view, vehicle_boxes,
                  now: float) -> Tuple[Optional[List[Any]], Optional[str]]:
        """Modo `vehicle`: un fallo inesperado de la busqueda por ROI degrada a la zona completa
        en ese cuadro (la puerta no puede depender de este camino nuevo)."""
        try:
            return self._roi(detector, frame, cfg, view, vehicle_boxes, now)
        except Exception:
            self._log_error()
            self._mark_full(now)
            return None, REASON_ERROR

    def _log_error(self) -> None:
        if not self._error_logged:
            self._error_logged = True
            logging.warning('Fallo la busqueda de patentes por vehiculo (modo %s): se usa la zona completa '
                            'en ese cuadro; solo se avisa una vez', self.mode, exc_info=True)
        else:
            logging.debug('Fallo la busqueda de patentes por vehiculo', exc_info=True)
        with self._lock:
            self._errors += 1

    # -- busqueda por ROI -----------------------------------------------------
    def _mark_full(self, now: float) -> None:
        """Un cuadro de zona completa (el motivo que sea) reinicia el reloj periodico y la racha de vacios."""
        self._last_full = now
        self._empty_streak = 0

    @staticmethod
    def _boxes_in_zone(vehicle_boxes: Sequence[FloatBox], polygons: Sequence[np.ndarray]) -> List[FloatBox]:
        """Cajas que tocan algun poligono (sin poligonos: todas), sin duplicados (la misma caja
        seguida y sin id, IoU >= `STATIC_IOU`)."""
        kept: List[FloatBox] = []
        for box in vehicle_boxes:
            if polygons and not any(box_intersects_polygon(box, poly) for poly in polygons):
                continue
            if all(iou(box, k) < STATIC_IOU for k in kept):
                kept.append(box)
        return kept

    def plan(self, frame: np.ndarray, cfg: Any, view: ZoneView, vehicle_boxes: Sequence[FloatBox],
             detector: Any = None) -> Tuple[Optional[List[Tuple[Rect, Shape]]], Optional[str]]:
        """`([(ventana, lienzo)], None)` o `(None, motivo)` si este cuadro usa la zona completa.
        `detector` (opcional) puede exponer `shape_ready(forma)`: un lienzo cuya red NCNN aun no
        existe haria cargar torch, asi que ese cuadro usa la zona (`not_ready`)."""
        if view.rect is None or view.crop is None:
            return None, REASON_NO_ZONE
        self._frame_static = False
        self._frame_parked = False
        self._searched = []
        h, w = frame.shape[:2]
        # Escala de la busqueda de zona (`detect_plates`): solo se replica a escala nativa (>= 1).
        imgsz = scaled_imgsz(int(getattr(cfg, 'detector_imgsz', 640)), max(h, w), max(view.crop.shape[:2]))
        side = max(view.crop.shape[:2])
        if imgsz < side or imgsz > side + 64:  # reduciria o AMPLIARIA (los lienzos van a 1:1)
            return None, REASON_SCALE
        if len(vehicle_boxes) > MAX_VEHICLE_BOXES or any(len(p) > MAX_POLYGON_VERTICES for p in view.polygons):
            self._entries = []
            return None, REASON_COVERAGE  # acota el costo por cuadro ANTES del trabajo O(n^2): sin beneficio asegurado
        # Solo cuentan los vehiculos que tocan la zona: una patente fuera del poligono se descartaria
        # igual por el filtro de centro (autos de la calle dentro del rectangulo de la zona).
        boxes = self._boxes_in_zone(vehicle_boxes, view.polygons)
        entries = self._follow(boxes)
        self._entries = entries
        if not entries:
            return None, REASON_NO_VEHICLE  # ni siquiera estacionados: la zona completa, como siempre
        self._frame_parked = any(e.parked for e in entries)
        candidates = [e for e in entries if not e.parked]
        if not candidates:
            if self.parked_policy == PARKED_SKIP:
                return [], None  # solo estacionados: nada que buscar en este cuadro (la revision periodica sigue en `_roi`)
            return None, REASON_PARKED_ONLY  # ningun vehiculo en movimiento detectado: zona completa, como `no_vehicle`
        for e in candidates:
            e.roi = expand_rect(e.box, self.margin, view.rect)
        candidates = [e for e in candidates if e.roi is not None]
        rois = [e.roi for e in candidates]
        if not rois:
            return None, REASON_NO_VEHICLE
        self._searched = candidates
        self._frame_static = all(e.static for e in candidates)
        largest = self.buckets[-1]
        rois = merge_rects(rois, lambda r: r[3] - r[1] <= largest[0] and r[2] - r[0] <= largest[1])
        windows: List[Tuple[Rect, Shape]] = []
        canvas_area = 0
        for roi in rois:
            bucket = pick_bucket(roi[3] - roi[1], roi[2] - roi[0], self.buckets)
            if bucket is None:
                return None, REASON_OVERSIZE
            windows.append((canvas_window(roi, bucket, (h, w)), bucket))
            canvas_area += bucket[0] * bucket[1]
        if canvas_area >= MAX_COVERAGE * _area(view.rect):
            return None, REASON_COVERAGE
        ready = getattr(detector, 'shape_ready', None)
        if callable(ready) and not all([ready(b) for b in sorted({b for _w, b in windows})]):
            return None, REASON_NOT_READY  # (evaluar todos: cada uno programa su export si falta)
        return windows, None

    def _follow(self, boxes: Sequence[FloatBox]) -> List[_Source]:
        """Empareja las cajas del cuadro con las del anterior (IoU >= `STATIC_IOU`, 1 a 1, la de mayor
        IoU): la emparejada hereda su cuenta `barren`; la que se movio o es nueva parte de cero y se
        vuelve candidata de inmediato. Lo no emparejado se olvida (estado acotado)."""
        previous, used = self._entries, set()
        out: List[_Source] = []
        for box in boxes[:MAX_VEHICLE_BOXES]:
            best: Optional[Tuple[float, int]] = None
            for i, prev in enumerate(previous):
                if i in used:
                    continue
                value = iou(box, prev.box)
                if value >= STATIC_IOU and (best is None or value > best[0]):
                    best = (value, i)
            if best is None:
                out.append(_Source(box, False, 0))
            else:
                used.add(best[1])
                out.append(_Source(box, True, previous[best[1]].barren))
        return out

    def _note_yield(self, plates: Sequence[Any]) -> None:
        """Despues de buscar: cada caja buscada que contiene el centro de alguna patente (su ROI
        expandido, tambien con ROIs fusionados) vuelve a cero; una detenida sin patente suma 1."""
        for source in self._searched:
            x1, y1, x2, y2 = source.roi  # type: ignore[misc]
            hit = any(x1 <= (p.x1 + p.x2) / 2.0 <= x2 and y1 <= (p.y1 + p.y2) / 2.0 <= y2 for p in plates)
            source.barren = 0 if hit else (source.barren + 1 if source.static else 0)

    def _roi(self, detector, frame, cfg, view, vehicle_boxes,
             now: float) -> Tuple[Optional[List[Any]], Optional[str]]:
        self._skipped = False
        windows, reason = self.plan(frame, cfg, view, vehicle_boxes, detector)
        if windows is None:
            self._mark_full(now)
            return None, reason
        if self._last_full is None:
            self._last_full = now  # el reloj periodico parte del primer cuadro por ROI
        elif self.full_every_seconds > 0 and (now < self._last_full  # reloj que retrocede (NTP): ya toca
                                              or now - self._last_full > self.full_every_seconds):
            self._mark_full(now)
            return None, REASON_PERIODIC
        if not windows:
            # Politica `skip` con solo estacionados: ni se busca ni cuenta como cuadro vacio (no escala a la zona).
            self._skipped = True
            return [], None
        if self._empty_streak >= self.fallback_frames:
            self._mark_full(now)  # un cuadro de zona completa y de vuelta a los ROI
            return None, REASON_EMPTY_RETRY
        min_conf = cfg.min_det_conf
        found: List[Box] = []
        for window, bucket in windows:
            wx1, wy1 = window[0], window[1]
            canvas = build_canvas(frame, window, bucket)
            # `imgsz` = lado mayor del lienzo: el runtime deriva la forma (h, w) del propio lienzo
            # (`shape_for`, multiplos de 64), escala 1.0, que es exactamente `bucket`.
            for det in detector(canvas, min_conf, imgsz=max(bucket)) or []:
                found.append(Box(det.x1 + wx1, det.y1 + wy1, det.x2 + wx1, det.y2 + wy1, det.confidence))
        boxes = []
        for box in dedupe_boxes(found):
            center = ((box.x1 + box.x2) / 2.0, (box.y1 + box.y2) / 2.0)
            if point_in_any(center, view.polygons):
                boxes.append(box)
        self._note_yield(boxes)
        if boxes:
            self._empty_streak = 0
        elif not self._frame_static:  # vehiculos detenidos sin patente no escalan a zona completa
            self._empty_streak += 1
        return boxes, None

    # -- telemetria ---------------------------------------------------------------
    def _reset_counters(self) -> None:
        self._frames = 0
        self._roi_frames = 0
        self._static_frames = 0
        self._parked_frames = 0
        self._skipped_frames = 0
        self._reasons: Counter = Counter()
        self._search_ms: List[float] = []
        self._errors = 0
        self._compared = 0
        self._zone_only = self._roi_only = self._both = 0
        self._zone_ms: List[float] = []
        self._roi_ms: List[float] = []

    @staticmethod
    def _keep(samples: List[float], value: float) -> None:
        if len(samples) < MAX_SAMPLES:
            samples.append(value)

    def _note_vehicle_frame(self, reason: Optional[str], ms: float, skipped: bool = False) -> None:
        with self._lock:
            self._frames += 1
            self._parked_frames += int(self._frame_parked)
            if skipped:
                self._skipped_frames += 1  # ni ROI ni zona: no buscó
            elif reason is None:
                self._roi_frames += 1
                self._static_frames += int(self._frame_static)
            else:
                self._reasons[reason] += 1
            self._keep(self._search_ms, ms)

    def _note_shadow_frame(self, zone: Sequence[Any], roi: Optional[Sequence[Any]], reason: Optional[str],
                           zone_ms: float, roi_ms: float) -> None:
        with self._lock:
            self._frames += 1
            self._parked_frames += int(self._frame_parked)
            self._keep(self._zone_ms, zone_ms)
            if roi is None:
                self._reasons[reason or REASON_ERROR] += 1
                return
            self._roi_frames += 1
            self._skipped_frames += int(self._skipped)
            self._static_frames += int(self._frame_static)
            self._compared += 1
            only_zone, only_roi, both = match_counts(zone, roi)
            self._zone_only += only_zone
            self._roi_only += only_roi
            self._both += both
            self._keep(self._roi_ms, roi_ms)

    @staticmethod
    def _stats(samples: List[float]) -> str:
        if not samples:
            return 'n/a'
        return 'mean=%.0f median=%.0f' % (statistics.fmean(samples), statistics.median(samples))

    def summary(self, label: str = '?') -> Optional[str]:
        """Linea INFO de la ventana desde el ultimo reporte (y reinicia los contadores); None si
        no hubo cuadros (en shadow: si no se comparo ninguno). Sin texto de patentes."""
        with self._lock:
            now = time.monotonic()
            seconds, self._since = now - self._since, now
            frames, roi_frames, reasons = self._frames, self._roi_frames, dict(self._reasons)
            skipped = self._skipped_frames
            compared = self._compared
            if frames == 0 or (self.mode == MODE_SHADOW and compared == 0):
                self._reset_counters()
                return None
            fallback = ' '.join(f'{k}={v}' for k, v in sorted(reasons.items())) or 'ninguno'
            if self.mode == MODE_SHADOW:
                line = ('Busqueda de patentes SHADOW %s %.0fs: cuadros=%d comparados=%d fallback_roi=%d (%s) '
                        'roi_estaticos=%d estacionados=%d omitidos_estacionados=%d patentes solo_zona=%d solo_roi=%d ambas=%d '
                        '| zona_ms %s | roi_ms %s | errores=%d' % (
                            label, seconds, frames, compared, frames - roi_frames, fallback, self._static_frames,
                            self._parked_frames, skipped, self._zone_only, self._roi_only, self._both,
                            self._stats(self._zone_ms), self._stats(self._roi_ms), self._errors))
            else:
                line = ('Busqueda de patentes por vehiculo %s %.0fs: cuadros=%d roi=%.0f%% zona_completa=%.0f%% '
                        '(%s) roi_estaticos=%d estacionados=%d omitidos_estacionados=%d | busqueda_ms %s | errores=%d' % (
                            label, seconds, frames, 100.0 * roi_frames / frames,
                            100.0 * (frames - roi_frames - skipped) / frames,
                            fallback, self._static_frames, self._parked_frames, skipped,
                            self._stats(self._search_ms), self._errors))
            self._reset_counters()
        return line


def make_plate_search(app_settings: Any) -> Optional[PlateSearch]:
    """`PlateSearch` segun el entorno, o None con `LPR_PLATE_SEARCH=zone` (comportamiento de siempre)."""
    mode = str(getattr(app_settings, 'LPR_PLATE_SEARCH', MODE_ZONE))
    if mode == MODE_ZONE:
        return None
    return PlateSearch(mode, margin=float(app_settings.LPR_PLATE_SEARCH_MARGIN),
                       fallback_frames=int(app_settings.LPR_PLATE_SEARCH_FALLBACK_FRAMES),
                       full_every_seconds=float(app_settings.LPR_PLATE_SEARCH_FULL_EVERY_SECONDS),
                       parked_policy=str(getattr(app_settings, 'LPR_PLATE_SEARCH_PARKED', PARKED_SKIP)))
