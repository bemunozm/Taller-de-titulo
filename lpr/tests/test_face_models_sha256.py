"""Optional sha256 check of the face weights (`LPR_FACE_*_SHA256`). No real weights: tiny files."""
import hashlib
import logging

import pytest

from lpr.face import models
from lpr.face.models import FaceModelsUnavailable, resolve_detector_path, resolve_embedder_path

PAYLOAD = b'not-really-onnx' * 1000


@pytest.fixture(autouse=True)
def _fresh_notice():
    models._unverified_logged.clear()
    yield
    models._unverified_logged.clear()


@pytest.fixture
def weights(tmp_path):
    (tmp_path / 'det.onnx').write_bytes(PAYLOAD)
    (tmp_path / 'emb.onnx').write_bytes(PAYLOAD)
    return tmp_path


def _sha(data: bytes = PAYLOAD) -> str:
    return hashlib.sha256(data).hexdigest()


def test_matching_hash_resolves_for_both_files(weights):
    assert resolve_detector_path(weights, 'det.onnx', sha256=_sha()) == weights / 'det.onnx'
    assert resolve_embedder_path(weights, 'emb.onnx', sha256=_sha().upper()) == weights / 'emb.onnx'


def test_mismatching_hash_turns_the_module_off(weights):
    with pytest.raises(FaceModelsUnavailable, match='do not match'):
        resolve_detector_path(weights, 'det.onnx', sha256=_sha(b'other'))
    with pytest.raises(FaceModelsUnavailable, match='do not match'):
        resolve_embedder_path(weights, 'emb.onnx', sha256=_sha(b'other'))


def test_malformed_hash_is_rejected_not_ignored(weights):
    with pytest.raises(FaceModelsUnavailable, match='not a sha256'):
        resolve_detector_path(weights, 'det.onnx', sha256='abc123')


def test_empty_hash_does_not_verify_and_warns_only_once(weights, caplog):
    with caplog.at_level(logging.WARNING):
        for _ in range(3):
            assert resolve_detector_path(weights, 'det.onnx', sha256='') == weights / 'det.onnx'
    assert len([r for r in caplog.records if 'NOT verified' in r.getMessage()]) == 1


def test_hash_is_computed_in_blocks_once_per_load(weights, monkeypatch):
    monkeypatch.setattr(models, '_HASH_BLOCK_BYTES', 1000)
    calls = []
    real = models.file_sha256
    monkeypatch.setattr(models, 'file_sha256', lambda p: calls.append(p) or real(p))
    resolve_detector_path(weights, 'det.onnx', sha256=_sha())
    assert calls == [weights / 'det.onnx']


def test_settings_defaults_are_empty_and_are_used(weights, monkeypatch):
    from lpr.settings import settings
    assert settings.LPR_FACE_DETECTOR_SHA256 == ''
    monkeypatch.setattr(settings, 'LPR_FACE_DETECTOR_SHA256', _sha(b'other'))
    with pytest.raises(FaceModelsUnavailable):
        resolve_detector_path(weights, 'det.onnx')
