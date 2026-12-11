"""1:N face matching against an in-memory gallery, deciding PER PERSON from N frame vectors.

Per frame the cosine similarity to every identity is the best of that identity's vectors; the
frame's top-1 is the identity with the highest similarity and the second is the best OTHER identity.
A person is identified only if ALL of these hold (each over the frames given):

  (a) a strict majority of the frames agree on the same top-1 identity,
  (b) the mean similarity of that winner (over ALL frames) >= `threshold`,
  (c) the mean margin of that winner over the best other identity (over ALL frames) >= `min_margin`.

Otherwise `identity_id` is None and `reason` says which condition failed (`candidate_id`, `score`
and `margin` still describe the best candidate, to help calibration).

DEFAULTS ARE CONSERVATIVE AND NOT CALIBRATED: `DEFAULT_THRESHOLD` / `DEFAULT_MIN_MARGIN` are
starting points for AdaFace-R100 cosine on low-resolution surveillance faces. They must be tuned
with genuine/impostor pairs measured on the real camera before any decision depends on them.
With a single enrolled identity there is no competitor: its margin is measured against
`NO_COMPETITOR_SIMILARITY`.
"""
from collections import Counter
from dataclasses import dataclass
from typing import Dict, List, Mapping, Optional, Sequence

import numpy as np

DEFAULT_THRESHOLD = 0.45
DEFAULT_MIN_MARGIN = 0.08
NO_COMPETITOR_SIMILARITY = 0.0

REASON_IDENTIFIED = 'identified'
REASON_EMPTY_GALLERY = 'empty_gallery'
REASON_NO_FRAMES = 'no_frames'
REASON_NO_MAJORITY = 'no_majority'
REASON_LOW_SCORE = 'low_score'
REASON_LOW_MARGIN = 'low_margin'


@dataclass(frozen=True)
class MatchResult:
    identity_id: Optional[str]
    score: float
    margin: float
    votes: int
    frames: int
    candidate_id: Optional[str] = None
    reason: str = REASON_NO_FRAMES


def _normalize(vectors: np.ndarray) -> np.ndarray:
    arr = np.atleast_2d(np.asarray(vectors, dtype=np.float32))
    return arr / np.maximum(np.linalg.norm(arr, axis=1, keepdims=True), 1e-12)


class FaceGallery:
    """`identity_id -> (n, d) matrix of L2-normalized vectors`."""

    def __init__(self) -> None:
        self._vectors: Dict[str, np.ndarray] = {}

    @classmethod
    def from_mapping(cls, mapping: Mapping[str, np.ndarray]) -> 'FaceGallery':
        gallery = cls()
        for identity_id, vectors in mapping.items():
            gallery.add(identity_id, vectors)
        return gallery

    def add(self, identity_id: str, vectors: np.ndarray) -> None:
        new = _normalize(vectors)
        if new.shape[0] == 0:
            return
        old = self._vectors.get(identity_id)
        if old is not None and old.shape[1] != new.shape[1]:
            raise ValueError(f'dimension mismatch for {identity_id!r}: {old.shape[1]} vs {new.shape[1]}')
        self._vectors[identity_id] = new if old is None else np.vstack([old, new])

    @property
    def identities(self) -> List[str]:
        return list(self._vectors)

    def __len__(self) -> int:
        return len(self._vectors)

    def vectors_of(self, identity_id: str) -> np.ndarray:
        """`(n, d)` L2-normalized vectors of one identity (a copy; KeyError if unknown)."""
        return self._vectors[identity_id].copy()

    def similarities(self, vectors: np.ndarray) -> np.ndarray:
        """(frames, identities) cosine similarity, the best vector of each identity. Columns follow `identities`."""
        queries = _normalize(vectors)
        columns = [(queries @ matrix.T).max(axis=1) for matrix in self._vectors.values()]
        return np.stack(columns, axis=1)


class FaceMatcher:
    def __init__(self, gallery: FaceGallery, threshold: float = DEFAULT_THRESHOLD,
                 min_margin: float = DEFAULT_MIN_MARGIN):
        self.gallery = gallery
        self.threshold = float(threshold)
        self.min_margin = float(min_margin)

    def match(self, vectors: Sequence[Sequence[float]]) -> MatchResult:
        """Decide for ONE person from the vectors of its best frames."""
        queries = np.asarray(vectors, dtype=np.float32)
        frames = 0 if queries.size == 0 else int(np.atleast_2d(queries).shape[0])
        if frames == 0:
            return MatchResult(None, 0.0, 0.0, 0, 0, None, REASON_NO_FRAMES)
        if len(self.gallery) == 0:
            return MatchResult(None, 0.0, 0.0, 0, frames, None, REASON_EMPTY_GALLERY)
        ids = self.gallery.identities
        sims = self.gallery.similarities(queries)                      # (frames, identities)
        top1 = sims.argmax(axis=1)
        votes = Counter(int(i) for i in top1)
        best_votes = max(votes.values())
        # Tie in votes: the identity with the higher mean similarity over all frames.
        leaders = [i for i, v in votes.items() if v == best_votes]
        winner = max(leaders, key=lambda i: float(sims[:, i].mean()))
        if sims.shape[1] > 1:
            others = np.delete(sims, winner, axis=1).max(axis=1)
        else:
            others = np.full(frames, NO_COMPETITOR_SIMILARITY, dtype=np.float32)
        score = float(sims[:, winner].mean())
        margin = float((sims[:, winner] - others).mean())
        result = dict(score=score, margin=margin, votes=best_votes, frames=frames, candidate_id=ids[winner])
        if best_votes * 2 <= frames:
            return MatchResult(None, reason=REASON_NO_MAJORITY, **result)
        if score < self.threshold:
            return MatchResult(None, reason=REASON_LOW_SCORE, **result)
        if margin < self.min_margin:
            return MatchResult(None, reason=REASON_LOW_MARGIN, **result)
        return MatchResult(ids[winner], reason=REASON_IDENTIFIED, **result)
