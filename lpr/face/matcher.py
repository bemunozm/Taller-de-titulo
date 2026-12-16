"""1:N face matching against an in-memory gallery, deciding PER PERSON from N frame vectors.

Per frame the cosine similarity to every identity is the best of that identity's vectors; the
frame's top-1 is the identity with the highest similarity and the second is the best OTHER identity.
A person is identified only if ALL of these hold (each over the frames given):

  (a) a strict majority of the frames agree on the same top-1 identity,
  (b) the mean similarity of that winner (over ALL frames) >= `threshold`,
  (c) the mean margin of that winner over the best other identity (over ALL frames) >= `min_margin`.

Otherwise `identity_id` is None and `reason` says which condition failed (`candidate_id`, `score`
and `margin` still describe the best candidate, to help calibration).

Three aggregations (`aggregation=`):
  * `topk` (the production default via `LPR_FACE_AGGREGATION`; `match()` itself defaults to `vote` for
    backward compatibility): each gallery person's similarity is the MEAN, over the K best frames by quality
    (`weights`; K = `topk`, 3; fewer frames = those there are, one frame = that frame), of the frame's
    similarity to that person (best vector of the person). Winner = best mean; score = its mean; margin =
    winner - best other person's mean; `votes` = how many of those K frames have the winner as own top-1.
    One bad crop among the K cannot drag the result and weak extra frames do not dilute it; there is NO
    majority rule (`no_majority` only exists for `vote`).
  * `vote` (the strict-majority rule above; the `match()` default): every frame votes on its own and one bad frame subtracts from the
    means in (b) and (c).
  * `mean`: the vectors of the frames are averaged (optionally weighted by quality), the mean is
    re-normalised and compared once against the gallery (best vector of each identity). A bad crop is
    diluted instead of subtracting, and there is no majority rule; (b) and (c) apply to that single
    comparison. `votes` then counts the frames whose own top-1 agrees with the winner (informative only).
`per_crop` gives the per-frame top-1 / top-2 (what the audit trail stores) for either aggregation.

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

AGGREGATION_VOTE = 'vote'
AGGREGATION_MEAN = 'mean'
AGGREGATION_TOPK = 'topk'
AGGREGATIONS = (AGGREGATION_VOTE, AGGREGATION_MEAN, AGGREGATION_TOPK)
DEFAULT_TOPK = 3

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


@dataclass(frozen=True)
class CropMatch:
    """What ONE aligned crop says on its own: its nearest identity and the best OTHER identity's similarity."""
    top1_id: Optional[str]
    top1: float
    top2: float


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

    def per_crop(self, vectors: Sequence[Sequence[float]]) -> List[CropMatch]:
        """Per-frame top-1 identity and similarity plus the best other identity's similarity (0.0 without a
        competitor). Empty for no frames or an empty gallery."""
        queries = np.asarray(vectors, dtype=np.float32)
        if queries.size == 0 or len(self.gallery) == 0:
            return []
        ids = self.gallery.identities
        sims = self.gallery.similarities(queries)
        out: List[CropMatch] = []
        for row in sims:
            order = np.argsort(-row)
            top2 = float(row[order[1]]) if len(order) > 1 else NO_COMPETITOR_SIMILARITY
            out.append(CropMatch(ids[int(order[0])], float(row[order[0]]), top2))
        return out

    def match(self, vectors: Sequence[Sequence[float]], weights: Optional[Sequence[float]] = None,
              aggregation: str = AGGREGATION_VOTE, topk: int = DEFAULT_TOPK) -> MatchResult:
        """Decide for ONE person from the vectors of its best frames. `weights` (one per frame, e.g. the crop
        quality) matter for `mean` (weights) and `topk` (which K frames); `topk` = K for `topk`."""
        if aggregation not in AGGREGATIONS:
            raise ValueError(f'aggregation must be one of {AGGREGATIONS}, got {aggregation!r}')
        queries = np.asarray(vectors, dtype=np.float32)
        frames = 0 if queries.size == 0 else int(np.atleast_2d(queries).shape[0])
        if frames == 0:
            return MatchResult(None, 0.0, 0.0, 0, 0, None, REASON_NO_FRAMES)
        if len(self.gallery) == 0:
            return MatchResult(None, 0.0, 0.0, 0, frames, None, REASON_EMPTY_GALLERY)
        if aggregation == AGGREGATION_TOPK:
            return self._match_topk(queries, weights, topk)
        if aggregation == AGGREGATION_MEAN:
            return self._match_mean(queries, weights)
        return self._match_vote(queries)

    def _match_topk(self, queries: np.ndarray, weights: Optional[Sequence[float]], topk: int) -> MatchResult:
        ids = self.gallery.identities
        queries = np.atleast_2d(queries)
        frames = queries.shape[0]
        if weights is None or len(weights) != frames:
            order = list(range(frames))                  # no quality given: the order of arrival
        else:
            w = np.nan_to_num(np.asarray(weights, dtype=np.float64), nan=-1.0)
            order = sorted(range(frames), key=lambda i: (-w[i], i))
        chosen = order[: max(1, int(topk))]
        sims = self.gallery.similarities(queries[chosen])            # (K, identities)
        means = sims.mean(axis=0)
        peaks = sims.max(axis=0)
        winner = max(range(len(ids)), key=lambda i: (float(means[i]), float(peaks[i])))
        others = float(np.delete(means, winner).max()) if len(ids) > 1 else NO_COMPETITOR_SIMILARITY
        score = float(means[winner])
        result = dict(score=score, margin=score - others, votes=int((sims.argmax(axis=1) == winner).sum()),
                      frames=frames, candidate_id=ids[winner])
        if score < self.threshold:
            return MatchResult(None, reason=REASON_LOW_SCORE, **result)
        if result['margin'] < self.min_margin:
            return MatchResult(None, reason=REASON_LOW_MARGIN, **result)
        return MatchResult(ids[winner], reason=REASON_IDENTIFIED, **result)

    def _match_mean(self, queries: np.ndarray, weights: Optional[Sequence[float]]) -> MatchResult:
        ids = self.gallery.identities
        units = _normalize(queries)
        frames = units.shape[0]
        if weights is None or len(weights) != frames:
            w = np.ones(frames, dtype=np.float64)
        else:
            w = np.clip(np.nan_to_num(np.asarray(weights, dtype=np.float64), nan=0.0), 1e-6, None)
        mean = (units.astype(np.float64) * w[:, None]).sum(axis=0) / w.sum()
        norm = float(np.linalg.norm(mean))
        if norm < 1e-6:                      # the frames cancel each other out: nothing to compare
            return MatchResult(None, 0.0, 0.0, 0, frames, None, REASON_LOW_SCORE)
        sims = self.gallery.similarities((mean / norm).astype(np.float32)[None, :])[0]
        winner = int(sims.argmax())
        others = float(np.delete(sims, winner).max()) if sims.shape[0] > 1 else NO_COMPETITOR_SIMILARITY
        score = float(sims[winner])
        margin = score - others
        own = self.gallery.similarities(units).argmax(axis=1)
        result = dict(score=score, margin=margin, votes=int((own == winner).sum()), frames=frames,
                      candidate_id=ids[winner])
        if score < self.threshold:
            return MatchResult(None, reason=REASON_LOW_SCORE, **result)
        if margin < self.min_margin:
            return MatchResult(None, reason=REASON_LOW_MARGIN, **result)
        return MatchResult(ids[winner], reason=REASON_IDENTIFIED, **result)

    def _match_vote(self, queries: np.ndarray) -> MatchResult:
        frames = int(np.atleast_2d(queries).shape[0])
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
