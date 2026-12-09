"""Face alignment and quality score (`lpr/face/align.py`, `lpr/face/quality.py`)."""
import cv2
import numpy as np
import pytest

from lpr.face import align, quality
from lpr.face.align import ARCFACE_TEMPLATE, align_face, similarity_transform


def _transform(points: np.ndarray, scale: float, degrees: float, shift=(0.0, 0.0)) -> np.ndarray:
    a = np.deg2rad(degrees)
    rot = np.array([[np.cos(a), -np.sin(a)], [np.sin(a), np.cos(a)]])
    return (scale * points @ rot.T + np.asarray(shift)).astype(np.float32)


def _apply(matrix: np.ndarray, points: np.ndarray) -> np.ndarray:
    return points @ matrix[:, :2].T + matrix[:, 2]


# ----------------------------------------------------------------------------
# align
# ----------------------------------------------------------------------------
def test_template_maps_onto_itself():
    m = similarity_transform(ARCFACE_TEMPLATE)
    assert np.allclose(m, [[1, 0, 0], [0, 1, 0]], atol=1e-4)


def test_template_has_eyes_about_35px_apart():
    assert abs(np.linalg.norm(ARCFACE_TEMPLATE[1] - ARCFACE_TEMPLATE[0]) - 35.2) < 0.2


@pytest.mark.parametrize('scale, degrees, shift', [(2.3, 20.0, (500.0, 300.0)), (0.6, -35.0, (40.0, 80.0)),
                                                   (1.0, 0.0, (10.0, -5.0))])
def test_rotated_scaled_face_returns_to_the_template(scale, degrees, shift):
    landmarks = _transform(ARCFACE_TEMPLATE, scale, degrees, shift)
    m = similarity_transform(landmarks)
    assert np.allclose(_apply(m, landmarks), ARCFACE_TEMPLATE, atol=1e-3)
    # the fit agrees with OpenCV's own similarity estimator on exact data
    cv_m, _ = cv2.estimateAffinePartial2D(landmarks, ARCFACE_TEMPLATE, method=cv2.LMEDS)
    assert np.allclose(m, cv_m, atol=1e-2)


def test_transform_is_a_pure_similarity_even_with_noisy_landmarks():
    rng = np.random.default_rng(1)
    landmarks = _transform(ARCFACE_TEMPLATE, 1.7, 12.0, (30, 40)) + rng.normal(0, 0.8, (5, 2)).astype(np.float32)
    lin = similarity_transform(landmarks)[:, :2]
    assert abs(np.linalg.det(lin)) > 0
    assert np.allclose(lin @ lin.T, (lin[0] @ lin[0]) * np.eye(2), atol=1e-4)   # rotation * scale, no shear


def test_degenerate_landmarks_are_rejected():
    with pytest.raises(ValueError):
        similarity_transform(np.ones((5, 2)))


def test_align_face_recovers_the_face_pattern():
    rng = np.random.default_rng(3)
    pattern = cv2.GaussianBlur(rng.integers(0, 255, (112, 112, 3), dtype=np.uint8), (0, 0), 4)
    # put the 112x112 face into a big frame rotated 15 degrees and 2x bigger
    a = np.deg2rad(15.0)
    forward = np.array([[2 * np.cos(a), -2 * np.sin(a), 400.0], [2 * np.sin(a), 2 * np.cos(a), 250.0]],
                       dtype=np.float32)
    frame = cv2.warpAffine(pattern, forward, (900, 700))
    out = align_face(frame, _apply(forward, ARCFACE_TEMPLATE))
    assert out.shape == (112, 112, 3) and out.dtype == np.uint8
    inner = (slice(15, 97), slice(15, 97))
    assert np.abs(out[inner].astype(int) - pattern[inner].astype(int)).mean() < 6.0


# ----------------------------------------------------------------------------
# quality
# ----------------------------------------------------------------------------
def _sharp_crop() -> np.ndarray:
    return np.random.default_rng(0).integers(0, 255, (112, 112, 3), dtype=np.uint8)


def _frontal(scale: float = 1.0) -> np.ndarray:
    return ARCFACE_TEMPLATE * scale


def test_score_and_components_are_bounded():
    rng = np.random.default_rng(5)
    for _ in range(200):
        lm = rng.uniform(-50, 300, (5, 2))
        q = quality.compute_quality(lm, float(rng.uniform(-1, 2)), _sharp_crop())
        for value in q.as_dict().values():
            assert np.isfinite(value)
        for part in (q.score, q.size, q.yaw, q.pitch, q.frontal, q.sharpness, q.detector):
            assert 0.0 <= part <= 1.0
    degenerate = quality.compute_quality(np.zeros((5, 2)), 0.9, _sharp_crop())
    assert 0.0 <= degenerate.score <= 1.0


def test_bigger_face_scores_higher_until_saturation():
    crop = _sharp_crop()
    scores = [quality.compute_quality(_frontal(s), 0.9, crop).score for s in (0.3, 0.6, 1.0, 1.4)]
    assert scores == sorted(scores) and scores[0] < scores[2]
    # saturated: beyond SCALE_FULL_PX more pixels do not help
    big, bigger = (quality.compute_quality(_frontal(s), 0.9, crop) for s in (2.0, 3.0))
    assert big.size == bigger.size == 1.0 and big.score == pytest.approx(bigger.score, abs=1e-6)


def test_sharper_crop_scores_higher():
    sharp = _sharp_crop()
    soft = cv2.GaussianBlur(sharp, (0, 0), 2.0)
    flat = np.full_like(sharp, 128)
    q = [quality.compute_quality(_frontal(), 0.9, c) for c in (flat, soft, sharp)]
    assert q[0].sharpness_var < q[1].sharpness_var < q[2].sharpness_var
    assert q[0].score < q[1].score <= q[2].score


def test_higher_detector_score_scores_higher():
    crop = _sharp_crop()
    low, high = (quality.compute_quality(_frontal(), s, crop).score for s in (0.5, 0.95))
    assert low < high


def test_more_frontal_scores_higher_and_profile_scores_low():
    crop = _sharp_crop()
    base = _frontal()
    scores = []
    for dx in (0.0, 4.0, 8.0, 12.0, 16.0):           # nose slides towards the right eye: growing yaw
        lm = base.copy()
        lm[2, 0] += dx
        scores.append(quality.compute_quality(lm, 0.9, crop))
    assert [q.score for q in scores] == sorted((q.score for q in scores), reverse=True)
    frontal = scores[0].score
    profile = np.array([[60, 52], [70, 52], [72, 70], [58, 90], [66, 90]], dtype=np.float32) * 1.6
    prof = quality.compute_quality(profile, 0.95, crop)
    assert prof.yaw < 0.2 and prof.score < 0.5 * frontal


def test_pitch_deviation_lowers_the_score():
    crop = _sharp_crop()
    frontal = quality.compute_quality(_frontal(), 0.9, crop)
    down = _frontal().copy()
    down[2, 1] += 8.0          # nose pulled towards the mouth: foreshortened lower face (looking down)
    lowered = quality.compute_quality(down, 0.9, crop)
    assert frontal.pitch > 0.95 and lowered.pitch < frontal.pitch and lowered.score < frontal.score


def test_broken_geometry_has_zero_pitch_score():
    lm = _frontal().copy()
    lm[3:, 1] = 40.0           # mouth above the nose
    assert quality.pose_scores(lm)['pitch'] == 0.0


def test_tiny_face_scores_zero_even_if_sharp_and_confident():
    tiny = quality.compute_quality(_frontal(0.15), 0.99, _sharp_crop())      # ~5 px between the eyes
    assert tiny.size == 0.0 and tiny.score == 0.0


def test_three_quarter_face_keeps_a_usable_score():
    # measured on the Acceso camera: people walk in turned ~35-45 degrees, eyes 16-21 px apart
    crop = _sharp_crop()
    turned = _frontal(0.75).copy()
    eye_mid_x = (turned[0, 0] + turned[1, 0]) / 2.0
    turned[:2, 0] = eye_mid_x + (turned[:2, 0] - eye_mid_x) * 0.75           # yaw shortens the eye distance
    turned[2, 0] += 0.30 * quality.interocular_px(turned)                     # and slides the nose sideways
    q = quality.compute_quality(turned, 0.8, crop)
    frontal = quality.compute_quality(_frontal(0.75), 0.8, crop)
    assert q.interocular_px < 21.0 and q.face_scale_px > q.interocular_px     # size is not judged by the eyes alone
    assert 0.3 < q.yaw < 0.9
    assert 0.25 < q.score < frontal.score


def test_face_scale_is_robust_to_yaw_and_pitch():
    base = quality.face_scale_px(_frontal())
    assert base == pytest.approx(quality.interocular_px(_frontal()), rel=0.01)
    yawed = _frontal().copy()
    yawed[:2, 0] = 56.0 + (yawed[:2, 0] - 56.0) * 0.5
    assert quality.face_scale_px(yawed) == pytest.approx(base, rel=0.02)
    pitched = _frontal().copy()
    pitched[2:, 1] = 51.6 + (pitched[2:, 1] - 51.6) * 0.6
    assert quality.face_scale_px(pitched) == pytest.approx(base, rel=0.02)


def test_full_profile_is_not_big_just_because_eyes_and_mouth_are_far_apart():
    # measured: SCRFD returns both eyes 1-3 px apart on a profile / back-turned head ~45 px tall
    profile = np.array([[100.0, 100.0], [102.5, 100.0], [108.0, 125.0], [101.0, 150.0], [104.0, 150.0]])
    q = quality.compute_quality(profile, 0.75, _sharp_crop())
    assert q.face_scale_px == pytest.approx(2 * 2.5) and q.size == 0.0 and q.score == 0.0


def test_interocular_is_measured_in_the_given_pixels():
    assert quality.interocular_px(_frontal(2.0)) == pytest.approx(2 * 35.2, abs=0.4)


def test_weights_sum_to_one():
    assert quality.W_SIZE + quality.W_SHARPNESS + quality.W_DETECTOR == pytest.approx(1.0)
    assert align.ALIGNED_SIZE == 112
