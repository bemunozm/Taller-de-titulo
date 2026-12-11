"""Camino de decisión del Guardián por frame, COMPARTIDO por el worker y el replay.

    frame -> motion gating (MOG2 + retención) -> YOLO track (personas) -> GuardianRules

`FrameResult.decisions` son anomalías; `FrameResult.passages` los pasos de la bitácora
peatonal (línea de paso), que van por otro camino y nunca por la IA.

Interlock del portón (opcional, `safety=`): con una zona `gate-safety`, cada inferencia
alimenta un `GateSafetyMonitor` (presencia en la puerta peatonal) y mientras la puerta no esté
confirmada como libre se INFIERE AUNQUE NO HAYA MOVIMIENTO (una persona quieta se funde con el
fondo de MOG2). Sin zona `gate-safety`, o sin `safety`, el camino es el de siempre.

El worker (`guardian_worker.py`) solo agrega captura RTSP, hilo de zonas y envío
al backend; `lpr/tools/guardian_replay.py` agrega lectura de clips y puntaje.
Ambos llaman a `GuardianPipeline.process(frame, now)`, así que lo que se mide en
el replay es lo que corre en producción (incluido el gating).

El modelo es el `yolo11n.pt` local de `lpr/` (misma ruta que `vehicle_tracker.py`):
nunca se descargan pesos en runtime. Se carga como `RuntimeModel` (NCNN o torch segun
`LPR_RUNTIME`, ver `lpr/detector/runtime.py`).
"""
import logging
import os
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, List, Optional, Sequence, Tuple

import cv2
import numpy as np

from lpr.detector.runtime import ModelUnavailable
from lpr.processor.gate_safety import DEFAULT_MIN_OVERLAP, GateSafetyMonitor, zone_occupied
from lpr.processor.guardian_rules import AnomalyDecision, Detection, PassageDecision, PassageEvent

PERSON_CLASS = 0
# Lado mayor de entrada de YOLO por defecto; el worker lo toma de `LPR_GUARDIAN_IMGSZ`.
DEFAULT_IMGSZ = 960
# El sub-stream del Guardian tiene siempre la misma forma por camara: multiplos de 32
# (p. ej. 1920x1080 a 960 -> red 544x960).
GUARDIAN_SHAPE_MULTIPLE = 32
DEFAULT_MOTION_PIXELS = 150
# MOG2 corre sobre una version reducida del cuadro (ancho maximo): cuesta una fraccion y
# el movimiento que importa (una persona) sigue siendo de decenas de pixeles. El umbral de
# pixeles (`DEFAULT_MOTION_PIXELS`, pensado en resolucion nativa) se escala con el area.
MOTION_MAX_WIDTH = 640
# Si hubo personas en los últimos N s se corre YOLO aunque MOG2 no vea movimiento:
# una persona quieta (merodeo) se funde con el fondo y dejaba al Guardián ciego.
DEFAULT_RETENTION_SECONDS = 10.0
_LOCAL_MODEL = Path(__file__).resolve().parents[1] / 'yolo11n.pt'


def default_model_path() -> Path:
    return _LOCAL_MODEL


def load_model(path: Optional[Path] = None) -> Any:
    """Carga YOLO desde un archivo LOCAL. Sin archivo lanza FileNotFoundError
    (el worker lo convierte en salida para que el supervisor reintente) en vez
    de dejar que ultralytics intente descargar pesos."""
    model_path = Path(path) if path else default_model_path()
    if not model_path.is_file():
        raise FileNotFoundError(model_path)
    # Debe fijarse ANTES de importar ultralytics (lo lee al importar).
    os.environ.setdefault('YOLO_AUTOINSTALL', 'False')
    from lpr.detector.runtime import open_model
    from lpr.settings import settings
    return open_model(model_path, multiple=GUARDIAN_SHAPE_MULTIPLE, stateful=True,
                      threads=int(settings.LPR_GUARDIAN_INFERENCE_THREADS))


def effective_device(model: Any, requested: Optional[str]) -> str:
    """Backend/dispositivo REAL con el que corre el modelo: 'ncnn:<forma>' con NCNN, el
    dispositivo del predictor de torch una vez creado; si no, el pedido o 'auto'. Nunca
    lanza: es solo informacion del heartbeat (y un `AutoBackend` NCNN no siempre expone `device`)."""
    try:
        if getattr(model, 'runtime', None) == 'ncnn':
            shape = getattr(model, 'active_shape', None)
            return 'ncnn:cpu' + (f' {shape[0]}x{shape[1]}' if shape else '')
        predictor = getattr(model, 'predictor', None)
        device = getattr(getattr(predictor, 'model', None), 'device', None)
        if device is not None:
            return str(device)
    except Exception:
        logging.debug('No se pudo leer el dispositivo del modelo del Guardián', exc_info=True)
    return requested or 'auto'


def reset_tracker(model: Any) -> None:
    """Olvida los ids de ByteTrack (un clip nuevo no debe heredar tracks)."""
    try:
        for tracker in getattr(getattr(model, 'predictor', None), 'trackers', None) or []:
            tracker.reset()
    except Exception:
        logging.exception('No se pudo reiniciar el tracker del Guardián')


@dataclass
class GateDecision:
    run: bool
    motion: bool
    retained: bool


class MotionGate:
    """MOG2 + retención. `check` se llama en CADA frame muestreado (el fondo se
    aprende siempre); `note_people` recuerda cuándo se vio gente por última vez."""

    def __init__(self, pixel_threshold: int = DEFAULT_MOTION_PIXELS,
                 retention_seconds: float = DEFAULT_RETENTION_SECONDS,
                 subtractor: Any = None) -> None:
        self.pixel_threshold = int(pixel_threshold)
        self.retention_seconds = float(retention_seconds)
        self._sub = subtractor or cv2.createBackgroundSubtractorMOG2(
            history=500, varThreshold=25, detectShadows=False)
        self._kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (3, 3))
        self._last_people: Optional[float] = None

    def note_people(self, now: float) -> None:
        self._last_people = now

    def check(self, frame: np.ndarray, now: float, zone_polygons_px: Sequence[np.ndarray]) -> GateDecision:
        height, width = frame.shape[:2]
        threshold = self.pixel_threshold
        if width > MOTION_MAX_WIDTH:
            # Cuadro grande: MOG2, la apertura morfologica y las zonas corren reducidos.
            small_w = MOTION_MAX_WIDTH
            small_h = max(1, int(round(height * small_w / float(width))))
            frame = cv2.resize(frame, (small_w, small_h), interpolation=cv2.INTER_AREA)
            threshold = max(1, int(round(self.pixel_threshold * (small_w * small_h) / float(width * height))))
            zone_polygons_px = [np.round(poly * (small_w / float(width))).astype(np.int32)
                                for poly in zone_polygons_px]
        mask = self._sub.apply(frame)
        mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, self._kernel)
        motion = False
        if not zone_polygons_px:
            motion = int(np.count_nonzero(mask)) > threshold
        else:
            # Solo cuenta el movimiento dentro de las zonas definidas.
            from lpr.utils.zones import polygon_mask
            for poly in zone_polygons_px:
                inter = cv2.bitwise_and(mask, polygon_mask(mask.shape[:2], poly))
                if int(np.count_nonzero(inter)) > threshold:
                    motion = True
                    break
        retained = (self._last_people is not None
                    and 0.0 <= now - self._last_people <= self.retention_seconds)
        return GateDecision(run=motion or retained, motion=motion, retained=retained)


@dataclass
class FrameResult:
    decisions: List[AnomalyDecision] = field(default_factory=list)
    passage_events: List[PassageEvent] = field(default_factory=list)   # fotos de pasos: candidato / listo
    passages: List[PassageDecision] = field(default_factory=list)   # bitácora peatonal (no son anomalías)
    ran_inference: bool = False
    motion: bool = False
    retained: bool = False
    people: int = 0
    inference_ms: float = 0.0
    # Interlock `gate-safety`: `gate_active` = la cámara tiene la zona y hay monitor;
    # `gate_state` = presencia CONFIRMADA (True ocupada / False libre / None sin confirmar);
    # `gate_changed` = este cuadro cambió el estado confirmado.
    gate_active: bool = False
    gate_state: Optional[bool] = None
    gate_changed: bool = False
    # Personas seguidas de ESTE cuadro: [(track_id, (x1, y1, x2, y2), conf)] (lo que recibieron las
    # reglas). Solo informacion para quien quiera mirar a cada persona (modulo de rostro); no
    # altera ninguna decision. Vacio si no hubo inferencia.
    person_tracks: List[Detection] = field(default_factory=list)


def extract_detections(results: Any) -> List[Detection]:
    """Resultado de `model.track` -> [(track_id, (x1,y1,x2,y2), conf)]; las cajas
    sin id (aún sin track) se ignoran, igual que antes."""
    out: List[Detection] = []
    if not results:
        return out
    boxes = results[0].boxes
    if boxes is None:
        return out
    for box in boxes:
        if box.id is None:
            continue
        x1, y1, x2, y2 = box.xyxy[0].tolist()
        out.append((int(box.id.item()), (x1, y1, x2, y2), float(box.conf.item())))
    return out


def extract_person_boxes(results: Any) -> List[Tuple[float, float, float, float]]:
    """TODAS las cajas de personas del resultado, con o sin id de track: el interlock cuenta
    desde la primera detección (no espera a que el track sea estable)."""
    out: List[Tuple[float, float, float, float]] = []
    if not results:
        return out
    boxes = results[0].boxes
    if boxes is None:
        return out
    for box in boxes:
        x1, y1, x2, y2 = box.xyxy[0].tolist()
        out.append((float(x1), float(y1), float(x2), float(y2)))
    return out


def count_people(results: Any) -> int:
    if not results or results[0].boxes is None:
        return 0
    return len(results[0].boxes)


class GuardianPipeline:
    def __init__(self, model: Any, rules: Any, gate: MotionGate,
                 device: Optional[str] = None, imgsz: int = DEFAULT_IMGSZ,
                 safety: Optional[GateSafetyMonitor] = None,
                 gate_min_overlap: float = DEFAULT_MIN_OVERLAP) -> None:
        self.safety = safety
        self.gate_min_overlap = float(gate_min_overlap)
        self.model = model
        self.rules = rules
        self.gate = gate
        self.device = device
        self.imgsz = int(imgsz)
        # Mejora torch -> NCNN solo sin personas seguidas (el ByteTrack nuevo reinicia los ids).
        if hasattr(model, 'set_switch_guard'):
            model.set_switch_guard(lambda: self.rules.active_tracks == 0)

    def process(self, frame: np.ndarray, now: float) -> FrameResult:
        h, w = frame.shape[:2]
        # Con zonas, la compuerta solo cuenta el movimiento DENTRO de ellas. Con linea de paso
        # eso dejaria ciega la puerta cuando las zonas estan en otra parte del cuadro (nadie
        # activaria el YOLO al cruzar): con linea se mira el movimiento de todo el cuadro.
        # Solo cuesta CPU; las anomalias siguen decidiendose por sus zonas.
        has_line = getattr(self.rules, 'passage_line', None) is not None
        gate = self.gate.check(frame, now, [] if has_line else self.rules.zone_pixel_polygons((w, h)))
        # Interlock del portón: los polígonos de la puerta peatonal de ESTE cuadro.
        safety = self.safety
        safety_polys: List[np.ndarray] = []
        if safety is not None and hasattr(self.rules, 'gate_safety_pixel_polygons'):
            safety_polys = list(self.rules.gate_safety_pixel_polygons((w, h)))
        gate_active = safety is not None and bool(safety_polys)
        if safety is not None and not gate_active:
            safety.reset()   # zona quitada: ningún estado viejo sobrevive a una zona nueva
        elif gate_active:
            safety.touch(now)   # un hueco largo sin cuadros (stream trabado) invalida "libre"
        if not gate.run and not (gate_active and safety.must_infer()):
            # Sin YOLO no hay evidencia de ausencia, pero la memoria igual se acota.
            self.rules.purge(now)
            return FrameResult(motion=gate.motion, retained=gate.retained,
                               passage_events=self.rules.take_passage_events(),
                               gate_active=gate_active, gate_state=safety.state if gate_active else None)

        started = time.perf_counter()
        # classes=[0] (solo personas), persist=True (ids entre frames); imgsz=960 es un
        # buen balance velocidad/alcance; device explícito (LPR_DEVICE) o auto.
        try:
            results = self.model.track(frame, classes=[PERSON_CLASS], persist=True, tracker='bytetrack.yaml',
                                       verbose=False, imgsz=self.imgsz, device=self.device)
        except ModelUnavailable:
            # Modelo inutilizable (el runtime ya registro el error UNA vez): sin inferencia, sin traza por cuadro.
            self.rules.purge(now)
            changed = safety.mark_blind() if gate_active else False   # sin modelo no se ve a nadie
            return FrameResult(motion=gate.motion, retained=gate.retained,
                               passage_events=self.rules.take_passage_events(),
                               gate_active=gate_active, gate_state=None, gate_changed=changed)
        ms = (time.perf_counter() - started) * 1000.0
        people = count_people(results)
        if people:
            self.gate.note_people(now)
        detections = extract_detections(results)
        decisions = self.rules.update(now, detections, (w, h))
        gate_changed = False
        if gate_active:
            occupied = zone_occupied(extract_person_boxes(results), safety_polys, self.gate_min_overlap)
            gate_changed = safety.observe(now, occupied)
        return FrameResult(decisions=decisions, passages=self.rules.take_passages(),
                           passage_events=self.rules.take_passage_events(),
                           ran_inference=True, motion=gate.motion,
                           retained=gate.retained, people=people, inference_ms=ms,
                           gate_active=gate_active, gate_state=safety.state if gate_active else None,
                           gate_changed=gate_changed, person_tracks=detections)
