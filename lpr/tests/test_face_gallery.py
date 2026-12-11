"""Galeria de rostros del nivel `shadow` (`lpr/face/gallery.py`): parseo y validacion, refresco con `unchanged`,
caducidad (falla cerrado), un solo hilo y nada sensible en los logs. Sin backend ni pesos."""
import base64
import json
import logging
import threading
import time
from types import SimpleNamespace

import numpy as np
import pytest
import requests
from face_doubles import (
    MODEL_ID,
    FakeGalleryBackend,
    b64_vector,
    blend,
    gallery_body,
    person_entry,
    unit_vector,
)

from lpr.api import client
from lpr.face import gallery as gal
from lpr.face.gallery import GalleryService, decode_vector, parse_gallery_response

URL = 'http://backend.test/api/v1/detections'
ANA, BETO = '11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


def make_service(*responses, clock=None, **kw):
    backend = FakeGalleryBackend(*responses)
    kw.setdefault('refetch_seconds', 60.0)
    kw.setdefault('max_age_seconds', 900.0)
    kw.setdefault('model', MODEL_ID)
    service = GalleryService(fetch=backend, clock=clock or Clock(), use_thread=False, warm_up=lambda: None, **kw)
    service.set_wanted('cam-1', True, URL)
    return service, backend


# ---------------------------------------------------------------------------
# Vectores y parseo
# ---------------------------------------------------------------------------
def test_a_valid_vector_round_trips_and_invalid_ones_are_rejected():
    vector = blend(3, 9, 0.3)
    assert np.allclose(decode_vector(b64_vector(vector)), vector)
    assert decode_vector(base64.b64encode(b'\x00' * 2047).decode()) is None            # un byte menos
    assert decode_vector(base64.b64encode(b'\x00' * 2049).decode()) is None
    assert decode_vector(b64_vector(unit_vector(0) * 2.0)) is None                    # norma 2
    assert decode_vector(b64_vector(unit_vector(0) * 0.0)) is None                    # norma 0
    nan = unit_vector(0)
    nan[5] = np.nan
    assert decode_vector(b64_vector(nan)) is None
    inf = unit_vector(0)
    inf[5] = np.inf
    assert decode_vector(b64_vector(inf)) is None
    assert decode_vector('esto no es base64!!') is None
    assert decode_vector(None) is None and decode_vector(123) is None
    assert decode_vector('A' * 10_000) is None                                         # tamano absurdo


def test_a_full_response_is_parsed_into_a_gallery_keyed_by_user_id():
    body = gallery_body('v1', person_entry(ANA, unit_vector(0), unit_vector(1)), person_entry(BETO, unit_vector(2)))
    parsed = parse_gallery_response(body, MODEL_ID)
    assert parsed.kind == 'full' and parsed.version == 'v1' and parsed.people == 2 and parsed.vectors == 3
    assert parsed.gallery.identities == [ANA, BETO]
    assert parsed.discarded_vectors == 0 and parsed.discarded_people == 0


def test_an_invalid_vector_is_dropped_and_a_person_left_without_vectors_is_dropped():
    bad = {'userId': BETO, 'vectors': ['basura', b64_vector(unit_vector(2) * 3.0)]}
    mixed = {'userId': ANA, 'vectors': [b64_vector(unit_vector(0)), 'basura']}
    parsed = parse_gallery_response(gallery_body('v1', mixed, bad), MODEL_ID)
    assert parsed.gallery.identities == [ANA] and parsed.vectors == 1
    assert parsed.discarded_vectors == 3 and parsed.discarded_people == 1


def test_malformed_people_entries_never_raise():
    body = gallery_body('v1', {'vectors': [b64_vector(unit_vector(0))]}, {'userId': '', 'vectors': []},
                        {'userId': ANA, 'vectors': 'no-es-lista'}, 'basura', {'userId': 7, 'vectors': []},
                        person_entry(BETO, unit_vector(1)))
    parsed = parse_gallery_response(body, MODEL_ID)
    assert parsed.gallery.identities == [BETO] and parsed.discarded_people == 5


def test_repeated_user_ids_merge_their_vectors():
    parsed = parse_gallery_response(gallery_body('v1', person_entry(ANA, unit_vector(0)),
                                                 person_entry(ANA, unit_vector(1))), MODEL_ID)
    assert parsed.people == 1 and parsed.gallery.vectors_of(ANA).shape == (2, 512)


def test_unchanged_a_model_mismatch_and_garbage_are_told_apart():
    assert parse_gallery_response({'version': 'v1', 'model': MODEL_ID, 'unchanged': True}, MODEL_ID).kind == 'unchanged'
    other = parse_gallery_response(gallery_body('v1', person_entry(ANA, unit_vector(0)), model='otro+modelo'), MODEL_ID)
    assert other.kind == 'model_mismatch' and other.gallery is None
    for garbage in (None, [], 'x', {}, {'version': '', 'model': MODEL_ID, 'people': []},
                    {'version': 'v1', 'people': []}, {'version': 'v1', 'model': MODEL_ID},
                    {'version': 'v1', 'model': MODEL_ID, 'people': 'no'}, {'version': 1, 'model': MODEL_ID}):
        assert parse_gallery_response(garbage, MODEL_ID).kind == 'invalid', garbage


# ---------------------------------------------------------------------------
# Servicio
# ---------------------------------------------------------------------------
def _streamed(status, body):
    raw = json.dumps(body).encode()
    return SimpleNamespace(status_code=status, headers={}, close=lambda: None,
                           iter_content=lambda chunk_size=1: iter([raw]), json=lambda: body)


def test_the_request_carries_the_model_url_encoded_and_the_known_version_and_the_service_key(monkeypatch):
    seen = []

    def fake_get(url, headers=None, timeout=None, allow_redirects=True, stream=False):
        seen.append({'url': url, 'headers': headers, 'timeout': timeout, 'redirects': allow_redirects})
        body = (gallery_body('v1', person_entry(ANA, unit_vector(0))) if len(seen) == 1
                else {'version': 'v1', 'model': MODEL_ID, 'unchanged': True})
        assert stream is True                                                   # la galeria se lee con tope de tamano
        return _streamed(200, body)

    monkeypatch.setattr(requests, 'get', fake_get)
    monkeypatch.setattr(client.settings, 'LPR_SERVICE_API_KEY', 'svc_key')
    service = GalleryService(clock=Clock(), use_thread=False, warm_up=lambda: None, refetch_seconds=60.0,
                             max_age_seconds=900.0, model=MODEL_ID)
    service.set_wanted('c', True, URL)
    assert service.refresh() is True and service.refresh() is True
    first, second = seen
    assert first['url'] == 'http://backend.test/api/v1/workers/face-gallery?model=scrfd_10g%2Badaface_ir101_webface12m'
    assert second['url'] == first['url'] + '&version=v1'                       # la version conocida
    assert first['headers']['x-api-key'] == 'svc_key' and first['redirects'] is False and first['timeout']
    assert service.current().version == 'v1'


def test_unchanged_keeps_the_gallery_and_renews_its_age():
    clock = Clock()
    service, backend = make_service(gallery_body('v1', person_entry(ANA, unit_vector(0))),
                                    {'version': 'v1', 'model': MODEL_ID, 'unchanged': True}, clock=clock)
    assert service.refresh() is True
    first = service.current()
    clock.now += 800.0
    assert service.refresh() is True                       # `unchanged` confirma que sigue vigente
    clock.now += 800.0                                      # 1600 s del primer refresco, 800 s del ultimo: vigente
    again = service.current()
    assert again is not None and again.gallery is first.gallery and again.loaded_at > first.loaded_at
    assert backend.calls[1][1].endswith('&version=v1')


def test_a_new_version_replaces_the_gallery():
    service, _ = make_service(gallery_body('v1', person_entry(ANA, unit_vector(0))),
                              gallery_body('v2', person_entry(BETO, unit_vector(1))))
    service.refresh()
    assert service.current().gallery.identities == [ANA]
    service.refresh()
    assert service.current().version == 'v2' and service.current().gallery.identities == [BETO]


def test_a_failed_request_keeps_the_previous_gallery_until_the_max_age_and_then_empties_it(caplog):
    clock = Clock()
    service, _ = make_service(gallery_body('v1', person_entry(ANA, unit_vector(0))), None, clock=clock)
    assert service.refresh() is True
    clock.now += 600.0
    assert service.refresh() is False                       # el pedido fallo
    assert service.current() is not None                     # se conserva (600 s < 900 s)
    clock.now += 299.0
    assert service.current() is not None
    with caplog.at_level(logging.WARNING):
        clock.now += 2.0                                     # 901 s sin refrescar: falla cerrado
        assert service.current() is None
        assert service.current() is None
    assert len([r for r in caplog.records if 'VACIA' in r.getMessage()]) == 1     # un aviso, no uno por lectura
    # al volver el backend se recupera
    service._fetch = FakeGalleryBackend(gallery_body('v2', person_entry(ANA, unit_vector(0))))
    assert service.refresh() is True and service.current().version == 'v2'


def test_the_max_age_is_never_shorter_than_two_refresh_intervals():
    service, _ = make_service(refetch_seconds=300.0, max_age_seconds=60.0)
    assert service.max_age_seconds() >= 2 * 300.0
    assert make_service(refetch_seconds=1.0)[0].refetch_seconds() == gal.MIN_REFETCH_SECONDS == 15.0


def test_a_model_mismatch_leaves_an_empty_gallery_with_one_warning(caplog):
    service, _ = make_service(gallery_body('v1', person_entry(ANA, unit_vector(0)), model='otro+modelo'))
    with caplog.at_level(logging.WARNING):
        assert service.refresh() is True and service.refresh() is True
    snapshot = service.current()
    assert snapshot is not None and len(snapshot.gallery) == 0 and snapshot.version == ''
    warnings = [r for r in caplog.records if 'otro modelo' in r.getMessage()]
    assert len(warnings) == 1 and 'otro+modelo' in warnings[0].getMessage()


def test_an_invalid_response_keeps_the_previous_gallery():
    service, _ = make_service(gallery_body('v1', person_entry(ANA, unit_vector(0))), {'basura': True})
    service.refresh()
    assert service.refresh() is False
    assert service.current().version == 'v1'


def test_unchanged_for_a_version_we_do_not_hold_forces_a_full_download_next_time():
    service, backend = make_service(gallery_body('v1', person_entry(ANA, unit_vector(0))),
                                    {'version': 'v9', 'model': MODEL_ID, 'unchanged': True},
                                    gallery_body('v9', person_entry(BETO, unit_vector(1))))
    service.refresh()
    assert service.refresh() is False
    assert service.refresh() is True
    assert 'version=' not in backend.calls[2][1] and service.current().version == 'v9'


def test_nothing_is_requested_without_an_owner_and_the_gallery_is_released_when_the_last_one_leaves():
    service, backend = make_service(gallery_body('v1', person_entry(ANA, unit_vector(0))))
    service.refresh()
    service.set_wanted('cam-2', True, URL)
    service.set_wanted('cam-1', False)
    assert service.current() is not None and service.owners == 1          # queda cam-2
    service.set_wanted('cam-2', False)
    assert service.current() is None and service.owners == 0
    assert service.refresh() is False and len(backend.calls) == 1          # sin dueno no pide nada


def test_one_thread_per_process_runs_only_while_a_camera_is_in_shadow():
    backend = FakeGalleryBackend(gallery_body('v1', person_entry(ANA, unit_vector(0))))
    service = GalleryService(fetch=backend, refetch_seconds=60.0, max_age_seconds=900.0, model=MODEL_ID,
                             warm_up=lambda: None)

    def gallery_threads():
        return [t for t in threading.enumerate() if t.name == 'face-gallery']

    try:
        assert service.running is False and gallery_threads() == []
        for index in range(5):                                       # cinco camaras: UN hilo
            service.set_wanted(f'cam-{index}', True, URL)
        deadline = time.monotonic() + 3.0
        while service.current() is None and time.monotonic() < deadline:
            time.sleep(0.01)
        assert len(gallery_threads()) == 1 and service.current() is not None
        assert len(backend.calls) == 1                                # un pedido, no cinco
        for index in range(4):
            service.set_wanted(f'cam-{index}', False)
        assert service.running is True and service.current() is not None
        service.set_wanted('cam-4', False)                            # la ultima: se detiene y suelta la galeria
        deadline = time.monotonic() + 3.0
        while gallery_threads() and time.monotonic() < deadline:
            time.sleep(0.01)
        assert gallery_threads() == [] and service.current() is None
    finally:
        service.stop()


def test_the_embedder_is_warmed_up_by_the_gallery_thread():
    warmed = threading.Event()
    service = GalleryService(fetch=FakeGalleryBackend(gallery_body('v1', person_entry(ANA, unit_vector(0)))),
                             refetch_seconds=60.0, max_age_seconds=900.0, model=MODEL_ID, warm_up=warmed.set)
    try:
        service.set_wanted('c', True, URL)
        assert warmed.wait(3.0)
    finally:
        service.stop()


def test_an_empty_gallery_never_warms_up_the_embedder():
    """Funcion apagada en el backend (galeria sin personas): no se carga el modelo biometrico."""
    warmed = threading.Event()
    backend = FakeGalleryBackend(gallery_body('v1'))
    service = GalleryService(fetch=backend, refetch_seconds=60.0, max_age_seconds=900.0, model=MODEL_ID,
                             warm_up=warmed.set)
    try:
        service.set_wanted('c', True, URL)
        deadline = time.monotonic() + 3.0
        while not backend.calls and time.monotonic() < deadline:
            time.sleep(0.01)
        time.sleep(0.2)                                               # el hilo ya publico la galeria vacia
        assert service.current() is not None and not warmed.is_set()
    finally:
        service.stop()


def test_a_stopped_thread_does_not_publish_its_late_response():
    """stop() y luego set_wanted(True) crean un hilo nuevo: la respuesta tardia del viejo no se publica."""
    service, _backend = make_service(gallery_body('v1', person_entry(ANA, unit_vector(0))))
    old_wake = threading.Event()
    old_wake.set()                                                    # el hilo viejo ya fue detenido
    assert service.refresh(old_wake) is False and service.current() is None
    live_wake = threading.Event()
    assert service.refresh(live_wake) is True and service.current() is not None


def test_a_stopped_thread_does_not_touch_the_gallery_on_unchanged():
    service, _backend = make_service(gallery_body('v1', person_entry(ANA, unit_vector(0))),
                                     {'version': 'v1', 'model': MODEL_ID, 'unchanged': True})
    assert service.refresh() is True
    before = service.current()
    stopped = threading.Event()
    stopped.set()
    assert service.refresh(stopped) is False
    assert service.current() is before


def test_the_default_fetch_asks_for_a_response_cap(monkeypatch):
    seen = {}

    def fake(backend_url, path, timeout=5.0, max_bytes=None):
        seen['max_bytes'] = max_bytes
        return None

    monkeypatch.setattr(client, 'fetch_camera_json', fake)
    assert gal._default_fetch('http://b.test/api/v1', '/workers/face-gallery', 1.0) is None
    assert seen['max_bytes'] == gal.MAX_RESPONSE_BYTES == 64 * 1024 * 1024


class _StreamResp:
    status_code = 200

    def __init__(self, body, declared=None):
        self._body = body
        self.headers = {'Content-Length': str(len(body) if declared is None else declared)}
        self.closed = False

    def iter_content(self, chunk_size=1):
        for i in range(0, len(self._body), chunk_size):
            yield self._body[i:i + chunk_size]

    def close(self):
        self.closed = True


def test_fetch_camera_json_rejects_a_body_over_the_cap_and_accepts_one_under_it(monkeypatch):
    monkeypatch.setattr(client.requests, 'get', lambda *a, **k: _StreamResp(b'{"a": 1}'))
    assert client.fetch_camera_json('http://b.test/api/v1', '/x', max_bytes=100) == {'a': 1}
    big = _StreamResp(b'{"a": "' + b'x' * 200 + b'"}', declared=0)       # Content-Length miente: se corta al leer
    monkeypatch.setattr(client.requests, 'get', lambda *a, **k: big)
    assert client.fetch_camera_json('http://b.test/api/v1', '/x', max_bytes=100) is None and big.closed
    huge = _StreamResp(b'{}', declared=10_000)
    monkeypatch.setattr(client.requests, 'get', lambda *a, **k: huge)
    assert client.fetch_camera_json('http://b.test/api/v1', '/x', max_bytes=100) is None


# ---------------------------------------------------------------------------
# Nada sensible en logs ni en disco
# ---------------------------------------------------------------------------
def test_logs_never_carry_vectors_or_user_ids(caplog, monkeypatch):
    sentinel = b64_vector(blend(7, 8, 0.4))
    body = gallery_body('v1', {'userId': ANA, 'vectors': [sentinel, 'basura-' + ANA]},
                        {'userId': BETO, 'vectors': ['x']})
    monkeypatch.setattr(requests, 'get', lambda *a, **k: _streamed(200, body))
    clock = Clock()
    service = GalleryService(clock=clock, use_thread=False, warm_up=lambda: None, refetch_seconds=60.0,
                             max_age_seconds=900.0, model=MODEL_ID)
    service.set_wanted('c', True, URL)
    with caplog.at_level(logging.DEBUG):
        service.refresh()
        monkeypatch.setattr(requests, 'get', lambda *a, **k: _streamed(500, body))
        service.refresh()
        clock.now += 5000.0
        service.current()
        service.set_wanted('c', False)
    text = '\n'.join(r.getMessage() for r in caplog.records)
    assert sentinel not in text and ANA not in text and BETO not in text
    assert '1 personas' in text or 'personas' in text and 'version v1' in text      # si dice cuantas y la version


def test_nothing_is_written_to_disk(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    service, _ = make_service(gallery_body('v1', person_entry(ANA, unit_vector(0))))
    service.refresh()
    service.current()
    service.set_wanted('cam-1', False)
    assert list(tmp_path.iterdir()) == []


def test_model_id_matches_the_one_the_enrolment_endpoint_reports(monkeypatch):
    from lpr.face.enroll_service import model_id
    from lpr.settings import settings
    assert gal.current_model_id() == model_id(settings.LPR_FACE_DETECTOR_FILE, settings.LPR_FACE_EMBEDDER_FILE) == MODEL_ID


def test_the_default_service_is_a_replaceable_singleton():
    first = gal.get_gallery_service()
    assert gal.get_gallery_service() is first
    replacement = GalleryService(use_thread=False)
    gal.set_gallery_service(replacement)
    assert gal.get_gallery_service() is replacement
    gal.set_gallery_service(None)
    assert gal.get_gallery_service() is not replacement


@pytest.mark.parametrize('raw', [0, 1, 14])
def test_settings_ranges(raw):
    from lpr.settings import Settings
    # el minimo efectivo del refresco (15 s) se aplica en el servicio; el setting solo exige > 0
    if raw == 0:
        with pytest.raises(Exception):
            Settings(LPR_FACE_GALLERY_REFETCH_SECONDS=raw)
    else:
        assert Settings(LPR_FACE_GALLERY_REFETCH_SECONDS=raw).LPR_FACE_GALLERY_REFETCH_SECONDS == float(raw)


def test_settings_defaults():
    from lpr.settings import Settings
    settings = Settings()
    assert settings.LPR_FACE_GALLERY_REFETCH_SECONDS == 60.0 and settings.LPR_FACE_GALLERY_MAX_AGE_SECONDS == 900.0
    assert settings.LPR_FACE_MATCH_THRESHOLD == 0.35 and settings.LPR_FACE_MATCH_MIN_MARGIN == 0.05
    assert settings.LPR_FACE_MATCH_BUDGET_SECONDS == 3.0
    with pytest.raises(Exception):
        Settings(LPR_FACE_MATCH_BUDGET_SECONDS=0)
    with pytest.raises(Exception):
        Settings(LPR_FACE_MATCH_THRESHOLD=1.5)
