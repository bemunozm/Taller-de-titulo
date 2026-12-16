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
    replay = fr.FaceReplay(FakeFaceDetector(), embedder, out, k=5, min_separation_s=0.2, dump_vectors=True)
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
    replay = fr.FaceReplay(FakeFaceDetector(faces=False), ConstEmbedder(np.eye(512)[0]), tmp_path / 'out',
                           dump_vectors=True)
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


# ---------------------------------------------------------------------------
# Nivel `shadow`: vectores de enrolamiento reales, verdad de terreno y barrido de umbrales
# ---------------------------------------------------------------------------
from face_doubles import MODEL_ID, b64_vector, blend, gallery_body, person_entry, unit_vector  # noqa: E402

ANA, BETO = '11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'


def test_vectors_are_not_written_unless_asked(clip, tmp_path):
    for dump, out in ((False, tmp_path / 'plain'), (True, tmp_path / 'dump')):
        replay = fr.FaceReplay(FakeFaceDetector(), AdaFaceEmbedder(FakeEmbedderSession()), out, dump_vectors=dump)
        replay.run_clip(clip, clip.stem, make_pipeline(FakePersonModel()), fps=2.0)
        replay.close()
    plain, dumped = read_jsonl(tmp_path / 'plain')[0], read_jsonl(tmp_path / 'dump')[0]
    assert 'vectors' not in plain and plain['chosen']
    assert len(dumped['vectors']) == len(dumped['chosen']) and len(dumped['vectors'][0]) == 512
    assert '"vectors"' not in (tmp_path / 'plain' / 'tracks.jsonl').read_text(encoding='utf-8')


def test_load_gallery_vectors_accepts_the_people_list_and_the_whole_response(tmp_path):
    people = [person_entry(ANA, unit_vector(0), unit_vector(1)), person_entry(BETO, unit_vector(2)),
              {'userId': 'malo', 'vectors': ['basura']}]
    (tmp_path / 'list.json').write_text(json.dumps(people), encoding='utf-8')
    (tmp_path / 'full.json').write_text(json.dumps(gallery_body('v1', *people)), encoding='utf-8')
    for name in ('list.json', 'full.json'):
        gallery, counts = fr.load_gallery_vectors(tmp_path / name, expected_model=MODEL_ID)
        assert gallery.identities == [ANA, BETO] and counts == {ANA: 2, BETO: 1}
    # se puede sumar a una galeria existente (--gallery + --gallery-vectors)
    merged, _ = fr.load_gallery_vectors(tmp_path / 'list.json', into=FaceGallery.from_mapping({'carpeta': unit_vector(9)[None]}))
    assert merged.identities == ['carpeta', ANA, BETO]


def test_load_gallery_vectors_rejects_another_model_and_bad_shapes(tmp_path):
    (tmp_path / 'other.json').write_text(json.dumps(gallery_body('v1', person_entry(ANA, unit_vector(0)),
                                                                 model='otro+modelo')), encoding='utf-8')
    with pytest.raises(ValueError, match='otro\\+modelo'):
        fr.load_gallery_vectors(tmp_path / 'other.json', expected_model=MODEL_ID)
    (tmp_path / 'bad.json').write_text('{"people": 3}', encoding='utf-8')
    with pytest.raises(ValueError):
        fr.load_gallery_vectors(tmp_path / 'bad.json')


def test_load_truth_validates_its_shape(tmp_path):
    (tmp_path / 't.json').write_text(json.dumps({'c#1': ANA, 'c#2': 'unknown'}), encoding='utf-8')
    assert fr.load_truth(tmp_path / 't.json') == {'c#1': ANA, 'c#2': 'unknown'}
    for bad in ('[1]', '{"c#1": 3}', '{"c#1": ""}'):
        (tmp_path / 'b.json').write_text(bad, encoding='utf-8')
        with pytest.raises(ValueError):
            fr.load_truth(tmp_path / 'b.json')


def m(key, candidate, score, margin, votes=3, frames=3):
    return {'key': key, 'candidate_id': candidate, 'score': score, 'margin': margin, 'votes': votes, 'frames': frames}


def test_decide_follows_the_matcher_rule_from_the_raw_numbers():
    ok = m('a', ANA, 0.5, 0.2)
    assert fr.decide(ok, 0.35, 0.05) == ANA
    assert fr.decide(ok, 0.51, 0.05) is None and fr.decide(ok, 0.35, 0.21) is None      # umbral / margen
    assert fr.decide(m('a', ANA, 0.9, 0.9, votes=1, frames=2), 0.0, 0.0) is None          # sin mayoria estricta
    assert fr.decide(m('a', None, 0.0, 0.0, votes=0, frames=0), 0.0, 0.0) is None          # sin candidato
    assert fr.decide(m('a', ANA, 0.35, 0.05), 0.35, 0.05) == ANA                            # el limite incluye


@pytest.mark.parametrize('truth, decided, outcome', [
    (ANA, ANA, 'correct'), (ANA, BETO, 'confused'), (ANA, None, 'unidentified'),
    ('unknown', None, 'correct_reject'), ('unknown', BETO, 'false_accept'),
])
def test_classify(truth, decided, outcome):
    assert fr.classify(truth, decided) == outcome


def test_evaluate_reports_each_person_totals_and_the_sweep():
    log = [m('c#1', ANA, 0.60, 0.30),                  # Ana: acierto con casi cualquier umbral
           m('c#2', ANA, 0.30, 0.10),                  # Beto etiquetado, el matcher cree Ana: confusion si el umbral baja
           m('c#3', BETO, 0.45, 0.20),                 # un extrano parecido a Beto: falso aceptado si el umbral baja
           m('c#4', None, 0.0, 0.0, votes=0, frames=0),  # un extrano sin rostro: bien rechazado
           m('c#9', ANA, 0.9, 0.9)]                    # sin etiqueta: se ignora
    truth = {'c#1': ANA, 'c#2': BETO, 'c#3': 'unknown', 'c#4': 'unknown', 'c#5': ANA}      # c#5 nunca se vio
    ev = fr.evaluate(log, truth, threshold=0.35, min_margin=0.05)
    outcomes = {p['key']: p['outcome'] for p in ev['people']}
    assert outcomes == {'c#1': 'correct', 'c#2': 'unidentified', 'c#3': 'false_accept', 'c#4': 'correct_reject',
                        'c#5': 'unidentified'}
    assert ev['totals'] == {'correct': 1, 'confused': 0, 'unidentified': 2, 'correct_reject': 1, 'false_accept': 1}
    assert (ev['labelled'], ev['known'], ev['unknown'], ev['unlabelled_seen']) == (5, 3, 2, 1)
    assert [p['seen'] for p in ev['people'] if p['key'] == 'c#5'] == [False]
    sweep = {(r['threshold'], r['min_margin']): r for r in ev['sweep']}
    assert len(sweep) == len(fr.SWEEP_THRESHOLDS) * len(fr.SWEEP_MARGINS) == 40
    assert fr.SWEEP_THRESHOLDS[0] == 0.15 and fr.SWEEP_THRESHOLDS[-1] == 0.6
    # umbral 0.15 / margen 0: acepta a todos los que tienen candidato y mayoria
    low = sweep[(0.15, 0.0)]
    assert (low['correct'], low['false_accept'], low['rejected']) == (1, 2, 2)        # c#1 ok; c#2 confusion y c#3 falso; c#4 y c#5 rechazados
    # umbral 0.5: solo c#1 pasa
    assert (sweep[(0.5, 0.0)]['correct'], sweep[(0.5, 0.0)]['false_accept']) == (1, 0)
    # umbral 0.45: c#3 (0.45) sigue aceptado como falso, c#2 no
    assert sweep[(0.45, 0.05)]['false_accept'] == 1 and sweep[(0.5, 0.05)]['false_accept'] == 0
    for row in ev['sweep']:
        assert row['correct'] + row['false_accept'] + row['rejected'] == 5


def test_format_evaluation_lists_every_person_and_the_table():
    ev = fr.evaluate([m('c#1', ANA, 0.6, 0.3)], {'c#1': ANA, 'c#2': 'unknown'}, 0.35, 0.05)
    text = fr.format_evaluation(ev)
    assert 'c#1: truth=' in text and '-> correct' in text and 'c#2: truth=unknown -> correct_reject' in text
    assert '(track not seen in the replay)' in text and 'threshold margin | correct false_accept rejected' in text
    assert len([line for line in text.splitlines() if line.startswith('       ')]) == 40 or text.count('\n') > 40


def test_replay_records_raw_match_numbers_for_the_evaluation(clip, tmp_path):
    ana = np.eye(512, dtype=np.float32)[0]
    matcher = FaceMatcher(FaceGallery.from_mapping({'ana': ana[None], 'beto': np.eye(512)[1][None]}))
    replay = fr.FaceReplay(FakeFaceDetector(), ConstEmbedder(ana), tmp_path / 'out', matcher=matcher)
    replay.run_clip(clip, clip.stem, make_pipeline(FakePersonModel()), fps=2.0)
    replay.close()
    assert len(replay.match_log) == 1
    entry = replay.match_log[0]
    assert entry['key'] == f'{clip.stem}#1' and entry['candidate_id'] == 'ana' and entry['score'] == pytest.approx(1.0)
    ev = fr.evaluate(replay.match_log, {entry['key']: 'ana'}, 0.35, 0.05)
    assert ev['totals']['correct'] == 1


def test_main_with_truth_and_gallery_vectors_writes_the_evaluation_only_under_out(clip, tmp_path, monkeypatch, capsys):
    import lpr.face.detector as detector_mod
    import lpr.face.embedder as embedder_mod
    import lpr.processor.guardian_pipeline as pipeline_mod
    people = tmp_path / 'people.json'
    people.write_text(json.dumps([person_entry(ANA, unit_vector(0)), person_entry(BETO, unit_vector(1))]), encoding='utf-8')
    truth = tmp_path / 'truth.json'
    truth.write_text(json.dumps({f'{clip.stem}#1': ANA}), encoding='utf-8')
    detector = FakeFaceDetector()
    detector.detect = lambda image: []                           # el calentamiento de main() llama a `detect`
    monkeypatch.setattr(detector_mod, 'load_detector', lambda *a, **k: detector)
    monkeypatch.setattr(embedder_mod, 'load_embedder', lambda *a, **k: ConstEmbedder(unit_vector(0)))
    monkeypatch.setattr(pipeline_mod, 'load_model', lambda *a, **k: FakePersonModel())
    monkeypatch.setattr(pipeline_mod, 'reset_tracker', lambda model: None)
    monkeypatch.setattr(fr, 'iter_sampled_frames', lambda path, fps: iter([(0.0, np.zeros((240, 320, 3), np.uint8))]))
    monkeypatch.chdir(tmp_path)
    out = tmp_path / 'out'
    rc = fr.main(['--clips', str(clip.parent), '--out', str(out), '--gallery-vectors', str(people),
                  '--truth', str(truth), '--fps', '2'])
    assert rc == 0
    summary = (out / 'summary.txt').read_text(encoding='utf-8')
    assert 'ground truth: 1 labelled tracks' in summary and 'threshold margin | correct' in summary
    assert 'vectors' not in (out / 'tracks.jsonl').read_text(encoding='utf-8')
    assert sorted(p.name for p in tmp_path.iterdir()) == ['clips', 'out', 'people.json', 'truth.json']


def test_main_truth_without_a_gallery_is_a_usage_error(clip, tmp_path):
    truth = tmp_path / 't.json'
    truth.write_text('{}', encoding='utf-8')
    with pytest.raises(SystemExit):
        fr.main(['--clips', str(clip.parent), '--out', str(tmp_path / 'o'), '--truth', str(truth)])


def test_main_gallery_vectors_of_another_model_exits_2(clip, tmp_path, monkeypatch, capsys):
    import lpr.face.detector as detector_mod
    import lpr.face.embedder as embedder_mod
    path = tmp_path / 'g.json'
    path.write_text(json.dumps(gallery_body('v1', person_entry(ANA, unit_vector(0)), model='otro+modelo')), encoding='utf-8')
    monkeypatch.setattr(detector_mod, 'load_detector', lambda *a, **k: FakeFaceDetector())
    monkeypatch.setattr(embedder_mod, 'load_embedder', lambda *a, **k: ConstEmbedder(unit_vector(0)))
    import lpr.processor.guardian_pipeline as pipeline_mod
    monkeypatch.setattr(pipeline_mod, 'load_model', lambda *a, **k: FakePersonModel())
    rc = fr.main(['--clips', str(clip.parent), '--out', str(tmp_path / 'o'), '--gallery-vectors', str(path)])
    assert rc == 2 and 'otro+modelo' in capsys.readouterr().err


def test_tracks_jsonl_omits_the_candidate_of_unidentified_people_unless_asked(clip, tmp_path):
    stranger = np.eye(512, dtype=np.float32)[5]
    matcher = FaceMatcher(FaceGallery.from_mapping({'ana': np.eye(512, dtype=np.float32)[0][None]}))
    for flag, name in ((False, 'plain'), (True, 'cand')):
        replay = fr.FaceReplay(FakeFaceDetector(), ConstEmbedder(stranger), tmp_path / name, matcher=matcher,
                               dump_candidates=flag)
        replay.run_clip(clip, clip.stem, make_pipeline(FakePersonModel()), fps=2.0)
        replay.close()
        assert replay.match_log[0]['candidate_id'] == 'ana'           # la medicion en memoria si lo usa
    plain = read_jsonl(tmp_path / 'plain')[0]['match']
    assert plain['identity_id'] is None and plain['candidate_id'] is None and plain['reason'] != 'identified'
    assert read_jsonl(tmp_path / 'cand')[0]['match']['candidate_id'] == 'ana'


# --------------------------------------------------------------------------
# --pipeline new
# --------------------------------------------------------------------------
class FakeRules:
    def __init__(self, mapping):
        self.mapping = mapping

    def person_ids(self, track_ids):
        return {tid: self.mapping.get(tid, tid) for tid in track_ids}


class ScriptedPipeline:
    """One person: ByteTrack id 1 until t=10 s, then id 2 (the rules engine relinks it to person 1); the person
    crosses the line at the first frame with t >= 15 s, the passage is `ready` 1.5 s later (photo window) and the
    person keeps walking until the end of the clip."""

    def __init__(self):
        self.rules = FakeRules({2: 1})
        self.crossed_at = None
        self.decision = None
        self.sent = False

    def process(self, frame, t):
        tid = 1 if t < 10.0 else 2
        passages, events = [], []
        if self.crossed_at is None and t >= 15.0:
            self.crossed_at = t
            self.decision = SimpleNamespace(person_id=1, track_id=tid, crossed_at=t, direction='entry', passage_id=0)
            passages = [self.decision]
        elif self.decision is not None and not self.sent and t >= self.crossed_at + 1.5:
            self.sent = True
            events = [SimpleNamespace(kind='ready', decision=self.decision)]
        return SimpleNamespace(ran_inference=True, inference_ms=1.0, passages=passages, passage_events=events,
                               person_tracks=[(tid, (40.0, 20.0, 280.0, 230.0), 0.8)])


def test_new_pipeline_writes_one_line_per_passage_with_crops_around_the_crossing(clip, tmp_path):
    ana = np.eye(512, dtype=np.float32)[0]
    matcher = FaceMatcher(FaceGallery.from_mapping({'ana': ana[None]}), threshold=0.35, min_margin=0.05)
    replay = fr.FaceReplay(FakeFaceDetector(), ConstEmbedder(ana), tmp_path / 'out', matcher=matcher,
                           pipeline=fr.PIPELINE_NEW)
    pipeline = ScriptedPipeline()
    replay.run_clip(clip, clip.stem, pipeline, fps=2.0)
    replay.close()
    lines = read_jsonl(tmp_path / 'out')
    assert len(lines) == 1                                   # the same person after crossing is not reported again
    line = lines[0]
    assert line['pipeline'] == 'new' and line['track_id'] == 1 and line['t_first'] == 0.0   # survived the id change
    assert line['passage']['crossed_at'] == round(pipeline.crossed_at, 2) and line['passage']['raw_track_id'] == 2
    assert line['passage']['fallback'] is True             # the rest of the track tops up the norm candidates...
    assert 1 <= len(line['chosen']) <= fr.NewPipelineConfig().shots
    assert all(c['in_window'] and abs(c['dt']) <= fr.NewPipelineConfig().window_s for c in line['chosen'])   # ...after the window
    assert any(c['dt'] > 0 for c in line['chosen'])           # crops of the photo window after the crossing count
    assert line['match']['identity_id'] == 'ana'
    assert replay.match_log[0]['aggregation'] == 'topk'


def test_new_pipeline_reports_people_who_never_cross_once(clip, tmp_path):
    replay = fr.FaceReplay(FakeFaceDetector(), ConstEmbedder(np.eye(512)[0]), tmp_path / 'out',
                           pipeline=fr.PIPELINE_NEW)
    replay.run_clip(clip, clip.stem, make_pipeline(FakePersonModel()), fps=2.0)
    replay.close()
    lines = read_jsonl(tmp_path / 'out')
    assert len(lines) == 1 and lines[0]['passage'] is None and lines[0]['chosen']


def test_canonical_people_merges_relinked_ids_and_keeps_the_largest():
    rules = FakeRules({7: 3})
    people = fr.canonical_people(rules, [(3, (0, 0, 10, 10), 0.9), (7, (0, 0, 20, 20), 0.9), (5, (0, 0, 5, 5), 0.9)],
                                 limit=4)
    assert people == [(3, (0.0, 0.0, 20.0, 20.0)), (5, (0.0, 0.0, 5.0, 5.0))]
    assert fr.canonical_people(rules, [(1, (0, 0, 9, 9), 0.9), (2, (0, 0, 3, 3), 0.9)], limit=1)[0][0] == 1


def test_decide_has_no_majority_rule_for_topk():
    match = {**m('c#1', 'ana', 0.5, 0.2, votes=1, frames=3), 'aggregation': 'topk'}
    assert fr.decide(match, 0.35, 0.05) == 'ana'
    assert fr.decide({**match, 'aggregation': 'vote'}, 0.35, 0.05) is None
