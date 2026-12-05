"""Fotos de evidencia: HD (resolución nativa, JPEG calidad 90), resguardo de tamaño compartido y
contrato de ingesta con el backend (`contracts/media-storage.json`).

Las cuatro imágenes (recorte y cuadro completo de la patente, anomalía y paso peatonal) pasan por
`encode_evidence_b64`; el POST de patentes lleva `meta.full_frame_jpeg_b64` y ya NO `full_frame_path`.
"""
import base64
import json
from pathlib import Path

import cv2
import numpy as np
import pytest
from PIL import Image

from lpr.api import client
from lpr.utils import images
from lpr.utils.images import MAX_IMAGE_B64_CHARS, encode_evidence_b64

CONTRACT = json.loads((Path(__file__).resolve().parents[2] / 'contracts' / 'media-storage.json')
                      .read_text(encoding='utf-8'))
PLATE_URL = 'http://backend.test/api/v1/detections/plates'


def _decode(b64):
    return cv2.imdecode(np.frombuffer(base64.b64decode(b64), np.uint8), cv2.IMREAD_COLOR)


def _hd_frame():
    """1080p con ruido suave: pesa distinto a cada calidad, así que cada escalón se distingue."""
    rng = np.random.default_rng(7)
    xs = np.linspace(0, 255, 1920, dtype=np.uint8)
    base = np.repeat(np.tile(xs, (1080, 1))[:, :, None], 3, axis=2).astype(np.int16)
    return np.clip(base + rng.integers(-12, 12, base.shape, dtype=np.int16), 0, 255).astype(np.uint8)


@pytest.fixture
def qualities(monkeypatch):
    """Registra (calidad, alto, ancho) de cada codificación JPEG real."""
    seen = []
    real = images._jpeg_bytes

    def spy(bgr, quality):
        seen.append((quality, bgr.shape[0], bgr.shape[1]))
        return real(bgr, quality)

    monkeypatch.setattr(images, '_jpeg_bytes', spy)
    return seen


# --- encode_evidence_b64 -------------------------------------------------------

def test_default_is_native_resolution_quality_90_one_encode(qualities):
    frame = _hd_frame()
    b64 = encode_evidence_b64(frame, 'test')
    assert b64.startswith('/9j/') and not b64.startswith('data:')
    assert _decode(b64).shape == frame.shape                      # resolución nativa
    assert qualities == [(90, 1080, 1920)]                         # una sola codificación, q90


def test_quality_comes_from_the_setting(qualities, monkeypatch):
    from lpr.settings import settings
    monkeypatch.setattr(settings, 'LPR_EVIDENCE_JPEG_QUALITY', 95)
    encode_evidence_b64(_hd_frame(), 'test')
    assert qualities[0][0] == 95


def test_setting_default_is_90():
    from lpr.settings import Settings
    assert Settings.model_fields['LPR_EVIDENCE_JPEG_QUALITY'].default == 90 == images.EVIDENCE_JPEG_QUALITY


def test_pil_crop_is_sent_as_is_without_rescaling(qualities):
    crop = Image.fromarray(np.full((37, 121, 3), 200, dtype=np.uint8))
    b64 = encode_evidence_b64(crop, 'recorte')
    assert _decode(b64).shape[:2] == (37, 121)
    assert qualities == [(90, 37, 121)]


def test_pil_crop_keeps_its_colors():
    crop = Image.fromarray(np.full((40, 80, 3), (250, 10, 10), dtype=np.uint8))     # rojo en RGB
    b, g, r = (int(v) for v in _decode(encode_evidence_b64(crop, 'recorte'))[20, 40])
    assert r > 200 and b < 60 and g < 60                                              # OpenCV decodifica BGR


def test_backend_cap_constant_is_below_the_contract_limit():
    assert 'caracteres' in CONTRACT['ingest']['imageRules'] and '3.000.000' in CONTRACT['ingest']['imageRules']
    assert 2_000_000 < MAX_IMAGE_B64_CHARS < 3_000_000


def test_over_the_cap_lowers_quality_before_resolution(qualities, monkeypatch):
    frame = _hd_frame()
    native = encode_evidence_b64(frame, 'test')
    del qualities[:]
    b64 = encode_evidence_b64(frame, 'test', max_chars=len(native) - 1)
    assert len(b64) <= len(native) - 1
    assert _decode(b64).shape == frame.shape                       # misma resolución
    assert [q for q, _, _ in qualities][:2] == [90, 85]            # bajó la calidad, escalón a escalón
    assert all((h, w) == (1080, 1920) for _, h, w in qualities)


def test_resolution_is_reduced_only_if_no_quality_fits(qualities):
    frame = _hd_frame()
    floor = encode_evidence_b64(frame, 'test', quality=70)
    del qualities[:]
    b64 = encode_evidence_b64(frame, 'test', max_chars=len(floor) - 1)
    assert b64 is not None and len(b64) <= len(floor) - 1
    h, w = _decode(b64).shape[:2]
    assert w < 1920 and h < 1080 and abs(w / h - 1920 / 1080) < 0.02   # mismo aspecto
    assert [(h, w) for _, h, w in qualities[:4]] == [(1080, 1920)] * 4   # antes probó todas las calidades nativas


def test_no_photo_if_not_even_the_reduced_one_fits(caplog):
    with caplog.at_level('WARNING'):
        assert encode_evidence_b64(_hd_frame(), 'el paso', max_chars=10) is None
    assert any('sin foto' in r.getMessage() for r in caplog.records)


# --- POST de patentes (contrato) -----------------------------------------------

class _Post:
    def __init__(self, statuses):
        self.statuses, self.calls = list(statuses), []

    def __call__(self, url, json=None, headers=None, timeout=None, allow_redirects=True):
        self.calls.append(json)
        status = self.statuses.pop(0) if len(self.statuses) > 1 else self.statuses[0]
        return type('R', (), {'status_code': status})()


@pytest.fixture
def post(monkeypatch):
    def make(statuses):
        fake = _Post(statuses)
        monkeypatch.setattr(client.requests, 'post', fake)
        return fake

    monkeypatch.setattr(client.time, 'sleep', lambda _s: None)
    monkeypatch.setattr(client.settings, 'LPR_SERVICE_API_KEY', 'k')
    monkeypatch.setattr(client, '_image_fallback_warned', set())
    return make


def _plate_payload(with_images=True):
    meta = {'bbox': [1, 2, 3, 4], 'direction': 'entry', 'direction_source': 'line'}
    if with_images:
        meta['snapshot_jpeg_b64'] = '/9j/CROP'
        meta['full_frame_jpeg_b64'] = '/9j/FRAME'
    return {'cameraId': 'cam-1', 'plate': 'BBCD12', 'plate_raw': 'BBCD12', 'det_confidence': 0.9,
            'ocr_confidence': 0.9, 'detectionTimestamp': 1, 'full_frame_path': '/viejo/ruta.jpg', 'meta': meta}


def test_plate_post_carries_the_full_frame_and_never_the_path(post):
    fake = post([201])
    assert client.post_event('http://backend.test/api/v1', _plate_payload(), dry_run=False) == 201
    (dto,) = fake.calls
    assert dto['meta']['full_frame_jpeg_b64'] == '/9j/FRAME' and dto['meta']['snapshot_jpeg_b64'] == '/9j/CROP'
    assert 'full_frame_path' not in dto
    assert 'full_frame_path' in CONTRACT['ingest']['plate'] and 'meta.full_frame_jpeg_b64' in CONTRACT['ingest']['plate']


def test_dry_run_log_does_not_dump_either_photo(post, caplog):
    with caplog.at_level('INFO'):
        client.post_event(PLATE_URL, _plate_payload(), dry_run=True)
    logged = ' '.join(r.getMessage() for r in caplog.records)
    assert 'DRY RUN' in logged and '/9j/' not in logged and 'BBCD12' not in logged


def test_old_backend_400_retries_once_without_the_full_frame_and_warns_once(post, caplog):
    """Un backend sin actualizar rechaza con 400 la clave desconocida: la patente NO se pierde."""
    fake = post([400, 201, 400, 201])
    with caplog.at_level('INFO'):
        assert client.post_event(PLATE_URL, _plate_payload(), dry_run=False) == 201
        assert client.post_event(PLATE_URL, _plate_payload(), dry_run=False) == 201
    assert len(fake.calls) == 4
    assert 'full_frame_jpeg_b64' in fake.calls[0]['meta'] and 'full_frame_jpeg_b64' not in fake.calls[1]['meta']
    assert fake.calls[1]['meta']['snapshot_jpeg_b64'] == '/9j/CROP'    # el recorte se conserva
    assert fake.calls[1]['plate'] == 'BBCD12'
    warnings = [r for r in caplog.records if r.levelname == 'WARNING' and 'rechazó' in r.getMessage()]
    assert len(warnings) == 1                                          # avisa UNA vez


def test_if_still_rejected_the_crop_is_dropped_too_and_the_record_goes_out(post):
    fake = post([400, 400, 201])
    assert client.post_event(PLATE_URL, _plate_payload(), dry_run=False) == 201
    assert len(fake.calls) == 3
    assert 'snapshot_jpeg_b64' not in fake.calls[2]['meta'] and 'full_frame_jpeg_b64' not in fake.calls[2]['meta']
    assert fake.calls[2]['meta']['bbox'] == [1, 2, 3, 4]


def test_413_also_degrades(post):
    fake = post([413, 201])
    assert client.post_event(PLATE_URL, _plate_payload(), dry_run=False) == 201 and len(fake.calls) == 2


def test_a_400_without_images_is_not_retried(post):
    fake = post([400])
    assert client.post_event(PLATE_URL, _plate_payload(with_images=False), dry_run=False) == 400
    assert len(fake.calls) == 1


@pytest.mark.parametrize('status', [200, 201, 401, 403, 500])
def test_other_statuses_never_trigger_the_fallback(post, status):
    fake = post([status])
    assert client.post_event(PLATE_URL, _plate_payload(), dry_run=False) == status
    assert len(fake.calls) == 1


def test_dedupe_follows_the_final_status_after_the_retries(post):
    post([400, 400, 400])
    assert not client.consumes_dedupe(client.post_event(PLATE_URL, _plate_payload(), dry_run=False))


def test_plate_post_keys_are_closed(post):
    """El backend rechaza claves desconocidas: solo las del contrato (sin full_frame_path)."""
    fake = post([201])
    client.post_event(PLATE_URL, _plate_payload(), dry_run=False)
    assert set(fake.calls[0]) <= {'cameraId', 'plate', 'plate_raw', 'det_confidence', 'ocr_confidence',
                                  'detectionTimestamp', 'meta'}
