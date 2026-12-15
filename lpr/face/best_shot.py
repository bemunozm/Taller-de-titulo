"""Best-shot selection per tracked person.

For each `track_id` keeps the K best candidates (default 5) such that no two kept candidates are
closer than `min_separation_s` in time (default 0.2 s): the point is to hand the embedder 5
different looks, not 5 near-identical consecutive frames.

Policy when a new candidate arrives:
  * if it is within `min_separation_s` of kept candidates, it replaces them only if it beats ALL of
    them; otherwise it is dropped;
  * otherwise it is added; if that exceeds K, the lowest quality one is dropped (possibly itself).

Memory is bounded: at most `max_tracks` live tracks (the least recently seen is evicted and handed
back through `expire`) and tracks idle for more than `idle_expiry_s` are returned by `expire(now)`.
`finish(track_id)` returns the chosen candidates (best quality first) and frees the track.
All times are in the caller's clock (video time in the replay, monotonic seconds live).
"""
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

import numpy as np

DEFAULT_K = 5
DEFAULT_MIN_SEPARATION_S = 0.2
DEFAULT_MAX_TRACKS = 64
DEFAULT_IDLE_EXPIRY_S = 5.0


@dataclass(eq=False)
class FaceCandidate:
    aligned: np.ndarray                                   # 112x112 BGR aligned crop
    quality: float
    timestamp: float
    box: Tuple[float, float, float, float]                # face box in frame coordinates
    context: Optional[np.ndarray] = None                  # optional reference image (e.g. person crop)
    info: Dict[str, Any] = field(default_factory=dict)    # free-form extras (quality components...)


@dataclass
class _Track:
    shots: List[FaceCandidate] = field(default_factory=list)
    last_seen: float = 0.0


class BestShotCollector:
    def __init__(self, k: int = DEFAULT_K, min_separation_s: float = DEFAULT_MIN_SEPARATION_S,
                 max_tracks: int = DEFAULT_MAX_TRACKS, idle_expiry_s: float = DEFAULT_IDLE_EXPIRY_S):
        if k < 1 or max_tracks < 1:
            raise ValueError('k and max_tracks must be >= 1')
        self.k = int(k)
        self.min_separation_s = float(min_separation_s)
        self.max_tracks = int(max_tracks)
        self.idle_expiry_s = float(idle_expiry_s)
        self._tracks: Dict[int, _Track] = {}
        self._evicted: List[Tuple[int, List[FaceCandidate]]] = []

    def __len__(self) -> int:
        return len(self._tracks)

    def __contains__(self, track_id: int) -> bool:
        return track_id in self._tracks

    def touch(self, track_id: int, now: float) -> None:
        """The person was seen (with or without a usable face): keeps its track from expiring."""
        track = self._tracks.get(track_id)
        if track is not None:
            track.last_seen = max(track.last_seen, now)

    def offer(self, track_id: int, candidate: FaceCandidate) -> bool:
        """Offer a candidate. Returns True if it was kept."""
        track = self._tracks.get(track_id)
        if track is None:
            self._make_room()
            track = self._tracks[track_id] = _Track()
        track.last_seen = max(track.last_seen, candidate.timestamp)
        close = [s for s in track.shots if abs(s.timestamp - candidate.timestamp) < self.min_separation_s]
        if close:
            if candidate.quality <= max(s.quality for s in close):
                return False
            track.shots = [s for s in track.shots if s not in close]
        track.shots.append(candidate)
        if len(track.shots) > self.k:
            worst = min(track.shots, key=lambda s: s.quality)
            track.shots.remove(worst)
            if worst is candidate:
                return False
        return True

    def shots(self, track_id: int) -> List[FaceCandidate]:
        """Current kept candidates (best first) WITHOUT freeing the track."""
        track = self._tracks.get(track_id)
        return sorted(track.shots, key=lambda s: -s.quality) if track else []

    def finish(self, track_id: int) -> List[FaceCandidate]:
        """The chosen candidates (best quality first); frees the track. Unknown id -> []."""
        track = self._tracks.pop(track_id, None)
        return sorted(track.shots, key=lambda s: -s.quality) if track else []

    def expire(self, now: float) -> List[Tuple[int, List[FaceCandidate]]]:
        """Finish every track idle for more than `idle_expiry_s`, plus those evicted for capacity
        since the last call. Returns [(track_id, shots)]."""
        out, self._evicted = self._evicted, []
        for track_id in [t for t, tr in self._tracks.items() if now - tr.last_seen > self.idle_expiry_s]:
            out.append((track_id, self.finish(track_id)))
        return out

    def finish_all(self) -> List[Tuple[int, List[FaceCandidate]]]:
        out, self._evicted = self._evicted, []
        for track_id in list(self._tracks):
            out.append((track_id, self.finish(track_id)))
        return out

    def _make_room(self) -> None:
        while len(self._tracks) >= self.max_tracks:
            oldest = min(self._tracks, key=lambda t: self._tracks[t].last_seen)
            self._evicted.append((oldest, self.finish(oldest)))
