"""Which candidate crops of a track go to the embedder / the audit trail, once the passage is known.

The collector keeps a POOL of candidates per person (`BestShotCollector(k=pool_size)`) for the whole time the
person was followed, because while the person is walking nobody knows yet WHEN they will cross the line. When
the passage is sent the pool is cut down here:

1. Window as a PREFERENCE, not a limit: the candidates within `window_s` (1,5 s) of the crossing instant come
   first (the face the person had when they went through the door), and the list is ALWAYS topped up to
   `limit` with the best of the rest of the track. Measured on production clips (2026-12-16): limiting to the
   window left passages with 2-3 crops when the track had 10+ usable faces; the topping-up crops are flagged
   `in_window=False` (`fallback=True` for the selection) and the identifier ranks the window ones first
   (`processor/face_identity.rank_by_norm`), so they only fill in.
2. Diversity: at most one candidate per `min_separation_s` (0,2 s = one frame at the Guardian's 5 fps), compared
   with `best_shot.too_close` (a small tolerance: 18.4 - 18.2 is 0.19999999999999929 in floating point, and a
   strict `< 0.2` silently kept one frame out of two). 0,25 s was measured to cost the identified resident
   0.08 of score (0.547 -> 0.464 on the same pool) because it skips every other frame at 5 fps.

Ordering inside each group is by quality, best first. Pure functions: no I/O, no clock.
"""
from dataclasses import dataclass
from typing import List, Sequence

from lpr.face.best_shot import FaceCandidate, too_close

DEFAULT_WINDOW_S = 1.5
DEFAULT_MIN_SEPARATION_S = 0.2


@dataclass(frozen=True)
class Selection:
    shots: List[FaceCandidate]           # best first within the window, then the ones from the rest of the track
    in_window: List[bool]                # aligned with `shots`
    fallback: bool                       # True when ANY shot comes from outside the window


def _greedy(ranked: Sequence[FaceCandidate], limit: int, kept: List[FaceCandidate],
            min_separation_s: float) -> List[FaceCandidate]:
    picked: List[FaceCandidate] = []
    for cand in ranked:
        if len(picked) >= limit:
            break
        if any(too_close(cand.timestamp, other.timestamp, min_separation_s) for other in (*kept, *picked)):
            continue
        picked.append(cand)
    return picked


def select_around_crossing(candidates: Sequence[FaceCandidate], crossed_at: float, *, limit: int,
                           window_s: float = DEFAULT_WINDOW_S,
                           min_separation_s: float = DEFAULT_MIN_SEPARATION_S) -> Selection:
    """Up to `limit` candidates for a passage that crossed the line at `crossed_at` (same clock as the
    candidates' timestamps): those of the window first, then the best of the rest of the track."""
    limit = max(1, int(limit))
    ranked = sorted(candidates, key=lambda c: -c.quality)
    window = [c for c in ranked if abs(c.timestamp - crossed_at) <= window_s]
    outside = [c for c in ranked if abs(c.timestamp - crossed_at) > window_s]
    chosen = _greedy(window, limit, [], min_separation_s)
    rest = _greedy(outside, limit - len(chosen), chosen, min_separation_s)
    return Selection(shots=chosen + rest, in_window=[True] * len(chosen) + [False] * len(rest),
                     fallback=bool(rest))


def select_best_of_track(candidates: Sequence[FaceCandidate], *, limit: int,
                         min_separation_s: float = DEFAULT_MIN_SEPARATION_S) -> Selection:
    """No crossing instant known (a caller that does not pass it): the best of the whole track, still with
    temporal separation. Nothing is flagged as a fallback: there was no window to miss."""
    ranked = sorted(candidates, key=lambda c: -c.quality)
    shots = _greedy(ranked, max(1, int(limit)), [], min_separation_s)
    return Selection(shots=shots, in_window=[True] * len(shots), fallback=False)
