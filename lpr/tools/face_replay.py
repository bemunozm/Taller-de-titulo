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

Output (`--out DIR`):
  faces/<clip>__t<sec>__track<id>__<n>_q<quality>.jpg   aligned 112x112 crop of each chosen shot
  faces/<clip>__t<sec>__track<id>__ctx.jpg              context crop of the person
  tracks.jsonl                                          one line per person (see `track_record`)
  summary.txt                                           people, usable faces, inter-ocular px,
                                                        per-stage timings and effective fps

PERSONAL DATA: the clips, the crops and the vectors identify people (Ley 21.719; face vectors are
biometric data). They live OUTSIDE version control (`lpr/eval-data/` is git-ignored): point
--out/--gallery there or to another untracked folder, and delete them when the measurement is done.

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
from typing import Any, Dict, List, Optional, Sequence, Tuple

import cv2
import numpy as np

from lpr.face.align import align_face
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
from lpr.face.matcher import DEFAULT_MIN_MARGIN, DEFAULT_THRESHOLD, FaceGallery, FaceMatcher, MatchResult
from lpr.face.models import FaceModelsUnavailable
from lpr.face.quality import compute_quality
from lpr.tools.guardian_replay import build_rules, find_clips, load_passage_line, load_zones
from lpr.tools.replay_eval import iter_sampled_frames

CONTEXT_MAX_SIDE = 360
IMAGE_SUFFIXES = ('.jpg', '.jpeg', '.png', '.bmp')
STAGES = ('person_detector', 'scrfd', 'align_quality', 'adaface')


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


def load_gallery(directory: Path, embedder: Any) -> Tuple[FaceGallery, Dict[str, int]]:
    """Folder with one sub-folder per identity holding aligned 112x112 crops -> `FaceGallery`.
    Crops of another size are skipped with a warning (a wrong-size image is not aligned)."""
    gallery = FaceGallery()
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


def match_to_dict(result: MatchResult) -> Dict[str, Any]:
    return {'identity_id': result.identity_id, 'score': round(result.score, 4), 'margin': round(result.margin, 4),
            'votes': result.votes, 'frames': result.frames, 'candidate_id': result.candidate_id,
            'reason': result.reason}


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
                 matcher: Optional[FaceMatcher] = None) -> None:
        self.detector, self.embedder = detector, embedder
        self.out_dir = Path(out_dir)
        self.faces_dir = self.out_dir / 'faces'
        self.faces_dir.mkdir(parents=True, exist_ok=True)
        self._jsonl = (self.out_dir / 'tracks.jsonl').open('w', encoding='utf-8')
        self.k, self.min_separation_s, self.idle_expiry_s = k, min_separation_s, idle_expiry_s
        self.box_margin, self.head_fraction = box_margin, head_fraction
        self.min_face_score, self.min_quality = min_face_score, min_quality
        self.matcher = matcher
        self.totals = ReplayTotals()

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
            result = self.matcher.match(vectors)
            match = match_to_dict(result)
            if result.identity_id is not None:
                self.totals.identified += 1
        record = track_record(clip, track_id, info, chosen, vectors, match)
        self._jsonl.write(json.dumps(record, ensure_ascii=False) + '\n')
        self._jsonl.flush()


def track_record(clip: str, track_id: int, info: TrackInfo, chosen: List[Dict[str, Any]],
                 vectors: np.ndarray, match: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """One `tracks.jsonl` line: one per person seen (also those without a usable face)."""
    return {
        'clip': clip, 'track_id': track_id,
        't_first': round(info.first_t, 2), 't_last': round(info.last_t, 2),
        'person_frames': info.person_frames, 'face_frames': info.face_frames,
        'chosen': chosen,
        'vectors': [[round(float(x), 6) for x in row] for row in vectors],
        'match': match,
    }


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
    ap.add_argument('--threshold', type=float, default=DEFAULT_THRESHOLD, help='1:N mean similarity threshold')
    ap.add_argument('--min-margin', type=float, default=DEFAULT_MIN_MARGIN, help='1:N mean margin over the 2nd')
    ap.add_argument('-k', '--shots', type=int, default=DEFAULT_K, help='best shots kept per person')
    ap.add_argument('--min-separation', type=float, default=DEFAULT_MIN_SEPARATION_S,
                    help='minimum seconds between the kept shots of a person')
    ap.add_argument('--box-margin', type=float, default=DEFAULT_BOX_MARGIN,
                    help='margin added around the person box before SCRFD (fraction per side)')
    ap.add_argument('--head-fraction', type=float, default=1.0,
                    help='run SCRFD only on the top fraction of the person box (1.0 = whole box)')
    ap.add_argument('--min-face-score', type=float, default=DEFAULT_MIN_SCORE, help='SCRFD score threshold')
    ap.add_argument('--min-quality', type=float, default=0.0, help='discard faces below this quality score')
    ap.add_argument('--color-order', choices=('bgr', 'rgb'), default='bgr', help='AdaFace input channel order')
    return ap


def main(argv: Optional[Sequence[str]] = None) -> int:
    ap = build_arg_parser()
    args = ap.parse_args(argv)
    if args.fps <= 0:
        ap.error('--fps must be > 0')
    if not 0.0 < args.head_fraction <= 1.0:
        ap.error('--head-fraction must be in (0, 1]')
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
    if args.gallery:
        gallery, gallery_counts = load_gallery(Path(args.gallery), embedder)
        matcher = FaceMatcher(gallery, threshold=args.threshold, min_margin=args.min_margin)

    # Warm-up (lazy ONNX/YOLO init, first-call allocations) so it does not count as stage time.
    _t, warm = next(iter_sampled_frames(clips[0], args.fps))
    model.track(warm, classes=[0], persist=True, tracker='bytetrack.yaml', verbose=False,
                imgsz=args.imgsz, device=args.device)
    detector.detect(warm)
    embedder.embed([np.zeros((112, 112, 3), dtype=np.uint8)])

    replay = FaceReplay(detector, embedder, Path(args.out), k=args.shots, min_separation_s=args.min_separation,
                        box_margin=args.box_margin, head_fraction=args.head_fraction,
                        min_face_score=args.min_face_score, min_quality=args.min_quality, matcher=matcher)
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
    summary += f'\nperson runtime: {usage_summary()}\n'
    (Path(args.out) / 'summary.txt').write_text(summary, encoding='utf-8')
    print(summary)
    return 0


if __name__ == '__main__':
    sys.exit(main())
