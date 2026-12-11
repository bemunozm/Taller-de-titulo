"""`quality.signed_pose`: signed yaw/pitch with the documented convention (image NOT mirrored).

yaw > 0  = nose toward the image RIGHT = person turned to THEIR left.
pitch > 0 = looking DOWN (nose projects lower and closer to the mouth).
"""
import numpy as np
import pytest

from lpr.face.align import ARCFACE_TEMPLATE
from lpr.face.quality import pose_scores, signed_pose


def _head(yaw_deg: float = 0.0, pitch_deg: float = 0.0) -> np.ndarray:
    """5 landmarks (image coordinates, y down) of a small 3D head projected orthographically.

    Axes: x = toward the IMAGE right (= the person's left), y = down, z = toward the camera. The nose
    and mouth stick out toward the camera. Turning the head to the person's left moves forward points
    toward +x; pitching down moves forward points toward +y (physical definitions, no image reasoning)."""
    pts = np.array([[-17.6, 0.0, 0.0], [17.6, 0.0, 0.0], [0.0, 20.0, 18.0],
                    [-14.6, 40.6, 8.0], [14.6, 40.6, 8.0]])
    ya, pa = np.deg2rad(yaw_deg), np.deg2rad(pitch_deg)
    x = pts[:, 0] * np.cos(ya) + pts[:, 2] * np.sin(ya)
    z = -pts[:, 0] * np.sin(ya) + pts[:, 2] * np.cos(ya)
    y = pts[:, 1] * np.cos(pa) + z * np.sin(pa)
    return np.stack([x, y], axis=1).astype(np.float32) * 4.0 + 300.0


def test_template_is_frontal():
    pose = signed_pose(ARCFACE_TEMPLATE)
    assert abs(pose['yaw']) < 0.02 and abs(pose['pitch']) < 0.05


def test_head_turned_to_the_persons_left_is_positive_yaw():
    assert signed_pose(_head(yaw_deg=25))['yaw'] > 0.2
    assert signed_pose(_head(yaw_deg=-25))['yaw'] < -0.2


def test_head_pitched_down_is_positive_pitch():
    assert signed_pose(_head(pitch_deg=20))['pitch'] > 0.15
    assert signed_pose(_head(pitch_deg=-20))['pitch'] < -0.15


def test_synthetic_nose_shift_signs():
    lm = ARCFACE_TEMPLATE.copy()
    lm[2, 0] += 12.0                              # nose toward the image right
    assert signed_pose(lm)['yaw'] == pytest.approx(12.0 / 35.2, abs=0.02)
    lm = ARCFACE_TEMPLATE.copy()
    lm[2, 1] += 6.0                               # nose lower, closer to the mouth
    assert signed_pose(lm)['pitch'] > 0.3
    lm = ARCFACE_TEMPLATE.copy()
    lm[2, 1] -= 6.0
    assert signed_pose(lm)['pitch'] < -0.3


def test_mirror_symmetry_flips_only_the_yaw_sign():
    lm = _head(yaw_deg=20, pitch_deg=10)
    mirrored = lm.copy()
    mirrored[:, 0] = 600.0 - mirrored[:, 0]
    mirrored = mirrored[[1, 0, 2, 4, 3]]          # the eye/mouth that was on the right is now on the left
    a, b = signed_pose(lm), signed_pose(mirrored)
    assert b['yaw'] == pytest.approx(-a['yaw'], abs=1e-6)
    assert b['pitch'] == pytest.approx(a['pitch'], abs=1e-6)


def test_abs_values_match_the_existing_unsigned_measures():
    for lm in (_head(30, 0), _head(-30, 10), _head(0, -15)):
        signed, raw = signed_pose(lm), pose_scores(lm)
        assert abs(signed['yaw']) == pytest.approx(raw['yaw_ratio'], abs=1e-6)
        assert abs(signed['pitch']) == pytest.approx(raw['pitch_dev'], abs=1e-6)


def test_rotated_in_plane_does_not_change_the_pose():
    lm = _head(20, 10).astype(np.float64)
    a = np.deg2rad(30)
    rot = np.array([[np.cos(a), -np.sin(a)], [np.sin(a), np.cos(a)]])
    rotated = (lm - 300.0) @ rot.T + 300.0
    assert signed_pose(rotated)['yaw'] == pytest.approx(signed_pose(lm)['yaw'], abs=1e-6)
    assert signed_pose(rotated)['pitch'] == pytest.approx(signed_pose(lm)['pitch'], abs=1e-6)


def test_degenerate_landmarks_never_raise_and_are_finite():
    same = np.full((5, 2), 100.0, dtype=np.float32)
    assert signed_pose(same) == {'yaw': 0.0, 'pitch': 0.0}
    nose_above_eyes = ARCFACE_TEMPLATE.copy()
    nose_above_eyes[2, 1] = 30.0
    assert signed_pose(nose_above_eyes)['pitch'] <= -50
    nose_below_mouth = ARCFACE_TEMPLATE.copy()
    nose_below_mouth[2, 1] = 120.0
    assert signed_pose(nose_below_mouth)['pitch'] >= 50
    for lm in (nose_above_eyes, nose_below_mouth, same):
        assert all(np.isfinite(v) for v in signed_pose(lm).values())
