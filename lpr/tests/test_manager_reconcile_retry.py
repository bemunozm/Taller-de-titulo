"""Reconciliación con el backend: reintento al arrancar, repetición periódica idempotente y
salud honesta (incidente del 2026-12-29: el manager quedó sin cámaras tras un reinicio)."""
import threading
import time

import pytest
import requests
from fastapi.testclient import TestClient

from lpr.api import manager as mgr
from lpr.tests.test_manager_backend_auth import API_KEY, BACKEND, FakeBackend
from lpr.tests.test_manager_supervisor import _clear_state, _wire_manager

CAMERAS = [{'id': 'cam-1', 'mountPath': 'porton', 'enableLpr': True, 'enableGuardian': True}]
SOURCES = {'cam-1': 'rtsp://cam-1/stream'}


@pytest.fixture
def wired(monkeypatch, tmp_path):
    _clear_state()
    channel, spawned = _wire_manager(monkeypatch, tmp_path)[:2]
    backend = FakeBackend(cameras=list(CAMERAS), sources=dict(SOURCES))
    monkeypatch.setattr(mgr, 'BACKEND_URL', BACKEND)
    monkeypatch.setattr(mgr.settings, 'LPR_SERVICE_API_KEY', API_KEY)
    monkeypatch.setattr(mgr.requests, 'get', backend.get)
    monkeypatch.setattr(mgr, '_LAST_RECONCILED_AT', None)
    monkeypatch.setattr(mgr, '_STARTED_AT', None)
    real_register = mgr.register_camera
    registered = []

    def spy(payload, auth):
        registered.append(payload.cameraId)
        return real_register(payload, auth)

    monkeypatch.setattr(mgr, 'register_camera', spy)
    yield backend, registered, spawned, channel
    _clear_state()


def _dns_failure(*args, **kwargs):
    raise requests.ConnectionError("Failed to resolve 'backend'")


def _wait_until(predicate, timeout=5.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.01)
    return False


def test_dns_falla_varias_veces_y_luego_registra_una_sola_vez(wired, monkeypatch):
    backend, registered, _, _ = wired
    failures = {'left': 3}

    def flaky(url, **kwargs):
        if failures['left']:
            failures['left'] -= 1
            _dns_failure()
        return backend.get(url, **kwargs)

    monkeypatch.setattr(mgr.requests, 'get', flaky)
    monkeypatch.setattr(mgr, 'RECONCILE_RETRY_BASE_SECONDS', 0.01)
    monkeypatch.setattr(mgr.settings, 'LPR_RECONCILE_INTERVAL_SECONDS', 0.0)

    mgr._reconcile_loop(threading.Event())  # con intervalo 0 termina en el primer éxito

    assert failures['left'] == 0
    assert registered == ['cam-1', 'cam-1_guardia']


def test_el_arranque_no_bloquea_con_el_backend_caido(wired, monkeypatch):
    monkeypatch.setattr(mgr.requests, 'get', _dns_failure)
    started = time.monotonic()
    with TestClient(mgr.APP) as client:
        assert time.monotonic() - started < 3
        body = client.get('/health').json()
    assert body['reconciled'] is False and body['reconcileOverdue'] is False
    assert not mgr._RECONCILE_THREAD.is_alive()


def test_periodico_no_duplica_ni_reempuja_ni_reinicia(wired):
    _, registered, spawned, channel = wired
    assert mgr.reconcile_with_backend() is mgr.ReconcileOutcome.OK
    mgr._supervise_once()
    mgr._supervise_once()
    puts, processes = len(channel.puts()), len(spawned)

    for _ in range(3):
        assert mgr.reconcile_with_backend() is mgr.ReconcileOutcome.OK
        mgr._supervise_once()

    assert registered == ['cam-1', 'cam-1_guardia']
    assert (len(channel.puts()), len(spawned)) == (puts, processes)


def test_periodico_recupera_la_camara_que_falta_y_aplica_url_nueva(wired):
    backend, registered, _, _ = wired
    mgr.reconcile_with_backend()
    with mgr._LOCK:
        del mgr._CAMERAS['cam-1_guardia']
    backend.sources['cam-1'] = 'rtsp://cam-1/other'

    mgr.reconcile_with_backend()

    assert registered == ['cam-1', 'cam-1_guardia', 'cam-1', 'cam-1_guardia']
    assert mgr._CAMERAS['cam-1']['rtspUrl'] == 'rtsp://cam-1/other'


def test_una_baja_durante_el_ciclo_no_se_resucita(wired, monkeypatch):
    backend, _, _, _ = wired

    def get_with_concurrent_unregister(url, **kwargs):
        response = backend.get(url, **kwargs)
        if url.endswith('/source'):
            mgr.unregister_camera(mgr.UnregisterPayload(cameraId='cam-1'), True)
        return response

    monkeypatch.setattr(mgr.requests, 'get', get_with_concurrent_unregister)
    mgr.reconcile_with_backend()

    assert 'cam-1' not in mgr._CAMERAS
    assert 'cam-1_guardia' in mgr._CAMERAS


@pytest.mark.parametrize('status_code', [401, 403])
def test_llave_rechazada_se_reintenta_lento(wired, status_code):
    backend = wired[0]
    backend.cameras_status = status_code
    outcome = mgr.reconcile_with_backend()
    assert outcome is mgr.ReconcileOutcome.REJECTED
    assert mgr._reconcile_delay(outcome, 1, 300) == mgr.RECONCILE_REJECTED_RETRY_SECONDS


def test_5xx_se_reintenta_con_backoff_acotado(wired):
    backend = wired[0]
    backend.cameras_status = 503
    outcome = mgr.reconcile_with_backend()
    assert outcome is mgr.ReconcileOutcome.UNAVAILABLE
    assert [mgr._reconcile_delay(outcome, n, 300) for n in (1, 2, 3, 10, 5000)] == [2, 4, 8, 30, 30]


def test_fuente_inalcanzable_no_cuenta_como_reconciliado(wired, monkeypatch):
    backend = wired[0]
    backend.sources = {}
    original = backend.get

    def source_down(url, **kwargs):
        if url.endswith('/source'):
            _dns_failure()
        return original(url, **kwargs)

    monkeypatch.setattr(mgr.requests, 'get', source_down)
    assert mgr.reconcile_with_backend() is mgr.ReconcileOutcome.UNAVAILABLE
    assert mgr._LAST_RECONCILED_AT is None


def test_health_marca_atraso_solo_tras_la_gracia_y_se_limpia(wired, monkeypatch):
    monkeypatch.setattr(mgr, '_STARTED_AT', time.monotonic() - mgr.RECONCILE_GRACE_SECONDS - 1)
    assert mgr.health()['reconcileOverdue'] is True
    assert mgr.health()['lastReconciledAt'] is None

    mgr.reconcile_with_backend()

    body = mgr.health()
    assert body['reconciled'] is True and body['reconcileOverdue'] is False
    assert body['lastReconciledAt'].endswith('+00:00')
