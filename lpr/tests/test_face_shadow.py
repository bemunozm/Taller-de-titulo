"""Nivel `shadow` del modulo de rostro: `take_shots`, la comparacion en `GuardianWorker._send_passage`
(`processor/face_identity.py`), el cliente HTTP y la medicion con `face_replay`. Sin pesos ni onnxruntime."""
import logging
import threading
import time

import numpy as np
import pytest
import requests
from face_doubles import (
    MODEL_ID,
    FakeGalleryBackend,
    IndexEmbedder,
    aligned_crop,
    blend,
    gallery_body,
    person_entry,
    unit_vector,
)
from test_face_collector import PERSON, SHOT, QueueDetector, StubCollector, decode_jpeg, face_at, run_one
from test_gate_safety import FakeSubtractor, GATE_ZONE, INSIDE, guardian_module  # noqa: F401  (fixture)
from test_gate_safety import make_worker as make_gate_worker
from test_guardian_passage import (  # noqa: F401  (gw es un fixture)
    CONTRACT,
    RAW_LINE,
    FakePost,
    drive,
    gw,
    passage_worker,
    ramp,
)

from lpr.api import client
from lpr.face.best_shot import BestShotCollector, FaceCandidate
from lpr.face.gallery import GalleryService
from lpr.face.models import FaceModelsUnavailable
from lpr.face.shared_models import SharedFaceModels
from lpr.processor import guardian_pipeline as gp
from lpr.processor import guardian_rules as rules_mod
from lpr.processor.face_collector import FaceCollector, FaceShots
from lpr.processor.face_identity import ShadowIdentifier

ANA, BETO = '11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'
IDENTITY_KEYS = {'userId', 'candidateUserId', 'score', 'margin', 'votes', 'frames', 'reason', 'model',
                 'galleryVersion', 'threshold', 'minMargin', 'aggregation', 'crops'}   # + audit detail (optional keys)
# With a collector double that returns no `items` (no per-crop metadata) the worker has no `face_shots` and so
# drops `identity.crops` (it must never travel misaligned); the real collector flow is covered in test_face_accuracy.
WORKER_IDENTITY_KEYS = IDENTITY_KEYS - {'crops'}
GALLERY = (person_entry(ANA, unit_vector(0)), person_entry(BETO, unit_vector(1)))


# ---------------------------------------------------------------------------
# FaceCollector.take_shots
# ---------------------------------------------------------------------------
def test_take_shots_returns_the_best_jpeg_plus_copies_of_every_aligned_crop_and_frees_the_track():
    small, big = face_at(40, score=0.8), face_at(90, score=0.95)
    collector = FaceCollector(lambda: QueueDetector([small], [big], [small]), name='t', min_quality=0.0)
    for i in range(3):
        run_one(collector, 10.0 + i, [(1, PERSON, 0.9)])
    assert collector.pending_tracks() == 1

    shots = collector.take_shots(1)

    assert isinstance(shots, FaceShots) and shots.best is not None and decode_jpeg(shots.best.jpeg) is not None
    assert len(shots.aligned) == 3 and all(a.shape == (112, 112, 3) for a in shots.aligned)
    assert collector.pending_tracks() == 0 and collector.take(1) is None
    again = collector.take_shots(1)
    assert again.best is None and again.aligned == []


def test_take_shots_hands_over_copies_and_never_holds_the_collector_lock():
    best_shots = BestShotCollector()
    original = np.full((112, 112, 3), 7, dtype=np.uint8)
    best_shots.offer(5, FaceCandidate(aligned=original, quality=0.9, timestamp=1.0, box=(0, 0, 1, 1),
                                      info={'jpeg': b'\xff\xd8jpeg'}))
    collector = FaceCollector(lambda: QueueDetector([]), name='t', best_shots=best_shots)
    shots = collector.take_shots(5)
    assert shots.aligned[0] is not original and np.array_equal(shots.aligned[0], original)
    shots.aligned[0][:] = 0                                      # quien vectoriza puede mutar su copia
    assert int(original[0, 0, 0]) == 7
    assert collector._lock.acquire(blocking=False)               # el candado esta libre al volver
    collector._lock.release()


def test_take_still_returns_only_the_best_shot():
    collector = FaceCollector(lambda: QueueDetector([face_at(80)]), name='t', min_quality=0.0)
    run_one(collector, 1.0, [(1, PERSON, 0.9)])
    shot = collector.take(1)
    assert shot is not None and not hasattr(shot, 'aligned')


# ---------------------------------------------------------------------------
# ShadowIdentifier (sin worker)
# ---------------------------------------------------------------------------
def make_identifier(embedder=None, people=GALLERY, version='v7', gallery=True, models_fail=False, budget=2.0, **kw):
    kw.setdefault('aggregation', 'vote')          # these tests cover the strict-majority rule (topk is the new default)
    service = GalleryService(fetch=FakeGalleryBackend(gallery_body(version, *people)), use_thread=False,
                             warm_up=lambda: None, model=MODEL_ID, refetch_seconds=60.0, max_age_seconds=900.0)
    service.set_wanted('cam', True, 'http://backend.test/api/v1')
    if gallery:
        service.refresh()

    def embedder_loader():
        if models_fail:
            raise FaceModelsUnavailable('sin pesos')
        return embedder or IndexEmbedder()

    models = SharedFaceModels(lambda: object(), embedder_loader)
    identifier = ShadowIdentifier(lambda: models, lambda: service, threshold=0.35, min_margin=0.05,
                                  budget_seconds=budget, name='cam', **kw)
    return identifier, service, models


def test_identified_with_threshold_margin_and_majority():
    identifier, _service, _models = make_identifier()
    identity = identifier.identify([aligned_crop(0)] * 3)
    assert set(identity) == IDENTITY_KEYS
    assert identity['userId'] == ANA and identity['candidateUserId'] == ANA and identity['reason'] == 'identified'
    assert identity['votes'] == 3 and identity['frames'] == 3
    assert identity['score'] == 1.0 and identity['margin'] == 1.0
    assert identity['model'] == MODEL_ID and identity['galleryVersion'] == 'v7'
    assert identity['threshold'] == 0.35 and identity['minMargin'] == 0.05
    identifier.shutdown()


def test_score_and_margin_are_rounded_to_four_decimals():
    table = {10: blend(0, 1, 0.5)}                              # similitud 0.7071... con Ana y con Beto
    identifier, _s, _m = make_identifier(embedder=IndexEmbedder(table=table), people=(person_entry(ANA, unit_vector(0)),
                                                                                        person_entry(BETO, blend(0, 2, 0.2))))
    identity = identifier.identify([aligned_crop(10)])
    assert identity['score'] == round(identity['score'], 4) and len(str(identity['score']).split('.')[1]) <= 4
    assert identity['margin'] == round(identity['margin'], 4)
    identifier.shutdown()


def test_no_majority_does_not_identify_and_names_nobody():
    identifier, _s, _m = make_identifier()
    identity = identifier.identify([aligned_crop(0), aligned_crop(1)])             # un voto cada uno
    assert identity['userId'] is None and identity['reason'] == 'no_majority'
    assert identity['candidateUserId'] is None and identity['votes'] == 1 and identity['frames'] == 2
    assert identity['score'] is not None and identity['margin'] is not None
    identifier.shutdown()


def test_low_score_and_low_margin_reasons():
    stranger = {20: blend(0, 30, 0.2)}                        # coseno ~0.2 con Ana: bajo el umbral 0.35
    identifier, _s, _m = make_identifier(embedder=IndexEmbedder(table=stranger))
    assert identifier.identify([aligned_crop(20)] * 3)['reason'] == 'low_score'
    close = {21: blend(0, 1, 0.5)}                            # igual de parecido a Ana y a Beto: margen ~0
    identifier2, _s2, _m2 = make_identifier(embedder=IndexEmbedder(table=close))
    identity = identifier2.identify([aligned_crop(21)] * 3)
    assert identity['reason'] == 'low_margin' and identity['userId'] is None and identity['candidateUserId'] is None
    identifier.shutdown()
    identifier2.shutdown()


def test_empty_gallery_vectorizes_nobody_and_sends_no_identity():
    """Funcion apagada en el backend (galeria sin personas): sin tratamiento biometrico, ni `identity`."""
    embedder = IndexEmbedder()
    identifier, _s, models = make_identifier(people=(), embedder=embedder)
    assert identifier.identify([aligned_crop(0)] * 2) is None
    assert identifier.identify([]) is None
    assert embedder.calls == 0 and models.embedder_loads == 0
    identifier.shutdown()


def test_an_empty_gallery_version_never_travels():
    identifier, service, models = make_identifier(version='')
    # el servicio rechaza `version` vacia como respuesta invalida: construimos la instantanea inconsistente a mano
    from lpr.face.gallery import GallerySnapshot
    from lpr.face.matcher import FaceGallery
    gallery = FaceGallery()
    gallery.add(ANA, np.stack([unit_vector(0)]))
    service._snapshot = GallerySnapshot(gallery, '', MODEL_ID, service._clock())
    assert identifier.identify([aligned_crop(0)] * 3) is None and models.embedder_loads == 0
    identifier.shutdown()


def test_a_gallery_emptied_while_vectorizing_sends_no_identity():
    from lpr.face.gallery import GallerySnapshot
    from lpr.face.matcher import FaceGallery

    class EmptyingEmbedder(IndexEmbedder):
        def embed(self, faces):
            out = super().embed(faces)
            service._snapshot = GallerySnapshot(FaceGallery(), 'v8', MODEL_ID, service._clock())
            return out

    identifier, service, _m = make_identifier(embedder=EmptyingEmbedder())
    assert identifier.identify([aligned_crop(0)] * 3) is None
    identifier.shutdown()


def test_a_person_without_usable_faces_reports_no_frames_without_loading_the_embedder():
    identifier, _s, models = make_identifier()
    identity = identifier.identify([])
    assert identity['reason'] == 'no_frames' and identity['frames'] == 0 and identity['score'] is None
    assert models.embedder_loads == 0
    identifier.shutdown()


def test_without_models_or_gallery_there_is_no_identity_and_one_bounded_warning(caplog):
    identifier, _s, models = make_identifier(models_fail=True)
    with caplog.at_level(logging.WARNING):
        for _ in range(4):
            assert identifier.identify([aligned_crop(0)]) is None
    assert len([r for r in caplog.records if 'embedder de rostro no disponible' in r.getMessage()]) == 1
    identifier.shutdown()

    identifier2, _s2, _m2 = make_identifier(gallery=False)
    assert identifier2.identify([aligned_crop(0)]) is None
    identifier2.shutdown()


def test_a_failing_embedder_gives_no_identity_and_never_raises():
    identifier, _s, _m = make_identifier(embedder=IndexEmbedder(fail=True))
    assert identifier.identify([aligned_crop(0)]) is None
    identifier.shutdown()


def test_a_non_finite_vector_is_not_compared():
    class Nan(IndexEmbedder):
        def embed(self, faces):
            return np.full((len(faces), 512), np.nan, dtype=np.float32)

    identifier, _s, _m = make_identifier(embedder=Nan())
    assert identifier.identify([aligned_crop(0)]) is None
    identifier.shutdown()


def test_the_gallery_expiring_while_embedding_gives_no_identity():
    clock_state = {'now': 1000.0}
    service = GalleryService(fetch=FakeGalleryBackend(gallery_body('v1', *GALLERY)), use_thread=False,
                             warm_up=lambda: None, model=MODEL_ID, refetch_seconds=60.0, max_age_seconds=900.0,
                             clock=lambda: clock_state['now'])
    service.set_wanted('cam', True, 'http://backend.test/api/v1')
    service.refresh()

    class Aging(IndexEmbedder):
        def embed(self, faces):
            clock_state['now'] += 5000.0                       # la galeria caduca mientras se vectoriza
            return super().embed(faces)

    models = SharedFaceModels(lambda: object(), lambda: Aging())
    identifier = ShadowIdentifier(lambda: models, lambda: service, budget_seconds=2.0)
    assert identifier.identify([aligned_crop(0)]) is None
    identifier.shutdown()


def test_the_budget_bounds_the_wait_and_an_abandoned_job_does_not_pile_up():
    release = threading.Event()
    embedder = IndexEmbedder(delay=release)
    identifier, _s, _m = make_identifier(embedder=embedder, budget=0.3)
    try:
        t0 = time.perf_counter()
        assert identifier.identify([aligned_crop(0)]) is None
        assert 0.25 < time.perf_counter() - t0 < 2.0
        t1 = time.perf_counter()
        assert identifier.identify([aligned_crop(0)]) is None           # el anterior sigue en curso: no espera
        assert time.perf_counter() - t1 < 0.2
        assert embedder.calls == 1
        assert embedder.threads[0].startswith('face-match-cam')          # nunca en el hilo del llamador
    finally:
        release.set()
        identifier.shutdown()


def test_after_the_abandoned_job_ends_the_identifier_works_again():
    release = threading.Event()
    embedder = IndexEmbedder(delay=release)
    identifier, _s, _m = make_identifier(embedder=embedder, budget=0.2)
    assert identifier.identify([aligned_crop(0)]) is None
    embedder.delay = None
    release.set()
    deadline = time.monotonic() + 3.0
    while identifier._inflight is not None and not identifier._inflight.done() and time.monotonic() < deadline:
        time.sleep(0.01)
    assert identifier.identify([aligned_crop(0)])['reason'] == 'identified'
    identifier.shutdown()


# ---------------------------------------------------------------------------
# Enganche en el worker
# ---------------------------------------------------------------------------
class ShotsCollector(StubCollector):
    """Colector falso con `take_shots`."""

    def __init__(self, best=SHOT, crops=(), detecting=True):
        super().__init__(best)
        self.crops, self.taken_shots, self.detecting = list(crops), [], detecting

    def take_shots(self, track_id, crossed_at=None, limit=None):
        self.taken_shots.append(track_id)
        return FaceShots(best=self.shot, aligned=[c.copy() for c in self.crops], detecting=self.detecting)


def shadow_passage(gw, monkeypatch, *, people=GALLERY, embedder=None, crops=(0, 0, 0), best=SHOT, budget=2.0,
                   load_gallery=True, models_fail=False, camera_mode='shadow', global_mode='shadow',
                   statuses=(201,), detecting=True):
    monkeypatch.setattr(gw.settings, 'LPR_FACE_MODE', global_mode)
    monkeypatch.setattr(gw.settings, 'LPR_FACE_AGGREGATION', 'vote')
    monkeypatch.setattr(gw.settings, 'LPR_FACE_MATCH_BUDGET_SECONDS', budget)
    service = GalleryService(fetch=FakeGalleryBackend(gallery_body('v7', *people)), use_thread=False,
                             warm_up=lambda: None, model=MODEL_ID, refetch_seconds=60.0, max_age_seconds=900.0)

    def embedder_loader():
        if models_fail:
            raise FaceModelsUnavailable('sin pesos')
        return embedder or IndexEmbedder()

    models = SharedFaceModels(lambda: object(), embedder_loader)
    monkeypatch.setattr(gw, 'get_gallery_service', lambda: service)
    monkeypatch.setattr(gw, 'get_shared_models', lambda: models)
    worker, post = passage_worker(gw, monkeypatch, list(statuses), snapshot=True)
    worker._apply_face_mode(camera_mode)
    worker._face_collector = ShotsCollector(best, [aligned_crop(i) for i in crops], detecting)
    if load_gallery:
        service.refresh()
    return worker, post, service


def test_the_passage_carries_the_identity_in_shadow(gw, monkeypatch):
    worker, post, service = shadow_passage(gw, monkeypatch)
    try:
        drive(worker, ramp(300, 700, 21))
        body = post.calls[0]['json']
        assert set(body['identity']) == WORKER_IDENTITY_KEYS
        identity = body['identity']
        assert identity['userId'] == ANA and identity['reason'] == 'identified' and identity['galleryVersion'] == 'v7'
        assert identity['model'] == MODEL_ID and identity['frames'] == 3 and identity['votes'] == 3
        assert identity['threshold'] == 0.35 and identity['minMargin'] == 0.05      # los defaults de las estimaciones
        assert body['face_jpeg_b64'] == SHOT.b64()                                    # shadow incluye bestshot
        assert worker._face_collector.taken_shots == [1] and worker._face_collector.taken == []
        assert worker._shadow_identifier._inflight.done()
    finally:
        worker._release_shadow()


def test_identity_reaches_the_backend_with_exactly_the_contract_keys(gw, monkeypatch):
    worker, post, _service = shadow_passage(gw, monkeypatch)
    try:
        drive(worker, ramp(300, 700, 21))
        assert 'identity' in client.PASSAGE_DTO_KEYS
        assert set(post.calls[0]['json']['identity']) == WORKER_IDENTITY_KEYS
        assert set(post.calls[0]['json']) <= set(client.PASSAGE_DTO_KEYS)
    finally:
        worker._release_shadow()


def test_a_stranger_is_not_identified_and_names_nobody(gw, monkeypatch):
    worker, post, _s = shadow_passage(gw, monkeypatch, embedder=IndexEmbedder(table={9: blend(0, 40, 0.1)}),
                                      crops=(9, 9, 9))
    try:
        drive(worker, ramp(300, 700, 21))
        identity = post.calls[0]['json']['identity']
        assert identity['userId'] is None and identity['candidateUserId'] is None and identity['reason'] == 'low_score'
    finally:
        worker._release_shadow()


def test_no_majority_in_the_passage(gw, monkeypatch):
    worker, post, _s = shadow_passage(gw, monkeypatch, crops=(0, 1))
    try:
        drive(worker, ramp(300, 700, 21))
        identity = post.calls[0]['json']['identity']
        assert identity['userId'] is None and identity['reason'] == 'no_majority'
    finally:
        worker._release_shadow()


def test_empty_gallery_in_the_passage_sends_no_identity_and_does_not_vectorize(gw, monkeypatch):
    embedder = IndexEmbedder()
    worker, post, _s = shadow_passage(gw, monkeypatch, people=(), embedder=embedder)
    try:
        drive(worker, ramp(300, 700, 21))
        body = post.calls[0]['json']
        assert 'identity' not in body and body['face_jpeg_b64'] == SHOT.b64() and embedder.calls == 0
    finally:
        worker._release_shadow()


def test_a_paused_collector_sends_no_identity_instead_of_no_frames(gw, monkeypatch):
    worker, post, _s = shadow_passage(gw, monkeypatch, crops=(), best=None, detecting=False)
    try:
        drive(worker, ramp(300, 700, 21))
        assert len(post.calls) == 1 and 'identity' not in post.calls[0]['json']
    finally:
        worker._release_shadow()


def test_the_real_collector_reports_detecting_only_while_the_detector_is_up():
    collector = FaceCollector(lambda: QueueDetector([face_at(80)]), name='t', min_quality=0.0)
    assert collector.take_shots(1).detecting is False                  # el detector aun no se cargo
    run_one(collector, 1.0, [(1, PERSON, 0.9)])
    assert collector.take_shots(1).detecting is True
    def broken():
        raise FaceModelsUnavailable('sin pesos')
    paused = FaceCollector(broken, name='t', min_quality=0.0)
    run_one(paused, 1.0, [(1, PERSON, 0.9)])
    assert paused.disabled and paused.take_shots(1).detecting is False


def test_a_saturated_send_queue_sends_the_passage_without_comparing(gw, monkeypatch, caplog):
    embedder = IndexEmbedder()
    worker, post, _s = shadow_passage(gw, monkeypatch, embedder=embedder)
    try:
        worker._passages_pending = 4                                   # mas de 3 pasos pendientes
        with caplog.at_level(logging.WARNING):
            drive(worker, ramp(300, 700, 21))
        assert 'identity' not in post.calls[0]['json'] and embedder.calls == 0
        assert len([r for r in caplog.records if 'pasos pendientes' in r.getMessage()]) == 1
    finally:
        worker._release_shadow()


def test_the_pending_counter_returns_to_zero_after_sending(gw, monkeypatch):
    worker, post, _s = shadow_passage(gw, monkeypatch)
    try:
        drive(worker, ramp(300, 700, 21))
        worker._passage_executor.shutdown(wait=True)
        assert worker._passages_pending == 0 and 'identity' in post.calls[0]['json']
    finally:
        worker._release_shadow()


def test_a_passage_without_usable_faces_reports_no_frames(gw, monkeypatch):
    worker, post, _s = shadow_passage(gw, monkeypatch, crops=(), best=None)
    try:
        drive(worker, ramp(300, 700, 21))
        body = post.calls[0]['json']
        assert body['identity']['reason'] == 'no_frames' and 'face_jpeg_b64' not in body
    finally:
        worker._release_shadow()


def test_without_models_the_passage_is_sent_without_identity(gw, monkeypatch, caplog):
    worker, post, _s = shadow_passage(gw, monkeypatch, models_fail=True)
    try:
        with caplog.at_level(logging.WARNING):
            drive(worker, ramp(300, 700, 21))
        body = post.calls[0]['json']
        assert 'identity' not in body and body['direction'] == 'entry' and body['face_jpeg_b64'] == SHOT.b64()
    finally:
        worker._release_shadow()


def test_without_a_loaded_gallery_the_passage_is_sent_without_identity(gw, monkeypatch):
    worker, post, _s = shadow_passage(gw, monkeypatch, load_gallery=False)
    try:
        drive(worker, ramp(300, 700, 21))
        assert len(post.calls) == 1 and 'identity' not in post.calls[0]['json']
    finally:
        worker._release_shadow()


def test_a_failing_embedder_never_prevents_the_passage(gw, monkeypatch):
    worker, post, _s = shadow_passage(gw, monkeypatch, embedder=IndexEmbedder(fail=True))
    try:
        drive(worker, ramp(300, 700, 21))
        assert len(post.calls) == 1 and 'identity' not in post.calls[0]['json']
    finally:
        worker._release_shadow()


def test_exceeding_the_budget_sends_the_passage_without_identity(gw, monkeypatch):
    release = threading.Event()
    worker, post, _s = shadow_passage(gw, monkeypatch, embedder=IndexEmbedder(delay=release), budget=0.3)
    try:
        t0 = time.perf_counter()
        drive(worker, ramp(300, 700, 21))
        assert time.perf_counter() - t0 < 3.0                      # el paso no espera al embedder lento
        body = post.calls[0]['json']
        assert 'identity' not in body and body['direction'] == 'entry'
    finally:
        release.set()
        worker._release_shadow()


def test_bestshot_level_never_compares(gw, monkeypatch):
    worker, post, service = shadow_passage(gw, monkeypatch, camera_mode='bestshot')
    drive(worker, ramp(300, 700, 21))
    body = post.calls[0]['json']
    assert 'identity' not in body and body['face_jpeg_b64'] == SHOT.b64()
    # bestshot also reads the shots (the audit `face_shots`), but never compares them
    assert worker._face_collector.taken_shots == [1] and worker._face_collector.taken == []
    assert service.owners == 0                                      # bestshot no pide la galeria


@pytest.mark.parametrize('global_mode, camera_mode', [('bestshot', 'shadow'), ('off', 'shadow'), ('shadow', 'off')])
def test_the_global_ceiling_caps_shadow(gw, monkeypatch, global_mode, camera_mode):
    worker, post, service = shadow_passage(gw, monkeypatch, global_mode=global_mode, camera_mode=camera_mode)
    drive(worker, ramp(300, 700, 21))
    assert 'identity' not in post.calls[0]['json'] and service.owners == 0


def test_the_worker_asks_for_the_gallery_only_while_it_is_in_shadow_with_a_passage_line(gw, monkeypatch):
    worker, _post, service = shadow_passage(gw, monkeypatch, load_gallery=False)
    try:
        assert service.owners == 1 and worker._gallery_wanted is True
        worker._apply_face_mode('bestshot')
        assert service.owners == 0 and worker._gallery_wanted is False
        worker._apply_face_mode('shadow')
        assert service.owners == 1
        worker._apply_zones({'enableGuardian': True, 'guardianZones': [], 'faceMode': 'shadow'})   # sin linea de paso
        assert service.owners == 0
        worker._apply_zones({'enableGuardian': True, 'guardianZones': [], 'faceMode': 'shadow', 'passageLine': RAW_LINE})
        assert service.owners == 1
        worker._release_shadow()
        assert service.owners == 0
    finally:
        worker._release_shadow()


def test_two_cameras_in_shadow_share_one_gallery_service(gw, monkeypatch):
    first, _p1, service = shadow_passage(gw, monkeypatch, load_gallery=False)
    second, _p2 = passage_worker(gw, monkeypatch, [201], snapshot=True)
    try:
        second._apply_face_mode('shadow')
        assert service.owners == 2                                   # un servicio, dos duenos
        first._release_shadow()
        assert service.owners == 1
    finally:
        first._release_shadow()
        second._release_shadow()


def test_shadow_unknown_values_still_fall_back_to_off(gw, monkeypatch):
    worker, post, service = shadow_passage(gw, monkeypatch, camera_mode='identify')
    drive(worker, ramp(300, 700, 21))
    assert 'identity' not in post.calls[0]['json'] and service.owners == 0


# ---------------------------------------------------------------------------
# Un embedder lento no retrasa los cuadros ni el reporte del seguro de la puerta
# ---------------------------------------------------------------------------
def test_a_slow_embedder_does_not_delay_frames_nor_the_gate_presence_report(guardian_module, monkeypatch):
    gm = guardian_module
    monkeypatch.setattr(gm.settings, 'LPR_FACE_MODE', 'shadow')
    monkeypatch.setattr(gm.settings, 'LPR_FACE_MATCH_BUDGET_SECONDS', 0.6)
    release = threading.Event()
    embedder = IndexEmbedder(delay=release)
    service = GalleryService(fetch=FakeGalleryBackend(gallery_body('v7', *GALLERY)), use_thread=False,
                             warm_up=lambda: None, model=MODEL_ID, refetch_seconds=60.0, max_age_seconds=900.0)
    models = SharedFaceModels(lambda: object(), lambda: embedder)
    monkeypatch.setattr(gm, 'get_gallery_service', lambda: service)
    monkeypatch.setattr(gm, 'get_shared_models', lambda: models)
    sent = []
    monkeypatch.setattr(gm, 'post_pedestrian_passage', lambda url, payload, dry_run=True: sent.append(payload) or 201)

    worker = make_gate_worker(gm, monkeypatch, {'enableGuardian': True, 'guardianZones': [GATE_ZONE],
                                                'faceMode': 'shadow', 'passageLine': RAW_LINE})
    collector = ShotsCollector(SHOT, [aligned_crop(0)] * 3)
    worker._face_collector = collector
    service.refresh()
    worker.pipeline.gate = gp.MotionGate(retention_seconds=0.0, subtractor=FakeSubtractor())
    worker.pipeline.gate._sub.motion_pixels = 400
    worker.model.people = [(1, INSIDE)]
    decision = rules_mod.PassageDecision('entry', 1, (0.0, 0.0, 10.0, 10.0), 0.9, time.monotonic(), 1)
    sender = threading.Thread(target=worker._send_passage, args=(gm._PendingPhoto(decision),), name='sender')
    frame = np.zeros((1000, 1000, 3), dtype=np.uint8)
    try:
        sender.start()
        deadline = time.monotonic() + 2.0
        while not embedder.calls and time.monotonic() < deadline:
            time.sleep(0.01)
        assert embedder.calls == 1                                    # el embedder esta dormido DENTRO del envio del paso
        for _ in range(3):
            t0 = time.perf_counter()
            worker._process_frame(frame)
            assert time.perf_counter() - t0 < 0.5
        assert worker._gate_reporter.reports == [True] * 3            # el seguro de la puerta no espero al embedder
        assert worker.model.calls == 3
        sender.join(5.0)
        assert not sender.is_alive() and len(sent) == 1 and 'identity' not in sent[0]     # vencio el presupuesto
        assert embedder.threads[0].startswith('face-match-') and embedder.threads[0] != 'sender'
    finally:
        release.set()
        sender.join(5.0)
        worker._release_shadow()


# ---------------------------------------------------------------------------
# Cliente HTTP
# ---------------------------------------------------------------------------
IDENTITY = {'userId': ANA, 'candidateUserId': ANA, 'score': 0.5123, 'margin': 0.2, 'votes': 3, 'frames': 3,
            'reason': 'identified', 'model': MODEL_ID, 'galleryVersion': 'v7', 'threshold': 0.35, 'minMargin': 0.05}
BODY = {'cameraId': 'c', 'direction': 'entry', 'crossedAt': 1796420000000, 'trackId': 3, 'confidence': 0.9,
        'snapshot_jpeg_b64': '/9j/SNAP', 'face_jpeg_b64': '/9j/FACE', 'face_quality': 0.5, 'identity': IDENTITY}


def test_the_client_sends_identity_and_degrades_in_three_stages(monkeypatch):
    post = FakePost([400, 400, 400, 201])
    monkeypatch.setattr(requests, 'post', post)
    assert client.post_pedestrian_passage('http://b.test/api/v1', dict(BODY), dry_run=False) == 201
    bodies = [c['json'] for c in post.calls]
    assert len(bodies) == 4
    assert bodies[0]['identity'] == IDENTITY and 'face_jpeg_b64' in bodies[0] and 'snapshot_jpeg_b64' in bodies[0]
    # 1) primero cae `identity`; el rostro y la foto siguen
    assert 'identity' not in bodies[1] and 'face_jpeg_b64' in bodies[1] and 'snapshot_jpeg_b64' in bodies[1]
    # 2) luego el rostro (imagen y calidad)
    assert 'face_jpeg_b64' not in bodies[2] and 'face_quality' not in bodies[2] and 'snapshot_jpeg_b64' in bodies[2]
    # 3) por ultimo la foto
    assert 'snapshot_jpeg_b64' not in bodies[3] and bodies[3]['direction'] == 'entry'


def test_dropping_identity_alone_is_enough_when_the_backend_accepts_then(monkeypatch):
    post = FakePost([413, 201])
    monkeypatch.setattr(requests, 'post', post)
    assert client.post_pedestrian_passage('http://b.test/api/v1', dict(BODY), dry_run=False) == 201
    assert len(post.calls) == 2 and 'identity' not in post.calls[1]['json'] and 'face_jpeg_b64' in post.calls[1]['json']


def test_a_body_without_identity_degrades_exactly_as_before(monkeypatch):
    post = FakePost([400, 400, 201])
    monkeypatch.setattr(requests, 'post', post)
    body = {k: v for k, v in BODY.items() if k != 'identity'}
    assert client.post_pedestrian_passage('http://b.test/api/v1', body, dry_run=False) == 201
    assert [('face_jpeg_b64' in c['json'], 'snapshot_jpeg_b64' in c['json']) for c in post.calls] == [
        (True, True), (False, True), (False, False)]


def test_the_log_never_carries_user_ids_or_scores_only_the_reason(caplog):
    with caplog.at_level(logging.DEBUG):
        client.post_pedestrian_passage('http://b.test/api/v1', dict(BODY), dry_run=True)
    text = ' '.join(r.getMessage() for r in caplog.records)
    assert ANA not in text and '0.5123' not in text and 'galleryVersion' not in text
    assert "'reason': 'identified'" in text and '/9j/FACE' not in text


def test_redaction_keeps_the_reason_and_survives_a_malformed_identity():
    safe = client._redact_dto_for_log(dict(BODY))
    assert safe['identity'] == {'reason': 'identified'} and 'face_jpeg_b64' not in safe
    assert client._redact_dto_for_log({'identity': 'raro'})['identity'] == '<redacted>'
    assert client._redact_dto_for_log({'cameraId': 'c'}) == {'cameraId': 'c'}
    assert BODY['identity'] == IDENTITY                              # no muta el original


def test_the_error_logs_of_the_degradation_name_only_the_keys(monkeypatch, caplog):
    monkeypatch.setattr(requests, 'post', FakePost([400, 201]))
    with caplog.at_level(logging.INFO):
        client.post_pedestrian_passage('http://b.test/api/v1', dict(BODY), dry_run=False)
    text = ' '.join(r.getMessage() for r in caplog.records)
    assert 'sin identity' in text and ANA not in text


# ---------------------------------------------------------------------------
# Contrato del lado Python (la lista de claves de `identity` que el worker emite)
# ---------------------------------------------------------------------------
def test_the_identity_object_the_worker_emits_matches_the_documented_contract():
    identifier, _s, _m = make_identifier()
    identity = identifier.identify([aligned_crop(0)] * 3)
    assert set(identity) == IDENTITY_KEYS
    assert identity['reason'] in {'identified', 'empty_gallery', 'no_frames', 'no_majority', 'low_score', 'low_margin'}
    contract_keys = set(CONTRACT['ingest']['keys'])
    if 'identity' in contract_keys:                                  # lo agrega el contrato del backend
        assert set(client.PASSAGE_DTO_KEYS) == contract_keys
    identifier.shutdown()


def test_unidentified_payloads_carry_no_person_identifier_at_all(gw, monkeypatch):
    """Minimizacion de datos de terceros: con low_score / low_margin / no_majority ningun valor del payload es
    un identificador de persona (ni userId ni el candidato mas cercano), pero los numeros siguen viajando."""
    cases = [
        ('low_score', IndexEmbedder(table={9: blend(0, 40, 0.1)}), (9, 9, 9)),
        ('low_margin', IndexEmbedder(table={21: blend(0, 1, 0.5)}), (21, 21, 21)),
        ('no_majority', None, (0, 1)),
    ]
    for reason, embedder, crops in cases:
        worker, post, _s = shadow_passage(gw, monkeypatch, embedder=embedder, crops=crops)
        try:
            drive(worker, ramp(300, 700, 21))
            identity = post.calls[0]['json']['identity']
            assert identity['reason'] == reason
            assert identity['userId'] is None and identity['candidateUserId'] is None
            body = dict(post.calls[0]['json'])
            body['identity'] = {k: v for k, v in identity.items() if k != 'crops'}   # `crops` = audit detail (below)
            assert ANA not in str(body) and BETO not in str(body)
            assert isinstance(identity['score'], float) and isinstance(identity['margin'], float)
            assert identity['frames'] == len(crops) and identity['votes'] >= 0
        finally:
            worker._release_shadow()


def test_identified_repeats_the_user_id_as_candidate():
    identifier, _s, _m = make_identifier()
    identity = identifier.identify([aligned_crop(0)] * 3)
    assert identity['userId'] == identity['candidateUserId'] == ANA
    identifier.shutdown()


# ---------------------------------------------------------------------------
# Rangos de umbral / margen alineados con el contrato y aviso repetido por etapa
# ---------------------------------------------------------------------------
def _contract_range(key):
    import re
    rule = CONTRACT['ingest']['identity']['rules'][key]
    match = re.search(r'(-?\d+(?:\.\d+)?)\s*\.\.\s*(-?\d+(?:\.\d+)?)', rule)
    assert match, f'el contrato ya no documenta el rango de {key}: {rule!r}'
    return float(match.group(1)), float(match.group(2))


@pytest.mark.parametrize('setting, key', [('LPR_FACE_MATCH_THRESHOLD', 'threshold'),
                                          ('LPR_FACE_MATCH_MIN_MARGIN', 'minMargin')])
def test_the_match_setting_ranges_equal_the_backend_contract_ranges(setting, key):
    from annotated_types import Ge, Le
    from lpr.settings import Settings
    lo, hi = _contract_range(key)
    field = Settings.model_fields[setting]
    metadata = {type(m): m for m in field.metadata}
    assert metadata[Ge].ge == lo and metadata[Le].le == hi
    assert lo <= field.default <= hi


@pytest.mark.parametrize('setting, bad', [('LPR_FACE_MATCH_THRESHOLD', 1.5), ('LPR_FACE_MATCH_THRESHOLD', -0.1),
                                          ('LPR_FACE_MATCH_MIN_MARGIN', 1.1)])
def test_an_out_of_range_match_value_is_rejected(setting, bad):
    from pydantic import ValidationError
    from lpr.settings import Settings
    with pytest.raises(ValidationError):
        Settings(**{setting: bad})


def test_a_systematic_identity_rejection_repeats_the_warning_every_ten_minutes_with_the_count(monkeypatch, caplog):
    monkeypatch.setattr(client, '_image_fallback_warned', set())
    monkeypatch.setattr(client, '_degrade_repeat', {})
    monkeypatch.setattr(client.time, 'sleep', lambda _s: None)
    clock = {'now': 5000.0}
    monkeypatch.setattr(client.time, 'monotonic', lambda: clock['now'])
    attempts = []

    def always_rejecting_identity(url, json=None, headers=None, timeout=None, allow_redirects=True):
        attempts.append(json)
        return type('R', (), {'status_code': 400 if 'identity' in json else 201})()

    monkeypatch.setattr(requests, 'post', always_rejecting_identity)

    def send():
        with caplog.at_level(logging.INFO):
            client.post_pedestrian_passage('http://b.test/api/v1', dict(BODY), dry_run=False)

    def identity_warnings():
        return [r for r in caplog.records if r.levelname == 'WARNING' and 'identity' in r.getMessage()
                and 'rechazó' in r.getMessage()]

    send()
    assert len(identity_warnings()) == 1                                # el primero avisa
    for _ in range(3):
        clock['now'] += 60.0
        send()
    assert len(identity_warnings()) == 1                                # dentro de los 10 min: solo INFO
    clock['now'] += 600.0
    send()
    warnings = identity_warnings()
    assert len(warnings) == 2 and '4 pasos afectados' in warnings[1].getMessage()
    assert ANA not in ' '.join(r.getMessage() for r in caplog.records)


def test_each_degradation_stage_has_its_own_warning_key(monkeypatch, caplog):
    monkeypatch.setattr(client, '_image_fallback_warned', set())
    monkeypatch.setattr(client, '_degrade_repeat', {})
    monkeypatch.setattr(requests, 'post', FakePost([400, 400, 400, 201]))
    with caplog.at_level(logging.INFO):
        client.post_pedestrian_passage('http://b.test/api/v1', dict(BODY), dry_run=False)
    warnings = [r.getMessage() for r in caplog.records if r.levelname == 'WARNING' and 'rechazó' in r.getMessage()]
    assert len(warnings) == 3                                           # identity, rostro y foto: tres claves
