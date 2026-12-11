"""`lpr/tools/face_replay.py` with a fake person model, fake face detector and fake ONNX sessions
over a synthetic clip (no weights, no GPU)."""
import json
from pathlib import Path
from types import SimpleNamespace

import cv2
import numpy as np
import pytest
from face_doubles import FakeEmbedderSession, frontal_landmarks

from lpr.face.detector import FaceDetection
from lpr.face.embedder import AdaFaceEmbedder
from lpr.face.matcher import FaceGallery, FaceMatcher
from lpr.processor.guardian_pipeline import GuardianPipeline, MotionGate
from lpr.tools import face_replay as fr
from lpr.tools import guardian_replay as gr


class FakeBoxes:
    def __init__(self, items):
        self.items = items

    def __len__(self):
        return len(self.items)

    def __iter__(self):
        return iter(self.items)


class FakePersonModel:
    """One person that never moves, always the same track id."""

    def __init__(self, tid=1, bbox=(40.0, 20.0, 280.0, 230.0)):
        self.tid, self.bbox = tid, bbox

    def track(self, frame, **kwargs):
        box = SimpleNamespace(id=SimpleNamespace(item=lambda: self.tid), xyxy=np.array([list(self.bbox)]),
                              conf=SimpleNamespace(item=lambda: 0.8))
        return [SimpleNamespace(boxes=FakeBoxes([box]))]


class FakeFaceDetector:
    """Always one frontal face near the top of the person box, in FULL-FRAME coordinates."""

    def __init__(self, faces=True):
        self.faces, self.calls = faces, []

    def detect_in_box(self, frame, box, margin, min_score):
        self.calls.append(tuple(box))
        if not self.faces:
            return []
        lm = frontal_landmarks((160.0, 70.0), 70.0)
        return [FaceDetection(box=(125.0, 35.0, 195.0, 105.0), score=0.93, landmarks=lm)]


class ConstEmbedder:
    def __init__(self, vector):
        self.vector = np.asarray(vector, dtype=np.float32)

    def embed(self, faces):
        return np.tile(self.vector, (len(faces), 1))


@pytest.fixture
def clip(tmp_path: Path) -> Path:
    path = tmp_path / 'clips' / 'access-20261208-a1.avi'
    path.parent.mkdir()
    writer = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*'MJPG'), 4.0, (320, 240))
    if not writer.isOpened():
        pytest.skip('OpenCV sin codificador MJPG')
    rng = np.random.default_rng(0)
    for _ in range(4 * 30):   # 30 s at 4 fps
        writer.write(rng.integers(0, 255, (240, 320, 3), dtype=np.uint8))
    writer.release()
    return path


def make_pipeline(person_model, fps=2.0):
    rules = gr.build_rules('current', [], 1.0 / fps, None)
    return GuardianPipeline(model=person_model, rules=rules, gate=MotionGate(), imgsz=960)


def read_jsonl(out: Path):
    return [json.loads(line) for line in (out / 'tracks.jsonl').read_text(encoding='utf-8').splitlines()]


def test_replay_writes_crops_tracks_and_a_summary(clip, tmp_path):
    out = tmp_path / 'out'
    embedder = AdaFaceEmbedder(FakeEmbedderSession())
    replay = fr.FaceReplay(FakeFaceDetector(), embedder, out, k=5, min_separation_s=0.2)
    pipeline = make_pipeline(FakePersonModel())
    replay.run_clip(clip, clip.stem, pipeline, fps=2.0)
    replay.close()

    records = read_jsonl(out)
    assert len(records) == 1
    rec = records[0]
    assert rec['clip'] == clip.stem and rec['track_id'] == 1 and rec['match'] is None
    assert rec['person_frames'] >= 50 and rec['face_frames'] == rec['person_frames']
    assert 1 <= len(rec['chosen']) <= 5 and len(rec['vectors']) == len(rec['chosen'])
    assert all(len(v) == 512 for v in rec['vectors'])
    qualities = [c['quality'] for c in rec['chosen']]
    assert qualities == sorted(qualities, reverse=True)
    times = sorted(c['t'] for c in rec['chosen'])
    assert all(b - a >= 0.2 for a, b in zip(times, times[1:]))
    assert all(c['interocular_px'] == pytest.approx(28.0, abs=0.5) for c in rec['chosen'])
    for chosen in rec['chosen']:
        image = cv2.imread(str(out / 'faces' / chosen['file']))
        assert image.shape == (112, 112, 3)
    assert list((out / 'faces').glob('*__track1__ctx.jpg'))
    assert rec['chosen'][0]['file'].startswith('access-20261208-a1__t')

    totals = replay.totals
    assert totals.persons == 1 and totals.persons_with_face == 1
    assert len(totals.timings_ms['scrfd']) == totals.inference_frames
    assert len(totals.timings_ms['adaface']) == 1 and len(totals.timings_ms['align_quality']) > 0
    summary = fr.format_summary(totals, None, 1)
    for text in ('persons seen=1', 'with >=1 usable face=1', 'inter-ocular px', 'scrfd', 'adaface',
                 'person_detector', 'frames/s'):
        assert text in summary


def test_person_without_a_face_still_gets_a_line(clip, tmp_path):
    replay = fr.FaceReplay(FakeFaceDetector(faces=False), ConstEmbedder(np.eye(512)[0]), tmp_path / 'out')
    pipeline = make_pipeline(FakePersonModel())
    replay.run_clip(clip, clip.stem, pipeline, fps=2.0)
    replay.close()
    rec = read_jsonl(tmp_path / 'out')[0]
    assert rec['chosen'] == [] and rec['vectors'] == [] and rec['face_frames'] == 0 and rec['person_frames'] > 0
    assert (replay.totals.persons, replay.totals.persons_with_face) == (1, 0)


def test_start_and_end_bound_the_run(clip, tmp_path):
    replay = fr.FaceReplay(FakeFaceDetector(), ConstEmbedder(np.eye(512)[0]), tmp_path / 'out')
    pipeline = make_pipeline(FakePersonModel())
    replay.run_clip(clip, clip.stem, pipeline, fps=2.0, start=10.0, end=20.0)
    replay.close()
    rec = read_jsonl(tmp_path / 'out')[0]
    assert 9.9 <= rec['t_first'] and rec['t_last'] <= 20.1 and replay.totals.frames <= 22


def test_gallery_match_is_recorded_per_person(clip, tmp_path):
    ana = np.eye(512, dtype=np.float32)[0]
    matcher = FaceMatcher(FaceGallery.from_mapping({'ana': ana[None], 'beto': np.eye(512)[1][None]}))
    replay = fr.FaceReplay(FakeFaceDetector(), ConstEmbedder(ana), tmp_path / 'out', matcher=matcher)
    pipeline = make_pipeline(FakePersonModel())
    replay.run_clip(clip, clip.stem, pipeline, fps=2.0)
    replay.close()
    match = read_jsonl(tmp_path / 'out')[0]['match']
    assert match['identity_id'] == 'ana' and match['reason'] == 'identified' and match['votes'] == match['frames']
    assert replay.totals.identified == 1
    assert 'identified=1' in fr.format_summary(replay.totals, None, 1, {'ana': 3, 'beto': 2})


def test_head_fraction_limits_the_region_given_to_the_detector(clip, tmp_path):
    detector = FakeFaceDetector()
    replay = fr.FaceReplay(detector, ConstEmbedder(np.eye(512)[0]), tmp_path / 'out', head_fraction=0.4)
    pipeline = make_pipeline(FakePersonModel(bbox=(40.0, 20.0, 280.0, 220.0)))
    replay.run_clip(clip, clip.stem, pipeline, fps=2.0, end=3.0)
    replay.close()
    assert detector.calls and all(c == (40.0, 20.0, 280.0, 100.0) for c in detector.calls)


def test_pick_face_requires_the_face_inside_the_person_box():
    inside = FaceDetection((10, 10, 20, 20), 0.6, np.zeros((5, 2)))
    better_outside = FaceDetection((200, 10, 210, 20), 0.99, np.zeros((5, 2)))
    assert fr.pick_face([better_outside, inside], (0, 0, 100, 100)) is inside
    assert fr.pick_face([better_outside], (0, 0, 100, 100)) is None


def test_load_gallery_reads_identity_folders_and_skips_wrong_sizes(tmp_path):
    (tmp_path / 'ana').mkdir()
    (tmp_path / 'beto').mkdir()
    cv2.imwrite(str(tmp_path / 'ana' / 'a1.jpg'), np.full((112, 112, 3), 90, np.uint8))
    cv2.imwrite(str(tmp_path / 'ana' / 'a2.png'), np.full((112, 112, 3), 120, np.uint8))
    cv2.imwrite(str(tmp_path / 'ana' / 'context.jpg'), np.full((300, 200, 3), 120, np.uint8))
    cv2.imwrite(str(tmp_path / 'beto' / 'b1.jpg'), np.full((112, 112, 3), 30, np.uint8))
    gallery, counts = fr.load_gallery(tmp_path, ConstEmbedder(np.eye(512)[0]))
    assert counts == {'ana': 2, 'beto': 1} and gallery.identities == ['ana', 'beto']


def test_filenames_follow_the_documented_pattern():
    assert fr.shot_filename('cam 1/a', 12.34, 7, 2, 0.8349) == 'cam_1_a__t12.3__track7__2_q0.83.jpg'
    assert fr.context_filename('c', 1.0, 3) == 'c__t1.0__track3__ctx.jpg'


def test_main_reports_missing_weights_with_exit_code_2(clip, tmp_path, capsys):
    rc = fr.main(['--clips', str(clip.parent), '--out', str(tmp_path / 'o')])
    assert rc == 2 and 'face models unavailable' in capsys.readouterr().err


def test_main_without_clips_exits_1(tmp_path, capsys):
    (tmp_path / 'empty').mkdir()
    assert fr.main(['--clips', str(tmp_path / 'empty'), '--out', str(tmp_path / 'o')]) == 1
