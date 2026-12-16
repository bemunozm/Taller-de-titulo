"""Offline replay of clips through person -> face -> quality -> best shots -> embedding -> 1:N.

Purpose (Phase 1 of the face module): measure, on a CPU-only host and on real recordings, how
well the chain works and how long every stage takes. It runs EXACTLY the Guardian's person path
(`GuardianPipeline.process`: motion gating -> YOLO person track with ByteTrack -> rules) and, for
every tracked person, runs SCRFD on the person box (grown by a margin), aligns, scores quality,
keeps the best K shots (`BestShotCollector`) and embeds them with AdaFace. Nothing here is wired
into the production worker.

Usage (from the repo root; weights are read from LPR_FACE_MODELS_DIR, never downloaded):

    LPR_FACE_MODELS_DIR=/opt/face-models python -m lpr.tools.face_replay \\
        --clips lpr/eval-data/face --out lpr/eval-data/face-out --fps 5 --imgsz 960

    # with a gallery: one sub-folder per identity with aligned 112x112 crops (the very
    # crops this tool writes to <out>/faces), and the 1:N decision per person
    python -m lpr.tools.face_replay --clips ... --out ... --gallery lpr/eval-data/face-gallery \\
        --threshold 0.45 --min-margin 0.08

    # with the REAL enrolment vectors (same shape as `people` of GET /workers/face-gallery:
    # [{"userId": "...", "vectors": ["<base64 of 512 float32 LE>", ...]}, ...], or {"people": [...]}),
    # plus the ground truth of who each track is, to measure and calibrate the `shadow` level
    python -m lpr.tools.face_replay --clips ... --out ... --gallery-vectors people.json \\
        --truth truth.json     # truth.json = {"<clip>#<track_id>": "<userId>" | "unknown"}

    # the LIVE `shadow` path of the face-accuracy work instead of the best K of the whole track: head-region
    # exclusive assignment, canonical person id, pool with recent reserve, crops within 1.5 s of the crossing
    # of the passage line, AdaFace-norm re-rank and `topk` (K=3); one line per passage (see `NewPipelineConfig`)
    python -m lpr.tools.face_replay --clips ... --out ... --gallery-vectors people.json \\
        --zone-file zones.json --passage-line line.json --pipeline new

Output (`--out DIR`):
  faces/<clip>__t<sec>__track<id>__<n>_q<quality>.jpg   aligned 112x112 crop of each chosen shot
  faces/<clip>__t<sec>__track<id>__ctx.jpg              context crop of the person
  tracks.jsonl                                          one line per person (see `track_record`); the
                                                        512-d vectors are NOT written unless --dump-vectors,
                                                        nor the candidate of unidentified persons unless
                                                        --dump-candidates
  summary.txt                                           people, usable faces, inter-ocular px,
                                                        per-stage timings and effective fps, and with
                                                        --truth the per-person outcome plus the
                                                        threshold x margin sweep (correct / false accept /
                                                        rejected, computed from the raw similarities)

PERSONAL DATA: the clips, the crops and the vectors identify people (Ley 21.719; face vectors are
biometric data). They live OUTSIDE version control (`lpr/eval-data/` is git-ignored): point
--out/--gallery/--gallery-vectors/--truth there or to another untracked folder, and delete them when the
measurement is done. Everything this tool writes goes under --out; vectors only with --dump-vectors.

Exit code: 0 whenever it runs (a measurement tool, not a gate); 2 if the weights are unavailable.
"""
import argparse
import json
import logging
import re
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

import cv2
import numpy as np

from lpr.face.align import align_face
from lpr.face.association import (
    DEFAULT_AMBIGUITY_RATIO,
    DEFAULT_HEAD_FRACTION,
    DEFAULT_MAX_WIDTH_RATIO,
    DEFAULT_MIN_WIDTH_RATIO,
    assign_faces,
    head_region,
)
from lpr.face.best_shot import (
    DEFAULT_IDLE_EXPIRY_S,
    DEFAULT_K,
    DEFAULT_MIN_SEPARATION_S,
    BestShotCollector,
    FaceCandidate,
)
from lpr.face.detector import (  # noqa: F401  (pick_face is re-exported: the replay tests use `fr.pick_face`)
    DEFAULT_BOX_MARGIN,
    DEFAULT_MIN_SCORE,
    FaceDetection,
    crop_with_margin,
    pick_face,
)
from lpr.face.gallery import build_gallery
from lpr.face.matcher import (
    AGGREGATION_TOPK,
    AGGREGATION_VOTE,
    AGGREGATIONS,
    DEFAULT_MIN_MARGIN,
    DEFAULT_THRESHOLD,
    DEFAULT_TOPK,
    FaceGallery,
    FaceMatcher,
    MatchResult,
)
from lpr.face.models import FaceModelsUnavailable
from lpr.face.quality import compute_quality
from lpr.face.selection import (
    DEFAULT_MIN_SEPARATION_S as DEFAULT_SELECTION_SEPARATION_S,
    DEFAULT_WINDOW_S,
    select_around_crossing,
    select_best_of_track,
)
from lpr.processor.face_collector import DEFAULT_POOL_SIZE, DEFAULT_SHOTS, MAX_PEOPLE_PER_FRAME, RECENT_RESERVE
from lpr.processor.face_identity import DEFAULT_NORM_CANDIDATES, DEFAULT_NORM_WEIGHT, embed_crops, rank_by_norm
from lpr.tools.guardian_replay import build_rules, find_clips, load_passage_line, load_zones
from lpr.tools.replay_eval import iter_sampled_frames

CONTEXT_MAX_SIDE = 360
# Label of a track in the ground truth that is NOT an enrolled person (the system must not identify it).
TRUTH_UNKNOWN = 'unknown'
# Grid of the sweep table: every threshold x every margin.
SWEEP_THRESHOLDS = tuple(round(0.15 + 0.05 * i, 2) for i in range(10))     # 0.15 .. 0.60
SWEEP_MARGINS = (0.0, 0.05, 0.10, 0.15)
IMAGE_SUFFIXES = ('.jpg', '.jpeg', '.png', '.bmp')
STAGES = ('person_detector', 'scrfd', 'align_quality', 'adaface')
# `old` = the behaviour this tool always had (face whose centre falls in the person region, highest detector
# score; best K of the whole track; one line per person). `new` = the live collector of the `shadow` level (see
# `NewPipelineConfig`): one line per PASSAGE, with the crops chosen around the crossing.
PIPELINE_OLD = 'old'
PIPELINE_NEW = 'new'
PIPELINES = (PIPELINE_OLD, PIPELINE_NEW)


@dataclass(frozen=True)
class NewPipelineConfig:
    """Knobs of the `new` pipeline, with the live defaults (`processor/face_collector.py`,
    `processor/face_identity.py`, `face/selection.py`):

    head region `head_fraction` of the person box + exclusive face<->person assignment per frame
    (`face/association.py`) -> person key = canonical identity of the rules engine (survives a ByteTrack relink)
    -> pool of `pool_size` candidates with the `recent_reserve` most recent protected -> when the passage is sent,
    the candidates within `window_s` of the crossing first, topped up with the rest of the track -> up to
    `norm_candidates` embedded with their AdaFace norm -> re-ranked by
    `norm_weight * norm / max_norm + (1 - norm_weight) * quality` (window first) -> the best
    `shots` go to the matcher with `aggregation` (`topk`, K = `topk`)."""
    head_fraction: float = DEFAULT_HEAD_FRACTION
    min_width_ratio: float = DEFAULT_MIN_WIDTH_RATIO
    max_width_ratio: float = DEFAULT_MAX_WIDTH_RATIO
    ambiguity_ratio: float = DEFAULT_AMBIGUITY_RATIO
    pool_size: int = DEFAULT_POOL_SIZE
    recent_reserve: int = RECENT_RESERVE
    shots: int = DEFAULT_SHOTS
    window_s: float = DEFAULT_WINDOW_S
    selection_separation_s: float = DEFAULT_SELECTION_SEPARATION_S
    norm_weight: float = DEFAULT_NORM_WEIGHT
    norm_candidates: int = DEFAULT_NORM_CANDIDATES
    aggregation: str = AGGREGATION_TOPK
    topk: int = DEFAULT_TOPK
    max_people_per_frame: int = MAX_PEOPLE_PER_FRAME


# --------------------------------------------------------------------------
# Pure helpers (tested without video or models)
# --------------------------------------------------------------------------
def safe_name(text: str) -> str:
    return re.sub(r'[^A-Za-z0-9._-]', '_', str(text)).strip('.') or 'clip'


def shot_filename(clip: str, t: float, track_id: int, n: int, quality: float) -> str:
    return f'{safe_name(clip)}__t{t:.1f}__track{track_id}__{n}_q{quality:.2f}.jpg'


def context_filename(clip: str, t: float, track_id: int) -> str:
    return f'{safe_name(clip)}__t{t:.1f}__track{track_id}__ctx.jpg'


def stats_line(values: Sequence[float]) -> str:
    if not len(values):
        return 'n/a'
    arr = np.asarray(values, dtype=np.float64)
    return f'mean={arr.mean():.1f} p95={np.percentile(arr, 95):.1f}'


def distribution_line(values: Sequence[float]) -> str:
    if not len(values):
        return 'n/a'
    arr = np.asarray(values, dtype=np.float64)
    p = np.percentile(arr, [0, 25, 50, 75, 100])
    return f'n={len(arr)} min={p[0]:.1f} p25={p[1]:.1f} median={p[2]:.1f} p75={p[3]:.1f} max={p[4]:.1f}'


def load_gallery(directory: Path, embedder: Any, into: Optional[FaceGallery] = None
                 ) -> Tuple[FaceGallery, Dict[str, int]]:
    """Folder with one sub-folder per identity holding aligned 112x112 crops -> `FaceGallery`.
    Crops of another size are skipped with a warning (a wrong-size image is not aligned).
    `into` adds the identities to an existing gallery (e.g. the one of --gallery-vectors)."""
    gallery = into if into is not None else FaceGallery()
    counts: Dict[str, int] = {}
    for sub in sorted(p for p in Path(directory).iterdir() if p.is_dir()):
        crops = []
        for image_path in sorted(p for p in sub.iterdir() if p.suffix.lower() in IMAGE_SUFFIXES):
            image = cv2.imread(str(image_path))
            if image is None or image.shape[:2] != (112, 112):
                logging.warning('gallery: %s skipped (not a readable 112x112 aligned crop)', image_path)
                continue
            crops.append(image)
        if crops:
            gallery.add(sub.name, embedder.embed(crops))
            counts[sub.name] = len(crops)
    return gallery, counts


def load_gallery_vectors(path: Path, into: Optional[FaceGallery] = None, expected_model: Optional[str] = None
                         ) -> Tuple[FaceGallery, Dict[str, int]]:
    """JSON with the enrolment vectors -> `FaceGallery` (identity = `userId`). Accepts the `people` list of
    `GET /workers/face-gallery` or the whole response object (`{"model": ..., "people": [...]}`). Each vector
    goes through the SAME validation as the worker (2048 bytes, finite, norm ~ 1); invalid ones are dropped
    and counted on stderr. A `model` that differs from `expected_model` raises `ValueError`: vectors of
    another model are meaningless against this embedder."""
    data = json.loads(Path(path).read_text(encoding='utf-8'))
    people = data.get('people') if isinstance(data, dict) else data
    if not isinstance(people, list):
        raise ValueError(f'{path}: expected a list of people or an object with a "people" list')
    model = data.get('model') if isinstance(data, dict) else None
    if expected_model is not None and isinstance(model, str) and model != expected_model:
        raise ValueError(f'{path}: vectors are from model {model!r} but the local embedder is {expected_model!r}')
    built, kept, bad_vectors, bad_people = build_gallery(people)
    if bad_vectors or bad_people:
        print(f'gallery-vectors: {bad_vectors} invalid vectors and {bad_people} people dropped', file=sys.stderr)
    gallery = into if into is not None else FaceGallery()
    counts: Dict[str, int] = {}
    for identity in built.identities:
        vectors = built.vectors_of(identity)
        gallery.add(identity, vectors)
        counts[identity] = int(vectors.shape[0])
    return gallery, counts


def match_to_dict(result: MatchResult, include_candidate: bool = True) -> Dict[str, Any]:
    """`include_candidate=False` omits the closest candidate of a person who was NOT identified (data
    minimisation: `tracks.jsonl` does not name third parties unless asked with `--dump-candidates`)."""
    candidate = result.candidate_id if include_candidate or result.identity_id is not None else None
    return {'identity_id': result.identity_id, 'score': round(result.score, 4), 'margin': round(result.margin, 4),
            'votes': result.votes, 'frames': result.frames, 'candidate_id': candidate,
            'reason': result.reason}


def _person_key(decision: Any) -> int:
    """The person a passage belongs to: its canonical identity, or the raw track id with older rules."""
    person = getattr(decision, 'person_id', -1)
    return int(person) if person is not None and person >= 0 else int(decision.track_id)


def _area(box: Sequence[float]) -> float:
    return max(0.0, float(box[2]) - float(box[0])) * max(0.0, float(box[3]) - float(box[1]))


def canonical_people(rules: Any, person_tracks: Sequence[Tuple[int, Sequence[float], float]], limit: int
                     ) -> List[Tuple[int, Tuple[float, float, float, float]]]:
    """`[(canonical person id, box)]` of a frame, as the live worker hands them to the face collector
    (`GuardianWorker._canonical_people` + `FaceCollector.submit`): the raw ByteTrack id is replaced by the rules
    engine's identity (inherited on a relink), two raw tracks of the same person keep the larger box, and only the
    `limit` largest people of the frame are kept."""
    lookup = getattr(rules, 'person_ids', None)
    mapping: Dict[int, int] = dict(lookup([t[0] for t in person_tracks])) if callable(lookup) else {}
    people: Dict[int, Tuple[float, float, float, float]] = {}
    for track_id, box, _conf in person_tracks:
        key = int(mapping.get(track_id, track_id))
        box_t = tuple(float(v) for v in box)
        if key not in people or _area(box_t) > _area(people[key]):
            people[key] = box_t        # type: ignore[assignment]
    ordered = sorted(people.items(), key=lambda kv: -_area(kv[1]))
    return ordered[:max(1, int(limit))]


# --------------------------------------------------------------------------
# Replay
# --------------------------------------------------------------------------
@dataclass
class TrackInfo:
    first_t: float
    last_t: float
    person_frames: int = 0
    face_frames: int = 0


@dataclass
class ReplayTotals:
    frames: int = 0
    inference_frames: int = 0
    persons: int = 0
    persons_with_face: int = 0
    wall_s: float = 0.0
    face_iod_px: List[float] = field(default_factory=list)      # best face of each (person, frame)
    chosen_iod_px: List[float] = field(default_factory=list)    # chosen shots only
    timings_ms: Dict[str, List[float]] = field(default_factory=lambda: {s: [] for s in STAGES})
    identified: int = 0
    matched_persons: int = 0


class FaceReplay:
    """Holds the per-run state; `run_clip` is the unit tested with fakes."""

    def __init__(self, detector: Any, embedder: Any, out_dir: Path, *, k: int = DEFAULT_K,
                 min_separation_s: float = DEFAULT_MIN_SEPARATION_S, idle_expiry_s: float = DEFAULT_IDLE_EXPIRY_S,
                 box_margin: float = DEFAULT_BOX_MARGIN, head_fraction: float = 1.0,
                 min_face_score: float = DEFAULT_MIN_SCORE, min_quality: float = 0.0,
                 matcher: Optional[FaceMatcher] = None, dump_vectors: bool = False,
                 dump_candidates: bool = False, pipeline: str = PIPELINE_OLD,
                 new_config: Optional[NewPipelineConfig] = None, aggregation: str = AGGREGATION_VOTE,
                 topk: int = DEFAULT_TOPK) -> None:
        if pipeline not in PIPELINES:
            raise ValueError(f'pipeline must be one of {PIPELINES}, got {pipeline!r}')
        self.pipeline = pipeline
        self.new_config = new_config or NewPipelineConfig()
        self.aggregation, self.topk = aggregation, topk       # 1:N aggregation of the `old` pipeline
        self.detector, self.embedder = detector, embedder
        self.out_dir = Path(out_dir)
        self.faces_dir = self.out_dir / 'faces'
        self.faces_dir.mkdir(parents=True, exist_ok=True)
        self._jsonl = (self.out_dir / 'tracks.jsonl').open('w', encoding='utf-8')
        self.k, self.min_separation_s, self.idle_expiry_s = k, min_separation_s, idle_expiry_s
        self.box_margin, self.head_fraction = box_margin, head_fraction
        self.min_face_score, self.min_quality = min_face_score, min_quality
        self.matcher = matcher
        self.dump_vectors = dump_vectors
        self.dump_candidates = dump_candidates
        self.totals = ReplayTotals()
        # One entry per person matched, with the RAW (unrounded) numbers of the 1:N decision: the evaluation
        # recomputes every threshold/margin from them. No vectors.
        self.match_log: List[Dict[str, Any]] = []

    def close(self) -> None:
        self._jsonl.close()

    def _timed(self, stage: str, fn: Any, *args: Any, **kwargs: Any) -> Any:
        started = time.perf_counter()
        try:
            return fn(*args, **kwargs)
        finally:
            self.totals.timings_ms[stage].append((time.perf_counter() - started) * 1000.0)

    def _person_region(self, box: Sequence[float]) -> Tuple[float, float, float, float]:
        x1, y1, x2, y2 = (float(v) for v in box)
        return x1, y1, x2, y1 + (y2 - y1) * self.head_fraction

    def run_clip(self, path: Path, clip: str, pipeline: Any, fps: float,
                 start: float = 0.0, end: Optional[float] = None) -> None:
        if self.pipeline == PIPELINE_NEW:
            self._run_clip_new(path, clip, pipeline, fps, start, end)
            return
        collector = BestShotCollector(k=self.k, min_separation_s=self.min_separation_s,
                                      idle_expiry_s=self.idle_expiry_s)
        tracks: Dict[int, TrackInfo] = {}
        started = time.perf_counter()
        for t, frame in iter_sampled_frames(path, fps):
            if end is not None and t > end:
                break
            if t < start:
                continue
            self.totals.frames += 1
            result = pipeline.process(frame, t)
            if result.ran_inference:
                self.totals.inference_frames += 1
                self.totals.timings_ms['person_detector'].append(result.inference_ms)
            for track_id, person_box, _conf in result.person_tracks:
                info = tracks.setdefault(track_id, TrackInfo(first_t=t, last_t=t))
                info.last_t = t
                info.person_frames += 1
                collector.touch(track_id, t)
                if self._process_person(frame, t, track_id, person_box, collector):
                    info.face_frames += 1
            for track_id, shots in collector.expire(t):
                self._finalize(clip, track_id, tracks.pop(track_id, None), shots)
        for track_id, shots in collector.finish_all():
            self._finalize(clip, track_id, tracks.pop(track_id, None), shots)
        # Persons that never produced a face candidate have no collector entry at all.
        for track_id, info in sorted(tracks.items()):
            self._finalize(clip, track_id, info, [])
        self.totals.wall_s += time.perf_counter() - started

    def _process_person(self, frame: np.ndarray, t: float, track_id: int, person_box: Sequence[float],
                        collector: BestShotCollector) -> bool:
        region = self._person_region(person_box)
        faces = self._timed('scrfd', self.detector.detect_in_box, frame, region, self.box_margin,
                            self.min_face_score)
        face = pick_face(faces, region)
        if face is None:
            return False
        started = time.perf_counter()
        aligned = align_face(frame, face.landmarks)
        quality = compute_quality(face.landmarks, face.score, aligned)
        self.totals.timings_ms['align_quality'].append((time.perf_counter() - started) * 1000.0)
        self.totals.face_iod_px.append(quality.interocular_px)
        if quality.score < self.min_quality:
            return True
        context, _ = crop_with_margin(frame, person_box, self.box_margin)
        if context is not None:
            side = max(context.shape[:2])
            if side > CONTEXT_MAX_SIDE:
                ratio = CONTEXT_MAX_SIDE / float(side)
                context = cv2.resize(context, (max(1, int(context.shape[1] * ratio)),
                                               max(1, int(context.shape[0] * ratio))), interpolation=cv2.INTER_AREA)
            else:
                context = context.copy()
        collector.offer(track_id, FaceCandidate(aligned=aligned, quality=quality.score, timestamp=t,
                                                box=face.box, context=context, info=quality.as_dict()))
        return True

    def _finalize(self, clip: str, track_id: int, info: Optional[TrackInfo], shots: List[FaceCandidate]) -> None:
        if info is None:
            info = TrackInfo(first_t=shots[0].timestamp if shots else 0.0,
                             last_t=shots[-1].timestamp if shots else 0.0)
        self.totals.persons += 1
        vectors: np.ndarray = np.zeros((0, 512), dtype=np.float32)
        chosen: List[Dict[str, Any]] = []
        if shots:
            self.totals.persons_with_face += 1
            vectors = self._timed('adaface', self.embedder.embed, [s.aligned for s in shots])
            # Per-face cost of the embedder (the batch time was recorded once for len(shots) faces).
            self.totals.timings_ms['adaface'][-1] /= len(shots)
            for n, shot in enumerate(shots, start=1):
                name = shot_filename(clip, shot.timestamp, track_id, n, shot.quality)
                cv2.imwrite(str(self.faces_dir / name), shot.aligned)
                chosen.append({'file': name, 't': round(shot.timestamp, 2), 'quality': round(shot.quality, 4),
                               'interocular_px': round(float(shot.info.get('interocular_px', 0.0)), 1),
                               'components': shot.info})
                self.totals.chosen_iod_px.append(float(shot.info.get('interocular_px', 0.0)))
            context = shots[0].context
            if context is not None:
                cv2.imwrite(str(self.faces_dir / context_filename(clip, shots[0].timestamp, track_id)), context)
        match = None
        if self.matcher is not None:
            self.totals.matched_persons += 1
            result = self.matcher.match(vectors, weights=[s.quality for s in shots], aggregation=self.aggregation,
                                        topk=self.topk)
            match = match_to_dict(result, include_candidate=self.dump_candidates)
            self.match_log.append(raw_match(clip, track_id, result, self.aggregation))
            if result.identity_id is not None:
                self.totals.identified += 1
        record = track_record(clip, track_id, info, chosen, vectors, match, dump_vectors=self.dump_vectors)
        self._jsonl.write(json.dumps(record, ensure_ascii=False) + '\n')
        self._jsonl.flush()

    # ------------------------------------------------------------------ `new` pipeline
    def _run_clip_new(self, path: Path, clip: str, pipeline: Any, fps: float, start: float,
                      end: Optional[float]) -> None:
        """The live `shadow` path: per frame, canonical people -> head-region SCRFD -> exclusive assignment ->
        pool; per PASSAGE (`FrameResult.passages`, taken at its `ready` event as the worker does), selection around
        the crossing + norm re-rank + 1:N. People
        that never cross get one line at the end of their track (best of track, `passage: null`)."""
        cfg = self.new_config
        collector = BestShotCollector(k=max(cfg.shots, cfg.pool_size), min_separation_s=self.min_separation_s,
                                      idle_expiry_s=self.idle_expiry_s, recent_reserve=cfg.recent_reserve)
        tracks: Dict[int, TrackInfo] = {}
        crossed: set = set()
        pending: Dict[int, Any] = {}                # passage_id -> decision, until its `ready` event
        started = time.perf_counter()
        for t, frame in iter_sampled_frames(path, fps):
            if end is not None and t > end:
                break
            if t < start:
                continue
            self.totals.frames += 1
            result = pipeline.process(frame, t)
            if result.ran_inference:
                self.totals.inference_frames += 1
                self.totals.timings_ms['person_detector'].append(result.inference_ms)
            people = canonical_people(pipeline.rules, result.person_tracks, cfg.max_people_per_frame)
            for key, _box in people:
                info = tracks.setdefault(key, TrackInfo(first_t=t, last_t=t))
                info.last_t = t
                info.person_frames += 1
                collector.touch(key, t)
            for key in self._offer_frame(frame, t, people, collector):
                tracks[key].face_frames += 1
            for decision in result.passages:
                crossed.add(_person_key(decision))
                pending[decision.passage_id] = decision
            # Like the worker: the crops are taken when the passage is SENT, i.e. at its `ready` event (the photo
            # window of `pass_photo_window_seconds` after the crossing has closed), not at the crossing frame.
            for event in getattr(result, 'passage_events', None) or []:
                if event.kind == 'ready' and pending.pop(event.decision.passage_id, None) is not None:
                    key = _person_key(event.decision)
                    self._finalize_new(clip, key, tracks.get(key), collector.finish(key), event.decision)
            for key, shots in collector.expire(t):
                info = tracks.pop(key, None)
                if key not in crossed:
                    self._finalize_new(clip, key, info, shots, None)
        for decision in pending.values():            # the clip ended inside a photo window
            key = _person_key(decision)
            self._finalize_new(clip, key, tracks.get(key), collector.finish(key), decision)
        for key, shots in collector.finish_all():
            info = tracks.pop(key, None)
            if key not in crossed:
                self._finalize_new(clip, key, info, shots, None)
        for key, info in sorted(tracks.items()):
            if key not in crossed:
                self._finalize_new(clip, key, info, [], None)
        self.totals.wall_s += time.perf_counter() - started

    def _offer_frame(self, frame: np.ndarray, t: float, people: Sequence[Tuple[int, Sequence[float]]],
                     collector: BestShotCollector) -> List[int]:
        """SCRFD on the head region of every person, ONE face = ONE person, candidates into the pool. Returns the
        people that got a face this frame (above or below `min_quality`)."""
        cfg = self.new_config
        faces: List[Any] = []
        for _key, box in people:
            region = head_region(box, cfg.head_fraction)
            faces.extend(self._timed('scrfd', self.detector.detect_in_box, frame, region, self.box_margin,
                                     self.min_face_score))
        assigned = assign_faces(people, faces, cfg.head_fraction, cfg.min_width_ratio, cfg.max_width_ratio,
                                cfg.ambiguity_ratio)
        for key, face in assigned.items():
            started = time.perf_counter()
            aligned = align_face(frame, face.landmarks)
            quality = compute_quality(face.landmarks, face.score, aligned)
            self.totals.timings_ms['align_quality'].append((time.perf_counter() - started) * 1000.0)
            self.totals.face_iod_px.append(quality.interocular_px)
            if quality.score < self.min_quality:
                continue
            collector.offer(key, FaceCandidate(aligned=aligned, quality=quality.score, timestamp=t, box=face.box,
                                               info={**quality.as_dict(), 'det_score': float(face.score)}))
        return list(assigned)

    def _finalize_new(self, clip: str, key: int, info: Optional[TrackInfo], pool: List[FaceCandidate],
                      decision: Any) -> None:
        cfg = self.new_config
        if info is None:
            info = TrackInfo(first_t=min((s.timestamp for s in pool), default=0.0),
                             last_t=max((s.timestamp for s in pool), default=0.0))
        self.totals.persons += 1
        want = max(cfg.shots, cfg.norm_candidates)
        if decision is not None:
            selection = select_around_crossing(pool, float(decision.crossed_at), limit=want, window_s=cfg.window_s,
                                               min_separation_s=cfg.selection_separation_s)
        else:
            selection = select_best_of_track(pool, limit=want, min_separation_s=cfg.selection_separation_s)
        shots, in_window = selection.shots, selection.in_window
        vectors: np.ndarray = np.zeros((0, 512), dtype=np.float32)
        chosen: List[Dict[str, Any]] = []
        finals: Dict[int, float] = {}
        norms: Optional[np.ndarray] = None
        order: List[int] = []
        if shots:
            self.totals.persons_with_face += 1
            all_vectors, norms = self._timed('adaface', embed_crops, self.embedder, [s.aligned for s in shots])
            self.totals.timings_ms['adaface'][-1] /= len(shots)
            order, finals = rank_by_norm([s.quality for s in shots], in_window, norms, cfg.shots, cfg.norm_weight)
            vectors = np.asarray(all_vectors)[order]
            crossed_at = None if decision is None else float(decision.crossed_at)
            for n, index in enumerate(order, start=1):
                shot = shots[index]
                name = shot_filename(clip, shot.timestamp, key, n, finals[index])
                cv2.imwrite(str(self.faces_dir / name), shot.aligned)
                chosen.append({'file': name, 't': round(shot.timestamp, 2),
                               'dt': None if crossed_at is None else round(shot.timestamp - crossed_at, 2),
                               'in_window': bool(in_window[index]), 'quality': round(shot.quality, 4),
                               'norm': None if norms is None else round(float(norms[index]), 3),
                               'final_quality': round(finals[index], 4),
                               'interocular_px': round(float(shot.info.get('interocular_px', 0.0)), 1),
                               'components': {k: v for k, v in shot.info.items() if k != 'jpeg'}})
                self.totals.chosen_iod_px.append(float(shot.info.get('interocular_px', 0.0)))
        match = None
        if self.matcher is not None:
            self.totals.matched_persons += 1
            result = self.matcher.match(vectors, weights=[finals[i] for i in order], aggregation=cfg.aggregation,
                                        topk=cfg.topk)
            match = match_to_dict(result, include_candidate=self.dump_candidates)
            self.match_log.append(raw_match(clip, key, result, cfg.aggregation))
            if result.identity_id is not None:
                self.totals.identified += 1
        extra = {'pipeline': PIPELINE_NEW, 'candidates': len(pool), 'passage': None if decision is None else {
            'crossed_at': round(float(decision.crossed_at), 2), 'direction': decision.direction,
            'raw_track_id': int(decision.track_id), 'fallback': bool(selection.fallback)}}
        record = track_record(clip, key, info, chosen, vectors, match, dump_vectors=self.dump_vectors, extra=extra)
        self._jsonl.write(json.dumps(record, ensure_ascii=False) + '\n')
        self._jsonl.flush()


def track_record(clip: str, track_id: int, info: TrackInfo, chosen: List[Dict[str, Any]],
                 vectors: np.ndarray, match: Optional[Dict[str, Any]], dump_vectors: bool = False,
                 extra: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """One `tracks.jsonl` line: one per person seen (also those without a usable face); with `--pipeline new`,
    one per passage (`extra.passage`) plus one per person who never crossed. The 512-d vectors are biometric
    data: they are included only with `dump_vectors` (`--dump-vectors`)."""
    record: Dict[str, Any] = {
        'clip': clip, 'track_id': track_id,
        't_first': round(info.first_t, 2), 't_last': round(info.last_t, 2),
        'person_frames': info.person_frames, 'face_frames': info.face_frames,
        'chosen': chosen,
        'match': match,
    }
    if extra:
        record.update(extra)
    if dump_vectors:
        record['vectors'] = [[round(float(x), 6) for x in row] for row in vectors]
    return record


# --------------------------------------------------------------------------
# Ground truth + evaluation (pure: tested without video or models)
# --------------------------------------------------------------------------
def truth_key(clip: str, track_id: int) -> str:
    return f'{clip}#{track_id}'


def raw_match(clip: str, track_id: int, result: MatchResult, aggregation: str = AGGREGATION_VOTE) -> Dict[str, Any]:
    """The numbers of one 1:N decision, UNROUNDED, keyed like the ground truth."""
    return {'key': truth_key(clip, track_id), 'candidate_id': result.candidate_id, 'score': float(result.score),
            'margin': float(result.margin), 'votes': int(result.votes), 'frames': int(result.frames),
            'aggregation': aggregation}


def load_truth(path: Path) -> Dict[str, str]:
    """`{"<clip>#<track_id>": "<userId>" | "unknown"}`. Raises `ValueError` on any other shape."""
    data = json.loads(Path(path).read_text(encoding='utf-8'))
    if not isinstance(data, dict) or not all(isinstance(k, str) and isinstance(v, str) and v for k, v in data.items()):
        raise ValueError(f'{path}: expected an object {{"<clip>#<track_id>": "<userId>" | "unknown"}}')
    return dict(data)


def decide(match: Mapping[str, Any], threshold: float, min_margin: float) -> Optional[str]:
    """Who the matcher would identify with this threshold/margin, from the raw numbers of its decision
    (same rule as `FaceMatcher.match`: with `vote`, strict majority of the frames, mean score, mean margin; with
    `topk` / `mean` there is no majority rule)."""
    candidate = match.get('candidate_id')
    frames, votes = int(match.get('frames', 0)), int(match.get('votes', 0))
    if candidate is None or frames <= 0:
        return None
    if match.get('aggregation', AGGREGATION_VOTE) == AGGREGATION_VOTE and votes * 2 <= frames:
        return None
    if float(match['score']) < threshold or float(match['margin']) < min_margin:
        return None
    return str(candidate)


OUTCOMES = ('correct', 'confused', 'unidentified', 'correct_reject', 'false_accept')


def classify(truth: str, decided: Optional[str]) -> str:
    """`correct` (right person), `confused` (another enrolled person), `unidentified` (an enrolled person the
    matcher did not identify), `correct_reject` (a stranger, not identified), `false_accept` (a stranger taken
    for an enrolled person)."""
    if truth == TRUTH_UNKNOWN:
        return 'correct_reject' if decided is None else 'false_accept'
    if decided is None:
        return 'unidentified'
    return 'correct' if decided == truth else 'confused'


def evaluate(match_log: Sequence[Mapping[str, Any]], truth: Mapping[str, str], threshold: float, min_margin: float,
             thresholds: Sequence[float] = SWEEP_THRESHOLDS, margins: Sequence[float] = SWEEP_MARGINS
             ) -> Dict[str, Any]:
    """Compare the 1:N decisions with the ground truth. Only labelled tracks count; a labelled track the replay
    never saw (or saw without a face) is listed in `missing` / counts as unidentified."""
    by_key = {m['key']: m for m in match_log}
    labelled = sorted(truth)
    people: List[Dict[str, Any]] = []
    for key in labelled:
        match = by_key.get(key)
        decided = decide(match, threshold, min_margin) if match is not None else None
        people.append({'key': key, 'truth': truth[key], 'decided': decided, 'outcome': classify(truth[key], decided),
                       'seen': match is not None,
                       'score': None if match is None or match['candidate_id'] is None else match['score'],
                       'margin': None if match is None or match['candidate_id'] is None else match['margin']})
    totals = {o: sum(1 for p in people if p['outcome'] == o) for o in OUTCOMES}
    sweep: List[Dict[str, Any]] = []
    for thr in thresholds:
        for mrg in margins:
            row = {'threshold': thr, 'min_margin': mrg, 'correct': 0, 'false_accept': 0, 'rejected': 0}
            for p in people:
                match = by_key.get(p['key'])
                outcome = classify(p['truth'], decide(match, thr, mrg) if match is not None else None)
                if outcome == 'correct':
                    row['correct'] += 1
                elif outcome in ('confused', 'false_accept'):
                    row['false_accept'] += 1
                else:
                    row['rejected'] += 1
            sweep.append(row)
    return {'threshold': threshold, 'min_margin': min_margin, 'people': people, 'totals': totals, 'sweep': sweep,
            'labelled': len(people), 'known': sum(1 for p in people if p['truth'] != TRUTH_UNKNOWN),
            'unknown': sum(1 for p in people if p['truth'] == TRUTH_UNKNOWN),
            'unlabelled_seen': sum(1 for k in by_key if k not in truth)}


def format_evaluation(ev: Mapping[str, Any]) -> str:
    """Human-readable evaluation: per labelled person, totals and the threshold x margin sweep."""
    lines = [f'ground truth: {ev["labelled"]} labelled tracks ({ev["known"]} enrolled people, {ev["unknown"]} '
             f'strangers); {ev["unlabelled_seen"]} seen tracks without a label are ignored',
             f'outcome at threshold={ev["threshold"]} min_margin={ev["min_margin"]}:']
    for p in ev['people']:
        score = 'n/a' if p['score'] is None else f'{p["score"]:.3f}'
        margin = 'n/a' if p['margin'] is None else f'{p["margin"]:.3f}'
        seen = '' if p['seen'] else '  (track not seen in the replay)'
        lines.append(f'  {p["key"]}: truth={p["truth"]} -> {p["outcome"]} (score={score} margin={margin}){seen}')
    totals = ev['totals']
    lines.append('totals: ' + ' '.join(f'{o}={totals[o]}' for o in OUTCOMES))
    lines.append('sweep (correct = right person; false_accept = wrong person or a stranger taken for someone; '
                 'rejected = not identified):')
    lines.append('  threshold margin | correct false_accept rejected')
    for row in ev['sweep']:
        lines.append(f'  {row["threshold"]:9.2f} {row["min_margin"]:6.2f} | {row["correct"]:7d} {row["false_accept"]:12d} '
                     f'{row["rejected"]:8d}')
    return '\n'.join(lines)


def format_summary(totals: ReplayTotals, args: Optional[argparse.Namespace], n_clips: int,
                   gallery_counts: Optional[Dict[str, int]] = None) -> str:
    tm = totals.timings_ms
    fps = totals.frames / totals.wall_s if totals.wall_s > 0 else 0.0
    lines = [
        f'clips={n_clips} frames={totals.frames} (with person inference: {totals.inference_frames})',
        f'persons seen={totals.persons}  with >=1 usable face={totals.persons_with_face}',
        f'inter-ocular px, every detected face: {distribution_line(totals.face_iod_px)}',
        f'inter-ocular px, chosen shots:        {distribution_line(totals.chosen_iod_px)}',
        'per-stage time (ms, mean / p95):',
    ]
    for stage in STAGES:
        unit = ' (per face)' if stage in ('adaface', 'align_quality') else ' (per call)'
        lines.append(f'  {stage:16s} {stats_line(tm[stage])}  n={len(tm[stage])}{unit}')
    lines.append(f'effective throughput: {fps:.2f} frames/s of wall time (all stages, includes video decode '
                 f'and file writes) over {totals.wall_s:.1f} s')
    if gallery_counts is not None:
        lines.append(f'gallery: {len(gallery_counts)} identities, {sum(gallery_counts.values())} crops')
        lines.append(f'1:N: persons matched={totals.matched_persons} identified={totals.identified}')
    return '\n'.join(lines)


# --------------------------------------------------------------------------
# CLI
# --------------------------------------------------------------------------
def build_arg_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(description='Replay clips through person -> face -> quality -> best shots '
                                 '-> AdaFace -> 1:N and measure each stage.')
    ap.add_argument('--clips', required=True, help='directory with the clips (*.mkv, *.mp4, *.avi)')
    ap.add_argument('--out', required=True, help='output directory (faces/, tracks.jsonl, summary.txt)')
    ap.add_argument('--fps', type=float, default=5.0, help='sampling rate (default 5)')
    ap.add_argument('--imgsz', type=int, default=960, help='YOLO person input size (default 960 = worker)')
    ap.add_argument('--device', help='YOLO device (cuda:0, cpu); default: auto')
    ap.add_argument('--zone-file', help='JSON with guardianZones (as guardian_replay)')
    ap.add_argument('--passage-line', help='JSON with the passage line (as guardian_replay)')
    ap.add_argument('--only', help='only clips whose name contains this text')
    ap.add_argument('--max-clips', type=int, help='process at most N clips')
    ap.add_argument('--start', type=float, default=0.0, help='skip video time before this second')
    ap.add_argument('--end', type=float, help='stop at this video second')
    ap.add_argument('--gallery', help='directory with one sub-folder per identity of aligned 112x112 crops')
    ap.add_argument('--gallery-vectors', help='JSON with the enrolment vectors (shape of `people` of '
                    'GET /workers/face-gallery); can be combined with --gallery')
    ap.add_argument('--truth', help='JSON {"<clip>#<track_id>": "<userId>" | "unknown"}: adds the per-person '
                    'outcome and the threshold x margin sweep to the summary (needs a gallery)')
    ap.add_argument('--dump-candidates', action='store_true',
                    help='also write the closest candidate of persons NOT identified to tracks.jsonl')
    ap.add_argument('--dump-vectors', action='store_true',
                    help='also write the 512-d vectors of each person to tracks.jsonl (biometric data)')
    ap.add_argument('--threshold', type=float, default=DEFAULT_THRESHOLD, help='1:N mean similarity threshold')
    ap.add_argument('--min-margin', type=float, default=DEFAULT_MIN_MARGIN, help='1:N mean margin over the 2nd')
    ap.add_argument('-k', '--shots', type=int, default=DEFAULT_K, help='best shots kept per person')
    ap.add_argument('--min-separation', type=float, default=DEFAULT_MIN_SEPARATION_S,
                    help='minimum seconds between the kept shots of a person')
    ap.add_argument('--box-margin', type=float, default=DEFAULT_BOX_MARGIN,
                    help='margin added around the person box before SCRFD (fraction per side)')
    ap.add_argument('--head-fraction', type=float, default=None,
                    help='run SCRFD only on the top fraction of the person box (default: 1.0 = whole box with '
                    f'--pipeline old, {DEFAULT_HEAD_FRACTION} with --pipeline new)')
    ap.add_argument('--pipeline', choices=PIPELINES, default=PIPELINE_OLD,
                    help='old = best K of the whole track per person (pick_face); new = the live shadow path '
                    '(head-region exclusive assignment, canonical person id, pool with recent reserve, crops '
                    'around the crossing of --passage-line, AdaFace-norm re-rank, topk); one line per passage')
    ap.add_argument('--aggregation', choices=AGGREGATIONS, default=None,
                    help='1:N aggregation (default: vote with --pipeline old, topk with --pipeline new)')
    ap.add_argument('--topk', type=int, default=DEFAULT_TOPK, help='K of the topk aggregation')
    ap.add_argument('--min-face-score', type=float, default=DEFAULT_MIN_SCORE, help='SCRFD score threshold')
    ap.add_argument('--min-quality', type=float, default=0.0, help='discard faces below this quality score')
    ap.add_argument('--color-order', choices=('bgr', 'rgb'), default='bgr', help='AdaFace input channel order')
    return ap


def main(argv: Optional[Sequence[str]] = None) -> int:
    ap = build_arg_parser()
    args = ap.parse_args(argv)
    if args.fps <= 0:
        ap.error('--fps must be > 0')
    if args.head_fraction is None:
        args.head_fraction = DEFAULT_HEAD_FRACTION if args.pipeline == PIPELINE_NEW else 1.0
    if args.aggregation is None:
        args.aggregation = AGGREGATION_TOPK if args.pipeline == PIPELINE_NEW else AGGREGATION_VOTE
    if args.topk < 1:
        ap.error('--topk must be >= 1')
    if args.pipeline == PIPELINE_NEW and not args.passage_line:
        print('--pipeline new without --passage-line: no passage is detected, every person gets the best of its '
              'track', file=sys.stderr)
    if not 0.0 < args.head_fraction <= 1.0:
        ap.error('--head-fraction must be in (0, 1]')
    if args.truth and not (args.gallery or args.gallery_vectors):
        ap.error('--truth needs a gallery (--gallery and/or --gallery-vectors)')
    truth: Optional[Dict[str, str]] = None
    if args.truth:
        try:
            truth = load_truth(Path(args.truth))
        except (OSError, ValueError) as exc:
            ap.error(str(exc))
    logging.basicConfig(level=logging.WARNING)

    try:
        passage_line = load_passage_line(args.passage_line)
    except ValueError as exc:
        ap.error(str(exc))
    zones, _raw = load_zones(args.zone_file)
    clips = find_clips(Path(args.clips), args.only)
    if args.max_clips is not None:
        clips = clips[:max(0, args.max_clips)]
    if not clips:
        print('no clips found', file=sys.stderr)
        return 1

    from lpr.detector.runtime import usage_summary
    from lpr.face.detector import load_detector
    from lpr.face.embedder import load_embedder
    from lpr.processor.guardian_pipeline import GuardianPipeline, MotionGate, load_model, reset_tracker
    try:
        detector = load_detector()
        embedder = load_embedder(color_order=args.color_order)
    except FaceModelsUnavailable as exc:
        print(f'face models unavailable: {exc}', file=sys.stderr)
        return 2
    model = load_model()

    matcher: Optional[FaceMatcher] = None
    gallery_counts: Optional[Dict[str, int]] = None
    if args.gallery or args.gallery_vectors:
        gallery, gallery_counts = FaceGallery(), {}
        if args.gallery_vectors:
            from lpr.face.gallery import current_model_id
            try:
                gallery, gallery_counts = load_gallery_vectors(Path(args.gallery_vectors),
                                                               expected_model=current_model_id())
            except (OSError, ValueError) as exc:     # JSONDecodeError is a ValueError
                print(f'gallery-vectors: {exc}', file=sys.stderr)
                return 2
        if args.gallery:
            gallery, folder_counts = load_gallery(Path(args.gallery), embedder, into=gallery)
            gallery_counts = {**gallery_counts, **folder_counts}
        matcher = FaceMatcher(gallery, threshold=args.threshold, min_margin=args.min_margin)

    # Warm-up (lazy ONNX/YOLO init, first-call allocations) so it does not count as stage time.
    _t, warm = next(iter_sampled_frames(clips[0], args.fps))
    model.track(warm, classes=[0], persist=True, tracker='bytetrack.yaml', verbose=False,
                imgsz=args.imgsz, device=args.device)
    detector.detect(warm)
    embedder.embed([np.zeros((112, 112, 3), dtype=np.uint8)])

    replay = FaceReplay(detector, embedder, Path(args.out), k=args.shots, min_separation_s=args.min_separation,
                        box_margin=args.box_margin, head_fraction=args.head_fraction,
                        min_face_score=args.min_face_score, min_quality=args.min_quality, matcher=matcher,
                        dump_vectors=args.dump_vectors, dump_candidates=args.dump_candidates,
                        pipeline=args.pipeline, aggregation=args.aggregation, topk=args.topk,
                        new_config=NewPipelineConfig(head_fraction=args.head_fraction, aggregation=args.aggregation,
                                                     topk=args.topk))
    try:
        for clip_path in clips:
            reset_tracker(model)
            rules = build_rules('current', zones, 1.0 / args.fps, passage_line)
            pipeline = GuardianPipeline(model=model, rules=rules, gate=MotionGate(),
                                        device=args.device, imgsz=args.imgsz)
            replay.run_clip(clip_path, clip_path.stem, pipeline, args.fps, args.start, args.end)
    finally:
        replay.close()

    summary = format_summary(replay.totals, args, len(clips), gallery_counts)
    if truth is not None:
        summary += '\n' + format_evaluation(evaluate(replay.match_log, truth, args.threshold, args.min_margin))
    summary += f'\nperson runtime: {usage_summary()}\n'
    (Path(args.out) / 'summary.txt').write_text(summary, encoding='utf-8')
    print(summary)
    return 0


if __name__ == '__main__':
    sys.exit(main())
