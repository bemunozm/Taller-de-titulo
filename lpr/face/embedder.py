"""AdaFace (IR-101, WebFace12M) face embedder on ONNX Runtime.

Input: aligned 112x112 BGR crops (see `align.py`). Output: 512-d vectors, L2-normalized.

Color order: ArcFace/InsightFace models expect RGB, but the official AdaFace code feeds BGR:
its `to_input` does `((np.array(rgb_pil)[:, :, ::-1] / 255.) - 0.5) / 0.5`, i.e. the channels are
REVERSED to BGR before normalizing, because the network was trained on BGR images (the original
face-recognition training pipelines read images with OpenCV). Feeding RGB silently degrades
accuracy without any error, so the order is an explicit option (`color_order`, default `bgr`) and
should be re-checked against the exported ONNX if results look off.

If the exported graph has two outputs (feature, norm) the first one is the embedding. A graph with
a fixed batch size is run in chunks of that size.

FEATURE NORM (`embed_with_norm`). In AdaFace the norm of the raw (unnormalised) feature is a quality /
recognisability indicator: occluded, blurred or tiny faces come out with a low norm (the model was trained to
use it that way, see the paper's norm-adaptive margin). It is read from the second output when the graph has
one, otherwise as the L2 norm of the first output BEFORE normalising. A graph whose first output is already
unit-length carries no norm: when every row has norm 1 +- 1e-3 the norms are reported as None (not
informative) instead of a column of 1.0 that would look like a measurement.
"""
from typing import Any, List, Optional, Sequence, Tuple

import numpy as np

EMBEDDING_DIM = 512
INPUT_SIZE = 112
COLOR_ORDERS = ('bgr', 'rgb')
UNIT_NORM_TOLERANCE = 1e-3


def l2_normalize(vectors: np.ndarray, eps: float = 1e-12) -> np.ndarray:
    arr = np.asarray(vectors, dtype=np.float32)
    norms = np.linalg.norm(arr, axis=-1, keepdims=True)
    return arr / np.maximum(norms, eps)


def preprocess(aligned_bgr: np.ndarray, color_order: str = 'bgr') -> np.ndarray:
    """HxWx3 BGR uint8 (112x112) -> float32 3xHxW normalized with `((x / 255) - 0.5) / 0.5`."""
    if color_order not in COLOR_ORDERS:
        raise ValueError(f'color_order must be one of {COLOR_ORDERS}, got {color_order!r}')
    if aligned_bgr.shape[:2] != (INPUT_SIZE, INPUT_SIZE):
        raise ValueError(f'expected an aligned {INPUT_SIZE}x{INPUT_SIZE} crop, got {aligned_bgr.shape}')
    img = aligned_bgr if color_order == 'bgr' else aligned_bgr[:, :, ::-1]
    arr = (img.astype(np.float32) / 255.0 - 0.5) / 0.5
    return np.ascontiguousarray(arr.transpose(2, 0, 1))


class AdaFaceEmbedder:
    def __init__(self, session: Any, color_order: str = 'bgr'):
        if color_order not in COLOR_ORDERS:
            raise ValueError(f'color_order must be one of {COLOR_ORDERS}, got {color_order!r}')
        self._session = session
        self.color_order = color_order
        spec = session.get_inputs()[0]
        self._input_name = spec.name
        batch = spec.shape[0] if spec.shape else None
        self._max_batch: Optional[int] = int(batch) if isinstance(batch, int) and batch > 0 else None

    def embed(self, aligned_faces: Sequence[np.ndarray]) -> np.ndarray:
        """(N, 512) float32, each row L2-normalized. An empty input gives a (0, 512) array."""
        return self.embed_with_norm(aligned_faces)[0]

    def embed_with_norm(self, aligned_faces: Sequence[np.ndarray]) -> Tuple[np.ndarray, Optional[np.ndarray]]:
        """`(vectors (N, 512) L2-normalised, norms (N,) float32 or None)`: the norm of the raw feature (see the
        module docstring); None when the model does not expose an informative one."""
        if len(aligned_faces) == 0:
            return np.zeros((0, EMBEDDING_DIM), dtype=np.float32), np.zeros((0,), dtype=np.float32)
        blobs = [preprocess(face, self.color_order) for face in aligned_faces]
        step = self._max_batch or len(blobs)
        rows: List[np.ndarray] = []
        norms: List[np.ndarray] = []
        explicit = True
        for i in range(0, len(blobs), step):
            batch = np.stack(blobs[i:i + step])
            outputs = self._session.run(None, {self._input_name: batch})
            feature = np.asarray(outputs[0], dtype=np.float32).reshape(len(batch), -1)
            rows.append(feature)
            if len(outputs) > 1:
                norms.append(np.asarray(outputs[1], dtype=np.float32).reshape(len(batch)))
            else:
                explicit = False
                norms.append(np.linalg.norm(feature, axis=1))
        features = np.concatenate(rows)
        raw_norms = np.concatenate(norms).astype(np.float32)
        informative = bool(np.all(np.isfinite(raw_norms))) and (
            explicit or bool(np.any(np.abs(raw_norms - 1.0) > UNIT_NORM_TOLERANCE)))
        return l2_normalize(features), (raw_norms if informative else None)


def load_embedder(models_dir: Optional[str] = None, embedder_file: Optional[str] = None,
                  threads: Optional[int] = None, color_order: str = 'bgr') -> AdaFaceEmbedder:
    """Build the embedder from the `LPR_FACE_*` settings (arguments override them)."""
    from lpr.face.models import create_session, resolve_embedder_path
    return AdaFaceEmbedder(create_session(resolve_embedder_path(models_dir, embedder_file), threads),
                           color_order=color_order)
