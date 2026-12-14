"""Analysis of ONE enrolment photo (a selfie asked for a given head pose). Pure: no I/O, no logging.

`analyze_enrollment_photo(image_bgr, expected_pose, detector, embedder)` runs the face chain
(SCRFD -> checks -> alignment -> AdaFace) and either accepts the photo, returning the 512-d
embedding and the 112x112 aligned crop, or rejects it with ONE coded `reason`, evaluated in this order:

    no_face -> multiple_faces -> face_too_small -> blurry -> wrong_pose -> low_quality

The image is the raw camera frame, NOT mirrored. See `quality.signed_pose` for the sign convention:
`left` / `right` are the person's own left / right (a head turned to the person's left moves the nose
toward the image's right), `down` is chin toward chest, `up` is chin raised.

ALL the thresholds below are ESTIMATES, NOT calibrated against real enrolment photos. The constants
of `quality.py` are tuned for a far gate camera (faces of 16-70 px); a selfie has 100-400 px between
the eyes, so enrolment has its own, stricter ones. Calibrate them with real photos before relying on
them (every measure is returned, accepted or not, so the data to do it is there).

Yaw/pitch are the dimensionless ratios of `signed_pose`. As a guide for the yaw ratio (nose protrusion
of roughly 0.8 inter-ocular distances): 0.12 ~ 9 degrees, 0.20 ~ 15, 0.60 ~ 49. For the pitch ratio (rough
geometry of a generic head): 0.15 ~ 5 degrees, 0.22 ~ 8, 0.80 ~ 30-40.
"""
from dataclasses import dataclass
from typing import Optional, Sequence

import numpy as np

from lpr.face.align import align_face
from lpr.face.quality import face_scale_px, interocular_px, sharpness_variance, signed_pose

POSES = ('front', 'left', 'right', 'down', 'up')
REASONS = ('no_face', 'multiple_faces', 'face_too_small', 'blurry', 'wrong_pose', 'low_quality')

# --- face detection / count ------------------------------------------------------------------
DETECT_MIN_SCORE = 0.5            # SCRFD candidates below this do not exist for us (-> no_face)
SECOND_FACE_AREA_RATIO = 0.40     # a 2nd face with >= 40 % of the biggest face's box area = multiple_faces
# --- size / sharpness / confidence ------------------------------------------------------------
MIN_FACE_PX = 60.0                # pose-robust face scale (`face_scale_px`, ~ frontal eye distance)
FULL_FACE_PX = 140.0              # scale at which the size term of `quality` saturates
MIN_SHARPNESS_VAR = 40.0          # Laplacian variance of the aligned 112x112 gray crop
FULL_SHARPNESS_VAR = 150.0        # saturation of the sharpness term (same as quality.SHARPNESS_FULL)
MIN_DETECTOR_SCORE = 0.70         # SCRFD score of the chosen face (-> low_quality)
# --- pose classes (ratios of `signed_pose`; `|.|` = absolute value). Mirrored in contracts/biometrics.json ---
# No dead zones: every (yaw, pitch) pair lands in exactly one class. The front is asymmetric on purpose:
# a selfie held at chest height naturally tilts the face down, so "down" starts later than "up".
SIDE_MIN_YAW = 0.20               # |yaw| >= this: left/right (or other); below it: front/up/down (or other)
SIDE_MAX_YAW = 0.85               # left/right needs |yaw| <= this (a full profile, beyond it, is "other") ...
SIDE_MAX_PITCH = 0.60             # ... and |pitch| <= this
UP_MAX_PITCH = -0.25              # |yaw| < SIDE_MIN_YAW: up if pitch <= this
DOWN_MIN_PITCH = 0.45             # ... down if pitch >= this; front in between
VERTICAL_MAX_PITCH = 1.50         # up/down need |pitch| <= this, beyond it is "other"
DEGENERATE_RATIO = 99.0           # `signed_pose` clamps degenerate geometry to +-99 -> "other"
# --- own 0..1 enrolment quality ----------------------------------------------------------------
W_SIZE = 0.35
W_SHARPNESS = 0.35
W_DETECTOR = 0.30


@dataclass(eq=False)
class EnrollmentAnalysis:
    accepted: bool
    reason: Optional[str]
    expected_pose: str
    detected_pose: Optional[str] = None       # one of POSES or 'other'; None when no face was measured
    yaw: Optional[float] = None
    pitch: Optional[float] = None
    face_px: Optional[float] = None           # inter-ocular distance in image pixels
    sharpness: Optional[float] = None         # Laplacian variance of the aligned crop
    detector_score: Optional[float] = None
    quality: Optional[float] = None           # 0..1, only when a face was measured
    embedding: Optional[np.ndarray] = None    # (512,) float32, L2-normalised; only if accepted
    aligned: Optional[np.ndarray] = None      # (112, 112, 3) BGR; only if accepted


def classify_pose(yaw: float, pitch: float) -> str:
    """`front | left | right | down | up | other` from the signed ratios (see the module docstring)."""
    ay = abs(yaw)
    if ay >= DEGENERATE_RATIO or abs(pitch) >= DEGENERATE_RATIO:
        return 'other'
    if ay >= SIDE_MIN_YAW:
        if ay <= SIDE_MAX_YAW and abs(pitch) <= SIDE_MAX_PITCH:
            return 'left' if yaw > 0 else 'right'
        return 'other'
    if pitch >= DOWN_MIN_PITCH:
        return 'down' if pitch <= VERTICAL_MAX_PITCH else 'other'
    if pitch <= UP_MAX_PITCH:
        return 'up' if pitch >= -VERTICAL_MAX_PITCH else 'other'
    return 'front'


def _area(box: Sequence[float]) -> float:
    return max(0.0, float(box[2]) - float(box[0])) * max(0.0, float(box[3]) - float(box[1]))


def _enrollment_quality(scale_px: float, sharpness_var: float, detector_score: float) -> float:
    size = min(1.0, max(0.0, (scale_px - MIN_FACE_PX) / (FULL_FACE_PX - MIN_FACE_PX)))
    sharp = min(1.0, max(0.0, sharpness_var / FULL_SHARPNESS_VAR))
    det = min(1.0, max(0.0, detector_score))
    return float(W_SIZE * size + W_SHARPNESS * sharp + W_DETECTOR * det)


def analyze_enrollment_photo(image_bgr: np.ndarray, expected_pose: str, detector, embedder) -> EnrollmentAnalysis:
    """Analyse one photo; `detector` / `embedder` are a `ScrfdDetector` / `AdaFaceEmbedder` (or doubles)."""
    if expected_pose not in POSES:
        raise ValueError(f'expected_pose must be one of {POSES}, got {expected_pose!r}')

    faces = [f for f in detector.detect(image_bgr, DETECT_MIN_SCORE) if f.score >= DETECT_MIN_SCORE]
    if not faces:
        return EnrollmentAnalysis(accepted=False, reason='no_face', expected_pose=expected_pose)
    faces.sort(key=lambda f: _area(f.box), reverse=True)
    main = faces[0]
    if len(faces) > 1 and _area(faces[1].box) >= SECOND_FACE_AREA_RATIO * _area(main.box):
        return EnrollmentAnalysis(accepted=False, reason='multiple_faces', expected_pose=expected_pose,
                                  detector_score=float(main.score))

    landmarks = np.asarray(main.landmarks, dtype=np.float64).reshape(5, 2)
    iod = interocular_px(landmarks)
    scale = face_scale_px(landmarks)
    pose = signed_pose(landmarks)
    detected = classify_pose(pose['yaw'], pose['pitch'])
    base = dict(expected_pose=expected_pose, detected_pose=detected, yaw=pose['yaw'], pitch=pose['pitch'],
                face_px=iod, detector_score=float(main.score))

    if scale < MIN_FACE_PX:
        return EnrollmentAnalysis(accepted=False, reason='face_too_small', **base)
    try:
        aligned = align_face(image_bgr, landmarks)
    except ValueError:                      # degenerate landmarks: nothing usable
        return EnrollmentAnalysis(accepted=False, reason='face_too_small', **base)
    sharp_var = sharpness_variance(aligned)
    base['sharpness'] = sharp_var
    base['quality'] = _enrollment_quality(scale, sharp_var, float(main.score))
    if sharp_var < MIN_SHARPNESS_VAR:
        return EnrollmentAnalysis(accepted=False, reason='blurry', **base)
    if detected != expected_pose:
        return EnrollmentAnalysis(accepted=False, reason='wrong_pose', **base)
    if main.score < MIN_DETECTOR_SCORE:
        return EnrollmentAnalysis(accepted=False, reason='low_quality', **base)

    embedding = np.asarray(embedder.embed([aligned])[0], dtype=np.float32)
    return EnrollmentAnalysis(accepted=True, reason=None, embedding=embedding, aligned=aligned, **base)
