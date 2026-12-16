"""SCRFD face detector (InsightFace `*_bnkps` ONNX models) with 5 landmarks.

Decoding follows InsightFace's `python-package/insightface/model_zoo/scrfd.py`:

* 9 outputs for strides 8/16/32: scores, bbox distances and 5-point keypoint offsets, 2 anchors
  per feature-map cell. Scores are already sigmoided in the exported ONNX.
* anchor centers are `(x, y) * stride` over the feature grid (each repeated for the 2 anchors),
  `bbox = (cx - d0*s, cy - d1*s, cx + d2*s, cy + d3*s)` and `kps_i = (cx + dx_i*s, cy + dy_i*s)`.
* preprocessing: letterbox (top-left aligned, zero padding) to a square `input_size`,
  BGR->RGB, `(x - 127.5) / 128`.
* NMS at IoU 0.4.

Unlike InsightFace, the three output groups are identified by their last dimension (1 score,
4 bbox, 10 keypoints) and ordered by number of anchors (largest = stride 8), so the exact order of
the ONNX outputs does not matter. If the graph has a FIXED input size it is used instead of
`input_size`.

Landmark order (InsightFace): left eye, right eye, nose, left mouth corner, right mouth corner
(as seen in the image).
"""
from dataclasses import dataclass, field
from typing import Any, List, Optional, Sequence, Tuple

import cv2
import numpy as np

STRIDES: Tuple[int, ...] = (8, 16, 32)
NUM_ANCHORS = 2
NMS_IOU_THRESHOLD = 0.4
DEFAULT_INPUT_SIZE = 640
DEFAULT_MIN_SCORE = 0.5
DEFAULT_BOX_MARGIN = 0.15


@dataclass(eq=False)
class FaceDetection:
    """`box` = (x1, y1, x2, y2) and `landmarks` = (5, 2), both in the coordinates of the image
    that was given (or of the full frame for `detect_in_box`)."""
    box: Tuple[float, float, float, float]
    score: float
    landmarks: np.ndarray = field(repr=False)

    @property
    def width(self) -> float:
        return self.box[2] - self.box[0]

    @property
    def height(self) -> float:
        return self.box[3] - self.box[1]

    @property
    def center(self) -> Tuple[float, float]:
        return (self.box[0] + self.box[2]) / 2.0, (self.box[1] + self.box[3]) / 2.0


def letterbox(image_bgr: np.ndarray, size: int) -> Tuple[np.ndarray, float, float]:
    """Resize keeping aspect into the top-left of a zero `size x size` canvas.
    Returns (canvas, scale_x, scale_y) with `scale = canvas px / image px`."""
    h, w = image_bgr.shape[:2]
    if h <= 0 or w <= 0:
        raise ValueError('empty image')
    ratio = h / float(w)
    if ratio > 1.0:
        new_h, new_w = size, max(1, int(size / ratio))
    else:
        new_w, new_h = size, max(1, int(size * ratio))
    resized = cv2.resize(image_bgr, (new_w, new_h), interpolation=cv2.INTER_LINEAR)
    canvas = np.zeros((size, size, 3), dtype=np.uint8)
    canvas[:new_h, :new_w] = resized
    return canvas, new_w / float(w), new_h / float(h)


def to_blob(canvas_bgr: np.ndarray) -> np.ndarray:
    """BGR uint8 HxWx3 -> float32 1x3xHxW RGB normalized with `(x - 127.5) / 128`."""
    rgb = canvas_bgr[:, :, ::-1].astype(np.float32)
    rgb = (rgb - 127.5) / 128.0
    return np.ascontiguousarray(rgb.transpose(2, 0, 1)[None])


def anchor_centers(rows: int, cols: int, stride: int) -> np.ndarray:
    """(rows*cols*NUM_ANCHORS, 2) centers `(x, y)` in canvas pixels, anchors interleaved per cell."""
    ys, xs = np.mgrid[:rows, :cols]
    centers = np.stack([xs, ys], axis=-1).astype(np.float32).reshape(-1, 2) * stride
    return np.repeat(centers, NUM_ANCHORS, axis=0)


def nms(boxes: np.ndarray, scores: np.ndarray, iou_threshold: float = NMS_IOU_THRESHOLD) -> List[int]:
    """Greedy NMS over (N,4) xyxy boxes. Returns kept indices, best score first."""
    if len(boxes) == 0:
        return []
    x1, y1, x2, y2 = boxes[:, 0], boxes[:, 1], boxes[:, 2], boxes[:, 3]
    areas = np.maximum(0.0, x2 - x1) * np.maximum(0.0, y2 - y1)
    order = scores.argsort()[::-1]
    keep: List[int] = []
    while order.size:
        i = int(order[0])
        keep.append(i)
        if order.size == 1:
            break
        rest = order[1:]
        iw = np.maximum(0.0, np.minimum(x2[i], x2[rest]) - np.maximum(x1[i], x1[rest]))
        ih = np.maximum(0.0, np.minimum(y2[i], y2[rest]) - np.maximum(y1[i], y1[rest]))
        inter = iw * ih
        union = areas[i] + areas[rest] - inter
        iou = np.where(union > 0, inter / np.maximum(union, 1e-9), 0.0)
        order = rest[iou <= iou_threshold]
    return keep


def group_outputs(outputs: Sequence[np.ndarray]) -> Tuple[List[np.ndarray], List[np.ndarray], List[np.ndarray]]:
    """Split the 9 raw outputs into (scores, bboxes, kps), each ordered stride 8, 16, 32."""
    groups = {1: [], 4: [], 10: []}  # type: dict
    for out in outputs:
        arr = np.asarray(out)
        last = arr.shape[-1] if arr.ndim > 1 else 1
        if last not in groups:
            raise ValueError(f'unexpected SCRFD output shape {arr.shape}: expected last dim 1, 4 or 10 '
                             '(is this a *_bnkps model with keypoints?)')
        groups[last].append(arr.reshape(-1, last))
    if not (len(groups[1]) == len(groups[4]) == len(groups[10]) == len(STRIDES)):
        raise ValueError('SCRFD expects 3 score + 3 bbox + 3 keypoint outputs, got '
                         f'{len(groups[1])}/{len(groups[4])}/{len(groups[10])}')
    ordered = [sorted(groups[k], key=lambda a: a.shape[0], reverse=True) for k in (1, 4, 10)]
    return ordered[0], ordered[1], ordered[2]


def decode(outputs: Sequence[np.ndarray], input_size: Tuple[int, int], min_score: float
           ) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Raw outputs -> (boxes (N,4), scores (N,), kps (N,5,2)) in CANVAS pixels, before NMS."""
    scores_g, bbox_g, kps_g = group_outputs(outputs)
    height, width = input_size
    all_boxes, all_scores, all_kps = [], [], []
    for stride, scores, bbox, kps in zip(STRIDES, scores_g, bbox_g, kps_g):
        rows, cols = height // stride, width // stride
        expected = rows * cols * NUM_ANCHORS
        if scores.shape[0] != expected:
            raise ValueError(f'SCRFD stride {stride}: got {scores.shape[0]} anchors, expected {expected} '
                             f'for input {width}x{height} with {NUM_ANCHORS} anchors per cell')
        centers = anchor_centers(rows, cols, stride)
        sc = scores[:, 0]
        keep = np.flatnonzero(sc >= min_score)
        if keep.size == 0:
            continue
        c = centers[keep]
        d = bbox[keep] * stride
        k = kps[keep].reshape(-1, 5, 2) * stride
        all_boxes.append(np.stack([c[:, 0] - d[:, 0], c[:, 1] - d[:, 1],
                                   c[:, 0] + d[:, 2], c[:, 1] + d[:, 3]], axis=1))
        all_scores.append(sc[keep])
        all_kps.append(c[:, None, :] + k)
    if not all_boxes:
        return np.zeros((0, 4), np.float32), np.zeros((0,), np.float32), np.zeros((0, 5, 2), np.float32)
    return np.concatenate(all_boxes), np.concatenate(all_scores), np.concatenate(all_kps)


class ScrfdDetector:
    def __init__(self, session: Any, input_size: int = DEFAULT_INPUT_SIZE, nms_iou: float = NMS_IOU_THRESHOLD):
        self._session = session
        self._input_name = session.get_inputs()[0].name
        shape = list(session.get_inputs()[0].shape)
        fixed = (len(shape) == 4 and isinstance(shape[2], int) and isinstance(shape[3], int)
                 and shape[2] > 0 and shape[3] > 0)
        # A graph exported with a fixed size cannot take another one: use its own.
        self.fixed_input = fixed
        self.input_size = (int(shape[2]), int(shape[3])) if fixed else (int(input_size), int(input_size))
        self.nms_iou = float(nms_iou)

    def detect(self, image_bgr: np.ndarray, min_score: float = DEFAULT_MIN_SCORE) -> List[FaceDetection]:
        """Faces in `image_bgr`, best first. Coordinates are in `image_bgr` pixels."""
        if image_bgr is None or image_bgr.ndim != 3 or image_bgr.shape[0] < 2 or image_bgr.shape[1] < 2:
            return []
        in_h, in_w = self.input_size
        if in_h == in_w:
            canvas, sx, sy = letterbox(image_bgr, in_h)
        else:  # fixed non-square graph: letterbox into that rectangle
            canvas, sx, sy = _letterbox_rect(image_bgr, in_w, in_h)
        outputs = self._session.run(None, {self._input_name: to_blob(canvas)})
        boxes, scores, kps = decode(outputs, (in_h, in_w), min_score)
        if len(boxes) == 0:
            return []
        keep = nms(boxes, scores, self.nms_iou)
        scale = np.array([sx, sy], dtype=np.float32)
        found: List[FaceDetection] = []
        for i in keep:
            b = boxes[i].reshape(2, 2) / scale
            found.append(FaceDetection(box=(float(b[0, 0]), float(b[0, 1]), float(b[1, 0]), float(b[1, 1])),
                                       score=float(scores[i]),
                                       landmarks=(kps[i] / scale).astype(np.float32)))
        return found

    def detect_in_box(self, frame_bgr: np.ndarray, box: Sequence[float], margin: float = DEFAULT_BOX_MARGIN,
                      min_score: float = DEFAULT_MIN_SCORE) -> List[FaceDetection]:
        """Run on a CROP of `frame_bgr` (e.g. a person box grown by `margin`) and return the
        detections in FULL-FRAME coordinates."""
        crop, (ox, oy) = crop_with_margin(frame_bgr, box, margin)
        if crop is None:
            return []
        offset = np.array([ox, oy], dtype=np.float32)
        return [FaceDetection(box=(d.box[0] + ox, d.box[1] + oy, d.box[2] + ox, d.box[3] + oy),
                              score=d.score, landmarks=d.landmarks + offset)
                for d in self.detect(crop, min_score)]


def _letterbox_rect(image_bgr: np.ndarray, width: int, height: int) -> Tuple[np.ndarray, float, float]:
    h, w = image_bgr.shape[:2]
    scale = min(width / float(w), height / float(h))
    new_w, new_h = max(1, int(w * scale)), max(1, int(h * scale))
    resized = cv2.resize(image_bgr, (new_w, new_h), interpolation=cv2.INTER_LINEAR)
    canvas = np.zeros((height, width, 3), dtype=np.uint8)
    canvas[:new_h, :new_w] = resized
    return canvas, new_w / float(w), new_h / float(h)


def crop_with_margin(frame_bgr: np.ndarray, box: Sequence[float], margin: float
                     ) -> Tuple[Optional[np.ndarray], Tuple[int, int]]:
    """Crop `box` grown by `margin` (fraction of its width/height per side), clamped to the frame.
    Returns (crop or None when empty, (x_offset, y_offset) of the crop inside the frame)."""
    h, w = frame_bgr.shape[:2]
    x1, y1, x2, y2 = (float(v) for v in box)
    mx, my = (x2 - x1) * margin, (y2 - y1) * margin
    cx1, cy1 = max(0, int(np.floor(x1 - mx))), max(0, int(np.floor(y1 - my)))
    cx2, cy2 = min(w, int(np.ceil(x2 + mx))), min(h, int(np.ceil(y2 + my)))
    if cx2 - cx1 < 2 or cy2 - cy1 < 2:
        return None, (0, 0)
    return frame_bgr[cy1:cy2, cx1:cx2], (cx1, cy1)


def pick_face(faces: Sequence[FaceDetection], person_box: Sequence[float],
              head_fraction: Optional[float] = None, min_width_ratio: Optional[float] = None,
              max_width_ratio: Optional[float] = None) -> Optional[FaceDetection]:
    """The face that belongs to this person.

    Without `head_fraction` (legacy, used by the offline replay): its center must fall inside the person
    box (a crop with margin may contain a neighbour's face) and, among those, the highest detector score.

    With `head_fraction`: the face must also lie in the HEAD region (top `head_fraction` of the person box),
    have a plausible width relative to the person's, and the winner is the one closest to where the head
    should be weighted by its detector score (`lpr/face/association.py`). The live collector goes one step
    further and assigns faces to ALL the people of a frame exclusively (`assign_faces`)."""
    if head_fraction is None:
        from lpr.face.association import pick_in_region
        return pick_in_region(faces, person_box)
    from lpr.face.association import DEFAULT_MAX_WIDTH_RATIO, DEFAULT_MIN_WIDTH_RATIO, best_face
    return best_face(faces, person_box, head_fraction,
                     DEFAULT_MIN_WIDTH_RATIO if min_width_ratio is None else min_width_ratio,
                     DEFAULT_MAX_WIDTH_RATIO if max_width_ratio is None else max_width_ratio)


def load_detector(models_dir: Optional[str] = None, detector_file: Optional[str] = None,
                  threads: Optional[int] = None, input_size: Optional[int] = None) -> ScrfdDetector:
    """Build the detector from the `LPR_FACE_*` settings (arguments override them)."""
    from lpr.face.models import create_session, resolve_detector_path
    path = resolve_detector_path(models_dir, detector_file)
    if input_size is None:
        from lpr.settings import settings
        input_size = int(settings.LPR_FACE_DETECTOR_SIZE)
    return ScrfdDetector(create_session(path, threads), input_size=input_size)
