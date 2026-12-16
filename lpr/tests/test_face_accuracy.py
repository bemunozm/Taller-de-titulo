"""Precision del reconocimiento facial en el worker: asociacion rostro<->persona, identidad canonica ante el
re-enlace, calidad robusta a rejas, ventana del cruce, mejor toma por la norma del vector, agregacion
`vote`/`mean`, detalle de auditoria del paso (`face_shots` / `identity.crops`) y `POST /face/embed-aligned`.
Sin pesos ni onnxruntime: detectores y embedders falsos."""
import base64
import time
from types import SimpleNamespace

import cv2
import numpy as np
import pytest
from face_doubles import FakeEmbedderSession, IndexEmbedder, aligned_crop, blend, frontal_landmarks, unit_vector
from fastapi.testclient import TestClient
from test_face_collector import PERSON, QueueDetector, face_at, make_collector, run_one
from test_face_shadow import ANA, BETO, make_identifier
from test_guardian_passage import LINE, STEP, drive, feed, gw, passage_worker, person, ramp  # noqa: F401  (gw: fixture)

from lpr.api import client as api_client
from lpr.api import manager as mgr
from lpr.face import association, degrade, embed_aligned, quality, selection
from lpr.face.align import ARCFACE_TEMPLATE
from lpr.face.best_shot import BestShotCollector, FaceCandidate, too_close
from lpr.face.degrade import DegradeSpec, spec_from_options
from lpr.face.detector import FaceDetection, pick_face
from lpr.face.embedder import AdaFaceEmbedder
from lpr.face.enroll_admission import AdmissionGate
from lpr.face.enroll_service import FaceEnrollmentService
from lpr.face.matcher import AGGREGATION_MEAN, FaceGallery, FaceMatcher
from lpr.processor.face_collector import FaceCollector, FaceShots, ShotInfo
from lpr.processor.face_identity import ShadowIdentifier
from lpr.processor.guardian_rules import GuardianConfig, GuardianRules

NOISE = np.random.default_rng(11).integers(0, 255, (1000, 1000, 3), dtype=np.uint8)


def det(center, width, score=0.9):
    cx, cy = center
    return FaceDetection(box=(cx - width / 2, cy - width / 2, cx + width / 2, cy + width / 2), score=score,
                         landmarks=frontal_landmarks(center, width))


# ---------------------------------------------------------------------------
# A. Asociacion rostro <-> persona
# ---------------------------------------------------------------------------
BOX = (400.0, 100.0, 700.0, 700.0)        # 300 x 600: head band = top 40 % = y 100..340


def test_a_face_below_the_head_band_is_not_the_persons():
    low = det((550.0, 500.0), 80.0)                       # in the torso/legs: somebody else's, behind
    assert association.face_fit(low, BOX) == 0.0
    assert pick_face([low], BOX, head_fraction=0.4) is None
    # legacy behaviour (replay tool): inside the box is enough
    assert pick_face([low], BOX) is low


def test_the_face_of_the_person_behind_the_grille_is_not_adopted():
    """Real case: a face detected in the person's box with margin that belongs to somebody on the other side."""
    mine, theirs = det((550.0, 190.0), 70.0, score=0.80), det((420.0, 600.0), 70.0, score=0.99)
    assert pick_face([theirs, mine], BOX, head_fraction=0.4) is mine
    collector = make_collector(QueueDetector([theirs]))
    run_one(collector, 1.0, [(1, BOX, 0.9)])
    assert collector.take_shots(1).items == []                # nothing was adopted


@pytest.mark.parametrize('width', [10.0, 8.0, 260.0])
def test_an_implausible_face_width_is_rejected(width):
    assert association.face_fit(det((550.0, 190.0), width), BOX) == 0.0


def test_a_plausible_face_in_the_head_band_fits_and_the_closest_to_the_head_wins():
    centered, off = det((550.0, 190.0), 80.0, score=0.85), det((690.0, 330.0), 80.0, score=0.90)
    assert association.face_fit(centered, BOX) > association.face_fit(off, BOX) > 0.0
    assert pick_face([off, centered], BOX, head_fraction=0.4) is centered       # weighted by distance, not just score


def test_one_face_belongs_to_one_person_only():
    a, b = (1, (400.0, 100.0, 700.0, 700.0)), (2, (800.0, 100.0, 1100.0, 700.0))
    face_a = det((550.0, 190.0), 80.0)
    assigned = association.assign_faces([a, b], [face_a, det((550.0, 190.0), 80.0, 0.7)])    # same face twice
    assert assigned == {1: face_a}


def test_each_person_gets_their_own_face_even_when_one_is_better_scored():
    a, b = (1, (400.0, 100.0, 700.0, 700.0)), (2, (600.0, 100.0, 900.0, 700.0))
    fa, fb = det((520.0, 180.0), 80.0, 0.99), det((780.0, 180.0), 80.0, 0.6)
    assigned = association.assign_faces([a, b], [fb, fa])
    assert assigned == {1: fa, 2: fb}


def test_a_face_that_two_people_claim_equally_is_dropped_for_the_frame():
    a, b = (1, (400.0, 100.0, 700.0, 700.0)), (2, (420.0, 100.0, 720.0, 700.0))      # overlapping people
    shared = det((560.0, 190.0), 80.0)
    assert association.assign_faces([a, b], [shared]) == {}
    # ... but once one of them already has a clearly better face, the shared one is not ambiguous for the other
    clear = det((410.0, 130.0), 70.0)
    result = association.assign_faces([a, b], [shared, clear], ambiguity_ratio=0.99)
    assert set(result) <= {1, 2} and len(set(map(id, result.values()))) == len(result)


def test_the_collector_searches_only_the_head_band_and_assigns_exclusively():
    seen = []

    class Recorder(QueueDetector):
        def detect_in_box(self, frame, box, margin, min_score):
            seen.append(tuple(box))
            return super().detect_in_box(frame, box, margin, min_score)

    face = det((550.0, 190.0), 80.0)
    people = [(1, BOX, 0.9), (2, (420.0, 100.0, 720.0, 700.0), 0.9)]
    collector = make_collector(Recorder([face]))
    assert collector.head_fraction == 0.4
    run_one(collector, 1.0, people)
    assert seen[0] == (400.0, 100.0, 700.0, 340.0)           # the head band, not the whole body
    assert collector.take_shots(1).items == [] and collector.take_shots(2).items == []    # ambiguous: nobody took it


def test_a_shared_face_between_tracks_is_never_stored_twice():
    face = det((550.0, 190.0), 80.0)
    collector = make_collector(QueueDetector([face]))
    run_one(collector, 1.0, [(1, BOX, 0.9), (2, (800.0, 100.0, 1100.0, 700.0), 0.9)])
    owners = [t for t in (1, 2) if collector.take_shots(t).items]
    assert owners == [1]


# ---------------------------------------------------------------------------
# A. Identidad canonica (re-enlace)
# ---------------------------------------------------------------------------
def test_relink_gives_the_new_track_id_the_canonical_person():
    rules = GuardianRules(GuardianConfig())
    box = (100.0, 100.0, 140.0, 260.0)
    rules.update(1.0, [(5, box, 0.9)], (1000, 1000))
    assert rules.person_ids([5]) == {5: 5}
    rules.update(2.0, [(9, (102.0, 101.0, 142.0, 261.0), 0.9)], (1000, 1000))      # ByteTrack changed the id
    assert rules.person_ids([9, 77]) == {9: 5}                                      # unknown ids do not appear


def test_a_passage_decision_carries_the_canonical_person_even_after_a_relink():
    rules = GuardianRules(GuardianConfig())
    rules.set_passage_line(LINE)
    decisions = []
    for i, y in enumerate(ramp(300, 700, 21)):
        tid = 1 if i < 8 else 7                            # the id changes before the crossing
        rules.update(i * STEP, [(tid, person(y), 0.9)], (1000, 1000))
        decisions += rules.take_passages()
    assert len(decisions) == 1 and decisions[0].track_id == 7 and decisions[0].person_id == 1


def test_the_worker_keys_the_collector_by_person_so_the_passage_takes_its_own_crops(gw, monkeypatch):
    from test_face_shadow import shadow_passage

    worker, post, _service = shadow_passage(gw, monkeypatch)

    class Head:
        def detect_in_box(self, frame, region, margin, min_score):
            x1, y1, x2, _ = region
            return [det(((x1 + x2) / 2.0, y1 + 24.0), 18.0)]

    collector = worker._face_collector = FaceCollector(lambda: Head(), name='t', min_quality=0.0)
    t0 = time.monotonic()
    for i, y in enumerate(ramp(300, 700, 21)):
        tid = 1 if i < 8 else 7                            # ByteTrack changes the id mid-walk
        dets = [(tid, person(y), 0.9)]
        feed(worker, t0 + i * STEP, dets, frame=NOISE)
        worker._offer_faces(NOISE, t0 + i * STEP, SimpleNamespace(person_tracks=dets))
        collector._future.result(timeout=5)
    assert set(collector._shots._tracks) == {1}            # ONE person (frames of ids 1 AND 7), not two tracks
    worker._flush_passages()
    body = post.calls[0]['json']
    assert body['trackId'] == 7 and len(body['face_shots']) == 5
    times = [s['dt'] for s in body['face_shots']]
    assert all(abs(dt) <= 1.5 for dt in times)                                      # around the crossing


# ---------------------------------------------------------------------------
# B. Calidad robusta a la reja
# ---------------------------------------------------------------------------
def _face_texture(blur=2.5, seed=0):
    rng = np.random.default_rng(seed)
    yy, xx = np.mgrid[0:112, 0:112]
    img = np.full((112, 112), 150.0, np.float32) + 25 * np.exp(-(((xx - 56) / 45.0) ** 2 + ((yy - 56) / 55.0) ** 2))

    def ellipse(cx, cy, rx, ry, depth):
        img[(((xx - cx) / rx) ** 2 + ((yy - cy) / ry) ** 2) < 1] -= depth

    for args in ((38, 52, 8, 4, 80), (74, 52, 8, 4, 80), (38, 43, 11, 2, 50), (74, 43, 11, 2, 50),
                 (56, 72, 3, 10, 30), (56, 92, 13, 4, 60), (56, 10, 40, 8, 70)):
        ellipse(*args)
    img = cv2.GaussianBlur(img, (0, 0), blur) + rng.normal(0, 1.0, img.shape)
    return cv2.cvtColor(np.clip(img, 0, 255).astype(np.uint8), cv2.COLOR_GRAY2BGR)


def _with_bars(crop, period=16, width=6, value=45, tilt=0.0):
    mask = np.zeros((112, 112), np.float32)
    for x in range(0, 112, period):
        mask[:, x:x + width] = 1.0
    if tilt:
        mask = cv2.warpAffine(mask, cv2.getRotationMatrix2D((56, 56), tilt, 1.0), (112, 112))
    mask = cv2.GaussianBlur(mask, (0, 0), 1.0)[:, :, None]
    return (crop.astype(np.float32) * (1 - mask) + value * mask).astype(np.uint8)


LANDMARKS = ARCFACE_TEMPLATE * 0.6


@pytest.mark.parametrize('kwargs', [dict(), dict(tilt=8.0), dict(period=10, width=3), dict(value=110)])
def test_a_crop_seen_through_bars_scores_below_the_same_crop_without_them(kwargs):
    clean = _face_texture()
    barred = _with_bars(clean, **kwargs)
    q_clean = quality.compute_quality(LANDMARKS, 0.9, clean)
    q_barred = quality.compute_quality(LANDMARKS, 0.9, barred)
    assert q_barred.score < 0.5 * q_clean.score
    assert q_barred.bars > 0.9 and q_clean.bars == 0.0
    assert q_barred.bars_ratio > 10.0 > 1.0 > q_clean.bars_ratio


def test_the_old_laplacian_metric_rewarded_the_bars_and_the_new_one_does_not():
    clean, barred = _face_texture(), _with_bars(_face_texture())
    assert quality.sharpness_variance(barred) > 3 * quality.sharpness_variance(clean)          # the old bug
    assert quality.directional_sharpness(barred) < 1.2 * quality.directional_sharpness(clean)  # fixed


def test_the_bar_penalty_leaves_ordinary_faces_alone():
    for blur in (1.5, 2.5, 4.0, 6.0):
        occlusion = quality.bar_occlusion(_face_texture(blur=blur))
        assert occlusion['strength'] == 0.0 and occlusion['ratio'] < quality.BAR_RATIO_FREE
    flat = quality.bar_occlusion(np.full((112, 112, 3), 128, np.uint8))
    assert flat['strength'] == 0.0 and flat['ratio'] == pytest.approx(1.0)


def test_directional_sharpness_is_monotonic_with_blur_and_zero_when_flat():
    values = [quality.directional_sharpness(_face_texture(blur=b)) for b in (1.0, 2.0, 4.0, 8.0)]
    assert values == sorted(values, reverse=True) and values[0] > values[-1]
    assert quality.directional_sharpness(np.full((112, 112, 3), 9, np.uint8)) == 0.0


# ---------------------------------------------------------------------------
# C. Ventana del cruce
# ---------------------------------------------------------------------------
def cand(t, q=0.5):
    return FaceCandidate(aligned=np.zeros((112, 112, 3), np.uint8), quality=q, timestamp=t, box=(0, 0, 1, 1))


def test_the_window_comes_first_and_the_rest_of_the_track_tops_it_up():
    pool = [cand(t, q) for t, q in [(0.0, 0.99), (1.0, 0.4), (1.1, 0.9), (1.5, 0.5), (2.0, 0.6), (2.2, 0.7), (4.4, 0.95)]]
    sel = selection.select_around_crossing(pool, crossed_at=2.0, limit=5, window_s=1.5, min_separation_s=0.25)
    assert [c.timestamp for c in sel.shots] == [1.1, 2.2, 1.5, 0.0, 4.4]     # window by quality, then the rest
    assert sel.in_window == [True, True, True, False, False] and sel.fallback
    times = sorted(c.timestamp for c in sel.shots)
    assert all(b - a >= 0.25 - 1e-9 for a, b in zip(times, times[1:]))      # 1.0 lost to 1.1 and 2.0 to 2.2
    only_window = selection.select_around_crossing(pool, crossed_at=2.0, limit=3, window_s=1.5, min_separation_s=0.25)
    assert [c.timestamp for c in only_window.shots] == [1.1, 2.2, 1.5] and not only_window.fallback


def test_consecutive_frames_at_5_fps_are_not_too_close():
    # index / 25 fps, every 5th frame: 18.4 - 18.2 == 0.19999999999999929 in floating point.
    times = [i / 25.0 for i in range(455, 480, 5)]
    pool = BestShotCollector(k=16, min_separation_s=0.2)
    for t in times:
        assert pool.offer(1, cand(t, 0.5))
    assert len(pool.shots(1)) == len(times)
    sel = selection.select_around_crossing(pool.finish(1), crossed_at=times[2], limit=5, window_s=1.5,
                                           min_separation_s=0.2)
    assert len(sel.shots) == 5 and all(sel.in_window)
    assert too_close(1.0, 1.1, 0.2) and not too_close(18.2, 18.4, 0.2)


def test_near_duplicate_frames_collapse_to_one():
    pool = [cand(2.0 + 0.05 * i, 0.5 + 0.01 * i) for i in range(8)]
    sel = selection.select_around_crossing(pool, 2.0, limit=5, window_s=1.5, min_separation_s=0.25)
    assert len(sel.shots) == 2                                                            # 0.35 s span / 0.25 s


def test_an_empty_window_falls_back_to_the_best_of_the_track_and_says_so():
    pool = [cand(0.0, 0.3), cand(0.5, 0.8), cand(1.0, 0.6), cand(9.0, 0.7)]
    sel = selection.select_around_crossing(pool, crossed_at=5.0, limit=3, window_s=1.5)
    assert sel.fallback and sel.in_window == [False] * 3 and [c.quality for c in sel.shots] == [0.8, 0.7, 0.6]
    partial = selection.select_around_crossing(pool + [cand(5.1, 0.2)], crossed_at=5.0, limit=5, window_s=1.5)
    assert partial.in_window == [True, False, False, False, False] and partial.fallback
    assert partial.shots[0].timestamp == 5.1                     # the window first even when it is the worst


def test_take_shots_reports_dt_relative_to_the_crossing_and_the_fallback_flag():
    detector = QueueDetector([face_at(80)])
    collector = FaceCollector(lambda: detector, name='t', min_quality=0.0, window_s=1.0, min_separation_s=0.0)
    for t in (10.0, 10.5, 11.0, 14.0):
        run_one(collector, t, [(1, PERSON, 0.9)])
    shots = collector.take_shots(1, crossed_at=10.5, limit=8)
    assert sorted(round(i.dt, 3) for i in shots.items if i.in_window) == [-0.5, 0.0, 0.5]
    # the window is a preference: the rest of the track tops the list up, after the window and flagged
    assert [round(i.dt, 3) for i in shots.items if not i.in_window] == [3.5] and shots.fallback
    assert [i.in_window for i in shots.items] == [True, True, True, False]
    only = make_collector(QueueDetector([face_at(80)]), min_separation_s=0.0, window_s=1.0)
    for t in (10.0, 10.5, 11.0):
        run_one(only, t, [(1, PERSON, 0.9)])
    assert not only.take_shots(1, crossed_at=10.5, limit=8).fallback
    again = make_collector(QueueDetector([face_at(80)]))
    run_one(again, 3.0, [(1, PERSON, 0.9)])
    late = again.take_shots(1, crossed_at=20.0)
    assert late.fallback and late.items[0].in_window is False and late.items[0].dt == pytest.approx(-17.0)


# ---------------------------------------------------------------------------
# D. Agregacion vote | mean
# ---------------------------------------------------------------------------
def _gallery():
    return FaceGallery.from_mapping({ANA: np.stack([unit_vector(0)]), BETO: np.stack([unit_vector(1)])})


def test_mean_survives_one_bad_crop_where_vote_loses_the_mean_score():
    good = blend(0, 40, 0.8)                                # close to ANA
    bad = blend(1, 40, 0.9)                                 # an occluded crop that looks like BETO
    crops = np.stack([good, good, good, bad, good])
    matcher = FaceMatcher(_gallery(), threshold=0.6, min_margin=0.05)
    vote = matcher.match(crops)
    mean = matcher.match(crops, weights=[1, 1, 1, 0.2, 1], aggregation=AGGREGATION_MEAN)
    assert mean.identity_id == ANA and mean.reason == 'identified' and mean.votes == 4 and mean.frames == 5
    assert mean.score > vote.score and mean.margin > vote.margin


def test_mean_has_no_majority_rule_and_weights_matter():
    matcher = FaceMatcher(_gallery(), threshold=0.2, min_margin=0.05)
    a, b = unit_vector(0), unit_vector(1)
    heavy_a = matcher.match(np.stack([a, b, b]), weights=[10.0, 0.1, 0.1], aggregation='mean')
    heavy_b = matcher.match(np.stack([a, b, b]), weights=[0.1, 1.0, 1.0], aggregation='mean')
    assert heavy_a.candidate_id == ANA and heavy_b.candidate_id == BETO
    assert matcher.match(np.stack([a, b, b]), aggregation='vote').reason in ('identified', 'low_margin', 'low_score')
    with pytest.raises(ValueError):
        matcher.match(np.stack([a]), aggregation='median')


def test_mean_of_cancelling_vectors_is_not_a_match_and_never_crashes():
    result = FaceMatcher(_gallery()).match(np.stack([unit_vector(5), -unit_vector(5)]), aggregation='mean')
    assert result.identity_id is None and result.reason == 'low_score'


def test_per_crop_gives_top1_and_top2_without_vectors():
    crops = FaceMatcher(_gallery()).per_crop(np.stack([blend(0, 1, 0.8), unit_vector(1), unit_vector(9)]))
    assert [c.top1_id for c in crops] == [ANA, BETO, ANA] and crops[1].top1 == pytest.approx(1.0)
    assert crops[0].top2 == pytest.approx(1 - 0.8 / np.hypot(0.8, 0.2) + 0.2 / np.hypot(0.8, 0.2), abs=0.9)
    assert FaceMatcher(_gallery()).per_crop(np.zeros((0, 512))) == []


def test_topk_ignores_one_bad_crop_and_does_not_dilute_with_weak_extras():
    matcher = FaceMatcher(_gallery(), threshold=0.6, min_margin=0.05)
    good, bad = blend(0, 40, 0.8), blend(1, 40, 0.9)
    crops = np.stack([good, bad, good, good, bad])
    weights = [0.9, 0.2, 0.8, 0.7, 0.1]                 # the bad ones have the worst quality
    top = matcher.match(crops, weights=weights, aggregation='topk', topk=3)
    assert top.identity_id == ANA and top.votes == 3 and top.frames == 5 and top.reason == 'identified'
    assert top.score > matcher.match(crops, aggregation='vote').score
    # a bad crop INSIDE the best K only lowers the mean, it cannot flip the winner by itself
    mixed = matcher.match(crops, weights=[0.9, 0.85, 0.8, 0.1, 0.1], aggregation='topk', topk=3)
    assert mixed.candidate_id == ANA and mixed.votes == 2 and mixed.score < top.score


def test_topk_tie_goes_to_the_higher_peak_and_a_tie_in_means_fails_the_margin():
    matcher = FaceMatcher(_gallery(), threshold=0.1, min_margin=0.05)
    a, b = unit_vector(0), unit_vector(1)
    tie = matcher.match(np.stack([a, b]), weights=[1.0, 1.0], aggregation='topk', topk=2)
    assert tie.identity_id is None and tie.reason == 'low_margin' and tie.margin == pytest.approx(0.0, abs=1e-6)
    assert tie.votes == 1 and tie.candidate_id == ANA                  # equal means: first by peak then order, deterministic


def test_topk_with_a_single_crop_or_fewer_than_k_uses_what_there_is():
    matcher = FaceMatcher(_gallery(), threshold=0.5, min_margin=0.05)
    one = matcher.match(np.stack([unit_vector(1)]), aggregation='topk', topk=3)
    assert one.identity_id == BETO and one.votes == 1 and one.frames == 1 and one.score == pytest.approx(1.0)
    two = matcher.match(np.stack([unit_vector(0), unit_vector(0)]), weights=[0.5, 0.4], aggregation='topk', topk=5)
    assert two.identity_id == ANA and two.votes == 2
    # no strict majority is required: 1 of 3 frames is enough when the mean clears the threshold
    split = matcher.match(np.stack([unit_vector(0), unit_vector(1), unit_vector(1)]), weights=[1, 0.9, 0.1],
                          aggregation='topk', topk=3)
    assert split.reason != 'no_majority'


def test_the_default_identifier_uses_topk_and_reports_it():
    identifier, _s, _m = make_identifier(aggregation='topk')
    identity = identifier.identify([aligned_crop(0)] * 3)
    assert identity['aggregation'] == 'topk' and identity['userId'] == ANA and identity['votes'] == 3
    identifier.shutdown()


# ---------------------------------------------------------------------------
# B. Norma del vector y mejor toma
# ---------------------------------------------------------------------------
def test_embed_with_norm_reads_the_second_output_or_the_raw_norm():
    two = AdaFaceEmbedder(FakeEmbedderSession(two_outputs=True))
    vectors, norms = two.embed_with_norm([aligned_crop(5), aligned_crop(9)])
    assert vectors.shape == (2, 512) and np.allclose(np.linalg.norm(vectors, axis=1), 1.0, atol=1e-5)
    assert norms.shape == (2,) and np.all(norms > 0)
    one = AdaFaceEmbedder(FakeEmbedderSession())             # a single UNNORMALISED output: the norm is its length
    _v, norms_one = one.embed_with_norm([aligned_crop(5)])
    assert norms_one is not None and norms_one[0] > 1.5
    assert np.array_equal(one.embed([aligned_crop(5)]), one.embed_with_norm([aligned_crop(5)])[0])


def test_an_already_unit_output_has_no_informative_norm():
    class Unit:
        def get_inputs(self):
            return [SimpleNamespace(name='input', shape=['?', 3, 112, 112])]

        def run(self, _o, feed):
            n = feed['input'].shape[0]
            v = np.zeros((n, 512), np.float32)
            v[:, 0] = 1.0
            return [v]

    vectors, norms = AdaFaceEmbedder(Unit()).embed_with_norm([aligned_crop(1)])
    assert norms is None and vectors.shape == (1, 512)
    assert AdaFaceEmbedder(Unit()).embed_with_norm([])[1].shape == (0,)


class NormEmbedder(IndexEmbedder):
    """Todos los recortes son ANA (e_0); la norma sale del primer pixel via `norms`."""

    def __init__(self, norms, **kw):
        super().__init__(table={p: unit_vector(0) for p in norms}, **kw)
        self.norms, self.batches = norms, []

    def embed_with_norm(self, faces):
        self.batches.append(len(faces))
        return self.embed(faces), np.array([self.norms[int(f[0, 0, 0])] for f in faces], dtype=np.float32)


def items(spec):
    """[(pixel, cheap_quality, in_window)] -> ShotInfo list (best cheap first, as the collector gives them)."""
    return [ShotInfo(aligned=aligned_crop(p), quality=q, cheap_quality=q, det_score=0.9, dt=0.0, in_window=w,
                     jpeg=b'\xff\xd8\xff' + bytes([p])) for p, q, w in spec]


def test_the_best_shot_is_ranked_by_the_vector_norm_and_the_vectors_are_kept():
    embedder = NormEmbedder({10: 12.0, 11: 30.0, 12: 28.0, 13: 5.0})
    identifier, _s, _m = make_identifier(embedder=embedder, norm_weight=0.7, norm_candidates=4)
    shots = FaceShots(best=None, aligned=[], k=2, items=items([(10, 0.9, True), (11, 0.5, True),
                                                                (12, 0.4, True), (13, 0.8, True)]))
    identity = identifier.identify(shots)
    assert embedder.batches == [4]                                           # ONE batch for the 4 candidates
    assert [int(i.aligned[0, 0, 0]) for i in shots.items] == [11, 12]        # the sharp-looking 10 / 13 lost
    assert [i.norm for i in shots.items] == [30.0, 28.0] and all(i.vector is not None for i in shots.items)
    assert shots.items[0].quality > shots.items[1].quality and [int(a[0, 0, 0]) for a in shots.aligned] == [11, 12]
    assert shots.best_now().jpeg == b'\xff\xd8\xff' + bytes([11])             # the best JPEG follows the ranking
    assert identity['userId'] == ANA and identity['frames'] == 2 and len(identity['crops']) == 2
    identifier.shutdown()


def test_at_most_norm_candidates_are_vectorised_and_k_without_an_informative_norm():
    embedder = NormEmbedder({p: 10.0 + p for p in range(20, 28)})
    identifier, _s, _m = make_identifier(embedder=embedder, norm_candidates=3)
    shots = FaceShots(best=None, aligned=[], k=2, items=items([(p, 0.9 - 0.01 * p, True) for p in range(20, 28)]))
    identifier.identify(shots)
    assert embedder.batches == [3] and len(shots.items) == 2                   # N, not 8
    plain = IndexEmbedder()                                                    # no `embed_with_norm`: no norm
    identifier2, _s2, _m2 = make_identifier(embedder=plain, norm_candidates=8)
    shots2 = FaceShots(best=None, aligned=[], k=2, items=items([(p, 0.9 - 0.01 * p, True) for p in range(0, 6)]))
    identifier2.identify(shots2)
    assert plain.calls == 1 and [i.norm for i in shots2.items] == [None, None]
    again = FaceShots(best=None, aligned=[], k=2, items=items([(p, 0.9, True) for p in range(0, 6)]))
    identifier2.identify(again)
    assert [len(c) for c in [again.items]] == [2]                              # K only once it knows there is no norm
    identifier.shutdown()
    identifier2.shutdown()


def test_the_gallery_empty_never_vectorises_even_with_candidates():
    embedder = NormEmbedder({1: 10.0})
    identifier, _s, _m = make_identifier(embedder=embedder, people=())
    shots = FaceShots(best=None, aligned=[], k=2, items=items([(1, 0.9, True)]))
    assert identifier.identify(shots) is None and embedder.batches == []
    identifier.shutdown()


def test_identity_detail_has_aggregation_and_aligned_crops_and_can_be_switched_off():
    identifier, _s, _m = make_identifier(embedder=NormEmbedder({1: 10.0, 2: 20.0}), aggregation='mean')
    shots = FaceShots(best=None, aligned=[], k=5, items=items([(1, 0.9, True), (2, 0.8, True)]))
    identity = identifier.identify(shots)
    assert identity['aggregation'] == 'mean' and len(identity['crops']) == 2
    assert set(identity['crops'][0]) == {'top1_user_id', 'top1', 'top2'} and identity['crops'][0]['top1_user_id'] == ANA
    assert identity['reason'] == 'identified'
    identifier.shutdown()
    quiet, _s2, _m2 = make_identifier(send_detail=False)
    assert 'crops' not in quiet.identify([aligned_crop(0)] * 3)
    anonymous, _s3, _m3 = make_identifier(crop_user_ids=False)
    crops = anonymous.identify([aligned_crop(0)] * 3)['crops']
    assert [c['top1_user_id'] for c in crops] == [None] * 3 and crops[0]['top1'] == pytest.approx(1.0)
    quiet.shutdown()
    anonymous.shutdown()


def test_crop_user_id_only_travels_when_the_crop_is_close_to_the_threshold():
    # threshold 0.35, margin 0.10 -> floor 0.25: a clear neighbour keeps its id, a weak one goes null WITH its scores
    identifier, _s, _m = make_identifier()
    identifier.threshold, identifier.crop_margin = 0.35, 0.10
    strong = identifier.identify([aligned_crop(0)] * 3)['crops']
    assert all(c['top1_user_id'] == ANA and c['top1'] >= 0.25 for c in strong)
    identifier.crop_margin = 0.0
    identifier.threshold = 1.5                                      # nothing reaches it any more
    weak = identifier.identify([aligned_crop(0)] * 3)['crops']
    assert all(c['top1_user_id'] is None and c['top1'] == pytest.approx(1.0) for c in weak)
    identifier.shutdown()


# ---------------------------------------------------------------------------
# E. Payload del paso
# ---------------------------------------------------------------------------
class ItemsCollector:
    """Colector falso que entrega `items` (como el real) para probar el payload."""

    def __init__(self, items, k=5):
        self._items, self.k, self.calls = items, k, []

    def take_shots(self, track_id, crossed_at=None, limit=None):
        self.calls.append((track_id, crossed_at, limit))
        return FaceShots(best=None, aligned=[i.aligned.copy() for i in self._items[: self.k]], detecting=True,
                         items=list(self._items), k=self.k)

    def submit(self, *a):
        return True

    def reset(self):
        pass

    def shutdown(self):
        pass


def _passage(gw, monkeypatch, collector, mode='shadow', statuses=(201,), embedder=None):
    # `face_shots` only travel in shadow WITH an `identity`, so the default mode is shadow (real gallery double)
    from test_face_shadow import shadow_passage

    worker, post, _service = shadow_passage(gw, monkeypatch, camera_mode=mode, global_mode=mode, statuses=statuses,
                                               embedder=embedder)
    worker._face_collector = collector
    return worker, post


def test_the_passage_carries_face_shots_with_the_exact_contract(gw, monkeypatch):
    shots = items([(1, 0.9, True), (2, 0.7, True)])
    shots[0].norm, shots[0].dt, shots[1].dt = 21.12345, -0.4, 0.3
    worker, post = _passage(gw, monkeypatch, ItemsCollector(shots), embedder=NormEmbedder({1: 21.12345, 2: 10.0}))
    drive(worker, ramp(300, 700, 21))
    body = post.calls[0]['json']
    assert [set(s) for s in body['face_shots']] == [{'jpeg_b64', 'quality', 'det_score', 'norm', 'dt'}] * 2
    first = body['face_shots'][0]
    raw = cv2.imdecode(np.frombuffer(base64.b64decode(first['jpeg_b64']), np.uint8), cv2.IMREAD_COLOR)
    assert raw.shape == (112, 112, 3) and first['norm'] == 21.123 and first['dt'] == -0.4
    assert body['face_shots'][1]['norm'] == 10.0 and body['face_shots'][1]['dt'] == 0.3
    assert 0 <= first['quality'] <= 1 and 0 <= first['det_score'] <= 1
    assert worker._face_collector.calls[0][0] == 1 and worker._face_collector.calls[0][2] == 10   # shadow asks for the norm candidates


def test_shadow_requests_more_candidates_and_the_crops_are_aligned_with_the_shots(gw, monkeypatch):
    from test_face_shadow import shadow_passage

    worker, post, _service = shadow_passage(gw, monkeypatch, embedder=NormEmbedder({1: 10.0, 2: 30.0, 3: 20.0}))
    worker._face_collector = ItemsCollector(items([(1, 0.9, True), (2, 0.5, True), (3, 0.4, True)]), k=2)
    try:
        drive(worker, ramp(300, 700, 21))
        body = post.calls[0]['json']
        assert worker._face_collector.calls[0][2] == max(5, 10)                 # candidates for the norm ranking
        assert len(body['face_shots']) == 2 and len(body['identity']['crops']) == 2     # K, aligned
        assert [s['norm'] for s in body['face_shots']] == [30.0, 20.0]           # ranked by norm, best first
        assert body['identity']['aggregation'] == 'vote'  # shadow_passage pins vote
    finally:
        worker._release_shadow()


def test_with_the_audit_detail_off_the_passage_is_as_before(gw, monkeypatch):
    monkeypatch.setattr(gw.settings, 'LPR_FACE_SEND_AUDIT_DETAIL', False)
    worker, post = _passage(gw, monkeypatch, ItemsCollector(items([(1, 0.9, True)])))
    drive(worker, ramp(300, 700, 21))
    assert 'face_shots' not in post.calls[0]['json']


def test_no_shots_no_face_shots_key_and_off_mode_never_sends_them(gw, monkeypatch):
    worker, post = _passage(gw, monkeypatch, ItemsCollector([]))
    drive(worker, ramp(300, 700, 21))
    assert 'face_shots' not in post.calls[0]['json']
    off_worker, off_post = _passage(gw, monkeypatch, ItemsCollector(items([(1, 0.9, True)])), mode='off')
    drive(off_worker, ramp(300, 700, 21))
    assert 'face_shots' not in off_post.calls[0]['json']


def test_bestshot_never_sends_face_shots_and_neither_does_a_shadow_passage_without_identity(gw, monkeypatch):
    best_worker, best_post = _passage(gw, monkeypatch, ItemsCollector(items([(1, 0.9, True)])), mode='bestshot')
    drive(best_worker, ramp(300, 700, 21))
    body = best_post.calls[0]['json']
    assert 'face_shots' not in body and 'identity' not in body
    worker, post = _passage(gw, monkeypatch, ItemsCollector(items([(1, 0.9, True)])))
    monkeypatch.setattr(worker, '_identify_passage', lambda shots: None)         # budget/backlog: no identity
    drive(worker, ramp(300, 700, 21))
    assert 'identity' not in post.calls[0]['json'] and 'face_shots' not in post.calls[0]['json']


def test_an_old_backend_that_rejects_the_new_keys_still_gets_the_passage(gw, monkeypatch):
    monkeypatch.setattr(api_client, '_image_fallback_warned', set())
    worker, post = _passage(gw, monkeypatch, ItemsCollector(items([(1, 0.9, True)])), statuses=(400, 201))
    drive(worker, ramp(300, 700, 21))
    first, second = post.calls[0]['json'], post.calls[1]['json']
    assert 'face_shots' in first and 'face_shots' not in second and second['direction'] == 'entry'


def test_the_dry_run_log_never_contains_the_crops(monkeypatch, caplog):
    import logging
    dto = {'cameraId': 'c', 'direction': 'entry', 'crossedAt': 1, 'face_shots': [{'jpeg_b64': 'AAAA'}] * 2}
    with caplog.at_level(logging.INFO):
        api_client.post_pedestrian_passage('http://b.test/api/v1', dto, dry_run=True)
    text = ' '.join(r.getMessage() for r in caplog.records)
    assert 'AAAA' not in text and '2 recortes' in text


def test_the_post_keys_include_face_shots():
    assert 'face_shots' in api_client.PASSAGE_DTO_KEYS


# ---------------------------------------------------------------------------
# F. POST /face/embed-aligned
# ---------------------------------------------------------------------------
SECRET = 's3cret-' + 'x' * 32
AUTH = {'Authorization': f'Bearer {SECRET}'}


def _crop_jpeg(seed=0, size=112, quality=90):
    img = np.random.default_rng(seed).integers(0, 255, (size, size, 3), dtype=np.uint8)
    ok, buf = cv2.imencode('.jpg', img, [cv2.IMWRITE_JPEG_QUALITY, quality])
    assert ok
    return base64.b64encode(buf.tobytes()).decode('ascii')


def _service(two_outputs=True, fail=False):
    from lpr.face.models import FaceModelsUnavailable

    def load_detector():
        if fail:
            raise FaceModelsUnavailable('face models directory not found: /nope')
        return object()

    return FaceEnrollmentService(load_detector, lambda: AdaFaceEmbedder(FakeEmbedderSession(two_outputs=two_outputs)),
                                 use_timer=False)


@pytest.fixture
def api(monkeypatch):
    monkeypatch.setattr(mgr, 'SECRET', SECRET)
    monkeypatch.setattr(mgr, 'ALLOW_NO_SECRET', False)
    monkeypatch.setattr(mgr, '_ENROLL_SERVICE', _service())
    monkeypatch.setattr(mgr, '_ENROLL_GATE', AdmissionGate(1, 2))
    return TestClient(mgr.APP)


def _embed(api, json=None, headers=AUTH, **kw):
    return api.post('/face/embed-aligned', json=json, headers=headers, **kw)


def _vec(b64):
    raw = base64.b64decode(b64, validate=True)
    assert len(raw) == 2048
    return np.frombuffer(raw, dtype='<f4')


def test_embed_aligned_requires_the_manager_secret(api):
    assert _embed(api, {'crops_b64': [_crop_jpeg()]}, headers={}).status_code == 401
    assert _embed(api, {'crops_b64': [_crop_jpeg()]}, headers={'Authorization': 'Bearer wrong'}).status_code == 403


def test_embed_aligned_returns_a_unit_vector_norm_and_model_per_crop(api):
    res = _embed(api, {'crops_b64': [_crop_jpeg(1), _crop_jpeg(2)]})
    assert res.status_code == 200
    body = res.json()
    assert set(body) == {'model', 'results'} and body['model'] == 'scrfd_10g+adaface_ir101_webface12m'
    assert len(body['results']) == 2
    for entry in body['results']:
        assert set(entry) == {'embedding_b64', 'norm', 'model'} and entry['model'] == body['model']
        assert np.linalg.norm(_vec(entry['embedding_b64'])) == pytest.approx(1.0, abs=1e-4)
        assert isinstance(entry['norm'], float) and entry['norm'] > 0
    assert not np.allclose(_vec(body['results'][0]['embedding_b64']), _vec(body['results'][1]['embedding_b64']))


def test_embed_aligned_is_deterministic_and_matches_the_embedder(api):
    first = _embed(api, {'crops_b64': [_crop_jpeg(3)]}).json()['results'][0]
    again = _embed(api, {'crops_b64': [_crop_jpeg(3)]}).json()['results'][0]
    assert first == again


def test_norm_is_null_when_the_model_exposes_none(monkeypatch, api):
    class UnitSession(FakeEmbedderSession):
        def run(self, o, feed):
            out = super().run(o, feed)[0]
            return [out / np.linalg.norm(out, axis=1, keepdims=True)]

    monkeypatch.setattr(mgr, '_ENROLL_SERVICE',
                        FaceEnrollmentService(lambda: object(), lambda: AdaFaceEmbedder(UnitSession()), use_timer=False))
    assert _embed(api, {'crops_b64': [_crop_jpeg()]}).json()['results'][0]['norm'] is None


def test_degrade_adds_up_to_three_derived_vectors_per_crop_that_differ_from_the_original(api):
    res = _embed(api, {'crops_b64': [_crop_jpeg(4), _crop_jpeg(5)], 'degrade': True})
    assert res.status_code == 200
    for entry in res.json()['results']:
        kinds = [d['kind'] for d in entry['derived']]
        assert kinds == ['ds15', 'ds18', 'jpeg40'] and len(kinds) <= degrade.MAX_VARIANTS == 3
        base = _vec(entry['embedding_b64'])
        for d in entry['derived']:
            assert set(d) == {'kind', 'embedding_b64', 'norm'}
            assert not np.allclose(_vec(d['embedding_b64']), base)
        # more degradation, less similarity to the original (monotonic on the interocular reduction)
        sims = [float(_vec(d['embedding_b64']) @ base) for d in entry['derived'][:2]]
        assert sims[0] <= sims[1] + 1e-6


def test_without_degrade_there_is_no_derived_key(api):
    assert 'derived' not in _embed(api, {'crops_b64': [_crop_jpeg()], 'degrade': False}).json()['results'][0]


def test_degrade_options_are_validated_and_applied(api):
    res = _embed(api, {'crops_b64': [_crop_jpeg()], 'degrade': True,
                       'degrade_options': {'interocular_px': [22], 'jpeg_quality': [30]}})
    assert [d['kind'] for d in res.json()['results'][0]['derived']] == ['ds22', 'jpeg30']
    for bad in ({'interocular_px': [10]}, {'interocular_px': [30]}, {'jpeg_quality': [100]}, {'jpeg_quality': [20]},
                {'blur_sigma': [1.0]}, {'nope': 1}, 'x', {'interocular_px': [15, 18, 22], 'jpeg_quality': [30]}):
        assert _embed(api, {'crops_b64': [_crop_jpeg()], 'degrade': True, 'degrade_options': bad}).status_code == 400


@pytest.mark.parametrize('payload', [
    {},
    {'crops_b64': []},
    {'crops_b64': 'abc'},
    {'crops_b64': [123]},
    {'crops_b64': ['']},
    {'crops_b64': ['not base64!!']},
    {'crops_b64': [base64.b64encode(b'hello world, not a jpeg').decode()]},
    {'crops_b64': [base64.b64encode(b'\xff\xd8\xff\xe0 truncated garbage').decode()]},
    {'crops_b64': ['AAAA'], 'degrade': 'yes'},
])
def test_invalid_bodies_are_400(api, payload):
    res = _embed(api, payload)
    assert res.status_code == 400 and isinstance(res.json()['detail'], str)


def test_a_crop_that_is_not_112x112_is_400_and_too_many_or_too_big_is_413(api):
    assert _embed(api, {'crops_b64': [_crop_jpeg(size=64)]}).status_code == 400
    assert _embed(api, {'crops_b64': [_crop_jpeg(size=224)]}).status_code == 400
    assert _embed(api, {'crops_b64': [_crop_jpeg()] * 11}).status_code == 413
    assert _embed(api, {'crops_b64': ['A' * 200_000]}).status_code == 413
    assert _embed(api, {'crops_b64': [_crop_jpeg()] * 10}).status_code == 200
    assert api.post('/face/embed-aligned', content=b'{nope', headers={**AUTH, 'content-type': 'application/json'}
                    ).status_code == 400


def test_embed_aligned_shares_the_admission_gate_and_the_unavailable_models_answer(monkeypatch, api):
    gate = AdmissionGate(1, 0)
    assert gate.try_admit()                                                 # somebody else holds the only slot
    monkeypatch.setattr(mgr, '_ENROLL_GATE', gate)
    res = _embed(api, {'crops_b64': [_crop_jpeg()]})
    assert res.status_code == 429 and res.json()['detail'] == 'face analysis busy'
    monkeypatch.setattr(mgr, '_ENROLL_GATE', AdmissionGate(1, 2))
    monkeypatch.setattr(mgr, '_ENROLL_SERVICE', _service(fail=True))
    res = _embed(api, {'crops_b64': [_crop_jpeg()]})
    assert res.status_code == 503 and res.json()['detail'] == 'face models unavailable'


def test_the_embed_log_line_has_no_crop_nor_vector(api, caplog):
    import logging
    with caplog.at_level(logging.INFO):
        _embed(api, {'crops_b64': [_crop_jpeg()], 'degrade': True})
    line = next(r.getMessage() for r in caplog.records if r.getMessage().startswith('[FACE-EMBED]'))
    assert 'crops=1' in line and 'variants=3' in line and '/9j' not in line


# ---------------------------------------------------------------------------
# Degradaciones
# ---------------------------------------------------------------------------
def test_each_default_degradation_keeps_the_crop_shape_and_loses_detail():
    crop = _face_texture(blur=1.0)
    out = degrade.variants(crop, DegradeSpec())
    assert [k for k, _ in out] == ['ds15', 'ds18', 'jpeg40']
    for _kind, img in out:
        assert img.shape == (112, 112, 3) and img.dtype == np.uint8
    lap = [cv2.Laplacian(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY), cv2.CV_64F).var() for _k, img in out]
    base = cv2.Laplacian(cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY), cv2.CV_64F).var()
    assert all(v < base for v in lap[:2]) and lap[0] < lap[1]


def test_spec_defaults_and_limits():
    assert spec_from_options(None) == DegradeSpec() and DegradeSpec().count() == 3
    with pytest.raises(ValueError):
        spec_from_options({'interocular_px': [15, 16, 17, 18], 'jpeg_quality': [30]})


# ---------------------------------------------------------------------------
# Ajustes
# ---------------------------------------------------------------------------
def test_new_settings_defaults_and_the_forgiving_aggregation():
    from lpr.settings import Settings
    s = Settings()
    assert s.LPR_FACE_HEAD_FRACTION == 0.4 and s.LPR_FACE_AGGREGATION == 'topk' and s.LPR_FACE_TOPK == 3 and s.LPR_FACE_SHOTS == 5
    assert s.LPR_FACE_CROSSING_WINDOW_S == 1.5 and s.LPR_FACE_NORM_CANDIDATES == 10
    assert s.LPR_FACE_SHOT_MIN_SEPARATION_S == 0.2                       # one frame at 5 fps
    assert s.LPR_FACE_SEND_AUDIT_DETAIL is True
    assert Settings(LPR_FACE_AGGREGATION=' Mean ').LPR_FACE_AGGREGATION == 'mean'
    assert Settings(LPR_FACE_AGGREGATION='median').LPR_FACE_AGGREGATION == 'topk'
    with pytest.raises(Exception):
        Settings(LPR_FACE_SHOTS=6)                                         # the backend takes at most 5


def test_a_shadow_identifier_built_by_the_worker_uses_the_configured_aggregation(gw, monkeypatch):
    monkeypatch.setattr(gw.settings, 'LPR_FACE_AGGREGATION', 'mean')
    worker, _post = passage_worker(gw, monkeypatch, [201])
    identifier = worker._shadow_identifier_or_create()
    assert identifier.aggregation == 'mean' and identifier.norm_candidates == 10 and identifier.topk == 3
    identifier.shutdown()


# ---------------------------------------------------------------------------
# Calidad: la escala no baja con la nitidez direccional (criterio de SHARPNESS_FULL)
# ---------------------------------------------------------------------------
def _clean_face(noise=3.0, seed=1):
    """Synthetic frontal face 112x112 (eyes, brows, nose, mouth as gaussian blobs, lens blur + sensor noise)."""
    rng = np.random.default_rng(seed)
    im = np.full((112, 112), 140.0)
    yy, xx = np.mgrid[:112, :112]
    for cx, cy, sx, sy, a in [(38, 45, 9, 4, -90), (74, 45, 9, 4, -90), (56, 60, 3, 10, -40),
                              (56, 85, 14, 4, -70), (30, 36, 12, 2, -50), (82, 36, 12, 2, -50)]:
        im += a * np.exp(-(((xx - cx) / sx) ** 2 + ((yy - cy) / sy) ** 2) / 2)
    im = cv2.GaussianBlur(im, (0, 0), 1.0) + rng.normal(0, noise, im.shape)
    return cv2.cvtColor(np.clip(im, 0, 255).astype(np.uint8), cv2.COLOR_GRAY2BGR)


def test_directional_sharpness_keeps_the_scale_of_the_laplacian_on_clean_faces_so_min_quality_still_means_the_same():
    """Criterion for leaving SHARPNESS_FULL (150) alone: on bar-free faces `4*min(var Dxx, var Dyy)` is >= ~0.9x
    the old Laplacian variance (measured 0.93-1.45 on faces and 1/f natural-like noise) and the bars penalty is
    exactly 0, so a clean face is never scored lower than before. Re-measure on real crops at the VPS."""
    for noise in (1.0, 3.0, 6.0):
        face = _clean_face(noise)
        old, new = quality.sharpness_variance(face), quality.directional_sharpness(face)
        assert new >= 0.9 * old
        assert quality.bar_occlusion(face)['strength'] == 0.0


# ---------------------------------------------------------------------------
# Pool por persona: cupos recientes (el cruce aun no ocurrio mientras se la sigue)
# ---------------------------------------------------------------------------
def _candidate(ts, quality_value):
    return FaceCandidate(aligned=aligned_crop(0), quality=quality_value, timestamp=ts, box=(0.0, 0.0, 10.0, 10.0))


def _crossing_window_shots(reserve):
    pool = BestShotCollector(k=16, min_separation_s=0.2, recent_reserve=reserve)
    for i in range(30):                                  # decreasing quality: the best shots are the oldest
        pool.offer(1, _candidate(i * 0.25, 0.95 - i * 0.03))
    chosen = selection.select_around_crossing(pool.finish(1), 29 * 0.25, limit=5, window_s=1.5,
                                              min_separation_s=0.25)
    return sum(1 for flag in chosen.in_window if flag)


def test_the_pool_keeps_the_most_recent_shots_so_a_late_crossing_still_has_a_window():
    assert _crossing_window_shots(reserve=0) == 0         # the bug: quality alone evicts every late shot
    assert _crossing_window_shots(reserve=6) >= 2
    assert FaceCollector(lambda: None, name='t')._shots.recent_reserve == 6


def test_recent_reserve_never_takes_all_the_quality_slots():
    pool = BestShotCollector(k=3, recent_reserve=99)
    assert pool.recent_reserve == 2                       # one slot always left to quality
    for i in range(6):
        pool.offer(1, _candidate(i * 0.5, 0.9 if i == 0 else 0.1))
    assert 0.0 in [c.timestamp for c in pool.shots(1)]    # the one great old shot survives


# ---------------------------------------------------------------------------
# Payload final y reordenamiento por norma: face_shots / crops / identity alineados 1:1
# ---------------------------------------------------------------------------
class PixelNormEmbedder(IndexEmbedder):
    """Vector e_pixel (como IndexEmbedder) y norma = `norms[pixel]`."""

    def __init__(self, norms, **kw):
        super().__init__(**kw)
        self.norms = norms

    def embed_with_norm(self, faces):
        return self.embed(faces), np.array([self.norms[int(f[0, 0, 0])] for f in faces], dtype=np.float32)


def test_the_final_payload_aligns_face_shots_crops_and_identity_one_to_one(gw, monkeypatch):
    shots = items([(1, 0.9, True), (0, 0.5, True)])                    # BETO's crop is the better one
    worker, post = _passage(gw, monkeypatch, ItemsCollector(shots, k=2))
    drive(worker, ramp(300, 700, 21))
    body = post.calls[0]['json']
    assert len(body['face_shots']) == len(body['identity']['crops']) == 2
    assert [c['top1_user_id'] for c in body['identity']['crops']] == [BETO, ANA]       # crop i describes shot i
    pixels = [int(cv2.imdecode(np.frombuffer(base64.b64decode(s['jpeg_b64']), np.uint8), cv2.IMREAD_COLOR)[0, 0, 0])
              for s in body['face_shots']]
    assert abs(pixels[0] - 1) <= 3 and abs(pixels[1] - 0) <= 3        # and the images really are those crops
    assert body['identity']['frames'] == 2 and body['identity']['aggregation'] == 'vote'


def test_the_shadow_identifier_reorders_by_norm_and_the_crops_follow_the_new_order():
    identifier, _s, _m = make_identifier(embedder=PixelNormEmbedder({0: 10.0, 1: 40.0}), norm_weight=1.0,
                                         norm_candidates=4)
    shots = FaceShots(best=None, aligned=[], k=2, items=items([(0, 0.9, True), (1, 0.2, True)]))
    identity = identifier.identify(shots)
    assert [i.norm for i in shots.items] == [40.0, 10.0]               # reordered by norm, not by cheap quality
    assert [c['top1_user_id'] for c in identity['crops']] == [BETO, ANA]
    assert int(shots.aligned[0][0, 0, 0]) == 1                         # `aligned` follows the same order
    identifier.shutdown()
