"""Similarity alignment of a face to the standard ArcFace 112x112 template.

The template is the 5-point layout every ArcFace-family model (AdaFace included) is trained on:
left eye, right eye, nose tip, left and right mouth corner, with the eyes ~35.2 px apart.

The transform is the least-squares similarity (rotation + uniform scale + translation, no
shear/reflection) between the 5 detected landmarks and the template (Umeyama, the same fit that
InsightFace's `norm_crop` gets from skimage). `cv2.estimateAffinePartial2D` solves the same model
but with RANSAC/LMEDS, which on only 5 noisy points can discard a landmark; the closed form is
exact and deterministic. The warp itself is `cv2.warpAffine`.
"""
from typing import Optional

import cv2
import numpy as np

ALIGNED_SIZE = 112
ARCFACE_TEMPLATE = np.array([
    [38.2946, 51.6963],
    [73.5318, 51.5014],
    [56.0252, 71.7366],
    [41.5493, 92.3655],
    [70.7299, 92.2041],
], dtype=np.float32)


def similarity_transform(landmarks: np.ndarray, template: Optional[np.ndarray] = None) -> np.ndarray:
    """2x3 matrix `M` such that `M @ [x, y, 1]` maps `landmarks` (5,2) onto `template` (least squares)."""
    src = np.asarray(landmarks, dtype=np.float64).reshape(-1, 2)
    dst = np.asarray(ARCFACE_TEMPLATE if template is None else template, dtype=np.float64).reshape(-1, 2)
    if src.shape != dst.shape or src.shape[0] < 2:
        raise ValueError(f'landmarks {src.shape} do not match the template {dst.shape}')
    n = src.shape[0]
    src_mean, dst_mean = src.mean(axis=0), dst.mean(axis=0)
    src_c, dst_c = src - src_mean, dst - dst_mean
    var = (src_c ** 2).sum() / n
    if var < 1e-12:
        raise ValueError('degenerate landmarks (all points coincide)')
    cov = dst_c.T @ src_c / n
    u, s, vt = np.linalg.svd(cov)
    sign = np.ones(2)
    if np.linalg.det(u) * np.linalg.det(vt) < 0:  # forbid reflections
        sign[-1] = -1.0
    rot = u @ np.diag(sign) @ vt
    scale = (s * sign).sum() / var
    trans = dst_mean - scale * rot @ src_mean
    return np.hstack([scale * rot, trans[:, None]]).astype(np.float32)


def align_face(image_bgr: np.ndarray, landmarks: np.ndarray, size: int = ALIGNED_SIZE) -> np.ndarray:
    """112x112 BGR aligned crop of the face whose 5 landmarks are given in `image_bgr` pixels."""
    matrix = similarity_transform(landmarks, ARCFACE_TEMPLATE * (size / float(ALIGNED_SIZE)))
    return cv2.warpAffine(image_bgr, matrix, (size, size), flags=cv2.INTER_LINEAR,
                          borderMode=cv2.BORDER_CONSTANT, borderValue=0)
