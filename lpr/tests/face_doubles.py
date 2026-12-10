"""Fakes for the face module tests: ONNX Runtime sessions and a synthetic SCRFD output builder.

No onnxruntime, no weights: the sessions answer with arrays shaped exactly like the real graphs.
"""
from types import SimpleNamespace
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

STRIDES = (8, 16, 32)

# Landmarks of a frontal face relative to its box center, as fractions of the box width.
FRONTAL_KPS_REL = np.array([[-0.20, -0.10], [0.20, -0.10], [0.0, 0.05], [-0.15, 0.22], [0.15, 0.22]],
                           dtype=np.float32)


def frontal_landmarks(center: Tuple[float, float], width: float) -> np.ndarray:
    return (FRONTAL_KPS_REL * width + np.asarray(center, dtype=np.float32)).astype(np.float32)


class FakeScrfdSession:
    """Answers any input with the 9 SCRFD outputs of `faces` given in CANVAS coordinates.

    Each face is `(box_xyxy, kps(5,2), score)` and is written into the stride-16 anchor whose center
    is nearest to the box center (so use boxes centered on multiples of 16 for an exact decode).
    `duplicates` adds a lower-score twin in the next cell to the right (NMS must remove it).
    """

    def __init__(self, faces: Sequence[Tuple[Sequence[float], np.ndarray, float]] = (), size: int = 640,
                 duplicates: bool = False, shuffle: bool = False, shape: Optional[list] = None):
        self.faces = list(faces)
        self.size = size
        self.duplicates = duplicates
        self.shuffle = shuffle
        self.shape = shape if shape is not None else [1, 3, '?', '?']
        self.feeds: List[Dict[str, np.ndarray]] = []

    def get_inputs(self) -> list:
        return [SimpleNamespace(name='input.1', shape=self.shape)]

    def _write(self, arrays, stride: int, row: int, col: int, box, kps, score: float) -> None:
        cols = (self.size if not isinstance(self.shape[3], int) else self.shape[3]) // stride
        idx = (row * cols + col) * 2
        cx, cy = col * stride, row * stride
        scores, bbox, kpsa = arrays[stride]
        scores[idx, 0] = score
        bbox[idx] = [(cx - box[0]) / stride, (cy - box[1]) / stride, (box[2] - cx) / stride,
                     (box[3] - cy) / stride]
        kpsa[idx] = ((np.asarray(kps) - [cx, cy]) / stride).reshape(-1)

    def run(self, _outputs: Any, feed: Dict[str, np.ndarray]) -> List[np.ndarray]:
        self.feeds.append(feed)
        blob = next(iter(feed.values()))
        height, width = blob.shape[2], blob.shape[3]
        arrays = {}
        for s in STRIDES:
            n = (height // s) * (width // s) * 2
            arrays[s] = (np.zeros((n, 1), np.float32), np.ones((n, 4), np.float32), np.zeros((n, 10), np.float32))
        stride = 16
        for box, kps, score in self.faces:
            cx, cy = (box[0] + box[2]) / 2.0, (box[1] + box[3]) / 2.0
            row, col = int(round(cy / stride)), int(round(cx / stride))
            self._write(arrays, stride, row, col, box, kps, score)
            if self.duplicates:
                self._write(arrays, stride, row, col + 1, box, kps, score * 0.8)
        scores = [arrays[s][0] for s in STRIDES]
        bboxes = [arrays[s][1] for s in STRIDES]
        kps = [arrays[s][2] for s in STRIDES]
        outputs = scores + bboxes + kps
        if self.shuffle:
            outputs = [outputs[i] for i in (4, 8, 0, 6, 2, 7, 1, 5, 3)]
        return outputs


class FakeEmbedderSession:
    """Embedding = fixed random projection of the flattened input, so it is deterministic and
    different inputs give different vectors. `two_outputs` mimics a (feature, norm) export."""

    def __init__(self, dim: int = 512, batch: Any = '?', two_outputs: bool = False):
        self.dim = dim
        self.batch = batch
        self.two_outputs = two_outputs
        self.feeds: List[np.ndarray] = []
        rng = np.random.default_rng(7)
        self._proj = rng.standard_normal((3 * 112 * 112, dim)).astype(np.float32)

    def get_inputs(self) -> list:
        return [SimpleNamespace(name='input', shape=[self.batch, 3, 112, 112])]

    def run(self, _outputs: Any, feed: Dict[str, np.ndarray]) -> List[np.ndarray]:
        blob = feed['input']
        self.feeds.append(blob)
        if isinstance(self.batch, int) and blob.shape[0] != self.batch:
            raise ValueError(f'fixed batch {self.batch}, got {blob.shape[0]}')
        feats = blob.reshape(blob.shape[0], -1) @ self._proj
        if self.two_outputs:
            return [feats * 3.0, np.linalg.norm(feats, axis=1, keepdims=True)]
        return [feats * 3.0]
