"""`analyze_enrollment_photo` with a detector double and the real embedder over a fake ONNX session."""
import base64

import cv2
import numpy as np
import pytest

from lpr.face import enroll
from lpr.face.align import ARCFACE_TEMPLATE
from lpr.face.detector import FaceDetection
from lpr.face.embedder import AdaFaceEmbedder
from lpr.face.enroll import analyze_enrollment_photo, classify_pose
from lpr.face.enroll_request import build_response
from face_doubles import FakeEmbedderSession

SCALE = 4.0                                    # template eyes 35.2 px apart -> ~141 px: a selfie


class FakeDetector:
    def __init__(self, faces):
        self.faces = faces
        self.calls = []

    def detect(self, image_bgr, min_score=0.5):
        self.calls.append(min_score)
        return [f for f in self.faces if f.score >= min_score]


def _landmarks(pose: str = 'front', scale: float = SCALE, origin=(150.0, 60.0)) -> np.ndarray:
    lm = ARCFACE_TEMPLATE.copy()
    if pose == 'left':
        lm[2, 0] += 12.0
    elif pose == 'right':
        lm[2, 0] -= 12.0
    elif pose == 'down':
        lm[2, 1] += 6.5
    elif pose == 'up':
        lm[2, 1] -= 5.5
    return (lm * scale + np.asarray(origin, dtype=np.float32)).astype(np.float32)


def _face(pose='front', score=0.9, scale=SCALE, origin=(150.0, 60.0)) -> FaceDetection:
    lm = _landmarks(pose, scale, origin)
    x0, y0 = lm.min(axis=0) - 20 * scale / 4
    x1, y1 = lm.max(axis=0) + 20 * scale / 4
    return FaceDetection(box=(float(x0), float(y0), float(x1), float(y1)), score=score, landmarks=lm)


def _sharp_image(size=(600, 800)) -> np.ndarray:
    rng = np.random.default_rng(3)
    return rng.integers(0, 256, size=(size[0], size[1], 3), dtype=np.uint8)


def _flat_image(size=(600, 800)) -> np.ndarray:
    return np.full((size[0], size[1], 3), 128, dtype=np.uint8)


@pytest.fixture
def embedder():
    return AdaFaceEmbedder(FakeEmbedderSession())


@pytest.mark.parametrize('pose', enroll.POSES)
def test_each_pose_is_classified_and_accepted(pose, embedder):
    result = analyze_enrollment_photo(_sharp_image(), pose, FakeDetector([_face(pose)]), embedder)
    assert result.accepted, (result.reason, result.yaw, result.pitch)
    assert result.reason is None and result.detected_pose == pose
    assert result.embedding.shape == (512,) and result.embedding.dtype == np.float32
    assert np.linalg.norm(result.embedding) == pytest.approx(1.0, abs=1e-4)
    assert result.aligned.shape == (112, 112, 3)
    assert 0.0 <= result.quality <= 1.0 and result.face_px > 100


def test_sign_convention_left_is_nose_toward_image_right(embedder):
    result = analyze_enrollment_photo(_sharp_image(), 'left', FakeDetector([_face('left')]), embedder)
    assert result.yaw > 0 and result.detected_pose == 'left'
    result = analyze_enrollment_photo(_sharp_image(), 'right', FakeDetector([_face('right')]), embedder)
    assert result.yaw < 0 and result.detected_pose == 'right'


def test_no_face(embedder):
    result = analyze_enrollment_photo(_sharp_image(), 'front', FakeDetector([]), embedder)
    assert (result.accepted, result.reason, result.detected_pose, result.embedding) == (False, 'no_face', None, None)
    weak = analyze_enrollment_photo(_sharp_image(), 'front', FakeDetector([_face(score=0.3)]), embedder)
    assert weak.reason == 'no_face'


def test_multiple_faces_only_when_comparable_in_size(embedder):
    big, similar = _face(origin=(100.0, 100.0)), _face(origin=(500.0, 100.0), scale=SCALE * 0.9)
    assert analyze_enrollment_photo(_sharp_image(), 'front', FakeDetector([big, similar]),
                                    embedder).reason == 'multiple_faces'
    tiny = _face(origin=(500.0, 100.0), scale=SCALE * 0.4)           # area 16 %: a person far behind
    assert analyze_enrollment_photo(_sharp_image(), 'front', FakeDetector([big, tiny]), embedder).accepted


def test_face_too_small_uses_a_selfie_scale_not_the_gate_camera_one(embedder):
    small = _face(scale=SCALE * 0.35)                                 # eyes ~49 px apart
    result = analyze_enrollment_photo(_sharp_image(), 'front', FakeDetector([small]), embedder)
    assert result.reason == 'face_too_small' and result.face_px < enroll.MIN_FACE_PX
    ok = _face(scale=SCALE * 0.5)                                     # eyes ~70 px
    assert analyze_enrollment_photo(_sharp_image(), 'front', FakeDetector([ok]), embedder).accepted


def test_degenerate_landmarks_are_too_small_not_a_crash(embedder):
    lm = np.full((5, 2), 100.0, dtype=np.float32)
    face = FaceDetection(box=(90, 90, 110, 110), score=0.9, landmarks=lm)
    assert analyze_enrollment_photo(_sharp_image(), 'front', FakeDetector([face]), embedder).reason == 'face_too_small'


def test_blurry(embedder):
    result = analyze_enrollment_photo(_flat_image(), 'front', FakeDetector([_face()]), embedder)
    assert result.reason == 'blurry' and result.sharpness < enroll.MIN_SHARPNESS_VAR


def test_wrong_pose(embedder):
    result = analyze_enrollment_photo(_sharp_image(), 'left', FakeDetector([_face('front')]), embedder)
    assert (result.accepted, result.reason, result.detected_pose) == (False, 'wrong_pose', 'front')
    mirrored = analyze_enrollment_photo(_sharp_image(), 'right', FakeDetector([_face('left')]), embedder)
    assert mirrored.reason == 'wrong_pose' and mirrored.detected_pose == 'left'


def test_no_dead_zones_and_extremes_are_other(embedder):
    assert classify_pose(0.16, 0.0) == 'front'          # the old 0.12-0.20 yaw gap is front now
    assert classify_pose(0.0, 0.30) == 'front'          # selfie tilted down (old "down")
    assert classify_pose(0.0, 0.449) == 'front' and classify_pose(0.0, 0.45) == 'down'
    assert classify_pose(0.0, -0.249) == 'front' and classify_pose(0.0, -0.25) == 'up'
    assert classify_pose(0.5, 0.5) == 'left'
    assert classify_pose(0.90, 0.0) == 'other'          # full profile
    assert classify_pose(0.5, 0.61) == 'other'
    assert classify_pose(0.0, 1.6) == 'other' and classify_pose(0.0, -1.6) == 'other'
    assert classify_pose(99.0, 0.0) == 'other' and classify_pose(0.0, -99.0) == 'other'
    lm = _landmarks('front').copy()
    lm[2, 0] += 0.95 * 35.2 * SCALE
    face = FaceDetection(box=(100, 50, 500, 450), score=0.9, landmarks=lm)
    result = analyze_enrollment_photo(_sharp_image(), 'front', FakeDetector([face]), embedder)
    assert (result.reason, result.detected_pose) == ('wrong_pose', 'other')


def test_low_quality_is_the_detector_score_and_is_evaluated_last(embedder):
    face = _face(score=0.6)
    result = analyze_enrollment_photo(_sharp_image(), 'front', FakeDetector([face]), embedder)
    assert result.reason == 'low_quality' and result.detector_score == pytest.approx(0.6)
    # a wrong pose is reported before the low score
    assert analyze_enrollment_photo(_sharp_image(), 'left', FakeDetector([face]), embedder).reason == 'wrong_pose'


def test_rejection_order_too_small_before_blurry_before_pose(embedder):
    small_blurry = _face('left', scale=SCALE * 0.3)
    assert analyze_enrollment_photo(_flat_image(), 'front', FakeDetector([small_blurry]),
                                    embedder).reason == 'face_too_small'
    assert analyze_enrollment_photo(_flat_image(), 'front', FakeDetector([_face('left')]),
                                    embedder).reason == 'blurry'


def test_unknown_expected_pose_is_a_programming_error(embedder):
    with pytest.raises(ValueError):
        analyze_enrollment_photo(_sharp_image(), 'sideways', FakeDetector([]), embedder)


def test_response_format_of_an_accepted_photo(embedder):
    result = analyze_enrollment_photo(_sharp_image(), 'front', FakeDetector([_face()]), embedder)
    body = build_response(result, 'scrfd_10g+adaface_ir101_webface12m')
    raw = base64.b64decode(body['embedding_b64'], validate=True)
    assert len(raw) == 2048
    vector = np.frombuffer(raw, dtype='<f4')
    assert np.linalg.norm(vector) == pytest.approx(1.0, abs=1e-4)
    assert np.array_equal(vector, result.embedding)
    jpeg = base64.b64decode(body['aligned_jpeg_b64'], validate=True)
    assert jpeg[:3] == b'\xff\xd8\xff'
    assert cv2.imdecode(np.frombuffer(jpeg, np.uint8), cv2.IMREAD_COLOR).shape == (112, 112, 3)
    assert set(body) == {'accepted', 'reason', 'expected_pose', 'detected_pose', 'yaw', 'pitch', 'face_px',
                         'quality', 'embedding_b64', 'aligned_jpeg_b64', 'model'}


def test_response_of_a_rejected_photo_has_no_biometrics(embedder):
    result = analyze_enrollment_photo(_sharp_image(), 'left', FakeDetector([_face()]), embedder)
    body = build_response(result, 'm')
    assert body['accepted'] is False and body['reason'] == 'wrong_pose'
    assert body['embedding_b64'] is None and body['aligned_jpeg_b64'] is None
    assert body['detected_pose'] == 'front' and body['yaw'] is not None
