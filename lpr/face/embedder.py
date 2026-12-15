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
"""
from typing import Any, List, Optional, Sequence

import numpy as np

EMBEDDING_DIM = 512
INPUT_SIZE = 112
COLOR_ORDERS = ('bgr', 'rgb')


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
        if len(aligned_faces) == 0:
            return np.zeros((0, EMBEDDING_DIM), dtype=np.float32)
        blobs = [preprocess(face, self.color_order) for face in aligned_faces]
        step = self._max_batch or len(blobs)
        rows: List[np.ndarray] = []
        for i in range(0, len(blobs), step):
            batch = np.stack(blobs[i:i + step])
            outputs = self._session.run(None, {self._input_name: batch})
            rows.append(np.asarray(outputs[0], dtype=np.float32).reshape(len(batch), -1))
        return l2_normalize(np.concatenate(rows))


def load_embedder(models_dir: Optional[str] = None, embedder_file: Optional[str] = None,
                  threads: Optional[int] = None, color_order: str = 'bgr') -> AdaFaceEmbedder:
    """Build the embedder from the `LPR_FACE_*` settings (arguments override them)."""
    from lpr.face.models import create_session, resolve_embedder_path
    return AdaFaceEmbedder(create_session(resolve_embedder_path(models_dir, embedder_file), threads),
                           color_order=color_order)
