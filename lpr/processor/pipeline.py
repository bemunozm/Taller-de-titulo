"""Detection and read stages shared by the worker and offline/preview tools.

`detect_plates` finds the plate boxes (optionally only inside the camera's
detection zone). `iter_plate_reads` then crops each box, applies the shape
filter, runs the OCR and normalizes/validates the text (with the positional
correction of the Chilean format). Everything after that (tracking + voting,
dedupe, emission) stays in `LprWorker`; `lpr/tools/replay_eval.py` runs these
same two functions so the regression harness cannot drift from production.

`process_frame` also runs the vehicle tracker (ByteTrack) on the same zone crop
(whenever its model is available, with or without a direction line), binds every
plate read to the vehicle whose box contains it (canonical ids, see
`vehicle_tracker.py`) and hands the vehicle trajectories to the plate tracker,
which votes per vehicle and decides the direction (see `utils/direction.py`).

`iter_plate_reads` is a generator: the OCR of box N+1 only runs when the caller
asks for it. `process_frame` consumes all the boxes of a frame (the tracker
needs every one to associate them).

Two-stage pipeline (`LPR_PIPELINE_STAGES=2`, see `stage_pipeline.py`): the same decision path is
split into `vehicle_stage` (zone view + vehicle tracker + vehicle boxes: stage V) and `plate_stage`
(plate search + OCR + vehicle association + `PlateTracker.update`: stage P) so that V of frame N+1 can
run while P processes frame N. `process_frame` (the sequential path, `LPR_PIPELINE_STAGES=1`, the
replay harness and the tests) and `plate_stage` share `_associate_and_track`, so both produce the
same emissions for the same frames.
"""
from dataclasses import dataclass, field
from typing import Any, Callable, Iterable, Iterator, List, Optional, Sequence, Tuple

import numpy as np
from PIL import Image

from lpr.processor.plate_tracker import PlateEmission, PlateTracker, TrackObservation
from lpr.processor.rules import normalize_plate, resolve_plate
from lpr.settings import settings
from lpr.utils.direction import DirectionLine
from lpr.utils.images import frame_to_pil, rotated_plate_crop
from lpr.utils.zones import bounding_rect, point_in_any, polygons_to_pixels

STATUS_SHAPE_REJECTED = 'shape-rejected'
STATUS_OCR_EMPTY = 'ocr-empty'
STATUS_NOT_PLAUSIBLE = 'not-plausible'
STATUS_OK = 'ok'


@dataclass
class PlateRead:
    box: Tuple[int, int, int, int]  # clamped x1, y1, x2, y2
    det_conf: float
    crop_w: int
    crop_h: int
    crop_ratio: float
    shape_ok: bool
    status: str
    pil_crop: Optional[Image.Image] = None
    raw_text: str = ''
    text: str = ''  # normalized (no padding, upper case)
    plate: Optional[str] = None  # `text` corrected to the plate format; None if it is not a plate
    ocr_conf: float = 0.0
    char_conf: List[float] = field(default_factory=list)


@dataclass
class Box:
    """Plate box with the same attributes as `Detection` (x1, y1, x2, y2,
    confidence). Lets this module stay free of ultralytics imports."""
    x1: int
    y1: int
    x2: int
    y2: int
    confidence: float


# Margin around the zone envelope so a plate crossing the edge is not cut.
ZONE_MARGIN = 0.05


def scaled_imgsz(imgsz: int, frame_side: int, crop_side: int) -> int:
    """`imgsz` for a crop that keeps the SAME scale as the full frame at `imgsz`
    (plates keep the pixel size the detector saw), rounded up to a multiple of
    the YOLO stride (32). Without it a small crop would be upscaled to `imgsz`,
    costing more and gaining nothing."""
    target = imgsz * crop_side / float(max(1, frame_side))
    return max(32, int(-(-target // 32)) * 32)


def zone_crop(cfg: Any, frame: np.ndarray) -> Tuple[List[np.ndarray], Optional[Tuple[int, int, int, int]]]:
    """Zone polygons in pixels and the envelope rectangle (x1, y1, x2, y2) the
    detectors look at; `(polygons, None)` when there is no zone (whole frame).
    Shared by the plate detector and the vehicle tracker so both see the same crop."""
    zone = getattr(cfg, 'zone', None)
    h, w = frame.shape[:2]
    polygons = polygons_to_pixels(zone, w, h) if zone else []
    rect = bounding_rect(polygons, w, h, ZONE_MARGIN) if polygons else None
    return polygons, rect


@dataclass
class ZoneView:
    """The zone of a frame ready to be used: polygons in pixels, the envelope rectangle
    and the contiguous crop of that rectangle. Built ONCE per frame and shared by the
    plate detector and the vehicle tracker, so the crop is not copied twice."""
    polygons: List[np.ndarray]
    rect: Optional[Tuple[int, int, int, int]]
    crop: Optional[np.ndarray]


def zone_view(cfg: Any, frame: np.ndarray) -> ZoneView:
    polygons, rect = zone_crop(cfg, frame)
    if rect is None:
        return ZoneView(polygons, None, None)
    rx1, ry1, rx2, ry2 = rect
    return ZoneView(polygons, rect, np.ascontiguousarray(frame[ry1:ry2, rx1:rx2]))


def detect_plates(detector: Callable[..., Iterable[Any]], frame: np.ndarray,
                  cfg: Any, view: Optional[ZoneView] = None) -> List[Any]:
    """Run `detector(frame, min_conf)`, restricted to `cfg.zone` when set.

    With a zone the detector sees only the envelope rectangle of the zone, at
    the frame's native resolution (`imgsz` is scaled down to the crop so the
    plates keep their pixel size and the inference gets cheaper); the boxes are
    re-projected to frame coordinates and those whose center falls outside the
    polygon(s) are dropped (street traffic, fixed false positives). Only in the
    zone case the detector is called with an extra `imgsz=` keyword.

    `imgsz` is the longest side of the crop at the frame's scale (see `scaled_imgsz`); the
    detector turns it into the network shape (`runtime.shape_for`: torch takes it as is,
    NCNN gets the rectangular `(h, w)` at the same scale, each side rounded up).
    `view` is the already built `zone_view` of this frame (computed here when omitted).
    """
    if getattr(cfg, 'detection_blocked', False):
        return []  # fail-closed: zone configured but invalid, nothing to look at
    min_conf = cfg.min_det_conf
    h, w = frame.shape[:2]
    view = view or zone_view(cfg, frame)
    polygons, rect, sub = view.polygons, view.rect, view.crop
    if rect is None or sub is None:
        return list(detector(frame, min_conf) or [])

    rx1, ry1, _rx2, _ry2 = rect
    imgsz = scaled_imgsz(int(getattr(cfg, 'detector_imgsz', 640)), max(h, w), max(sub.shape[:2]))
    boxes: List[Any] = []
    for det in detector(sub, min_conf, imgsz=imgsz) or []:
        box = Box(det.x1 + rx1, det.y1 + ry1, det.x2 + rx1, det.y2 + ry1, det.confidence)
        center = ((box.x1 + box.x2) / 2.0, (box.y1 + box.y2) / 2.0)
        if point_in_any(center, polygons):
            boxes.append(box)
    return boxes


def crop_shape_ok(cfg: Any, crop_w: int, crop_h: int) -> Tuple[bool, float]:
    """Shape filter: a tiny or odd-shaped crop is not readable and the OCR
    hallucinates with misleading confidence on it. Returns (ok, ratio)."""
    area = crop_w * crop_h
    ratio = (crop_w / crop_h) if crop_h > 0 else 0.0
    max_w = getattr(cfg, 'max_crop_w', None)  # optional cap (None = unlimited)
    ok = not (crop_w < cfg.min_crop_w or (max_w is not None and crop_w > max_w)
              or crop_h < cfg.min_crop_h
              or area < cfg.min_crop_area
              or ratio < cfg.min_crop_ratio
              or ratio > cfg.max_crop_ratio)
    return ok, ratio


def iter_plate_reads(
    frame: np.ndarray,
    detections: Iterable[Any],
    fast_ocr: Any,
    cfg: Any,
    *,
    save_only_on_plate: bool = False,
    diagnose_rejected: bool = False,
) -> Iterator[PlateRead]:
    """Yield one `PlateRead` per usable detection.

    `status` is `ok` only when the shape filter passed and the normalized text
    is plausible. With `diagnose_rejected=True` the OCR also runs on crops
    rejected by shape (for display/logging only; their status stays
    `shape-rejected`). The worker leaves it off, so production does no extra OCR.
    """
    h, w = frame.shape[:2]
    for det in detections:
        x1c, y1c = max(0, det.x1), max(0, det.y1)
        x2c, y2c = min(w - 1, det.x2), min(h - 1, det.y2)
        if x2c <= x1c or y2c <= y1c:
            continue

        crop_w, crop_h = x2c - x1c, y2c - y1c
        shape_ok, ratio = crop_shape_ok(cfg, crop_w, crop_h)
        read = PlateRead(
            box=(x1c, y1c, x2c, y2c), det_conf=det.confidence,
            crop_w=crop_w, crop_h=crop_h, crop_ratio=ratio,
            shape_ok=shape_ok, status=STATUS_SHAPE_REJECTED,
        )
        if not shape_ok and not diagnose_rejected:
            yield read
            continue

        # Optional per-camera leveling of tilted plates (the shape filter and the saved
        # evidence box above keep using the original detector box).
        rotation = float(getattr(cfg, 'plate_rotation_deg', 0.0) or 0.0)
        read.pil_crop = frame_to_pil(rotated_plate_crop(frame, (x1c, y1c, x2c, y2c), rotation))
        ocr_res = fast_ocr.recognize(np.array(read.pil_crop)) if fast_ocr else None
        read.raw_text = ocr_res.text if ocr_res else ''
        read.ocr_conf = ocr_res.confidence if ocr_res else 0.0
        read.char_conf = ocr_res.char_confidences if ocr_res else []
        read.text = normalize_plate(read.raw_text)
        if not shape_ok:
            yield read
            continue

        if save_only_on_plate and not read.raw_text.strip():
            read.status = STATUS_OCR_EMPTY
        else:
            read.plate = resolve_plate(read.text, read.char_conf)
            read.status = STATUS_OK if read.plate else STATUS_NOT_PLAUSIBLE
        yield read


def read_to_observation(read: PlateRead, vehicle_id: Optional[int] = None,
                        evidence: Any = None) -> TrackObservation:
    """A box that did not produce a valid plate still feeds the tracker (it
    keeps the track alive and contributes to the direction trend) but votes
    nothing. Shape-rejected boxes are not fed: they are not plates."""
    valid = read.status == STATUS_OK and bool(read.plate)
    return TrackObservation(
        box=tuple(float(v) for v in read.box),  # type: ignore[arg-type]
        text=read.plate if valid else None,
        ocr_conf=read.ocr_conf, det_conf=read.det_conf, ref=read, vehicle_id=vehicle_id,
        evidence=evidence,
    )


def direction_line_of(cfg: Any) -> Optional[DirectionLine]:
    """The camera's validated `DirectionLine` (cfg stores the contract dict)."""
    return DirectionLine.from_settings(getattr(cfg, 'direction_line', None))


def wants_vehicle_tracking(cfg: Any) -> bool:
    """The vehicle tracker runs unless detection is blocked: the vote is per vehicle,
    so it is needed with or without a direction line (the line only decides the
    direction, and wins over a fixed camera direction). Without the model it degrades
    (see `VehicleTracker.available`)."""
    return not getattr(cfg, 'detection_blocked', False)


# Tolerance of the plate-in-vehicle test: each side of a vehicle box grows by this
# fraction of its size when no box contains the plate (tracker boxes jitter and a
# bumper plate sits at the very edge).
VEHICLE_BOX_TOLERANCE = 0.10


def assign_vehicle(plate_box: Tuple[float, float, float, float],
                   vehicles: Sequence[Tuple[int, Tuple[float, float, float, float]]]) -> Optional[int]:
    """Id of the vehicle whose box contains the CENTER of the plate. With several
    candidates (overlapping cars) the one containing the most of the plate wins;
    a tie goes to the smaller (more specific) box. If no box contains it, the
    search repeats with every box expanded `VEHICLE_BOX_TOLERANCE` per side."""
    cx, cy = (plate_box[0] + plate_box[2]) / 2.0, (plate_box[1] + plate_box[3]) / 2.0
    plate_area = max(1.0, (plate_box[2] - plate_box[0]) * (plate_box[3] - plate_box[1]))
    for tolerance in (0.0, VEHICLE_BOX_TOLERANCE):
        best: Optional[Tuple[float, float, int]] = None
        for vid, (x1, y1, x2, y2) in vehicles:
            mx, my = (x2 - x1) * tolerance, (y2 - y1) * tolerance
            x1, y1, x2, y2 = x1 - mx, y1 - my, x2 + mx, y2 + my
            if not (x1 <= cx <= x2 and y1 <= cy <= y2):
                continue
            ix = max(0.0, min(plate_box[2], x2) - max(plate_box[0], x1))
            iy = max(0.0, min(plate_box[3], y2) - max(plate_box[1], y1))
            key = (-(ix * iy) / plate_area, (x2 - x1) * (y2 - y1), vid)
            if best is None or key < best:
                best = key
        if best:
            return best[2]
    return None


def make_tracker(cfg: Any, clock: Optional[Callable[[], float]] = None) -> PlateTracker:
    """Tracker configured from the camera's `WorkerConfig`."""
    kwargs = {} if clock is None else {'clock': clock}
    return PlateTracker(
        confirm_reads=getattr(cfg, 'confirm_reads', 3),
        max_gap_seconds=getattr(cfg, 'track_max_gap_seconds', 1.5),
        direction=getattr(cfg, 'direction', 'unknown'),
        min_winner_share=getattr(cfg, 'min_winner_share', 0.0),
        direction_wait_seconds=float(settings.LPR_DIRECTION_WAIT_SECONDS),
        direction_line=direction_line_of(cfg),
        vote_settle_seconds=float(settings.LPR_VOTE_SETTLE_SECONDS),
        freeze_text_after_settle=bool(settings.LPR_VOTE_FREEZE_AFTER_SETTLE),
        emit_on=getattr(cfg, 'emit_on', 'read'),
        **kwargs,
    )


def _track_vehicles(vehicle_tracker: Optional[Any], frame: np.ndarray, view: 'ZoneView', cfg: Any,
                    line: Optional[DirectionLine], now: Optional[float], force: bool):
    """Etapa de vehiculos de `process_frame`: `(vehicles, paths, raw_ids)` (vacios sin tracker)."""
    vehicles: List[Tuple[int, Tuple[float, float, float, float]]] = []
    paths = None
    raw_ids = None
    if vehicle_tracker is not None:
        vehicle_tracker.sync_line(line)
        if (force or wants_vehicle_tracking(cfg)) and vehicle_tracker.available:
            if view.rect is None or view.crop is None:
                vehicles = vehicle_tracker.update(frame, (0, 0), now)
            else:
                vehicles = vehicle_tracker.update(view.crop, (view.rect[0], view.rect[1]), now)
            paths = vehicle_tracker.paths()
            raw_ids = vehicle_tracker.raw_ids() if hasattr(vehicle_tracker, 'raw_ids') else None
    return vehicles, paths, raw_ids


def _vehicle_boxes(vehicle_tracker: Optional[Any],
                   vehicles: Sequence[Tuple[int, Tuple[float, float, float, float]]],
                   updated: bool) -> List[Tuple[float, float, float, float]]:
    """Todas las cajas de vehiculo del cuadro para la busqueda de patentes: las seguidas y, si
    el tracker las expone (`last_boxes`) y corrio en ESTE cuadro (`updated`), tambien las
    detecciones sin id de seguimiento (`last_boxes` ya trae todas)."""
    # `VehicleTracker.last_boxes` ya incluye las seguidas Y las sin id: sin duplicados (el tope de
    # cajas de la busqueda cuenta cajas distintas). Un tracker sin ese atributo: solo las seguidas.
    last = getattr(vehicle_tracker, 'last_boxes', None) if updated else None
    source = last if isinstance(last, (list, tuple)) else [box for _vid, box in vehicles]
    return [tuple(float(v) for v in box) for box in source]  # type: ignore[misc]


@dataclass
class VehicleStage:
    """Output of stage V for ONE frame, handed to stage P. Everything here is owned by the frame:
    `paths` are COPIES of the vehicle trajectories and `raw_ids` a copy of the id map (stage V keeps
    writing the tracker's live ones while P still reads these), and `vehicle_boxes` is a new list."""
    frame: np.ndarray
    view: ZoneView
    line: Optional[DirectionLine]
    vehicles: List[Tuple[int, Tuple[float, float, float, float]]]
    paths: Optional[dict]
    raw_ids: Optional[dict]
    vehicle_boxes: List[Tuple[float, float, float, float]]


def vehicle_stage(frame: np.ndarray, cfg: Any, vehicle_tracker: Optional[Any], now: Optional[float] = None,
                  force_vehicle_tracking: bool = False) -> VehicleStage:
    """Stage V: zone view, `VehicleTracker.update` (+ `sync_line`) and the vehicle boxes of the frame.
    Only the stage-V thread may call it (it owns the vehicle tracker's state, see `vehicle_tracker.py`)."""
    line = direction_line_of(cfg)
    view = zone_view(cfg, frame)
    vehicles, paths, raw_ids = _track_vehicles(vehicle_tracker, frame, view, cfg, line, now, force_vehicle_tracking)
    boxes = _vehicle_boxes(vehicle_tracker, vehicles, paths is not None)
    if paths is not None:  # `paths()` returns the live lists: copy them before the next frame's update writes more points
        paths = {tid: list(points) for tid, points in paths.items()}
    return VehicleStage(frame, view, line, list(vehicles), paths, dict(raw_ids) if raw_ids else raw_ids, boxes)


def plate_stage(
    stage: VehicleStage,
    detector: Callable[[np.ndarray, float], Iterable[Any]],
    fast_ocr: Any,
    cfg: Any,
    tracker: PlateTracker,
    now: Optional[float] = None,
    *,
    save_only_on_plate: bool = False,
    vehicle_tracker: Optional[Any] = None,
    vehicle_ids_out: Optional[List[Optional[int]]] = None,
    plate_search: Optional[Any] = None,
) -> Tuple[List[PlateRead], List[PlateEmission]]:
    """Stage P: plate search (zone or per-vehicle ROI) -> OCR -> vehicle association -> `tracker.update`.
    Same result as the second half of `process_frame`, from what stage V produced for this frame. It only
    touches the vehicle tracker through `mark_consumed` (thread-safe)."""
    frame, view = stage.frame, stage.view
    tracker.set_direction_line(stage.line)
    search = plate_search if (plate_search is not None and plate_search.enabled) else None
    if search is None:
        boxes = detect_plates(detector, frame, cfg, view)
    else:
        boxes = search.detect(detector, frame, cfg, view, stage.vehicle_boxes,
                              lambda: detect_plates(detector, frame, cfg, view), now)
    reads = list(iter_plate_reads(frame, boxes, fast_ocr, cfg, save_only_on_plate=save_only_on_plate))
    emissions = _associate_and_track(frame, reads, tracker, now, stage.vehicles, stage.paths, stage.raw_ids,
                                     vehicle_tracker, vehicle_ids_out)
    return reads, emissions


def _associate_and_track(frame: np.ndarray, reads: List[PlateRead], tracker: PlateTracker, now: Optional[float],
                         vehicles: Sequence[Tuple[int, Tuple[float, float, float, float]]], paths: Optional[dict],
                         raw_ids: Optional[dict], vehicle_tracker: Optional[Any],
                         vehicle_ids_out: Optional[List[Optional[int]]]) -> List[PlateEmission]:
    """Tail shared by `process_frame` and `plate_stage`: bind each read to its vehicle, feed the plate
    tracker and mark the emitted vehicles as consumed."""
    h, w = frame.shape[:2]
    assigned = [assign_vehicle(tuple(float(v) for v in r.box), vehicles)  # type: ignore[arg-type]
                for r in reads]
    if vehicle_ids_out is not None:
        vehicle_ids_out.extend(assigned)
    observations = [
        read_to_observation(r, vid, evidence=frame)
        for r, vid in zip(reads, assigned) if r.status != STATUS_SHAPE_REJECTED
    ]
    emissions = tracker.update(observations, now, paths=paths, frame_size=(w, h), raw_ids=raw_ids)
    if vehicle_tracker is not None and hasattr(vehicle_tracker, 'mark_consumed'):
        for emission in emissions:
            if emission.vehicle_id is not None:
                vehicle_tracker.mark_consumed(emission.vehicle_id)  # no se hereda tras emitir
    return emissions


def process_frame(
    frame: np.ndarray,
    detector: Callable[[np.ndarray, float], Iterable[Any]],
    fast_ocr: Any,
    cfg: Any,
    tracker: PlateTracker,
    now: Optional[float] = None,
    *,
    save_only_on_plate: bool = False,
    vehicle_tracker: Optional[Any] = None,
    force_vehicle_tracking: bool = False,
    vehicle_ids_out: Optional[List[Optional[int]]] = None,
    plate_search: Optional[Any] = None,
) -> Tuple[List[PlateRead], List[PlateEmission]]:
    """Full per-frame decision path shared by the worker and the replay harness:
    detect (zone aware) -> read (shape filter, OCR, plate format) -> vehicle
    association -> tracker. Returns every read of the frame and the emissions the
    tracker triggered.

    `vehicle_tracker` (optional, `VehicleTracker`) runs when
    `wants_vehicle_tracking(cfg)` (detection not blocked); without it (or if it
    failed to load) there is no per-vehicle vote and the direction falls back to
    the camera's fixed direction / the plate width trend / unknown.

    Measurement hooks (off by default, production unchanged): `force_vehicle_tracking`
    runs the vehicle tracker even when `wants_vehicle_tracking` says no; `vehicle_ids_out`, when
    given, is filled with the vehicle id (or None) assigned to each read of `reads`.

    `plate_search` (optional, `plate_search.PlateSearch`, modes `vehicle`/`shadow` of
    `LPR_PLATE_SEARCH`): the vehicle stage then runs FIRST and the plate detector looks only
    inside the vehicle boxes (see that module). None (or mode `zone`) = the zone search, as always."""
    line = direction_line_of(cfg)
    tracker.set_direction_line(line)
    view = zone_view(cfg, frame)
    search = plate_search if (plate_search is not None and plate_search.enabled) else None
    vehicles: List[Tuple[int, Tuple[float, float, float, float]]] = []
    paths = None
    raw_ids = None
    if search is None:
        boxes = detect_plates(detector, frame, cfg, view)
    else:
        # La busqueda por vehiculo necesita las cajas ANTES de detectar patentes.
        vehicles, paths, raw_ids = _track_vehicles(
            vehicle_tracker, frame, view, cfg, line, now, force_vehicle_tracking)
        boxes = search.detect(detector, frame, cfg, view, _vehicle_boxes(vehicle_tracker, vehicles, paths is not None),
                              lambda: detect_plates(detector, frame, cfg, view), now)
    reads = list(iter_plate_reads(frame, boxes, fast_ocr, cfg, save_only_on_plate=save_only_on_plate))

    if search is None:
        vehicles, paths, raw_ids = _track_vehicles(
            vehicle_tracker, frame, view, cfg, line, now, force_vehicle_tracking)

    emissions = _associate_and_track(frame, reads, tracker, now, vehicles, paths, raw_ids, vehicle_tracker,
                                     vehicle_ids_out)
    return reads, emissions
