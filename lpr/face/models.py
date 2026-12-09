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
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Optional, Union

DEFAULT_DETECTOR_FILE = 'scrfd_10g_bnkps.onnx'
DEFAULT_EMBEDDER_FILE = 'adaface_ir101_webface12m.onnx'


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


def resolve_detector_path(models_dir: Optional[Union[str, Path]] = None,
                          detector_file: Optional[str] = None) -> Path:
    """Path of the SCRFD weights (defaults: `LPR_FACE_*` settings). Raises `FaceModelsUnavailable`."""
    if detector_file is None:
        from lpr.settings import settings
        detector_file = settings.LPR_FACE_DETECTOR_FILE
    return _resolve_file('detector', _resolve_dir(models_dir), detector_file)


def resolve_embedder_path(models_dir: Optional[Union[str, Path]] = None,
                          embedder_file: Optional[str] = None) -> Path:
    """Path of the AdaFace weights (defaults: `LPR_FACE_*` settings). Raises `FaceModelsUnavailable`."""
    if embedder_file is None:
        from lpr.settings import settings
        embedder_file = settings.LPR_FACE_EMBEDDER_FILE
    return _resolve_file('embedder', _resolve_dir(models_dir), embedder_file)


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
