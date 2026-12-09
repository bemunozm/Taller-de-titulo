"""Model-weight resolution and ONNX Runtime sessions for the face module.

Rules of this module (they exist on purpose):

* The weights are NEVER part of the repo and NEVER downloaded by code. They are read from a
  directory (`LPR_FACE_MODELS_DIR`). A missing directory/file raises `FaceModelsUnavailable`
  with the exact path that was looked up.
* `onnxruntime` is imported lazily, inside `create_session`. The LPR CI installs only
  `requirements-ci.txt` (no onnxruntime), so importing `lpr.face` must never import it.
* Thread count is bounded explicitly (`intra_op_num_threads`, `inter_op_num_threads=1`,
  CPU provider only), following `lpr/ocr/fast_ocr_adapter.py`: without a cap each session opens
  a pool the size of the machine and several cameras in one process oversubscribe the CPU.
"""
import hashlib
import logging
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Optional, Union

DEFAULT_DETECTOR_FILE = 'scrfd_10g_bnkps.onnx'
DEFAULT_EMBEDDER_FILE = 'adaface_ir101_webface12m.onnx'

# Weights are hashed in blocks (they are large; never read whole into memory).
_HASH_BLOCK_BYTES = 1024 * 1024
# Labels whose "weights were not verified" notice was already logged (one notice per process).
_unverified_logged: set = set()
_unverified_lock = threading.Lock()


class FaceModelsUnavailable(RuntimeError):
    """The face weights (or ONNX Runtime) are not available. Never triggers a download."""


@dataclass(frozen=True)
class FaceModelPaths:
    detector: Path
    embedder: Path


def _resolve_dir(models_dir: Optional[Union[str, Path]]) -> Path:
    if models_dir is None:
        from lpr.settings import settings
        models_dir = settings.LPR_FACE_MODELS_DIR
    if not str(models_dir).strip():
        raise FaceModelsUnavailable('LPR_FACE_MODELS_DIR is not set: point it to the directory with the '
                                    'face ONNX weights (they are never downloaded)')
    directory = Path(models_dir)
    if not directory.is_dir():
        raise FaceModelsUnavailable(f'face models directory not found: {directory}')
    return directory


def _resolve_file(label: str, directory: Path, name: str) -> Path:
    path = directory / name
    if not path.is_file():
        raise FaceModelsUnavailable(f'face {label} weights not found: {path} (never downloaded: '
                                    'place the ONNX file there)')
    return path


def file_sha256(path: Path) -> str:
    """sha256 (lowercase hex) of a file, read in blocks."""
    digest = hashlib.sha256()
    with path.open('rb') as handle:
        for block in iter(lambda: handle.read(_HASH_BLOCK_BYTES), b''):
            digest.update(block)
    return digest.hexdigest()


def verify_weights_sha256(label: str, path: Path, expected: Optional[str]) -> None:
    """Check `path` against the configured sha256 (`LPR_FACE_*_SHA256`).

    Empty/unset = not verified: ONE notice per label in the log. A configured value that does not
    match the file (or is not a sha256) raises `FaceModelsUnavailable`: the face module stays off
    (the worker keeps running). Called once per weights load, so the file is hashed once.
    """
    wanted = (expected or '').strip().lower()
    if not wanted:
        with _unverified_lock:
            first = label not in _unverified_logged
            _unverified_logged.add(label)
        if first:
            logging.warning('[FACE] %s weights were NOT verified (LPR_FACE_%s_SHA256 is empty): %s',
                            label, label.upper(), path)
        return
    if len(wanted) != 64 or any(ch not in '0123456789abcdef' for ch in wanted):
        raise FaceModelsUnavailable(f'LPR_FACE_{label.upper()}_SHA256 is not a sha256 (64 hex characters)')
    actual = file_sha256(path)
    if actual != wanted:
        raise FaceModelsUnavailable(f'face {label} weights do not match LPR_FACE_{label.upper()}_SHA256 '
                                    f'({path}: got {actual}); the face module stays off')


def resolve_detector_path(models_dir: Optional[Union[str, Path]] = None,
                          detector_file: Optional[str] = None,
                          sha256: Optional[str] = None) -> Path:
    """Path of the SCRFD weights (defaults: `LPR_FACE_*` settings), checked against the optional
    `LPR_FACE_DETECTOR_SHA256`. Raises `FaceModelsUnavailable`."""
    from lpr.settings import settings
    if detector_file is None:
        detector_file = settings.LPR_FACE_DETECTOR_FILE
    if sha256 is None:
        sha256 = settings.LPR_FACE_DETECTOR_SHA256
    path = _resolve_file('detector', _resolve_dir(models_dir), detector_file)
    verify_weights_sha256('detector', path, sha256)
    return path


def resolve_embedder_path(models_dir: Optional[Union[str, Path]] = None,
                          embedder_file: Optional[str] = None,
                          sha256: Optional[str] = None) -> Path:
    """Path of the AdaFace weights (defaults: `LPR_FACE_*` settings), checked against the optional
    `LPR_FACE_EMBEDDER_SHA256`. Raises `FaceModelsUnavailable`."""
    from lpr.settings import settings
    if embedder_file is None:
        embedder_file = settings.LPR_FACE_EMBEDDER_FILE
    if sha256 is None:
        sha256 = settings.LPR_FACE_EMBEDDER_SHA256
    path = _resolve_file('embedder', _resolve_dir(models_dir), embedder_file)
    verify_weights_sha256('embedder', path, sha256)
    return path


def resolve_model_paths(models_dir: Optional[Union[str, Path]] = None,
                        detector_file: Optional[str] = None,
                        embedder_file: Optional[str] = None) -> FaceModelPaths:
    """Resolve and check BOTH weight files. Arguments default to the `LPR_FACE_*` settings."""
    return FaceModelPaths(detector=resolve_detector_path(models_dir, detector_file),
                          embedder=resolve_embedder_path(models_dir, embedder_file))


def create_session(path: Union[str, Path], threads: Optional[int] = None) -> Any:
    """ONNX Runtime session on CPU with bounded threads. `threads=None` -> `LPR_FACE_THREADS`."""
    file = Path(path)
    if not file.is_file():
        raise FaceModelsUnavailable(f'face model not found: {file}')
    if threads is None:
        from lpr.settings import settings
        threads = int(settings.LPR_FACE_THREADS)
    try:
        import onnxruntime as ort
    except ImportError as exc:  # pragma: no cover - depends on the environment
        raise FaceModelsUnavailable('onnxruntime is not installed (it is part of lpr/requirements.txt)') from exc
    options = ort.SessionOptions()
    options.intra_op_num_threads = max(1, int(threads))
    options.inter_op_num_threads = 1
    try:
        return ort.InferenceSession(str(file), sess_options=options, providers=['CPUExecutionProvider'])
    except Exception as exc:
        raise FaceModelsUnavailable(f'could not load face model {file}: {exc}') from exc
