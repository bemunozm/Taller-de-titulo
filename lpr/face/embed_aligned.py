"""Validation, decoding and encoding of `POST /face/embed-aligned`.

The backend sends already ALIGNED 112x112 crops (the enrolment crops it stored, or the ones a passage carried)
and gets the AdaFace vectors back, optionally with the vectors of degraded versions of each crop. It never
detects or aligns: no SCRFD, so the answer cannot depend on a detector decision.

Body: `{"crops_b64": [<JPEG 112x112 base64>, ...] (1..10), "degrade"?: bool, "degrade_options"?: {...}}`.
Answer: `{"model": str, "results": [{"embedding_b64": <512 float32 LE>, "norm": float|null, "model": str,
"derived"?: [{"kind": "ds15", "embedding_b64": ..., "norm": float|null}, ...]}, ...]}` (`derived` only with
`degrade: true`). `norm` is the norm of the RAW feature (AdaFace quality indicator); null when the loaded
graph does not expose an informative one (see `lpr/face/embedder.py`).

Same hardening as `/face/analyze`: size checks before any decoding, Pillow (never `cv2.imdecode`) for the JPEG,
the same admission gate and the same service lock. A crop that is not exactly 112x112 is refused (400).
"""
import base64
import binascii
from typing import Any, List, Optional, Sequence, Tuple

import numpy as np

from lpr.face.degrade import DegradeSpec, spec_from_options
from lpr.face.embedder import EMBEDDING_DIM, INPUT_SIZE
from lpr.face.enroll_request import (
    EnrollRequestError,
    _B64_RE,
    base64_length_for,
    decode_image,
    JSON_OVERHEAD_BYTES,
)

MAX_CROPS = 10
MAX_CROP_BYTES = 64 * 1024            # an aligned 112x112 JPEG is ~5 KB; the backend also caps it at 64 KB


def max_body_bytes() -> int:
    return MAX_CROPS * (base64_length_for(MAX_CROP_BYTES) + 4) + JSON_OVERHEAD_BYTES


def parse_payload(payload: Any) -> Tuple[List[bytes], bool, DegradeSpec]:
    """`(jpeg_bytes_per_crop, degrade, spec)` or `EnrollRequestError`."""
    if not isinstance(payload, dict):
        raise EnrollRequestError(400, 'body must be a JSON object')
    crops = payload.get('crops_b64')
    if not isinstance(crops, list) or not crops:
        raise EnrollRequestError(400, 'crops_b64 must be a non-empty list of base64 JPEGs')
    if len(crops) > MAX_CROPS:
        raise EnrollRequestError(413, f'at most {MAX_CROPS} crops per request')
    degrade = payload.get('degrade', False)
    if not isinstance(degrade, bool):
        raise EnrollRequestError(400, 'degrade must be a boolean')
    try:
        spec = spec_from_options(payload.get('degrade_options')) if degrade else DegradeSpec()
    except ValueError as exc:
        raise EnrollRequestError(400, str(exc)) from None
    raws: List[bytes] = []
    for index, image_b64 in enumerate(crops):
        if not isinstance(image_b64, str) or not image_b64:
            raise EnrollRequestError(400, f'crops_b64[{index}] must be a non-empty base64 string')
        if len(image_b64) > base64_length_for(MAX_CROP_BYTES):
            raise EnrollRequestError(413, f'crops_b64[{index}] too large (max {MAX_CROP_BYTES} bytes)')
        if len(image_b64) % 4 != 0 or not _B64_RE.fullmatch(image_b64):
            raise EnrollRequestError(400, f'crops_b64[{index}] is not valid standard base64')
        try:
            raw = base64.b64decode(image_b64, validate=True)
        except (binascii.Error, ValueError):
            raise EnrollRequestError(400, f'crops_b64[{index}] is not valid standard base64') from None
        if len(raw) < 4 or raw[:3] != b'\xff\xd8\xff':
            raise EnrollRequestError(400, f'crops_b64[{index}] is not a JPEG')
        raws.append(raw)
    return raws, degrade, spec


def decode_crop(raw: bytes) -> np.ndarray:
    """112x112 BGR array from a JPEG (Pillow), or `EnrollRequestError` (400)."""
    image = decode_image(raw)
    if image.shape[:2] != (INPUT_SIZE, INPUT_SIZE):
        raise EnrollRequestError(400, f'every crop must be exactly {INPUT_SIZE}x{INPUT_SIZE}')
    return image


def _vector_b64(vector: np.ndarray) -> str:
    vec = np.asarray(vector, dtype='<f4').reshape(-1)
    if vec.shape[0] != EMBEDDING_DIM:
        raise ValueError('unexpected embedding size')
    return base64.b64encode(vec.tobytes()).decode('ascii')


def _norm(norms: Optional[np.ndarray], index: int) -> Optional[float]:
    if norms is None:
        return None
    value = float(norms[index])
    return round(value, 4) if np.isfinite(value) else None


def build_response(model: str, base: Tuple[np.ndarray, Optional[np.ndarray]],
                   derived: Optional[Sequence[Tuple[str, np.ndarray, Optional[np.ndarray]]]] = None) -> dict:
    """The 200 body. `base` = (vectors (N,512), norms (N,)|None); `derived` = [(kind, vectors, norms)] each
    aligned with the N crops (None without `degrade`)."""
    vectors, norms = base
    results = []
    for i in range(vectors.shape[0]):
        entry = {'embedding_b64': _vector_b64(vectors[i]), 'norm': _norm(norms, i), 'model': model}
        if derived is not None:
            entry['derived'] = [{'kind': kind, 'embedding_b64': _vector_b64(d_vectors[i]), 'norm': _norm(d_norms, i)}
                                for kind, d_vectors, d_norms in derived]
        results.append(entry)
    return {'model': model, 'results': results}
