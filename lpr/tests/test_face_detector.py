"""SCRFD wrapper (`lpr/face/detector.py`) against a fake ONNX session with synthetic outputs."""
import numpy as np
import pytest
from face_doubles import FakeScrfdSession, frontal_landmarks

from lpr.face import detector as det

BOX = (192.0, 96.0, 256.0, 160.0)          # center (224, 128): exactly a stride-16 anchor
KPS = frontal_landmarks((224.0, 128.0), 64.0)


def make(faces=((BOX, KPS, 0.9),), **kw):
    session = FakeScrfdSession(faces, **kw)
    return det.ScrfdDetector(session, input_size=640), session


def test_decodes_a_known_face_on_a_square_image():
    detector, _ = make()
    found = detector.detect(np.zeros((640, 640, 3), np.uint8))
    assert len(found) == 1
    face = found[0]
    assert np.allclose(face.box, BOX, atol=1e-3) and face.score == pytest.approx(0.9)
    assert face.landmarks.shape == (5, 2) and np.allclose(face.landmarks, KPS, atol=1e-3)


def test_min_score_filters():
    detector, _ = make(((BOX, KPS, 0.4),))
    assert detector.detect(np.zeros((640, 640, 3), np.uint8), min_score=0.5) == []
    assert len(detector.detect(np.zeros((640, 640, 3), np.uint8), min_score=0.3)) == 1


def test_nms_removes_the_overlapping_duplicate():
    detector, _ = make(duplicates=True)
    found = detector.detect(np.zeros((640, 640, 3), np.uint8))
    assert len(found) == 1 and found[0].score == pytest.approx(0.9)


def test_two_separate_faces_are_both_kept_best_first():
    box2 = (400.0, 320.0, 464.0, 384.0)
    detector, _ = make(((BOX, KPS, 0.7), (box2, frontal_landmarks((432.0, 352.0), 64.0), 0.95)))
    found = detector.detect(np.zeros((640, 640, 3), np.uint8))
    assert [round(f.score, 2) for f in found] == [0.95, 0.7]


def test_output_order_does_not_matter():
    detector, _ = make(shuffle=True)
    found = detector.detect(np.zeros((640, 640, 3), np.uint8))
    assert len(found) == 1 and np.allclose(found[0].box, BOX, atol=1e-3)


def test_letterbox_scale_is_undone_for_a_non_square_image():
    # 1280x640 image -> canvas 640x320 at scale 0.5: image coordinates are canvas / 0.5
    detector, _ = make()
    found = detector.detect(np.zeros((640, 1280, 3), np.uint8))
    assert np.allclose(found[0].box, np.array(BOX) / 0.5, atol=1e-2)
    assert np.allclose(found[0].landmarks, KPS / 0.5, atol=1e-2)


def test_preprocessing_is_rgb_normalized_127_5_over_128():
    detector, session = make(())
    image = np.zeros((640, 640, 3), np.uint8)
    image[..., 0], image[..., 1], image[..., 2] = 255, 127, 0     # B, G, R
    detector.detect(image)
    blob = next(iter(session.feeds[0].values()))
    assert blob.shape == (1, 3, 640, 640) and blob.dtype == np.float32
    assert blob[0, 0, 0, 0] == pytest.approx((0 - 127.5) / 128)      # channel 0 is R
    assert blob[0, 1, 0, 0] == pytest.approx((127 - 127.5) / 128)
    assert blob[0, 2, 0, 0] == pytest.approx((255 - 127.5) / 128)    # channel 2 is B


def test_detect_in_box_returns_full_frame_coordinates():
    # person box 320x320 at (200, 100); margin .15 -> crop x 152..568, y 52..468 (416x416) -> scale 640/416
    detector, session = make()
    frame = np.zeros((1080, 1920, 3), np.uint8)
    found = detector.detect_in_box(frame, (200.0, 100.0, 520.0, 420.0), margin=0.15)
    scale = 640 / 416.0
    expect_box = np.array(BOX) / scale + [152, 52, 152, 52]
    expect_kps = KPS / scale + [152, 52]
    assert len(found) == 1
    assert np.allclose(found[0].box, expect_box, atol=0.5) and np.allclose(found[0].landmarks, expect_kps, atol=0.5)
    assert next(iter(session.feeds[0].values())).shape == (1, 3, 640, 640)


def test_crop_with_margin_clamps_to_the_frame():
    frame = np.zeros((100, 200, 3), np.uint8)
    crop, (ox, oy) = det.crop_with_margin(frame, (-30.0, -10.0, 60.0, 50.0), 0.5)
    assert (ox, oy) == (0, 0) and crop.shape[:2] == (80, 105)
    assert det.crop_with_margin(frame, (500.0, 500.0, 520.0, 520.0), 0.1)[0] is None


def test_fixed_size_graph_overrides_the_configured_size():
    session = FakeScrfdSession((), size=320, shape=[1, 3, 320, 320])
    detector = det.ScrfdDetector(session, input_size=640)
    detector.detect(np.zeros((480, 480, 3), np.uint8))
    assert detector.fixed_input and next(iter(session.feeds[0].values())).shape == (1, 3, 320, 320)


def test_unexpected_output_shapes_fail_loudly():
    with pytest.raises(ValueError):
        det.group_outputs([np.zeros((10, 3))] * 9)
    with pytest.raises(ValueError):
        det.group_outputs([np.zeros((10, 1))] * 3)      # no bbox / kps: not a bnkps model


def test_anchor_count_mismatch_is_reported():
    outputs = FakeScrfdSession((), size=640).run(None, {'x': np.zeros((1, 3, 640, 640), np.float32)})
    with pytest.raises(ValueError, match='anchors'):
        det.decode(outputs, (320, 320), 0.5)       # outputs of a 640 graph decoded as if 320


def test_nms_keeps_the_best_of_overlapping_boxes():
    boxes = np.array([[0, 0, 10, 10], [1, 1, 11, 11], [50, 50, 60, 60]], dtype=np.float32)
    assert det.nms(boxes, np.array([0.6, 0.9, 0.5], dtype=np.float32)) == [1, 2]
    assert det.nms(np.zeros((0, 4)), np.zeros(0)) == []
