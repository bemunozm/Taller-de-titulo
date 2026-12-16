"""Motor de reglas del Guardián (intrusión y merodeo), PURO y testeable.

No abre cámaras, no habla con el backend y no corre YOLO: recibe las
detecciones ya seguidas por el tracker (`track_id`, caja, confianza) con un
reloj inyectado (`now`, en segundos; el worker pasa `time.monotonic()` y el
replay el tiempo del video) y devuelve las anomalías que hay que reportar.
Así el mismo código decide en producción y en `lpr/tools/guardian_replay.py`.

Reglas:

* Intrusión (igual que siempre, decisión explícita del usuario): basta que la
  cabeza, el centro o los pies de la caja (x central; y1, centro, y2) caigan en
  una zona de tipo `intrusion`, con un track estable (>= `min_hits`). Las zonas
  en formato legacy (lista de polígonos) son todas `intrusion`.
* Merodeo: tiempo ACUMULADO de la persona dentro de una zona de tipo
  `loitering` (umbral `loiterSeconds` de la zona, 20 s por defecto). Sin
  ninguna zona configurada se conserva el comportamiento histórico: merodeo =
  más de 20 s visible en el cuadro. Con zonas pero ninguna de merodeo, no hay
  merodeo.
* `gate-safety` (interlock del portón): marca la puerta peatonal junto al portón vehicular.
  NO es una zona de anomalías: nunca produce intrusión ni merodeo, no cuenta como "zona
  configurada" para el merodeo histórico y no se evalúa aquí. Solo la lee
  `lpr/processor/gate_safety.py` (presencia en vivo). Ver `gate_safety_pixel_polygons`.
* No re-disparar: cooldown por track (10 s intrusión, 60 s merodeo) y cooldown
  por (zona, tipo) con supresión espacial: si en esa zona/tipo se alertó hace
  poco y la nueva persona está a menos de ~1 alto de caja de la última
  alertada, se suprime aunque ByteTrack le haya dado un id nuevo.
* Re-enlace: un track nuevo que aparece cerca (<= ~1 alto de caja) de donde se
  perdió otro hace <= 5 s hereda su `first_seen`, su tiempo acumulado en zona,
  sus aciertos y sus cooldowns (el merodeo no vuelve a cero con el cambio de id).
* Toda la memoria (tracks, cooldowns por zona) se purga junta y acotada por TTL.
* Bitácora peatonal (opcional, `set_passage_line`): independiente de las zonas. Cuando
  los pies de un track cruzan la línea de paso se emite un `PassageDecision` con la
  dirección (`entry`/`exit`); NO es una anomalía y no pasa por `update()`'s retorno
  (se retira con `take_passages()`). Ver `_update_passage` para la regla exacta.
  El paso NO se entrega al instante: queda pendiente una ventana corta
  (`pass_photo_window_seconds`) en la que se sigue a esa persona y el motor avisa
  (`take_passage_events()`) cuál es el mejor cuadro para la foto; al cerrar la ventana
  emite `ready`. El motor es puro: no ve píxeles, solo cajas.
"""
import math
import threading
import time
from dataclasses import dataclass, field, replace
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

import numpy as np

from lpr.utils.direction import (
    DirectionLine,
    detect_line_crossing,
    margin_pixels,
    signed_exit_distance,
)
from lpr.utils.zones import point_in_polygon, polygon_to_pixels, valid_polygons

ANOMALY_INTRUSION = 'intrusion'
ANOMALY_LOITERING = 'loitering'
# Tipo de zona (no de anomalía): la puerta peatonal del interlock. No genera anomalías.
ZONE_GATE_SAFETY = 'gate-safety'
DEFAULT_LOITER_SECONDS = 20.0
MIN_LOITER_SECONDS = 1.0
MAX_LOITER_SECONDS = 3600.0

BBox = Tuple[float, float, float, float]
# (track_id, (x1, y1, x2, y2), confidence)
Detection = Tuple[int, BBox, float]
FrameWH = Tuple[int, int]


# --------------------------------------------------------------------------
# Zonas: parseo del contrato del backend (legacy y nuevo)
# --------------------------------------------------------------------------
@dataclass(frozen=True)
class GuardianZone:
    """Zona normalizada (0-1). `points` es una tupla (inmutable y comparable)
    para poder detectar con `==` que el refetch trajo las mismas zonas."""
    points: Tuple[Tuple[float, float], ...]
    type: str = ANOMALY_INTRUSION
    loiter_seconds: float = DEFAULT_LOITER_SECONDS

    def polygon(self) -> List[Dict[str, float]]:
        """Forma `[{x, y}]` que entiende `lpr.utils.zones`."""
        return [{'x': x, 'y': y} for x, y in self.points]


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _clean_points(raw: Any) -> Optional[Tuple[Tuple[float, float], ...]]:
    """Puntos `{x, y}` numéricos; un polígono con algún punto inválido o con
    menos de 3 puntos se descarta entero (uno malformado no encierra nada fiable)."""
    if not isinstance(raw, (list, tuple)) or not valid_polygons([raw]):
        return None
    points: List[Tuple[float, float]] = []
    for p in raw:
        if not isinstance(p, dict) or not _is_number(p.get('x')) or not _is_number(p.get('y')):
            return None
        points.append((float(p['x']), float(p['y'])))
    return tuple(points)


def parse_guardian_zones(raw: Any) -> List[GuardianZone]:
    """`guardianZones` del backend -> zonas tipadas.

    Acepta los dos formatos del contrato:
    * LEGACY: `[[{x,y},...], ...]` (lista de polígonos) -> todas `intrusion`.
    * NUEVO: `[{points:[{x,y},...], type:'intrusion'|'loitering'|'gate-safety', loiterSeconds?}]`.
    Un tipo desconocido cae a `intrusion` (ante la duda, vigilar de más)."""
    if not isinstance(raw, (list, tuple)):
        return []
    zones: List[GuardianZone] = []
    for item in raw:
        ztype: Any = ANOMALY_INTRUSION
        loiter: Any = None
        if isinstance(item, dict):
            points = _clean_points(item.get('points'))
            ztype = item.get('type')
            loiter = item.get('loiterSeconds')
        else:
            points = _clean_points(item)
        if points is None:
            continue
        if ztype not in (ANOMALY_LOITERING, ZONE_GATE_SAFETY):
            ztype = ANOMALY_INTRUSION
        seconds = float(loiter) if _is_number(loiter) and loiter > 0 else DEFAULT_LOITER_SECONDS
        seconds = min(max(seconds, MIN_LOITER_SECONDS), MAX_LOITER_SECONDS)
        zones.append(GuardianZone(points=points, type=ztype, loiter_seconds=seconds))
    return zones


# --------------------------------------------------------------------------
# Configuración y resultado
# --------------------------------------------------------------------------
@dataclass(frozen=True)
class GuardianConfig:
    min_hits: int = 3                       # frames para confiar en un track
    default_loiter_seconds: float = DEFAULT_LOITER_SECONDS   # sin zonas: visible en el cuadro
    intrusion_track_cooldown: float = 10.0
    loitering_track_cooldown: float = 60.0
    # Supresión por (zona, tipo). La intrusión es más corta (20 s): con 60 s se
    # suprimía la entrada real de visitas que antes esperaron junto a la reja
    # (medido sobre 71 clips de Acceso: 33/54 intrusiones con 60 s, 44/54 con 20 s).
    intrusion_zone_cooldown: float = 20.0
    loitering_zone_cooldown: float = 60.0
    spatial_factor: float = 1.0             # en altos de caja
    relink_seconds: float = 5.0
    # Hueco máximo entre dos avistamientos que cuenta como presencia continua al
    # acumular tiempo en zona. Distinto de `relink_seconds`: con un muestreo lento
    # (poll_interval 10 s) cada hueco normal supera 5 s. Ver `max_gap_for_poll_interval`.
    max_gap_seconds: float = 5.0
    relink_factor: float = 1.0              # en altos de caja
    track_ttl: float = 30.0                 # un track no visto se olvida
    max_tracks: int = 256                   # tope duro de memoria
    # Escala de `min_hits` cuando se muestrea más rápido que la base (cámara con línea de
    # paso a 5 fps): `min_hits` está pensado en cuadros a la cadencia base y N aciertos abarcan
    # N-1 intervalos, así que a 5x se piden (min_hits-1)*5+1 cuadros: el mismo tiempo de
    # estabilidad (3 aciertos a 1 fps = 2 s; 11 aciertos a 5 fps = 2 s).
    hits_scale: float = 1.0
    # --- Bitácora peatonal (línea de paso)
    pass_cooldown: float = 10.0             # s entre pasos de UN mismo track (persona parada/oscilando)
    pass_min_hits: int = 2                  # un cruce necesita al menos un punto confiable a cada lado
    pass_min_conf: float = 0.30             # cajas más inciertas no cuentan como punto confiable
    pass_max_gap_seconds: float = 6.0       # sin ver al track más que esto, el cruce no es continuo
    # Salto máximo plausible del pie entre dos puntos confiables: altos de caja por
    # (base + velocidad * segundos). Una caja que "teletransporta" no cruzó.
    pass_jump_base: float = 1.0
    pass_jump_speed: float = 3.0
    # Ventana tras el cruce en la que se busca el mejor cuadro para la foto, y tope de
    # pasos pendientes a la vez (si se supera, el más antiguo se cierra ya).
    pass_photo_window_seconds: float = 1.5
    pass_max_pending: int = 4

    @property
    def required_hits(self) -> int:
        """Aciertos para confiar en un track (anomalías), ya escalados al muestreo."""
        return max(self.min_hits, int(round((self.min_hits - 1) * max(1.0, self.hits_scale))) + 1)

    def zone_cooldown_for(self, kind: str) -> float:
        return self.loitering_zone_cooldown if kind == ANOMALY_LOITERING else self.intrusion_zone_cooldown


@dataclass(frozen=True)
class AnomalyDecision:
    type: str                 # 'intrusion' | 'loitering'
    track_id: int
    bbox: BBox
    conf: float
    duration_seconds: float
    zone_index: int           # -1 = sin zonas (cuadro completo)
    emitted_at: float = 0.0   # `now` de la emisión (lo usa `forget_emission`)


@dataclass(frozen=True)
class PassageDecision:
    """Un paso por la línea de la bitácora peatonal (no es una anomalía)."""
    direction: str            # 'entry' | 'exit'
    track_id: int
    bbox: BBox
    conf: float
    crossed_at: float         # `now` del cuadro del cruce (mismo reloj que `update`)
    passage_id: int = 0       # correlaciona los eventos de foto de este paso
    # Identidad CANONICA de la persona (el id del primer track que la vio, heredado en cada re-enlace):
    # estable aunque ByteTrack cambie `track_id`. El modulo de rostro guarda y toma sus recortes por ella.
    # -1 = el motor no la conoce (reglas anteriores): se usa `track_id`.
    person_id: int = -1


@dataclass(frozen=True)
class PassageEvent:
    """Aviso del motor sobre la foto de un paso pendiente.

    * `candidate`: este cuadro es (hasta ahora) el mejor de la ventana; el llamador guarda
      una copia del cuadro con `bbox`/`conf` de la persona y descarta la anterior.
    * `ready`: la ventana cerró (o se vació por tope / apagado): enviar el paso con la
      mejor foto guardada."""
    kind: str                 # 'candidate' | 'ready'
    decision: PassageDecision
    bbox: BBox = (0.0, 0.0, 0.0, 0.0)
    conf: float = 0.0


@dataclass
class _PendingPassage:
    decision: PassageDecision
    track_id: int             # id ACTUAL del track (el re-enlace lo cambia)
    deadline: float
    best: Optional[Tuple[int, float]] = None   # (tier, tamaño*confianza) del mejor cuadro


# Una caja con más de esta fracción de su área tapada por OTRA persona cuenta como tapada.
PHOTO_OCCLUSION_FRACTION = 0.30
# El borde del cuadro: una caja a <= esto de él se considera cortada.
PHOTO_EDGE_PX = 2.0
# Un candidato reemplaza al mejor solo si lo supera por este factor (evita copiar cuadros por ruido).
PHOTO_IMPROVEMENT = 1.05
MAX_PENDING_EVENTS = 256


def photo_quality(bbox: BBox, conf: float, others: Sequence[BBox], frame_wh: FrameWH) -> Tuple[int, float]:
    """Calidad de un cuadro para la foto de un paso: `(nivel, tamaño*confianza)`.

    nivel = 2 si la caja está completa (no toca el borde del cuadro) y no la tapa otra
    persona (> 30 % de su área bajo otra caja); 1 si falla una de las dos; 0 si fallan ambas.
    Dentro del mismo nivel manda alto de caja * confianza: la persona más cerca de la cámara
    (más píxeles) y de la que el detector está más seguro (una persona tapada por la reja
    o una puerta baja su confianza). El nivel gana siempre: una caja enorme pero cortada o
    tapada no supera a una completa y libre."""
    w, h = frame_wh
    x1, y1, x2, y2 = bbox
    complete = x1 > PHOTO_EDGE_PX and y1 > PHOTO_EDGE_PX and x2 < w - PHOTO_EDGE_PX and y2 < h - PHOTO_EDGE_PX
    area = max(1.0, (x2 - x1) * (y2 - y1))
    covered = False
    for ox1, oy1, ox2, oy2 in others:
        inter = max(0.0, min(x2, ox2) - max(x1, ox1)) * max(0.0, min(y2, oy2) - max(y1, oy1))
        if inter / area > PHOTO_OCCLUSION_FRACTION:
            covered = True
            break
    return int(complete) + int(not covered), max(0.0, y2 - y1) * max(0.0, conf)


def _photo_improves(new: Tuple[int, float], old: Tuple[int, float]) -> bool:
    if new[0] != old[0]:
        return new[0] > old[0]
    return new[1] > old[1] * PHOTO_IMPROVEMENT


@dataclass(frozen=True)
class _PassPoint:
    """Último punto confiable de los pies de un track (para el cruce incremental)."""
    t: float
    x: float
    y: float
    h: float                  # alto de la caja en ese cuadro (escala de la persona)


@dataclass
class _Track:
    first_seen: float
    last_seen: float
    hits: int = 0
    bbox: BBox = (0.0, 0.0, 0.0, 0.0)
    in_zone: Dict[int, float] = field(default_factory=dict)         # zona -> segundos acumulados
    last_in_zone: Dict[int, float] = field(default_factory=dict)    # zona -> último instante dentro
    emitted: Dict[str, float] = field(default_factory=dict)         # tipo -> último aviso
    anchor: Optional[_PassPoint] = None      # último pie confiable (bitácora peatonal)
    last_pass: float = -math.inf             # instante del último paso emitido
    pass_prev_anchor: Optional[_PassPoint] = None   # ancla previa al último paso (para `forget_passage`)
    person_id: int = -1                      # identidad canónica (se hereda en el re-enlace)


@dataclass
class _ZoneAlert:
    ts: float
    center: Tuple[float, float]
    height: float


def _center(bbox: BBox) -> Tuple[float, float]:
    return (bbox[0] + bbox[2]) / 2.0, (bbox[1] + bbox[3]) / 2.0


def _height(bbox: BBox) -> float:
    return max(1.0, bbox[3] - bbox[1])


def _distance(a: Tuple[float, float], b: Tuple[float, float]) -> float:
    return math.hypot(a[0] - b[0], a[1] - b[1])


def _probe_points(bbox: BBox) -> Tuple[Tuple[float, float], ...]:
    """Cabeza, centro y pies (x central de la caja)."""
    x1, y1, x2, y2 = bbox
    cx = (x1 + x2) / 2.0
    return (cx, y1), (cx, (y1 + y2) / 2.0), (cx, y2)


def _normalize_detections(detections: Iterable[Detection]) -> List[Detection]:
    """Un solo registro por track_id (el de mayor confianza) y tipos limpios."""
    best: Dict[int, Detection] = {}
    for tid, bbox, conf in detections:
        det = (int(tid), (float(bbox[0]), float(bbox[1]), float(bbox[2]), float(bbox[3])), float(conf))
        prev = best.get(det[0])
        if prev is None or det[2] > prev[2]:
            best[det[0]] = det
    return list(best.values())


class _ZoneSet:
    """Zonas + sus polígonos en píxeles por tamaño de cuadro (se calculan una vez)."""

    def __init__(self, zones: Sequence[GuardianZone]) -> None:
        self.zones: Tuple[GuardianZone, ...] = tuple(zones)
        self._px: Dict[FrameWH, List[np.ndarray]] = {}
        # Las `gate-safety` no son zonas de anomalías (ver ZONE_GATE_SAFETY).
        self.has_anomaly_zones = any(z.type != ZONE_GATE_SAFETY for z in self.zones)
        self.has_gate_safety = any(z.type == ZONE_GATE_SAFETY for z in self.zones)

    def pixels(self, frame_wh: FrameWH) -> List[np.ndarray]:
        cached = self._px.get(frame_wh)
        if cached is None:
            cached = [polygon_to_pixels(z.polygon(), frame_wh[0], frame_wh[1]) for z in self.zones]
            if len(self._px) > 4:  # el tamaño del cuadro casi nunca cambia
                self._px.clear()
            self._px[frame_wh] = cached
        return cached


# --------------------------------------------------------------------------
# Motor de reglas actual
# --------------------------------------------------------------------------
class GuardianRules:
    def __init__(self, config: Optional[GuardianConfig] = None) -> None:
        self.config = config or GuardianConfig()
        self._lock = threading.Lock()  # set_zones (hilo de fondo) vs update (hilo de frames)
        self._zoneset = _ZoneSet(())
        self._tracks: Dict[int, _Track] = {}
        self._zone_alerts: Dict[Tuple[int, str], _ZoneAlert] = {}
        self._passage_line: Optional[DirectionLine] = None
        self._passages: List[PassageDecision] = []
        self._pending: Dict[int, _PendingPassage] = {}      # passage_id -> ventana de foto abierta
        self._events: List[PassageEvent] = []
        self._next_passage_id = 1

    # -- línea de paso y muestreo --------------------------------------
    @property
    def passage_line(self) -> Optional[DirectionLine]:
        return self._passage_line

    def set_passage_line(self, line: Optional[DirectionLine]) -> bool:
        """Fija (o quita con None) la línea de paso. Idéntica = no-op (el refetch no
        debe reiniciar el estado); si cambia, las anclas se descartan porque el "lado"
        ya no significa lo mismo. Devuelve True si hubo cambio."""
        with self._lock:
            if line == self._passage_line:
                return False
            self._passage_line = line
            for tr in self._tracks.values():
                tr.anchor = None
                tr.pass_prev_anchor = None
            return True

    def set_sampling_scale(self, scale: float) -> bool:
        """Cuánto más rápido que la cadencia base se muestrea (>= 1). Solo escala
        `min_hits`; todo lo demás ya está en segundos. True si hubo cambio."""
        scale = max(1.0, float(scale)) if math.isfinite(scale) else 1.0
        with self._lock:
            if scale == self.config.hits_scale:
                return False
            self.config = replace(self.config, hits_scale=scale)
            return True

    def person_ids(self, track_ids: Iterable[int]) -> Dict[int, int]:
        """`{track_id: identidad canónica}` de los tracks dados que el motor conoce (los demás no aparecen).
        Un re-enlace hace que el id nuevo comparta la identidad del que reemplaza: así quien guarda cosas
        por persona (recortes de rostro) no las pierde cuando ByteTrack cambia el id."""
        with self._lock:
            return {tid: self._tracks[tid].person_id for tid in track_ids if tid in self._tracks}

    def take_passages(self) -> List[PassageDecision]:
        """Pasos emitidos por el último `update` (se vacía al leer)."""
        with self._lock:
            out, self._passages = self._passages, []
            return out

    def take_passage_events(self) -> List[PassageEvent]:
        """Eventos de foto desde la última lectura (se vacía al leer)."""
        with self._lock:
            out, self._events = self._events, []
            return out

    def flush_passages(self) -> None:
        """Cierra YA todas las ventanas abiertas (apagado, cámara deshabilitada): cada paso
        pendiente queda como evento `ready` para enviarse con su mejor foto hasta ahora."""
        with self._lock:
            for pid in list(self._pending):
                self._close_pending(pid)

    @property
    def pending_passages(self) -> int:
        return len(self._pending)

    def forget_passage(self, decision: PassageDecision) -> None:
        """El paso NO llegó al backend: devuelve el cooldown del track y su ancla previa
        al cruce, para que (si la persona sigue a la vista y a <= `pass_max_gap_seconds` de
        esa ancla) un cuadro posterior lo vuelva a detectar. Es un reintento por
        RE-DETECCIÓN, no una reenvío: el `crossedAt` del reintento es el instante de la
        nueva detección, y si la persona ya no está el paso se pierde. Se busca el track por
        el instante del cruce (su id pudo cambiar por re-enlace durante la ventana de foto)."""
        with self._lock:
            for tr in self._tracks.values():
                if tr.last_pass == decision.crossed_at:
                    tr.last_pass = -math.inf
                    tr.anchor = tr.pass_prev_anchor
                    tr.pass_prev_anchor = None
                    return

    # -- ventana de foto de los pasos ----------------------------------
    def _open_pending(self, decision: PassageDecision) -> None:
        cfg = self.config
        while self._pending and len(self._pending) >= max(1, cfg.pass_max_pending):
            self._close_pending(next(iter(self._pending)))   # el más antiguo, ya
        self._pending[decision.passage_id] = _PendingPassage(
            decision=decision, track_id=decision.track_id,
            deadline=decision.crossed_at + max(0.0, cfg.pass_photo_window_seconds))

    def _close_pending(self, passage_id: int) -> None:
        pending = self._pending.pop(passage_id, None)
        if pending is not None:
            self._emit(PassageEvent('ready', pending.decision))

    def _emit(self, event: PassageEvent) -> None:
        self._events.append(event)
        if len(self._events) > MAX_PENDING_EVENTS:   # nadie los lee: no crecer sin límite
            del self._events[: len(self._events) - MAX_PENDING_EVENTS]

    def _follow_relink(self, old_id: int, new_id: int) -> None:
        """El re-enlace hereda el estado de `old_id` en `new_id`: la ventana sigue a la misma persona."""
        for pending in self._pending.values():
            if pending.track_id == old_id:
                pending.track_id = new_id

    def _update_photo_candidates(self, now: float, dets: List[Detection], frame_wh: FrameWH) -> None:
        for pending in self._pending.values():
            if now > pending.deadline:
                continue
            det = next((d for d in dets if d[0] == pending.track_id), None)
            if det is None:
                continue
            others = [d[1] for d in dets if d[0] != det[0]]
            quality = photo_quality(det[1], det[2], others, frame_wh)
            if pending.best is None or _photo_improves(quality, pending.best):
                pending.best = quality
                self._emit(PassageEvent('candidate', pending.decision, bbox=det[1], conf=det[2]))

    def _close_due_passages(self, now: float) -> None:
        for pid in [p for p, pend in self._pending.items() if now >= pend.deadline]:
            self._close_pending(pid)

    # -- zonas ---------------------------------------------------------
    @property
    def zones(self) -> Tuple[GuardianZone, ...]:
        return self._zoneset.zones

    def set_zones(self, zones: Iterable[GuardianZone]) -> bool:
        """Reemplaza las zonas. Zonas idénticas = no-op (el refetch periódico no
        debe reiniciar el merodeo acumulado); si cambian, el estado atado a los
        índices de zona se reinicia. Devuelve True si hubo cambio."""
        new = tuple(zones)
        with self._lock:
            if new == self._zoneset.zones:
                return False
            self._zoneset = _ZoneSet(new)
            self._zone_alerts.clear()
            for tr in self._tracks.values():
                tr.in_zone.clear()
                tr.last_in_zone.clear()
            return True

    def zone_pixel_polygons(self, frame_wh: FrameWH) -> List[np.ndarray]:
        """Polígonos que restringen la máscara de movimiento. Sin zonas de anomalías (aunque
        haya una `gate-safety`) es la lista vacía = todo el cuadro, como antes de existir el
        interlock; con ellas, la `gate-safety` se suma para que el movimiento en la puerta
        peatonal también despierte al detector."""
        zoneset = self._zoneset
        if not zoneset.has_anomaly_zones:
            return []
        return list(zoneset.pixels(frame_wh))

    @property
    def has_gate_safety(self) -> bool:
        return self._zoneset.has_gate_safety

    def gate_safety_pixel_polygons(self, frame_wh: FrameWH) -> List[np.ndarray]:
        """Polígonos (px) de las zonas `gate-safety` (puerta peatonal del interlock)."""
        zoneset = self._zoneset
        if not zoneset.has_gate_safety:
            return []
        return [poly for zone, poly in zip(zoneset.zones, zoneset.pixels(frame_wh))
                if zone.type == ZONE_GATE_SAFETY]

    @property
    def active_tracks(self) -> int:
        return len(self._tracks)

    # -- memoria -------------------------------------------------------
    def purge(self, now: float) -> None:
        with self._lock:
            self._purge(now)

    def _purge(self, now: float) -> None:
        cfg = self.config
        for tid in [t for t, tr in self._tracks.items() if now - tr.last_seen > cfg.track_ttl]:
            del self._tracks[tid]
        if len(self._tracks) > cfg.max_tracks:
            keep = sorted(self._tracks.items(), key=lambda kv: kv[1].last_seen, reverse=True)[:cfg.max_tracks]
            self._tracks = dict(keep)
        for key in [k for k, za in self._zone_alerts.items() if now - za.ts > cfg.zone_cooldown_for(k[1])]:
            del self._zone_alerts[key]
        self._close_due_passages(now)

    def forget_emission(self, decision: AnomalyDecision) -> None:
        """El aviso NO llegó al backend: borra el cooldown del track y la supresión
        de (zona, tipo) de ESA emisión para que el siguiente frame pueda re-alertar.
        La supresión de la zona solo se borra si sigue siendo la de esta emisión
        (otra persona pudo alertar después)."""
        with self._lock:
            tr = self._tracks.get(decision.track_id)
            if tr is not None and tr.emitted.get(decision.type) == decision.emitted_at:
                del tr.emitted[decision.type]
            key = (decision.zone_index, decision.type)
            za = self._zone_alerts.get(key)
            if za is not None and za.ts == decision.emitted_at:
                del self._zone_alerts[key]

    # -- núcleo --------------------------------------------------------
    def update(self, now: float, detections: Iterable[Detection], frame_wh: FrameWH) -> List[AnomalyDecision]:
        with self._lock:
            self._passages = []
            dets = _normalize_detections(detections)
            self._relink(now, dets)
            decisions: List[AnomalyDecision] = []
            for tid, bbox, conf in dets:
                decision = self._evaluate(now, tid, bbox, conf, frame_wh)
                decisions.extend(decision)
            self._update_photo_candidates(now, dets, frame_wh)
            self._purge(now)
            return decisions

    def _relink(self, now: float, dets: List[Detection]) -> None:
        """Un id nuevo cerca de donde se perdió otro hace poco hereda su estado."""
        cfg = self.config
        present = {d[0] for d in dets}
        lost = [tid for tid, tr in self._tracks.items()
                if tid not in present and 0.0 <= now - tr.last_seen <= cfg.relink_seconds]
        if not lost:
            return
        for tid, bbox, _conf in sorted((d for d in dets if d[0] not in self._tracks),
                                       key=lambda d: -d[2]):
            c = _center(bbox)
            best: Optional[int] = None
            best_dist = 0.0
            for old in lost:
                old_box = self._tracks[old].bbox
                limit = cfg.relink_factor * max(_height(bbox), _height(old_box))
                dist = _distance(c, _center(old_box))
                if dist <= limit and (best is None or dist < best_dist):
                    best, best_dist = old, dist
            if best is not None:
                self._tracks[tid] = self._tracks.pop(best)  # hereda todo (first_seen, hits, cooldowns)
                self._follow_relink(best, tid)
                lost.remove(best)
                if not lost:
                    return

    def _evaluate(self, now: float, tid: int, bbox: BBox, conf: float,
                  frame_wh: FrameWH) -> List[AnomalyDecision]:
        cfg = self.config
        tr = self._tracks.get(tid)
        if tr is None:
            tr = _Track(first_seen=now, last_seen=now, person_id=tid)
            self._tracks[tid] = tr
        tr.last_seen = now
        tr.hits += 1
        tr.bbox = bbox
        stable = tr.hits >= cfg.required_hits
        if self._passage_line is not None:
            self._update_passage(now, tid, tr, bbox, conf, frame_wh)

        zoneset = self._zoneset
        zones = zoneset.zones
        inside: List[int] = []
        if zoneset.has_anomaly_zones:
            polys = zoneset.pixels(frame_wh)
            pts = _probe_points(bbox)
            # La `gate-safety` nunca cuenta: no produce intrusión ni merodeo.
            inside = [i for i, poly in enumerate(polys)
                      if zones[i].type != ZONE_GATE_SAFETY and any(point_in_polygon(p, poly) for p in pts)]
            self._accumulate(now, tr, inside)

        out: List[AnomalyDecision] = []
        # -- intrusión
        intrusion_zone = next((i for i in inside if zones[i].type == ANOMALY_INTRUSION), None)
        if stable and intrusion_zone is not None:
            d = self._try_emit(now, tid, tr, bbox, conf, ANOMALY_INTRUSION, intrusion_zone,
                               now - tr.first_seen, cfg.intrusion_track_cooldown)
            if d:
                out.append(d)
        # -- merodeo
        if stable:
            if not zoneset.has_anomaly_zones:
                # Sin zonas, "mucho tiempo en el cuadro" es merodeo SOLO si la cámara no es
                # de bitácora: en una cámara de puerta con línea de paso cualquiera que
                # espere o entre/salga lo dispararía.
                elapsed = now - tr.first_seen
                if self._passage_line is None and elapsed > cfg.default_loiter_seconds:
                    d = self._try_emit(now, tid, tr, bbox, conf, ANOMALY_LOITERING, -1, elapsed,
                                       cfg.loitering_track_cooldown)
                    if d:
                        out.append(d)
            else:
                for i in inside:
                    z = zones[i]
                    if z.type == ANOMALY_LOITERING and tr.in_zone.get(i, 0.0) > z.loiter_seconds:
                        d = self._try_emit(now, tid, tr, bbox, conf, ANOMALY_LOITERING, i,
                                           tr.in_zone[i], cfg.loitering_track_cooldown)
                        if d:
                            out.append(d)
                        break
        return out

    def _update_passage(self, now: float, tid: int, tr: _Track, bbox: BBox, conf: float,
                        frame_wh: FrameWH) -> None:
        """Regla de cruce de la bitácora (incremental, un punto por cuadro).

        Punto = pies (centro del borde inferior de la caja). Solo cuenta como "confiable" si
        la caja tiene confianza >= `pass_min_conf` y el punto queda a >= 2 % de la diagonal de
        la recta (margen de `direction.py`): la banda de ruido nunca cambia de lado. Cada
        punto confiable reemplaza al ancla del track; hay PASO cuando el tramo ancla -> punto
        nuevo cruza el SEGMENTO (`detect_line_crossing` con 2 puntos: lado opuesto, dentro de
        los extremos + tolerancia) y además:
          * hay continuidad: el ancla tiene <= `pass_max_gap_seconds`;
          * el salto es plausible: <= alto de caja * (base + velocidad * dt);
          * el track tiene >= `pass_min_hits` aciertos;
          * pasó el cooldown del track (`pass_cooldown`).
        El ancla se actualiza siempre, también durante el cooldown: así quien vuelve a cruzar
        pasado el cooldown se mide desde el lado donde realmente está. Quien aparece ya del
        otro lado (o en la banda de ruido) no tiene ancla previa: no hay paso."""
        cfg = self.config
        if conf < cfg.pass_min_conf:
            return
        w, h = frame_wh
        x, y = (bbox[0] + bbox[2]) / 2.0, bbox[3]
        if abs(signed_exit_distance(self._passage_line, x, y, w, h)) < margin_pixels(w, h):
            return
        point = _PassPoint(t=now, x=x, y=y, h=_height(bbox))
        prev, tr.anchor = tr.anchor, point
        if prev is None or tr.hits < cfg.pass_min_hits:
            return
        gap = now - prev.t
        if not 0.0 < gap <= cfg.pass_max_gap_seconds:
            return
        direction = detect_line_crossing([(prev.t, prev.x, prev.y), (now, x, y)],
                                         self._passage_line, w, h)
        if direction is None:
            return
        if _distance((prev.x, prev.y), (x, y)) > max(point.h, prev.h) * (cfg.pass_jump_base + cfg.pass_jump_speed * gap):
            return  # la caja saltó (cambio de id, ruido): no es una persona caminando
        if now - tr.last_pass < cfg.pass_cooldown:
            return
        tr.last_pass = now
        tr.pass_prev_anchor = prev
        decision = PassageDecision(direction=direction, track_id=tid, bbox=bbox, conf=conf,
                                   crossed_at=now, passage_id=self._next_passage_id,
                                   person_id=tr.person_id if tr.person_id >= 0 else tid)
        self._next_passage_id += 1
        self._passages.append(decision)
        self._open_pending(decision)   # el cuadro del cruce es el primer candidato (ver update)

    def _accumulate(self, now: float, tr: _Track, inside: List[int]) -> None:
        """Suma el tiempo entre frames consecutivos dentro de cada zona. Un hueco
        mayor que `max_gap_seconds` (la persona no se vio) no se cuenta como presencia."""
        for i in inside:
            last = tr.last_in_zone.get(i)
            if last is not None:
                gap = now - last
                if 0.0 < gap <= self.config.max_gap_seconds:
                    tr.in_zone[i] = tr.in_zone.get(i, 0.0) + gap
            else:
                tr.in_zone.setdefault(i, 0.0)
            tr.last_in_zone[i] = now

    def _try_emit(self, now: float, tid: int, tr: _Track, bbox: BBox, conf: float, kind: str,
                  zone_index: int, duration: float, track_cooldown: float) -> Optional[AnomalyDecision]:
        cfg = self.config
        if now - tr.emitted.get(kind, -math.inf) <= track_cooldown:
            return None
        key = (zone_index, kind)
        za = self._zone_alerts.get(key)
        c, h = _center(bbox), _height(bbox)
        if za is not None and now - za.ts < cfg.zone_cooldown_for(kind) \
                and _distance(c, za.center) < cfg.spatial_factor * max(h, za.height):
            return None
        tr.emitted[kind] = now
        self._zone_alerts[key] = _ZoneAlert(ts=now, center=c, height=h)
        return AnomalyDecision(type=kind, track_id=tid, bbox=bbox, conf=conf,
                               duration_seconds=float(duration), zone_index=zone_index, emitted_at=now)


# --------------------------------------------------------------------------
# Reglas ANTERIORES (main), solo para la línea base "antes" del replay
# --------------------------------------------------------------------------
class LegacyRules:
    """Reproduce el comportamiento previo del worker, defectos incluidos: todas
    las zonas son de intrusión, el merodeo es "más de 20 s visible" (con o sin
    zonas, solo si no hay intrusión), sin re-enlace ni supresión por zona; el
    cooldown es por track_id (10 s / 60 s). Mismo API que `GuardianRules`."""

    LOITER_SECONDS = 20.0
    MIN_HITS = 3
    SIGHTING_TTL = 30.0

    def __init__(self) -> None:
        self._zoneset = _ZoneSet(())
        self._sightings: Dict[int, Dict[str, float]] = {}
        self._hits: Dict[int, int] = {}
        self._emitted: Dict[str, float] = {}

    @property
    def zones(self) -> Tuple[GuardianZone, ...]:
        return self._zoneset.zones

    def set_zones(self, zones: Iterable[GuardianZone]) -> bool:
        # Las reglas anteriores no conocen la `gate-safety` (no es de anomalías): se ignora.
        new = tuple(z for z in zones if z.type != ZONE_GATE_SAFETY)
        if new == self._zoneset.zones:
            return False
        self._zoneset = _ZoneSet(new)
        return True

    def zone_pixel_polygons(self, frame_wh: FrameWH) -> List[np.ndarray]:
        return list(self._zoneset.pixels(frame_wh))

    @property
    def has_gate_safety(self) -> bool:
        return False

    def gate_safety_pixel_polygons(self, frame_wh: FrameWH) -> List[np.ndarray]:
        return []

    @property
    def active_tracks(self) -> int:
        return len(self._sightings)

    def forget_emission(self, decision: AnomalyDecision) -> None:
        self._emitted.pop(f'{decision.type}_{decision.track_id}', None)

    # La bitácora peatonal no existe en las reglas anteriores (mismo API, sin efecto).
    def set_passage_line(self, line: Optional[DirectionLine]) -> bool:
        return False

    def set_sampling_scale(self, scale: float) -> bool:
        return False

    def person_ids(self, track_ids: Iterable[int]) -> Dict[int, int]:
        return {}

    def take_passages(self) -> List[PassageDecision]:
        return []

    def take_passage_events(self) -> List[PassageEvent]:
        return []

    def flush_passages(self) -> None:
        return None

    def forget_passage(self, decision: PassageDecision) -> None:
        return None

    def purge(self, now: float) -> None:
        for tid in [t for t, s in self._sightings.items() if now - s['last_seen'] > self.SIGHTING_TTL]:
            del self._sightings[tid]
            self._hits.pop(tid, None)

    def update(self, now: float, detections: Iterable[Detection], frame_wh: FrameWH) -> List[AnomalyDecision]:
        out: List[AnomalyDecision] = []
        polys = self._zoneset.pixels(frame_wh)
        for tid, bbox, conf in _normalize_detections(detections):
            self.purge(now)
            s = self._sightings.setdefault(tid, {'first_seen': now, 'last_seen': now})
            s['last_seen'] = now
            self._hits[tid] = self._hits.get(tid, 0) + 1
            elapsed = now - s['first_seen']
            stable = self._hits[tid] >= self.MIN_HITS
            intrusion = False
            zone_idx = -1
            if polys and stable:
                pts = _probe_points(bbox)
                for i, poly in enumerate(polys):
                    if any(point_in_polygon(p, poly) for p in pts):
                        intrusion, zone_idx = True, i
                        break
            if intrusion:
                if now - self._emitted.get(f'intrusion_{tid}', -math.inf) > 10:
                    out.append(AnomalyDecision(ANOMALY_INTRUSION, tid, bbox, conf, elapsed, zone_idx, now))
                    self._emitted[f'intrusion_{tid}'] = now
            elif elapsed > self.LOITER_SECONDS and stable:
                if now - self._emitted.get(f'loitering_{tid}', -math.inf) > 60:
                    out.append(AnomalyDecision(ANOMALY_LOITERING, tid, bbox, conf, elapsed, -1, now))
                    self._emitted[f'loitering_{tid}'] = now
        return out


def max_gap_for_poll_interval(poll_interval: Optional[float]) -> float:
    """Hueco máximo contable al acumular tiempo en zona: max(5 s, 3 intervalos de muestreo)."""
    try:
        poll = float(poll_interval) if poll_interval is not None else 0.0
    except (TypeError, ValueError):
        poll = 0.0
    return max(5.0, 3.0 * poll) if math.isfinite(poll) else 5.0


def now_monotonic() -> float:
    """Reloj por defecto del worker (monótono: inmune a saltos de hora)."""
    return time.monotonic()
