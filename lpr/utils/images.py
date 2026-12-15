from PIL import Image
import cv2
import numpy as np
import logging
import math
from typing import Optional, Tuple, Union
import base64


def frame_to_pil(img: np.ndarray) -> Image.Image:
    img_rgb = cv2.cvtColor(img, cv2.COLOR_BGR2RGB)
    return Image.fromarray(img_rgb)


# Calidad JPEG de TODA la evidencia (HD: resolución nativa, sin recomprimir para ahorrar
# espacio). Es el default de `LPR_EVIDENCE_JPEG_QUALITY`.
EVIDENCE_JPEG_QUALITY = 90
# Tope de base64 por imagen que acepta el backend (`contracts/media-storage.json`: 3.000.000
# caracteres, un 400 si lo supera). Se deja margen para no rozar el límite.
MAX_IMAGE_B64_CHARS = 2_900_000
# Escalones de calidad que se prueban, de a uno, SOLO si la imagen no cabe en el tope. La
# resolución es lo último que se toca.
_QUALITY_STEPS = (85, 80, 75, 70)
_MAX_RESIZE_ATTEMPTS = 3


def _b64_len(jpeg_bytes: int) -> int:
    return (jpeg_bytes + 2) // 3 * 4


def _as_bgr(image: Union[np.ndarray, Image.Image]) -> np.ndarray:
    if isinstance(image, Image.Image):
        return cv2.cvtColor(np.asarray(image.convert('RGB')), cv2.COLOR_RGB2BGR)
    return image


def _jpeg_bytes(bgr: np.ndarray, quality: int) -> bytes:
    ok, buf = cv2.imencode('.jpg', bgr, [cv2.IMWRITE_JPEG_QUALITY, int(quality)])
    if not ok:
        raise ValueError('cv2.imencode no pudo codificar el JPEG')
    return buf.tobytes()


def encode_evidence_b64(image: Union[np.ndarray, Image.Image], what: str = 'la imagen',
                        quality: Optional[int] = None,
                        max_chars: Optional[int] = None) -> Optional[str]:
    """JPEG en base64 (sin prefijo `data:`) de una foto de evidencia, dentro del tope del backend.

    UN solo código para las cuatro imágenes (recorte y cuadro completo de la patente, anomalía
    y paso peatonal). Resolución nativa y calidad `LPR_EVIDENCE_JPEG_QUALITY` (90). El backend
    rechaza con 400 una imagen más larga que `max_chars` y un 400 no se reintenta, así que si
    no cabe: 1) baja la calidad escalón a escalón, 2) solo si aun así no cabe reduce la
    resolución y 3) si tampoco, devuelve None (el llamador envía el registro SIN foto: vale más
    el registro que la imagen). `image` es un cuadro BGR (OpenCV) o una imagen PIL.

    Cada intento codifica una vez y mide los bytes antes de pasar a base64, así que un cuadro
    1080p que cabe a la primera se codifica una sola vez."""
    if max_chars is None:
        max_chars = MAX_IMAGE_B64_CHARS  # al llamar (no al definir): los tests lo ajustan
    if quality is None:
        from lpr.settings import settings
        quality = int(settings.LPR_EVIDENCE_JPEG_QUALITY)
    bgr = _as_bgr(image)

    data = _jpeg_bytes(bgr, quality)
    if _b64_len(len(data)) <= max_chars:
        return base64.b64encode(data).decode('ascii')

    native_chars = _b64_len(len(data))
    low_quality = quality
    for step in _QUALITY_STEPS:
        if step >= quality:
            continue
        low_quality = step
        data = _jpeg_bytes(bgr, step)
        if _b64_len(len(data)) <= max_chars:
            logging.info('La foto (%s) pesaba %d caracteres a calidad %d: se envía a calidad %d (misma resolución)',
                         what, native_chars, quality, step)
            return base64.b64encode(data).decode('ascii')

    h, w = bgr.shape[:2]
    scale = 1.0
    for _ in range(_MAX_RESIZE_ATTEMPTS):
        # El JPEG pesa ~ área: se estima la escala que cabe y se achica un 10 % más.
        scale *= max(0.3, min(0.9, (max_chars / float(_b64_len(len(data)))) ** 0.5 * 0.9))
        small = cv2.resize(bgr, (max(1, int(round(w * scale))), max(1, int(round(h * scale)))),
                           interpolation=cv2.INTER_AREA)
        data = _jpeg_bytes(small, low_quality)
        if _b64_len(len(data)) <= max_chars:
            logging.warning('La foto (%s) no cabía en %d caracteres ni a calidad %d: se envía reducida a %dx%d',
                            what, max_chars, low_quality, small.shape[1], small.shape[0])
            return base64.b64encode(data).decode('ascii')
    logging.warning('La foto (%s) supera el tope (%d caracteres) incluso reducida: se envía sin foto',
                    what, max_chars)
    return None


def pil_from_array(arr: np.ndarray) -> Image.Image:
    return Image.fromarray(arr)


# Margins kept around the leveled plate so the OCR never sees clipped glyph edges.
_ROT_MARGIN_W = 1.05
_ROT_MARGIN_H = 1.10


def rotated_plate_crop(frame: np.ndarray, box: Tuple[int, int, int, int], deg: float) -> np.ndarray:
    """Crop the plate `box` (x1, y1, x2, y2) leveled by rotating `deg` degrees
    counter-clockwise (OpenCV convention) around the box center.

    The detector box is the axis-aligned bounding box of a tilted plate, so a
    plain crop of it carries background in the corners and a tilted plate. Here
    a region around the box (side = its largest dimension, so no corner is cut)
    is rotated and cropped back to the plate's own extent: for a plate of size
    W x H tilted by t, bw = W cos t + H sin t and bh = W sin t + H cos t, which is
    solved for W and H. The region is clamped to the frame. `deg == 0` (or a box
    too degenerate to rotate) returns exactly `frame[y1:y2, x1:x2]`.
    """
    x1, y1, x2, y2 = box
    plain = frame[y1:y2, x1:x2]
    if deg == 0 or plain.size == 0:
        return plain
    bw, bh = x2 - x1, y2 - y1
    cx, cy = (x1 + x2) / 2.0, (y1 + y2) / 2.0
    th = math.radians(abs(deg))
    c2 = math.cos(2 * th)
    if c2 > 0.2:
        width = (bw * math.cos(th) - bh * math.sin(th)) / c2
        height = (bh * math.cos(th) - bw * math.sin(th)) / c2
    else:
        width = height = 0.0
    if width < 10 or height < 4:
        # The box is not consistent with a plate tilted by `deg`: estimate the extent.
        width, height = bw * math.cos(th), max(6.0, bh * 0.45)

    fh, fw = frame.shape[:2]
    m = int(max(bw, bh))
    rx1, ry1 = max(0, int(cx - m)), max(0, int(cy - m))
    rx2, ry2 = min(fw, int(cx + m)), min(fh, int(cy + m))
    sub = frame[ry1:ry2, rx1:rx2]
    if sub.size == 0:
        return plain
    center = (cx - rx1, cy - ry1)
    matrix = cv2.getRotationMatrix2D(center, float(deg), 1.0)
    rotated = cv2.warpAffine(sub, matrix, (sub.shape[1], sub.shape[0]), flags=cv2.INTER_CUBIC)
    half_w = width / 2.0 * _ROT_MARGIN_W
    half_h = height / 2.0 * _ROT_MARGIN_H
    sh, sw = rotated.shape[:2]
    out = rotated[max(0, int(center[1] - half_h)):min(sh, int(center[1] + half_h)),
                  max(0, int(center[0] - half_w)):min(sw, int(center[0] + half_w))]
    return out if out.size else plain
