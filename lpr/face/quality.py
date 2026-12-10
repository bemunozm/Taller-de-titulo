"""Deterministic face-quality score in [0, 1] from landmarks, the aligned crop and the detector score.

    score = base * pose_gate * size_gate
    base      = W_SIZE * size + W_SHARPNESS * sharpness + W_DETECTOR * detector_score   (weights sum to 1)
    pose_gate = FRONTAL_FLOOR + (1 - FRONTAL_FLOOR) * frontal
    size_gate = min(1, size / SIZE_GATE_KNEE)

Pose and size are multiplicative gates (not just weighted terms) on purpose: a sharp, confidently
detected PROFILE face must still score low, and a face of a handful of pixels must score ~0 no matter
how "sharp" its upscaled crop looks. Every component is monotonic and all of them (plus the raw
`yaw_ratio` / `pitch_dev` / `face_scale_px`) are returned so the constants can be calibrated.

Calibration note (2026-12-09, first real entry on the Acceso camera): the camera sits above and to
one side, so people walk in at a three-quarter angle. Eyes were 16-21 px apart on ~70 px faces and
the first version of this score (size from the inter-ocular distance alone, yaw cut at 0.30) rated
usable faces 0.14-0.22, the same as 1-6 px garbage. Hence: size from a pose-robust face scale, a
wider yaw/pitch tolerance and the size gate. The constants are still estimates from one clip.

Components
* size      : `face_scale_px`, linear between SCALE_MIN_PX (0) and SCALE_FULL_PX (1). The face scale
              is max(inter-ocular distance, eyes->mouth distance / EYE_MOUTH_PER_IOD) in ORIGINAL
              frame pixels: yaw shortens the first, pitch the second, so the max tracks how many
              pixels the face really has. Frontal, both are equal. It is capped at
              SCALE_MAX_IOD_FACTOR times the eye distance: past a ~60 degree turn the eyes collapse
              to a few pixels and the eyes->mouth distance alone would call a full profile "big".
* frontal   : geometric mean of
    - yaw   : horizontal offset of the nose from the eye midpoint, along the eye axis, divided by
              the inter-ocular distance (`yaw_ratio`, roughly k*tan(yaw)). Full score up to
              YAW_FREE_RATIO, zero at YAW_MAX_RATIO (about a 60 degree turn), linear in between.
    - pitch : ratio (eye-midpoint -> nose) / (nose -> mouth-midpoint) along the face's vertical axis,
              compared in log scale with the frontal reference PITCH_REFERENCE_RATIO (the ArcFace
              template gives ~0.98). Score = 1 - |log(ratio / ref)| / PITCH_MAX_LOG_DEV.
* sharpness : variance of the Laplacian of the ALIGNED gray crop (always 112x112, so comparable
              between faces), saturating at SHARPNESS_FULL.
* detector  : SCRFD score clipped to [0, 1].
"""
from dataclasses import asdict, dataclass
from typing import Dict

import cv2
import numpy as np

SCALE_MIN_PX = 10.0
SCALE_FULL_PX = 40.0
EYE_MOUTH_PER_IOD = 1.156          # eyes->mouth / inter-ocular distance in the frontal ArcFace template
SCALE_MAX_IOD_FACTOR = 2.0         # cos(60 deg) = 0.5: beyond that the eye distance no longer vouches for the size
SIZE_GATE_KNEE = 0.25              # the size gate is fully open from this `size` up (~17.5 px of face scale)
YAW_FREE_RATIO = 0.08
YAW_MAX_RATIO = 0.70
PITCH_REFERENCE_RATIO = 0.98
PITCH_MAX_LOG_DEV = 1.00
SHARPNESS_FULL = 150.0
W_SIZE = 0.40
W_SHARPNESS = 0.35
W_DETECTOR = 0.25
FRONTAL_FLOOR = 0.25
_RAW_CAP = 99.0                    # keeps the raw measures finite/serialisable on degenerate landmarks


@dataclass(frozen=True)
class FaceQuality:
    score: float
    interocular_px: float
    face_scale_px: float
    size: float
    yaw_ratio: float
    yaw: float
    pitch_dev: float
    pitch: float
    frontal: float
    sharpness_var: float
    sharpness: float
    detector: float

    def as_dict(self) -> Dict[str, float]:
        return {k: round(float(v), 4) for k, v in asdict(self).items()}


def _clip01(value: float) -> float:
    return float(min(1.0, max(0.0, value)))


def interocular_px(landmarks: np.ndarray) -> float:
    lm = np.asarray(landmarks, dtype=np.float64)
    return float(np.linalg.norm(lm[1] - lm[0]))


def face_scale_px(landmarks: np.ndarray) -> float:
    """Pose-robust face size: the larger of the eye distance and the (normalised) eyes->mouth distance,
    never more than SCALE_MAX_IOD_FACTOR times the eye distance."""
    lm = np.asarray(landmarks, dtype=np.float64).reshape(5, 2)
    iod = float(np.linalg.norm(lm[1] - lm[0]))
    eye_to_mouth = float(np.linalg.norm((lm[3] + lm[4]) / 2.0 - (lm[0] + lm[1]) / 2.0))
    return min(max(iod, eye_to_mouth / EYE_MOUTH_PER_IOD), iod * SCALE_MAX_IOD_FACTOR)


def pose_scores(landmarks: np.ndarray) -> Dict[str, float]:
    """`yaw` and `pitch` scores in [0, 1] (1 = frontal) from the 5 landmarks, plus the raw measures."""
    lm = np.asarray(landmarks, dtype=np.float64).reshape(5, 2)
    eye_l, eye_r, nose, mouth_l, mouth_r = lm
    axis = eye_r - eye_l
    iod = float(np.linalg.norm(axis))
    if iod < 1e-6:
        return {'yaw': 0.0, 'pitch': 0.0, 'yaw_ratio': _RAW_CAP, 'pitch_dev': _RAW_CAP}
    u = axis / iod                        # eye axis (image-left -> image-right)
    v = np.array([-u[1], u[0]])           # perpendicular, pointing "down" the face
    eye_mid = (eye_l + eye_r) / 2.0
    mouth_mid = (mouth_l + mouth_r) / 2.0
    yaw_ratio = min(_RAW_CAP, abs(float(np.dot(nose - eye_mid, u))) / iod)
    yaw = _clip01((YAW_MAX_RATIO - yaw_ratio) / (YAW_MAX_RATIO - YAW_FREE_RATIO))
    eye_to_nose = float(np.dot(nose - eye_mid, v))
    nose_to_mouth = float(np.dot(mouth_mid - nose, v))
    if eye_to_nose <= 0.0 or nose_to_mouth <= 0.0:   # not eyes > nose > mouth: broken geometry
        return {'yaw': yaw, 'pitch': 0.0, 'yaw_ratio': yaw_ratio, 'pitch_dev': _RAW_CAP}
    deviation = min(_RAW_CAP, abs(float(np.log((eye_to_nose / nose_to_mouth) / PITCH_REFERENCE_RATIO))))
    return {'yaw': yaw, 'pitch': _clip01(1.0 - deviation / PITCH_MAX_LOG_DEV), 'yaw_ratio': yaw_ratio,
            'pitch_dev': deviation}


def sharpness_variance(aligned_bgr: np.ndarray) -> float:
    gray = cv2.cvtColor(aligned_bgr, cv2.COLOR_BGR2GRAY) if aligned_bgr.ndim == 3 else aligned_bgr
    return float(cv2.Laplacian(gray, cv2.CV_64F).var())


def compute_quality(landmarks: np.ndarray, detector_score: float, aligned_bgr: np.ndarray) -> FaceQuality:
    iod = interocular_px(landmarks)
    scale = face_scale_px(landmarks)
    size = _clip01((scale - SCALE_MIN_PX) / (SCALE_FULL_PX - SCALE_MIN_PX))
    pose = pose_scores(landmarks)
    frontal = float(np.sqrt(pose['yaw'] * pose['pitch']))
    sharp_var = sharpness_variance(aligned_bgr)
    sharp = _clip01(sharp_var / SHARPNESS_FULL)
    det = _clip01(detector_score)
    base = W_SIZE * size + W_SHARPNESS * sharp + W_DETECTOR * det
    pose_gate = FRONTAL_FLOOR + (1.0 - FRONTAL_FLOOR) * frontal
    size_gate = min(1.0, size / SIZE_GATE_KNEE)
    return FaceQuality(score=_clip01(base * pose_gate * size_gate), interocular_px=iod, face_scale_px=scale,
                       size=size, yaw_ratio=pose['yaw_ratio'], yaw=pose['yaw'], pitch_dev=pose['pitch_dev'],
                       pitch=pose['pitch'], frontal=frontal, sharpness_var=sharp_var, sharpness=sharp,
                       detector=det)


def signed_pose(landmarks: np.ndarray) -> Dict[str, float]:
    """SIGNED head pose from the 5 landmarks: `{'yaw': float, 'pitch': float}` (dimensionless ratios).

    Convention (the image is NOT mirrored: it is what the camera sees, facing the person):
    * `yaw`  = (nose - eye midpoint) projected on the eye axis (image-left eye -> image-right eye),
               divided by the inter-ocular distance. POSITIVE = the nose moved toward the image
               RIGHT = the person turned their head toward THEIR OWN LEFT (the person's left is on
               the image's right when you face them). Negative = turned toward their right.
               `abs(yaw)` is exactly `pose_scores(...)['yaw_ratio']`.
    * `pitch` = log((eye->nose) / (nose->mouth) / PITCH_REFERENCE_RATIO) along the face's vertical
               axis. POSITIVE = looking DOWN: the nose tip sticks out of the face plane, so pitching
               down moves its projection down (eye->nose grows) and toward the mouth (nose->mouth
               shrinks), raising the ratio. Negative = looking UP. `abs(pitch)` is
               `pose_scores(...)['pitch_dev']`.

    Degenerate input never raises: coincident eyes give `{0.0, 0.0}` (meaningless: gate on
    `interocular_px` first); a nose above the eyes / below the mouth (broken geometry) gives
    pitch = -/+ _RAW_CAP (both broken: +_RAW_CAP) so it can never look frontal. Raw values are capped to stay finite.
    """
    lm = np.asarray(landmarks, dtype=np.float64).reshape(5, 2)
    eye_l, eye_r, nose, mouth_l, mouth_r = lm
    axis = eye_r - eye_l
    iod = float(np.linalg.norm(axis))
    if iod < 1e-6:
        return {'yaw': 0.0, 'pitch': 0.0}
    u = axis / iod
    v = np.array([-u[1], u[0]])
    eye_mid = (eye_l + eye_r) / 2.0
    mouth_mid = (mouth_l + mouth_r) / 2.0
    yaw = float(np.clip(np.dot(nose - eye_mid, u) / iod, -_RAW_CAP, _RAW_CAP))
    eye_to_nose = float(np.dot(nose - eye_mid, v))
    nose_to_mouth = float(np.dot(mouth_mid - nose, v))
    if eye_to_nose <= 0.0 and nose_to_mouth <= 0.0:
        pitch = _RAW_CAP                      # nonsense geometry: never frontal
    elif eye_to_nose <= 0.0:
        pitch = -_RAW_CAP
    elif nose_to_mouth <= 0.0:
        pitch = _RAW_CAP
    else:
        pitch = float(np.clip(np.log((eye_to_nose / nose_to_mouth) / PITCH_REFERENCE_RATIO), -_RAW_CAP, _RAW_CAP))
    return {'yaw': yaw, 'pitch': pitch}
