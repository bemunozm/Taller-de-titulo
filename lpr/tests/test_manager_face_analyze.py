"""`POST /face/analyze` of the manager, with doubles (no onnxruntime, no weights, no cameras).

The app is used WITHOUT the lifespan (`TestClient(app)` outside `with`), so no supervisor thread starts
and nothing talks to the backend.
"""
import base64
import io
import json
import re
import threading
import time

import cv2
import numpy as np
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from PIL import Image

from face_doubles import FakeEmbedderSession
from lpr.api import manager as mgr
from lpr.face.embedder import AdaFaceEmbedder
from lpr.face import enroll_request
from lpr.face.enroll_admission import AdmissionGate
from lpr.face.enroll_request import decode_image, jpeg_dimensions, max_body_bytes
from lpr.face.enroll_service import FaceEnrollmentService, model_id
from lpr.settings import Settings
from lpr.face.models import FaceModelsUnavailable
from test_face_enroll import FakeDetector, _face, _sharp_image

SECRET = 's3cret-' + 'x' * 32
AUTH = {'Authorization': f'Bearer {SECRET}'}


def _jpeg(image=None, quality=90) -> bytes:
    ok, buf = cv2.imencode('.jpg', _sharp_image((240, 320)) if image is None else image,
                           [cv2.IMWRITE_JPEG_QUALITY, quality])
    assert ok
    return buf.tobytes()


def _body(raw=None, pose='front', **extra):
    raw = _jpeg() if raw is None else raw
    return {'image_b64': base64.b64encode(raw).decode('ascii'), 'expected_pose': pose, **extra}


def _service(detector=None, fail=False):
    def load_detector():
        if fail:
            raise FaceModelsUnavailable('face models directory not found: /nope')
        return detector or FakeDetector([_face()])

    return FaceEnrollmentService(load_detector, lambda: AdaFaceEmbedder(FakeEmbedderSession()), use_timer=False)


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(mgr, 'SECRET', SECRET)
    monkeypatch.setattr(mgr, 'ALLOW_NO_SECRET', False)
    monkeypatch.setattr(mgr, '_ENROLL_SERVICE', _service())
    monkeypatch.setattr(mgr, '_ENROLL_GATE', AdmissionGate(1, 2))
    return TestClient(mgr.APP)


def _post(client, json=None, headers=AUTH, **kwargs):
    return client.post('/face/analyze', json=json, headers=headers, **kwargs)


def test_requires_the_manager_secret(client):
    assert _post(client, _body(), headers={}).status_code == 401
    assert _post(client, _body(), headers={'Authorization': 'Bearer wrong'}).status_code == 403
    assert _post(client, _body(), headers={'x-worker-secret': SECRET}).status_code == 200


def test_accepted_photo_has_the_exact_contract(client):
    res = _post(client, _body(pose='front'))
    assert res.status_code == 200
    body = res.json()
    assert set(body) == {'accepted', 'reason', 'expected_pose', 'detected_pose', 'yaw', 'pitch', 'face_px',
                         'quality', 'embedding_b64', 'aligned_jpeg_b64', 'model'}
    assert body['accepted'] is True and body['reason'] is None
    assert body['expected_pose'] == 'front' and body['detected_pose'] == 'front'
    assert body['model'] == 'scrfd_10g+adaface_ir101_webface12m'
    raw = base64.b64decode(body['embedding_b64'], validate=True)
    assert len(raw) == 2048
    assert np.linalg.norm(np.frombuffer(raw, dtype='<f4')) == pytest.approx(1.0, abs=1e-4)
    aligned = cv2.imdecode(np.frombuffer(base64.b64decode(body['aligned_jpeg_b64']), np.uint8), cv2.IMREAD_COLOR)
    assert aligned.shape == (112, 112, 3)
    assert 0 <= body['quality'] <= 1 and body['face_px'] > 100


def test_rejected_photo_is_a_200_without_biometrics(client):
    body = _post(client, _body(pose='left')).json()
    assert body['accepted'] is False and body['reason'] == 'wrong_pose' and body['detected_pose'] == 'front'
    assert body['embedding_b64'] is None and body['aligned_jpeg_b64'] is None
    assert body['model'] == 'scrfd_10g+adaface_ir101_webface12m'


def test_no_face_rejection_has_null_measures(monkeypatch, client):
    monkeypatch.setattr(mgr, '_ENROLL_SERVICE', _service(FakeDetector([])))
    body = _post(client, _body()).json()
    assert body['reason'] == 'no_face' and body['detected_pose'] is None
    assert body['yaw'] is None and body['face_px'] is None and body['quality'] is None


@pytest.mark.parametrize('payload', [
    {},                                                                    # nothing
    {'expected_pose': 'front'},                                            # no image
    {'image_b64': 'AAAA'},                                                 # no pose
    {'image_b64': 'AAAA', 'expected_pose': 'sideways'},                    # unknown pose
    {'image_b64': 123, 'expected_pose': 'front'},                          # not a string
    {'image_b64': '', 'expected_pose': 'front'},
    {'image_b64': 'not base64!!', 'expected_pose': 'front'},
    {'image_b64': 'AAA', 'expected_pose': 'front'},                        # bad padding
    {'image_b64': '_-_-', 'expected_pose': 'front'},                       # url-safe alphabet
    {'image_b64': base64.b64encode(b'hello world, not a jpeg').decode(), 'expected_pose': 'front'},
    {'image_b64': base64.b64encode(b'\xff\xd8\xff\xe0 truncated garbage').decode(), 'expected_pose': 'front'},
])
def test_invalid_bodies_are_400_with_a_detail(client, payload):
    res = _post(client, payload)
    assert res.status_code == 400 and isinstance(res.json()['detail'], str)


def test_not_json_and_not_an_object_are_400(client):
    assert client.post('/face/analyze', content=b'{nope', headers={**AUTH, 'content-type': 'application/json'}
                       ).status_code == 400
    assert _post(client, ['a']).status_code == 400


def test_too_large_is_413(monkeypatch, client):
    monkeypatch.setattr(mgr.settings, 'LPR_FACE_ENROLL_MAX_IMAGE_BYTES', 10_000)
    big = _jpeg(_sharp_image((300, 400)))
    assert len(big) > 10_000
    assert _post(client, _body(big)).status_code == 413
    # far over the limit: refused from the body size, before parsing JSON
    huge = {'image_b64': 'A' * 200_000, 'expected_pose': 'front'}
    assert _post(client, huge).status_code == 413


@pytest.mark.parametrize('size', [(10, 5000), (3000, 5000), (4000, 4000)])
def test_oversized_dimensions_are_413_before_decoding(client, size):
    raw = _jpeg(np.full((size[0], size[1], 3), 90, dtype=np.uint8))       # tiny file, huge canvas
    assert len(raw) < 1_500_000
    res = _post(client, _body(raw))
    assert res.status_code == 413 and 'dimensions' in res.json()['detail']


def test_503_without_weights(monkeypatch, client):
    monkeypatch.setattr(mgr, '_ENROLL_SERVICE', _service(fail=True))
    res = _post(client, _body())
    assert res.status_code == 503 and res.json() == {'detail': 'face models unavailable'}


def test_unexpected_failure_is_a_generic_500(monkeypatch, client):
    class Boom(FakeDetector):
        def detect(self, image_bgr, min_score=0.5):
            raise RuntimeError('secret internals')

    monkeypatch.setattr(mgr, '_ENROLL_SERVICE', _service(Boom([])))
    res = _post(client, _body())
    assert res.status_code == 500 and 'secret' not in res.text


def test_one_log_line_without_biometrics(client, caplog):
    caplog.set_level('INFO', logger=mgr.logger.name)
    body = _body(pose='front')
    assert _post(client, body).status_code == 200
    lines = [r.getMessage() for r in caplog.records if 'FACE-ENROLL' in r.getMessage()]
    assert any('expected=front accepted=True reason=None detected=front yaw=' in line for line in lines)
    assert any(re.search(r'yaw=-?\d+\.\d{4} pitch=-?\d+\.\d{4} face_px=\d+\.\d{4} quality=\d\.\d{4} ms=', line)
               for line in lines)
    assert all(body['image_b64'][:40] not in line for line in lines)
    assert all('embedding' not in line for line in lines)


def test_nothing_is_written_to_disk(client, tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    assert _post(client, _body()).status_code == 200
    assert list(tmp_path.iterdir()) == []


def test_a_slow_analysis_does_not_block_status(monkeypatch):
    entered, release = threading.Event(), threading.Event()

    class SlowDetector(FakeDetector):
        def detect(self, image_bgr, min_score=0.5):
            entered.set()
            assert release.wait(10)
            return super().detect(image_bgr, min_score)

    monkeypatch.setattr(mgr, 'SECRET', SECRET)
    monkeypatch.setattr(mgr, 'ALLOW_NO_SECRET', False)
    monkeypatch.setattr(mgr, '_ENROLL_SERVICE', _service(SlowDetector([_face()])))
    monkeypatch.setattr(mgr, '_ENROLL_GATE', AdmissionGate(1, 2))
    results = {}

    def analyze():
        results['analyze'] = _post(TestClient(mgr.APP), _body())

    worker = threading.Thread(target=analyze)
    worker.start()
    try:
        assert entered.wait(10), 'the analysis never started'
        status_client = TestClient(mgr.APP)
        status = status_client.get('/status', headers=AUTH)             # camera lock is free
        assert status.status_code == 200
        # a second analysis must queue behind the first one without deadlocking anything
        second = threading.Thread(target=lambda: results.setdefault('second', _post(TestClient(mgr.APP), _body())))
        second.start()
        assert status_client.get('/status', headers=AUTH).status_code == 200
    finally:
        release.set()
        worker.join(timeout=15)
    second.join(timeout=15)
    assert not worker.is_alive() and not second.is_alive()
    assert results['analyze'].status_code == 200 and results['second'].status_code == 200


# --- image decoding (Pillow, never cv2.imdecode) ---------------------------------------------------
def _pil_jpeg(img: Image.Image, orientation=None, **save) -> bytes:
    exif = Image.Exif()
    if orientation:
        exif[0x0112] = orientation
    buf = io.BytesIO()
    img.save(buf, 'JPEG', quality=95, exif=exif, **save)
    return buf.getvalue()


def _quadrants(width=160, height=80) -> Image.Image:
    """TL red, TR green, BL blue, BR white (RGB), with big flat areas that survive JPEG."""
    img = Image.new('RGB', (width, height))
    half_w, half_h = width // 2, height // 2
    for (x, y), color in {(0, 0): (255, 0, 0), (half_w, 0): (0, 255, 0), (0, half_h): (0, 0, 255),
                          (half_w, half_h): (255, 255, 255)}.items():
        img.paste(color, (x, y, x + half_w, y + half_h))
    return img


def _name(bgr_pixel) -> str:
    b, g, r = (int(v) for v in bgr_pixel)
    if min(b, g, r) > 200:
        return 'white'
    return {'r': 'red', 'g': 'green', 'b': 'blue'}[max(zip((r, g, b), 'rgb'))[1]]


def _corners(image: np.ndarray):
    h, w = image.shape[:2]
    pts = {'tl': (h // 4, w // 4), 'tr': (h // 4, 3 * w // 4), 'bl': (3 * h // 4, w // 4), 'br': (3 * h // 4, 3 * w // 4)}
    return {k: _name(image[y, x]) for k, (y, x) in pts.items()}


def test_decode_without_exif_keeps_the_pixels_as_bgr():
    image = decode_image(_pil_jpeg(_quadrants()))
    assert image.shape == (80, 160, 3) and image.dtype == np.uint8 and image.flags['C_CONTIGUOUS']
    assert _corners(image) == {'tl': 'red', 'tr': 'green', 'bl': 'blue', 'br': 'white'}


def test_exif_orientation_6_is_rotated_upright_not_mirrored():
    # Convention: "already rotated according to EXIF, never mirrored". 6 = rotate 90 CW to display.
    image = decode_image(_pil_jpeg(_quadrants(), orientation=6))
    assert image.shape == (160, 80, 3)
    assert _corners(image) == {'tl': 'blue', 'tr': 'red', 'bl': 'white', 'br': 'green'}


def test_exif_orientation_8_is_rotated_upright_not_mirrored():
    # 8 = rotate 90 CCW to display.
    image = decode_image(_pil_jpeg(_quadrants(), orientation=8))
    assert image.shape == (160, 80, 3)
    assert _corners(image) == {'tl': 'green', 'tr': 'white', 'bl': 'red', 'br': 'blue'}


def test_exif_thumbnail_with_its_own_sof_does_not_fool_the_dimension_check():
    jpeg = _pil_jpeg(_quadrants(160, 80))
    # An APP1/Exif segment that carries an embedded "thumbnail" JPEG claiming 8000x8000.
    fake_thumb = (b'\xff\xd8\xff\xc0\x00\x11\x08\x1f\x40\x1f\x40\x03\x01\x22\x00\x02\x11\x01\x03\x11\x01'
                  b'\xff\xd9')
    payload = b'Exif\x00\x00' + fake_thumb
    app1 = b'\xff\xe1' + (len(payload) + 2).to_bytes(2, 'big') + payload
    crafted = jpeg[:2] + app1 + jpeg[2:]
    assert jpeg_dimensions(crafted) == (160, 80)
    assert decode_image(crafted).shape == (80, 160, 3)


def test_large_progressive_jpeg_is_shrunk_to_the_target_side():
    gradient = np.linspace(0, 255, 3000, dtype=np.uint8)[None, :, None].repeat(2000, 0).repeat(3, 2)
    raw = _pil_jpeg(Image.fromarray(gradient), progressive=True)
    image = decode_image(raw)
    assert max(image.shape[:2]) <= enroll_request.TARGET_SIDE_PX
    assert image.shape[0] * 3 == pytest.approx(image.shape[1] * 2, abs=6)       # aspect ratio kept
    assert image[:, 0].mean() < image[:, -1].mean()                              # still the same picture


@pytest.mark.parametrize('payload', [b'\xff\xd8\xff\xe0\x00\x04ab' + b'\x00' * 64, b'\xff\xd8\xff' + b'\xff' * 40])
def test_garbage_that_looks_like_a_jpeg_is_400_not_a_crash(payload):
    with pytest.raises(enroll_request.EnrollRequestError) as err:
        decode_image(payload)
    assert err.value.status == 400


def test_truncated_jpeg_is_400():
    raw = _pil_jpeg(Image.fromarray(np.random.default_rng(1).integers(0, 255, (200, 200, 3), dtype=np.uint8)))
    with pytest.raises(enroll_request.EnrollRequestError) as err:
        decode_image(raw[:len(raw) // 2])
    assert err.value.status == 400


def test_decompression_bomb_error_is_400(monkeypatch):
    monkeypatch.setattr(Image, 'MAX_IMAGE_PIXELS', 100)           # Pillow raises at twice this: 200 px
    with pytest.raises(enroll_request.EnrollRequestError) as err:
        decode_image(_pil_jpeg(_quadrants(160, 80)))
    assert err.value.status == 400


def test_decoding_never_uses_cv2_imdecode(monkeypatch):
    def boom(*_a, **_k):
        raise AssertionError('cv2.imdecode must not decode untrusted input')

    monkeypatch.setattr(cv2, 'imdecode', boom)
    assert decode_image(_pil_jpeg(_quadrants())).shape == (80, 160, 3)


def test_png_inside_a_jpeg_signature_is_refused_by_format():
    buf = io.BytesIO()
    Image.new('RGB', (20, 20)).save(buf, 'PNG')
    with pytest.raises(enroll_request.EnrollRequestError) as err:
        decode_image(b'\xff\xd8\xff' + buf.getvalue())
    assert err.value.status == 400


# --- limits aligned with the backend --------------------------------------------------------------
def test_default_image_cap_is_not_below_what_the_backend_accepts():
    backend_max = 2 * 1024 * 1024                                  # 2.097.152: the backend's upload cap
    default = Settings.model_fields['LPR_FACE_ENROLL_MAX_IMAGE_BYTES'].default
    assert default >= backend_max
    assert enroll_request.parse_payload({'image_b64': base64.b64encode(b'\xff\xd8\xff' + b'\x00' * (backend_max - 3)).decode(),
                                        'expected_pose': 'front'}, default)[0] == 'front'


def test_body_cap_derives_from_the_image_cap_with_room_for_base64_and_json():
    default = Settings.model_fields['LPR_FACE_ENROLL_MAX_IMAGE_BYTES'].default
    body = json.dumps({'image_b64': base64.b64encode(b'\x00' * default).decode(), 'expected_pose': 'front'})
    assert len(body) <= max_body_bytes(default) - 4096


def test_model_id_is_at_most_64_chars_and_stable():
    assert model_id('scrfd_10g_bnkps.onnx', 'adaface_ir101_webface12m.onnx') == 'scrfd_10g+adaface_ir101_webface12m'
    long_a = model_id('d' * 80 + '.onnx', 'e' * 80 + '.onnx')
    long_b = model_id('d' * 80 + '.onnx', 'f' * 80 + '.onnx')
    assert len(long_a) == len(long_b) == 64
    assert long_a == model_id('d' * 80 + '.onnx', 'e' * 80 + '.onnx') and long_a != long_b
    assert len(model_id('x' * 64 + '.onnx', 'y.onnx')) == 64


def test_model_field_of_the_answer_is_bounded(monkeypatch, client):
    monkeypatch.setattr(mgr.settings, 'LPR_FACE_DETECTOR_FILE', 'd' * 90 + '.onnx')
    assert len(_post(client, _body()).json()['model']) <= 64


# --- admission, budget and /status -----------------------------------------------------------------
def test_no_room_is_429_immediately_and_the_slot_is_given_back(monkeypatch, client):
    gate = AdmissionGate(1, 0)
    monkeypatch.setattr(mgr, '_ENROLL_GATE', gate)
    assert gate.try_admit()                                            # somebody else is running
    started = time.monotonic()
    res = _post(client, _body())
    assert res.status_code == 429 and res.json() == {'detail': 'face analysis busy'}
    assert time.monotonic() - started < 2
    gate.leave()
    assert _post(client, _body()).status_code == 200
    assert gate.admitted == 0


def test_invalid_requests_do_not_leak_slots(monkeypatch, client):
    gate = AdmissionGate(1, 0)
    monkeypatch.setattr(mgr, '_ENROLL_GATE', gate)
    for payload in ({}, {'image_b64': 'AAAA', 'expected_pose': 'front'}):
        assert _post(client, payload).status_code == 400
    assert gate.admitted == 0 and _post(client, _body()).status_code == 200


def test_waiting_too_long_for_a_turn_is_503(monkeypatch, client):
    gate = AdmissionGate(1, 2)
    monkeypatch.setattr(mgr, '_ENROLL_GATE', gate)
    monkeypatch.setattr(mgr.settings, 'LPR_FACE_ENROLL_WAIT_SECONDS', 0.5)
    assert gate.try_admit() and gate.acquire_turn(None)                # the turn is taken
    res = _post(client, _body())
    assert res.status_code == 503 and res.json() == {'detail': 'face analysis timed out'}
    assert gate.admitted == 1                                          # only the manual one is left
    gate.release_turn()
    gate.leave()


def test_a_request_whose_deadline_passed_at_its_turn_is_dropped_without_analysis():
    detector = FakeDetector([_face()])
    mgr_service = _service(detector)
    gate = AdmissionGate(1, 2)
    assert gate.try_admit()
    original, mgr._ENROLL_SERVICE = mgr._ENROLL_SERVICE, mgr_service
    try:
        with pytest.raises(HTTPException) as err:
            mgr._run_enroll_analysis(_jpeg(), 'front', gate, time.monotonic() - 1)
    finally:
        mgr._ENROLL_SERVICE = original
    assert err.value.status_code == 503 and detector.calls == [] and not mgr_service.loaded
    assert gate.admitted == 0
    assert gate.acquire_turn(0)                                        # the turn was given back too


def test_concurrent_requests_are_bounded_and_status_keeps_answering(monkeypatch):
    entered, release = threading.Event(), threading.Event()

    class SlowDetector(FakeDetector):
        def detect(self, image_bgr, min_score=0.5):
            entered.set()
            assert release.wait(20)
            return super().detect(image_bgr, min_score)

    monkeypatch.setattr(mgr, 'SECRET', SECRET)
    monkeypatch.setattr(mgr, 'ALLOW_NO_SECRET', False)
    monkeypatch.setattr(mgr, '_ENROLL_SERVICE', _service(SlowDetector([_face()])))
    gate = AdmissionGate(1, 2)
    monkeypatch.setattr(mgr, '_ENROLL_GATE', gate)
    results, lock = [], threading.Lock()

    def fire():
        res = _post(TestClient(mgr.APP), _body())
        with lock:
            results.append(res.status_code)

    threads = [threading.Thread(target=fire) for _ in range(8)]
    for t in threads:
        t.start()
    try:
        assert entered.wait(10)
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:                              # the 5 refused ones answer at once
            with lock:
                if results.count(429) == 5:
                    break
            time.sleep(0.05)
        status_client = TestClient(mgr.APP)
        for _ in range(5):
            started = time.monotonic()
            assert status_client.get('/status', headers=AUTH).status_code == 200
            assert time.monotonic() - started < 2
        assert gate.admitted == 3                                       # 1 running + 2 waiting
    finally:
        release.set()
        for t in threads:
            t.join(timeout=30)
    assert sorted(results) == [200, 200, 200, 429, 429, 429, 429, 429]
    assert gate.admitted == 0


def test_a_load_slower_than_the_request_budget_is_503_but_finishes_for_the_next_one(monkeypatch):
    gate_open = threading.Event()
    loads = []

    def slow_detector():
        loads.append(1)
        assert gate_open.wait(20)
        return FakeDetector([_face()])

    service = FaceEnrollmentService(slow_detector, lambda: AdaFaceEmbedder(FakeEmbedderSession()), use_timer=False)
    gate = AdmissionGate(1, 2)
    monkeypatch.setattr(mgr, 'SECRET', SECRET)
    monkeypatch.setattr(mgr, 'ALLOW_NO_SECRET', False)
    monkeypatch.setattr(mgr, '_ENROLL_SERVICE', service)
    monkeypatch.setattr(mgr, '_ENROLL_GATE', gate)
    monkeypatch.setattr(mgr.settings, 'LPR_FACE_ENROLL_REQUEST_BUDGET_SECONDS', 1.0)
    client = TestClient(mgr.APP)
    started = time.monotonic()
    first = _post(client, _body())
    assert first.status_code == 503 and first.json() == {'detail': 'face analysis timed out'}
    assert time.monotonic() - started < 5
    gate_open.set()                                                     # the load completes in the background
    deadline = time.monotonic() + 10
    while gate.admitted and time.monotonic() < deadline:
        time.sleep(0.05)
    assert gate.admitted == 0 and service.loaded
    monkeypatch.setattr(mgr.settings, 'LPR_FACE_ENROLL_REQUEST_BUDGET_SECONDS', 25.0)
    assert _post(client, _body()).status_code == 200
    assert len(loads) == 1 and service.loads == 1                       # not discarded, not repeated
