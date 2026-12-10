"""Face module of the Guardian (Phase 1: offline measurement only).

Chain: person (existing Guardian pipeline) -> SCRFD face + 5 landmarks -> alignment + quality
-> best shots per person -> AdaFace 512-d vector -> 1:N match with vote + threshold + margin.

Importing this package never imports onnxruntime (see `models.py`): the LPR CI does not install it.
"""
from lpr.face.align import ALIGNED_SIZE, ARCFACE_TEMPLATE, align_face, similarity_transform
from lpr.face.best_shot import BestShotCollector, FaceCandidate
from lpr.face.detector import FaceDetection, ScrfdDetector, load_detector, pick_face
from lpr.face.embedder import AdaFaceEmbedder, load_embedder
from lpr.face.matcher import FaceGallery, FaceMatcher, MatchResult
from lpr.face.models import FaceModelsUnavailable
from lpr.face.quality import FaceQuality, compute_quality

__all__ = [
    'ALIGNED_SIZE', 'ARCFACE_TEMPLATE', 'AdaFaceEmbedder', 'BestShotCollector', 'FaceCandidate',
    'FaceDetection', 'FaceGallery', 'FaceMatcher', 'FaceModelsUnavailable', 'FaceQuality',
    'MatchResult', 'ScrfdDetector', 'align_face', 'compute_quality', 'load_detector', 'load_embedder',
    'pick_face', 'similarity_transform',
]
