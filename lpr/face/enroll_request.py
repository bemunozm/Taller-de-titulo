"""Validation and decoding of the `POST /face/analyze` body, and encoding of its answer.

Everything that is cheap is checked BEFORE anything expensive: JSON shape, pose name, base64
length (bounded by `LPR_FACE_ENROLL_MAX_IMAGE_BYTES`), base64 alphabet, JPEG signature and the
image dimensions read from the JPEG header (no pixel is decoded for a decompression bomb).
The image is decoded with Pillow, NEVER with `cv2.imdecode` (see `decode_image`).
Errors are `EnrollRequestError(status, detail)`; the manager turns them into HTTP responses.
Neither the image nor the vector nor the crop is ever logged or written to disk.
"""
import base64
import binascii
import io
import re
from typing import Any, Optional, Tuple

import cv2
import numpy as np
from PIL import Image, ImageOps

# Defence in depth: Pillow's own bomb guard (warns at this many pixels, raises at twice) is lowered
# to ours. It only ever LOWERS the global value, and the manager process decodes nothing else.

from lpr.face.enroll import POSES, EnrollmentAnalysis

MAX_SIDE_PX = 4096
# Hard cap read from the SOF header. A 12 MP phone photo is refused here (413) and must be shrunk by
# the client: the backend already caps the upload at 2 MiB, which in practice means a resized image.
MAX_PIXELS = 8_000_000
# The decoder is asked (`draft`) to shrink in the DCT domain towards this longest side, and anything
# still bigger is reduced afterwards, so the BGR array handed to the analysis is at most ~2.6 MP.
TARGET_SIDE_PX = 1600
ALIGNED_JPEG_QUALITY = 92
JSON_OVERHEAD_BYTES = 8192            # generous room for the keys/braces/escapes around `image_b64`
_DECODABLE_FORMATS = ('JPEG', 'MPO')  # MPO = multi-picture JPEG some phones write; frame 0 is a JPEG
if Image.MAX_IMAGE_PIXELS is None or Image.MAX_IMAGE_PIXELS > MAX_PIXELS:
    Image.MAX_IMAGE_PIXELS = MAX_PIXELS
_B64_RE = re.compile(r'[A-Za-z0-9+/]*={0,2}')
# SOF markers carry the frame size (C4 = DHT, C8 = JPG, CC = DAC are not frames).
_SOF_MARKERS = frozenset(range(0xC0, 0xD0)) - {0xC4, 0xC8, 0xCC}


class EnrollRequestError(Exception):
    def __init__(self, status: int, detail: str):
        super().__init__(detail)
        self.status = status
        self.detail = detail


def max_body_bytes(max_image_bytes: int) -> int:
    """Largest JSON body worth reading: the base64 of `max_image_bytes` plus the JSON framing."""
    return base64_length_for(max_image_bytes) + JSON_OVERHEAD_BYTES


def base64_length_for(raw_bytes: int) -> int:
    return 4 * ((int(raw_bytes) + 2) // 3)


def parse_payload(payload: Any, max_image_bytes: int) -> Tuple[str, bytes]:
    """`(expected_pose, jpeg_bytes)` from the decoded JSON body, or `EnrollRequestError`."""
    if not isinstance(payload, dict):
        raise EnrollRequestError(400, 'body must be a JSON object')
    pose = payload.get('expected_pose')
    if not isinstance(pose, str) or pose not in POSES:
        raise EnrollRequestError(400, f'expected_pose must be one of {", ".join(POSES)}')
    image_b64 = payload.get('image_b64')
    if not isinstance(image_b64, str) or not image_b64:
        raise EnrollRequestError(400, 'image_b64 must be a non-empty base64 string')
    if len(image_b64) > base64_length_for(max_image_bytes):
        raise EnrollRequestError(413, f'image too large (max {max_image_bytes} bytes)')
    if len(image_b64) % 4 != 0 or not _B64_RE.fullmatch(image_b64):
        raise EnrollRequestError(400, 'image_b64 is not valid standard base64')
    try:
        raw = base64.b64decode(image_b64, validate=True)
    except (binascii.Error, ValueError):
        raise EnrollRequestError(400, 'image_b64 is not valid standard base64') from None
    if len(raw) > max_image_bytes:
        raise EnrollRequestError(413, f'image too large (max {max_image_bytes} bytes)')
    if len(raw) < 4 or raw[:3] != b'\xff\xd8\xff':
        raise EnrollRequestError(400, 'image is not a JPEG')
    return pose, raw


def jpeg_dimensions(raw: bytes) -> Optional[Tuple[int, int]]:
    """`(width, height)` read from the first SOF marker, without decoding. None if not found."""
    i, n = 2, len(raw)
    while i + 4 <= n:
        if raw[i] != 0xFF:
            i += 1
            continue
        marker = raw[i + 1]
        if marker == 0xFF:                  # fill byte
            i += 1
            continue
        if marker in (0x01, 0xD8) or 0xD0 <= marker <= 0xD7:   # standalone markers
            i += 2
            continue
        if marker == 0xD9 or marker == 0xDA:                   # EOI / start of scan: no frame header found
            return None
        length = (raw[i + 2] << 8) | raw[i + 3]
        if marker in _SOF_MARKERS:
            if i + 9 > n:
                return None
            return (raw[i + 7] << 8) | raw[i + 8], (raw[i + 5] << 8) | raw[i + 6]
        i += 2 + max(length, 2)
    return None


def check_dimensions(raw: bytes) -> Tuple[int, int]:
    """`(width, height)` from the JPEG header, or `EnrollRequestError` (400/413). Decodes nothing."""
    dims = jpeg_dimensions(raw)
    if dims is None or dims[0] <= 0 or dims[1] <= 0:
        raise EnrollRequestError(400, 'image is not a decodable JPEG')
    width, height = dims
    if max(width, height) > MAX_SIDE_PX or width * height > MAX_PIXELS:
        raise EnrollRequestError(413, f'image dimensions too large (max {MAX_SIDE_PX} px per side, '
                                      f'{MAX_PIXELS} pixels)')
    return width, height


def decode_image(raw: bytes) -> np.ndarray:
    """BGR image from JPEG bytes, refusing oversized dimensions before decoding any pixel.

    Decoded with Pillow on purpose, NOT `cv2.imdecode`: the pinned OpenCV 4.11.0 is affected by
    CVE-2025-53644 (heap write while reading a crafted JPEG; fixed in 4.12, which needs numpy 2 and
    ultralytics here pins numpy<2). The resident's photo is untrusted input, so OpenCV only ever
    touches arrays that are already decoded (alignment, quality) or ENCODES the output crop.

    The decoder shrinks while decoding (`draft`, 1/2, 1/4 or 1/8 in the DCT domain) towards
    `TARGET_SIDE_PX`, the EXIF orientation is applied (so a phone selfie arrives upright and NOT
    mirrored), and any remainder is reduced, which bounds the memory of the pixel buffers.
    """
    width, height = check_dimensions(raw)
    try:
        with Image.open(io.BytesIO(raw), formats=_DECODABLE_FORMATS) as img:
            if img.format not in _DECODABLE_FORMATS:
                raise EnrollRequestError(400, 'image is not a JPEG')
            if img.size != (width, height) or img.size[0] * img.size[1] > MAX_PIXELS:
                raise EnrollRequestError(400, 'image is not a decodable JPEG')
            scale = TARGET_SIDE_PX / max(width, height)
            if scale < 1:
                img.draft('RGB', (max(1, int(width * scale)), max(1, int(height * scale))))
            img = ImageOps.exif_transpose(img)
            img = img.convert('RGB')
            if max(img.size) > TARGET_SIDE_PX:
                img = img.reduce(-(-max(img.size) // TARGET_SIDE_PX))
            rgb = np.asarray(img)
    except EnrollRequestError:
        raise
    except (Image.DecompressionBombError, Image.DecompressionBombWarning, OSError, ValueError,
            SyntaxError, EOFError, MemoryError):
        # Pillow reports truncated / malformed data as OSError, SyntaxError or ValueError.
        raise EnrollRequestError(400, 'image is not a decodable JPEG') from None
    if rgb.ndim != 3 or rgb.shape[2] != 3 or rgb.size == 0:
        raise EnrollRequestError(400, 'image is not a decodable JPEG')
    return np.ascontiguousarray(rgb[:, :, ::-1])


def _round(value: Optional[float], digits: int = 4) -> Optional[float]:
    return None if value is None else round(float(value), digits)


def build_response(result: EnrollmentAnalysis, model: str) -> dict:
    """The 200 body of `POST /face/analyze` (the contract with the backend)."""
    embedding_b64 = aligned_b64 = None
    if result.accepted:
        embedding_b64 = base64.b64encode(np.asarray(result.embedding, dtype='<f4').tobytes()).decode('ascii')
        ok, jpeg = cv2.imencode('.jpg', result.aligned, [cv2.IMWRITE_JPEG_QUALITY, ALIGNED_JPEG_QUALITY])
        if not ok:
            raise RuntimeError('could not encode the aligned crop')
        aligned_b64 = base64.b64encode(jpeg.tobytes()).decode('ascii')
    return {
        'accepted': bool(result.accepted),
        'reason': result.reason,
        'expected_pose': result.expected_pose,
        'detected_pose': result.detected_pose,
        'yaw': _round(result.yaw),
        'pitch': _round(result.pitch),
        'face_px': _round(result.face_px, 2),
        'quality': _round(result.quality),
        'embedding_b64': embedding_b64,
        'aligned_jpeg_b64': aligned_b64,
        'model': model,
    }
