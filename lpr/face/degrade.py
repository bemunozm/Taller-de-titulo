"""Degradations of an aligned 112x112 crop, to ask "would this person still be recognised from a worse look?".

Used by `POST /face/embed-aligned` (`degrade: true`): the backend re-embeds the enrolment crops degraded to
what the gate camera really delivers (eyes 15-24 px apart, compressed, soft) and uses those vectors to make the
gallery robust and to measure how fast the similarity falls. The defaults are the ones requested for the
accuracy experiment (the backend keeps it OFF by default: degrading the gallery did not help; aggregation did) and
are overridable per request (`degrade_options`) only within the measured ranges; at most `MAX_VARIANTS` (3) per crop.

* `ds<N>`  : interocular distance reduced to N px (the ArcFace template has 35.24 px between the eyes) with
             area averaging and brought back to 112x112 with bilinear interpolation: the loss of detail of a
             far face, not just a blur.
* `jpeg<Q>`: JPEG round trip at quality Q (the camera's compression).
"""
from dataclasses import dataclass
from typing import Any, List, Sequence, Tuple

import cv2
import numpy as np

from lpr.face.align import ALIGNED_SIZE, ARCFACE_TEMPLATE

TEMPLATE_INTEROCULAR_PX = float(np.linalg.norm(ARCFACE_TEMPLATE[1] - ARCFACE_TEMPLATE[0]))
MAX_VARIANTS = 3
DEFAULT_INTEROCULAR_PX: Tuple[float, ...] = (15.0, 18.0)
DEFAULT_JPEG_QUALITY: Tuple[int, ...] = (40,)
INTEROCULAR_RANGE = (15.0, 22.0)
JPEG_RANGE = (30, 45)


@dataclass(frozen=True)
class DegradeSpec:
    interocular_px: Tuple[float, ...] = DEFAULT_INTEROCULAR_PX
    jpeg_quality: Tuple[int, ...] = DEFAULT_JPEG_QUALITY

    def count(self) -> int:
        return len(self.interocular_px) + len(self.jpeg_quality)


def spec_from_options(options: Any) -> DegradeSpec:
    """`DegradeSpec` from the request's `degrade_options` (None = defaults). Raises `ValueError` with a short
    message on anything out of range, of the wrong type or beyond `MAX_VARIANTS`."""
    if options is None:
        return DegradeSpec()
    if not isinstance(options, dict):
        raise ValueError('degrade_options must be an object')
    unknown = set(options) - {'interocular_px', 'jpeg_quality'}
    if unknown:
        raise ValueError('degrade_options has unknown keys')

    def numbers(key: str, default: Sequence[float], low: float, high: float, integer: bool = False):
        raw = options.get(key, default)
        if not isinstance(raw, (list, tuple)):
            raise ValueError(f'{key} must be a list of numbers')
        out = []
        for value in raw:
            if isinstance(value, bool) or not isinstance(value, (int, float)) or not np.isfinite(value):
                raise ValueError(f'{key} must be a list of numbers')
            if not low <= float(value) <= high:
                raise ValueError(f'{key} values must be within {low}..{high}')
            out.append(int(round(value)) if integer else float(value))
        return tuple(out)

    spec = DegradeSpec(numbers('interocular_px', DEFAULT_INTEROCULAR_PX, *INTEROCULAR_RANGE),
                       numbers('jpeg_quality', DEFAULT_JPEG_QUALITY, *JPEG_RANGE, integer=True))
    if spec.count() > MAX_VARIANTS:
        raise ValueError(f'at most {MAX_VARIANTS} degradations per crop')
    return spec


def _fmt(value: float) -> str:
    return f'{value:g}'


def downscale_to_interocular(aligned: np.ndarray, interocular_px: float) -> np.ndarray:
    side = max(8, int(round(ALIGNED_SIZE * float(interocular_px) / TEMPLATE_INTEROCULAR_PX)))
    small = cv2.resize(aligned, (side, side), interpolation=cv2.INTER_AREA)
    return cv2.resize(small, (ALIGNED_SIZE, ALIGNED_SIZE), interpolation=cv2.INTER_LINEAR)


def jpeg_round_trip(aligned: np.ndarray, quality: int) -> np.ndarray:
    ok, buf = cv2.imencode('.jpg', aligned, [int(cv2.IMWRITE_JPEG_QUALITY), int(quality)])
    if not ok:
        raise ValueError('could not encode the crop')
    return cv2.imdecode(buf, cv2.IMREAD_COLOR)


def variants(aligned: np.ndarray, spec: DegradeSpec) -> List[Tuple[str, np.ndarray]]:
    """`[(kind, degraded crop 112x112 BGR)]` in a fixed order: downscales, JPEGs."""
    out: List[Tuple[str, np.ndarray]] = []
    for iod in spec.interocular_px:
        out.append((f'ds{_fmt(iod)}', downscale_to_interocular(aligned, iod)))
    for quality in spec.jpeg_quality:
        out.append((f'jpeg{int(quality)}', jpeg_round_trip(aligned, quality)))
    return out
