"""Best-shot collector and model loading (`lpr/face/best_shot.py`, `lpr/face/models.py`)."""
import os
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

from lpr.face import models
from lpr.face.best_shot import BestShotCollector, FaceCandidate

REPO_ROOT = Path(__file__).resolve().parents[2]


def cand(t: float, q: float) -> FaceCandidate:
    return FaceCandidate(aligned=np.zeros((112, 112, 3), np.uint8), quality=q, timestamp=t, box=(0, 0, 10, 10))


# ----------------------------------------------------------------------------
# best shots
# ----------------------------------------------------------------------------
def test_keeps_the_k_best_by_quality():
    c = BestShotCollector(k=3, min_separation_s=0.2)
    for i, q in enumerate([0.2, 0.9, 0.4, 0.8, 0.1, 0.7]):
        c.offer(1, cand(i * 0.5, q))
    assert [s.quality for s in c.finish(1)] == [0.9, 0.8, 0.7]


def test_offer_reports_whether_the_candidate_was_kept():
    c = BestShotCollector(k=2, min_separation_s=0.2)
    assert c.offer(1, cand(0.0, 0.5)) and c.offer(1, cand(1.0, 0.6))
    assert not c.offer(1, cand(2.0, 0.1))          # worse than both
    assert c.offer(1, cand(3.0, 0.9))


def test_respects_the_minimum_temporal_separation():
    c = BestShotCollector(k=5, min_separation_s=0.2)
    assert c.offer(1, cand(1.00, 0.50))
    assert not c.offer(1, cand(1.10, 0.40))        # too close and worse: dropped
    assert c.offer(1, cand(1.15, 0.90))            # too close but better: replaces the 1.00 one
    assert c.offer(1, cand(1.40, 0.30))            # far enough from 1.15
    kept = c.finish(1)
    assert [(round(s.timestamp, 2), s.quality) for s in kept] == [(1.15, 0.9), (1.4, 0.3)]
    gaps = sorted(s.timestamp for s in kept)
    assert all(b - a >= 0.2 for a, b in zip(gaps, gaps[1:]))


def test_finish_frees_the_track_and_unknown_ids_are_empty():
    c = BestShotCollector()
    c.offer(7, cand(0.0, 0.5))
    assert 7 in c and len(c) == 1
    assert len(c.finish(7)) == 1
    assert 7 not in c and len(c) == 0
    assert c.finish(7) == [] and c.finish(99) == []


def test_tracks_are_independent():
    c = BestShotCollector(k=1)
    c.offer(1, cand(0.0, 0.3))
    c.offer(2, cand(0.0, 0.8))
    assert c.finish(1)[0].quality == 0.3 and c.finish(2)[0].quality == 0.8


def test_idle_tracks_expire_and_touch_keeps_them_alive():
    c = BestShotCollector(idle_expiry_s=5.0)
    c.offer(1, cand(0.0, 0.5))
    c.offer(2, cand(0.0, 0.6))
    c.touch(2, 4.0)
    expired = c.expire(6.0)
    assert [t for t, _ in expired] == [1] and len(expired[0][1]) == 1
    assert 1 not in c and 2 in c
    assert [t for t, _ in c.expire(10.5)] == [2] and len(c) == 0


def test_live_tracks_are_capped_and_the_oldest_is_handed_back():
    c = BestShotCollector(max_tracks=2, idle_expiry_s=100.0)
    c.offer(1, cand(0.0, 0.5))
    c.offer(2, cand(1.0, 0.5))
    c.offer(3, cand(2.0, 0.5))
    assert len(c) == 2 and 1 not in c
    out = c.expire(2.0)
    assert [t for t, _ in out] == [1] and out[0][1][0].quality == 0.5
    assert c.expire(2.0) == []                      # delivered once


def test_finish_all_returns_everything_and_empties():
    c = BestShotCollector()
    c.offer(1, cand(0.0, 0.5))
    c.offer(2, cand(0.0, 0.5))
    assert sorted(t for t, _ in c.finish_all()) == [1, 2] and len(c) == 0


def test_invalid_parameters_are_rejected():
    with pytest.raises(ValueError):
        BestShotCollector(k=0)


# ----------------------------------------------------------------------------
# models
# ----------------------------------------------------------------------------
def test_unset_or_missing_models_dir_raises(tmp_path):
    with pytest.raises(models.FaceModelsUnavailable, match='LPR_FACE_MODELS_DIR'):
        models.resolve_model_paths('', 'a.onnx', 'b.onnx')
    with pytest.raises(models.FaceModelsUnavailable, match='directory not found'):
        models.resolve_model_paths(tmp_path / 'nope', 'a.onnx', 'b.onnx')


def test_missing_weight_file_names_the_path(tmp_path):
    (tmp_path / 'det.onnx').write_bytes(b'x')
    with pytest.raises(models.FaceModelsUnavailable, match='embedder weights not found'):
        models.resolve_model_paths(tmp_path, 'det.onnx', 'emb.onnx')
    with pytest.raises(models.FaceModelsUnavailable, match='detector weights not found'):
        models.resolve_detector_path(tmp_path, 'other.onnx')
    assert models.resolve_detector_path(tmp_path, 'det.onnx') == tmp_path / 'det.onnx'


def test_paths_default_to_the_settings(tmp_path, monkeypatch):
    from lpr.settings import settings
    (tmp_path / settings.LPR_FACE_DETECTOR_FILE).write_bytes(b'x')
    (tmp_path / settings.LPR_FACE_EMBEDDER_FILE).write_bytes(b'x')
    monkeypatch.setattr(settings, 'LPR_FACE_MODELS_DIR', str(tmp_path))
    paths = models.resolve_model_paths()
    assert paths.detector.name == 'scrfd_10g_bnkps.onnx' and paths.embedder.name == 'adaface_ir101_webface12m.onnx'


def test_default_settings_are_the_documented_ones():
    from lpr.settings import Settings
    s = Settings()
    assert (s.LPR_FACE_MODELS_DIR, s.LPR_FACE_THREADS, s.LPR_FACE_DETECTOR_SIZE) == ('', 1, 640)
    with pytest.raises(ValueError):
        Settings(LPR_FACE_DETECTOR_SIZE=650)          # not a multiple of 32


def test_missing_model_file_never_reaches_onnxruntime(tmp_path):
    with pytest.raises(models.FaceModelsUnavailable):
        models.create_session(tmp_path / 'missing.onnx', 1)


def test_session_uses_bounded_threads_and_cpu_provider(tmp_path, monkeypatch):
    weights = tmp_path / 'm.onnx'
    weights.write_bytes(b'x')
    seen = {}

    class Options:
        pass

    def session(path, sess_options, providers):
        seen.update(path=path, options=sess_options, providers=providers)
        return 'session'

    monkeypatch.setitem(sys.modules, 'onnxruntime',
                        SimpleNamespace(SessionOptions=Options, InferenceSession=session))
    assert models.create_session(weights, 3) == 'session'
    assert seen['options'].intra_op_num_threads == 3 and seen['options'].inter_op_num_threads == 1
    assert seen['providers'] == ['CPUExecutionProvider']


def test_importing_the_face_package_does_not_import_onnxruntime():
    code = ('import sys, lpr.face, lpr.face.models, lpr.face.detector, lpr.face.embedder, lpr.tools.face_replay; '
            'sys.exit(1 if "onnxruntime" in sys.modules else 0)')
    env = {**os.environ, 'PYTHONPATH': str(REPO_ROOT), 'LPR_ENV_FILE': str(REPO_ROOT / 'nonexistent.env')}
    done = subprocess.run([sys.executable, '-c', code], cwd=str(REPO_ROOT), env=env, capture_output=True, text=True)
    assert done.returncode == 0, done.stderr
