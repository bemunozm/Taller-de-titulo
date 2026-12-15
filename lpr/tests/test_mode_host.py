"""Proceso compartido por modo (`lpr/mode_host.py`): registro/baja de camaras en
caliente, aislamiento de fallos y canal de control.

No importa torch/cv2/ultralytics: las sesiones de camara son dobles (`FakeSession`),
que es lo que permite probar el aislamiento sin modelos. El canal de control se prueba
contra un servidor real en loopback (puerto efimero).
"""
import json
import threading
import time
from http import HTTPStatus

import pytest
import requests

from lpr import mode_host as mh

TOKEN = 'token-de-prueba-0123456789abcdef'
FAST = mh.RestartPolicy(max_restarts=3, window_seconds=300.0, backoff_base_seconds=0.0, backoff_max_seconds=0.0)


def _wait_for(predicate, timeout=5.0, interval=0.01):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(interval)
    return predicate()


def _spec(camera_id='cam1', mode='patente', rtsp='rtsp://user:secret@cam/stream'):
    return mh.CameraSpec(camera_id=camera_id, rtsp_url=rtsp, mode=mode, backend_url='http://backend.test/api/v1')


class FakeSession:
    """Worker doble: `run` bloquea hasta `stop()`, salvo que se le programe un fallo."""

    def __init__(self, spec, behavior='run'):
        self.spec = spec
        self.behavior = behavior
        self.stopped = threading.Event()
        self.running = threading.Event()

    def run(self):
        self.running.set()
        if self.behavior == 'raise':
            raise RuntimeError('boom rtsp://user:secret@cam/stream')
        if self.behavior == 'exit':
            raise SystemExit(1)   # lo que hacen los workers al agotar las reconexiones
        if self.behavior == 'return':
            return
        self.stopped.wait()

    def stop(self):
        self.stopped.set()


class Factory:
    """Fabrica de sesiones; `plan[camera_id]` es una lista de comportamientos por intento."""

    def __init__(self, plan=None, build_error=None):
        self.plan = plan or {}
        self.sessions = {}     # camera_id -> [FakeSession, ...]
        self.build_error = build_error
        self._lock = threading.Lock()

    def __call__(self, spec):
        if self.build_error is not None:
            raise self.build_error
        with self._lock:
            attempts = self.sessions.setdefault(spec.camera_id, [])
            behaviors = self.plan.get(spec.camera_id, [])
            behavior = behaviors[len(attempts)] if len(attempts) < len(behaviors) else 'run'
            session = FakeSession(spec, behavior)
            attempts.append(session)
            return session

    def live(self, camera_id):
        return self.sessions[camera_id][-1]


@pytest.fixture
def host_factory():
    hosts = []

    def make(factory, policy=FAST, mode='patente'):
        host = mh.CameraHost(mode, factory, policy, stop_timeout_seconds=3.0)
        hosts.append(host)
        return host

    yield make
    for host in hosts:
        host.shutdown()


def test_spec_repr_does_not_leak_rtsp_credentials():
    assert 'secret' not in repr(_spec()) and 'rtsp://' not in repr(_spec())


def test_spec_repr_does_not_leak_the_sub_stream_url():
    spec = mh.CameraSpec(camera_id='cam1', rtsp_url='rtsp://u:secret@m/p', mode='patente',
                         sub_rtsp_url='rtsp://u:secret@m/p__sub')
    assert 'secret' not in repr(spec) and '__sub' not in repr(spec)


def test_a_changed_sub_stream_replaces_the_camera(host_factory):
    factory = Factory()
    host = host_factory(factory)
    assert host.add(mh.CameraSpec('cam1', 'rtsp://m/p', 'patente', sub_rtsp_url='rtsp://m/p__sub')) == 'started'
    assert _wait_for(lambda: host.snapshot()['cam1']['status'] == 'running')
    assert host.add(mh.CameraSpec('cam1', 'rtsp://m/p', 'patente', sub_rtsp_url='rtsp://m/p__sub')) == 'already_running'
    assert host.add(mh.CameraSpec('cam1', 'rtsp://m/p', 'patente')) == 'replaced'


def test_four_cameras_run_as_threads_of_one_process(host_factory):
    factory = Factory()
    host = host_factory(factory)

    for i in range(4):
        assert host.add(_spec(f'cam{i}')) == 'started'

    assert _wait_for(lambda: all(s['status'] == 'running' for s in host.snapshot().values()))
    assert sorted(host.snapshot()) == ['cam0', 'cam1', 'cam2', 'cam3']
    names = {t.name for t in threading.enumerate()}
    assert {f'cam-cam{i}' for i in range(4)} <= names            # un hilo por camara


def test_add_is_idempotent_and_a_changed_source_replaces_the_camera(host_factory):
    factory = Factory()
    host = host_factory(factory)
    assert host.add(_spec()) == 'started'
    assert _wait_for(lambda: host.snapshot()['cam1']['status'] == 'running')
    first = factory.live('cam1')

    assert host.add(_spec()) == 'already_running'
    assert len(factory.sessions['cam1']) == 1

    assert host.add(_spec(rtsp='rtsp://other/stream')) == 'replaced'
    assert first.stopped.is_set()                                # el anterior se detuvo ANTES
    assert _wait_for(lambda: len(factory.sessions['cam1']) == 2 and factory.live('cam1').running.is_set())
    assert host.snapshot()['cam1']['status'] == 'running'


def test_add_rejects_a_camera_of_another_mode(host_factory):
    host = host_factory(Factory(), mode='patente')
    with pytest.raises(ValueError):
        host.add(_spec('cam1_guardia', mode='guardia'))


def test_remove_stops_only_that_camera_in_caliente(host_factory):
    factory = Factory()
    host = host_factory(factory)
    for cam in ('a', 'b', 'c'):
        host.add(_spec(cam))
    assert _wait_for(lambda: all(s['status'] == 'running' for s in host.snapshot().values()))

    assert host.remove('b') == 'stopped'

    assert factory.live('b').stopped.is_set()
    assert not factory.live('a').stopped.is_set() and not factory.live('c').stopped.is_set()
    assert sorted(host.snapshot()) == ['a', 'c']
    assert host.remove('b') == 'not_found'
    assert 'cam-b' not in {t.name for t in threading.enumerate()}


def test_a_camera_that_crashes_does_not_take_down_the_others(host_factory):
    factory = Factory(plan={'bad': ['raise', 'exit', 'run']})
    host = host_factory(factory)
    host.add(_spec('good1'))
    host.add(_spec('bad'))
    host.add(_spec('good2'))

    # 'bad' cae con una excepcion y luego con SystemExit (sys.exit(1) del worker) y se
    # reinicia sola; las otras ni se enteran.
    assert _wait_for(lambda: len(factory.sessions['bad']) == 3 and factory.live('bad').running.is_set())
    snap = host.snapshot()
    assert snap['bad']['status'] == 'running' and snap['bad']['restarts'] == 2
    assert snap['good1']['status'] == 'running' and snap['good1']['restarts'] == 0
    assert snap['good2']['status'] == 'running' and snap['good2']['restarts'] == 0
    assert len(factory.sessions['good1']) == 1 and len(factory.sessions['good2']) == 1


def test_last_error_keeps_the_class_but_never_the_message(host_factory):
    host = host_factory(Factory(plan={'bad': ['raise', 'run']}))
    host.add(_spec('bad'))
    assert _wait_for(lambda: host.snapshot()['bad']['restarts'] == 1)
    snap = host.snapshot()['bad']
    assert snap['lastError'] == 'RuntimeError' and 'secret' not in json.dumps(snap)


def test_a_camera_that_keeps_failing_ends_failed_and_does_not_restart_forever(host_factory):
    factory = Factory(plan={'bad': ['exit'] * 10})
    host = host_factory(factory, policy=mh.RestartPolicy(2, 300.0, 0.0, 0.0))
    host.add(_spec('bad'))
    host.add(_spec('ok'))

    assert _wait_for(lambda: host.snapshot()['bad']['status'] == 'failed')
    assert len(factory.sessions['bad']) == 3                     # intento inicial + 2 reinicios
    time.sleep(0.1)
    assert len(factory.sessions['bad']) == 3                     # no reintenta mas
    assert host.snapshot()['ok']['status'] == 'running'

    # un re-registro (la intervencion manual) la reinicia aunque la fuente sea la misma
    factory.plan['bad'] = []
    assert host.add(_spec('bad')) == 'replaced'
    assert _wait_for(lambda: host.snapshot()['bad']['status'] == 'running')


def test_a_worker_that_returns_on_its_own_is_restarted(host_factory):
    factory = Factory(plan={'cam1': ['return', 'run']})
    host = host_factory(factory)
    host.add(_spec())
    assert _wait_for(lambda: len(factory.sessions['cam1']) == 2 and factory.live('cam1').running.is_set())


def test_a_failure_while_building_the_worker_is_retried_and_isolated(host_factory):
    host = host_factory(Factory(build_error=FileNotFoundError('yolo11n.pt')),
                        policy=mh.RestartPolicy(1, 300.0, 0.0, 0.0))
    host.add(_spec())
    assert _wait_for(lambda: host.snapshot()['cam1']['status'] == 'failed')
    assert host.snapshot()['cam1']['lastError'] == 'FileNotFoundError'


def test_remove_while_the_models_are_still_loading_does_not_start_the_worker(host_factory):
    release = threading.Event()
    built = []

    def slow_factory(spec):
        release.wait(5)                                          # "cargando modelos"
        session = FakeSession(spec)
        built.append(session)
        return session

    host = host_factory(slow_factory)
    host.add(_spec())
    remover = threading.Thread(target=host.remove, args=('cam1',))
    remover.start()
    time.sleep(0.05)
    release.set()
    remover.join(5)

    assert not remover.is_alive()
    assert built[0].stopped.is_set() and not built[0].running.is_set()   # nunca llego a correr
    assert host.snapshot() == {}


def test_shutdown_stops_every_camera_in_parallel(host_factory):
    factory = Factory()
    host = host_factory(factory)
    for i in range(4):
        host.add(_spec(f'cam{i}'))
    assert _wait_for(lambda: all(s['status'] == 'running' for s in host.snapshot().values()))

    host.shutdown()

    assert all(factory.live(f'cam{i}').stopped.is_set() for i in range(4))
    assert host.snapshot() == {}


# ---------------------------------------------------------------------------
# Canal de control
# ---------------------------------------------------------------------------
@pytest.fixture
def control(host_factory):
    factory = Factory()
    host = host_factory(factory)
    server = mh.make_control_server(host, TOKEN, 0)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    session = requests.Session()
    session.trust_env = False
    base = f'http://127.0.0.1:{server.server_address[1]}'
    headers = {mh.CONTROL_TOKEN_HEADER: TOKEN}

    class Control:
        def __init__(self):
            self.host, self.factory, self.base, self.headers = host, factory, base, headers

        def call(self, method, path, **kwargs):
            kwargs.setdefault('headers', headers)
            return session.request(method, base + path, timeout=5, **kwargs)

    yield Control()
    server.shutdown()
    server.server_close()


def test_control_requires_the_token(control):
    assert control.call('GET', '/status', headers={}).status_code == HTTPStatus.UNAUTHORIZED
    assert control.call('GET', '/status', headers={mh.CONTROL_TOKEN_HEADER: 'otro'}).status_code == 401
    assert control.call('PUT', '/cameras/cam1', headers={}, json={'rtspUrl': 'rtsp://x'}).status_code == 401
    assert control.call('DELETE', '/cameras/cam1', headers={}).status_code == 401
    assert control.host.snapshot() == {}


def test_control_registers_reports_and_removes_cameras(control):
    r = control.call('PUT', '/cameras/cam1', json={'rtspUrl': 'rtsp://u:p@cam/s', 'backendUrl': 'http://b/api'})
    assert r.status_code == 200 and r.json() == {'status': 'started'}
    assert control.call('PUT', '/cameras/cam1',
                        json={'rtspUrl': 'rtsp://u:p@cam/s', 'backendUrl': 'http://b/api'}).json() == {
        'status': 'already_running'}
    spec = control.factory.live('cam1').spec if _wait_for(lambda: 'cam1' in control.factory.sessions) else None
    assert spec.rtsp_url == 'rtsp://u:p@cam/s' and spec.backend_url == 'http://b/api' and spec.mode == 'patente'

    body = control.call('GET', '/status').json()
    assert body['mode'] == 'patente' and set(body['cameras']) == {'cam1'}
    assert 'rtsp' not in json.dumps(body) and body['threads'] >= 1
    assert body['rssMb'] is None or body['rssMb'] > 0

    assert control.call('DELETE', '/cameras/cam1').json() == {'status': 'stopped'}
    assert control.call('DELETE', '/cameras/cam1').json() == {'status': 'not_found'}
    assert control.call('GET', '/status').json()['cameras'] == {}


def test_control_passes_the_sub_stream_to_the_camera_spec(control):
    r = control.call('PUT', '/cameras/cam1', json={'rtspUrl': 'rtsp://u:p@m/porton', 'backendUrl': 'http://b/api',
                                                   'subRtspUrl': 'rtsp://u:p@m/porton__sub'})
    assert r.status_code == 200 and r.json() == {'status': 'started'}
    assert _wait_for(lambda: 'cam1' in control.factory.sessions)
    assert control.factory.live('cam1').spec.sub_rtsp_url == 'rtsp://u:p@m/porton__sub'
    assert 'porton__sub' not in json.dumps(control.call('GET', '/status').json())


def test_control_without_sub_stream_keeps_it_none_for_an_old_manager(control):
    assert control.call('PUT', '/cameras/cam1', json={'rtspUrl': 'rtsp://u:p@m/porton-hd'}).status_code == 200
    assert _wait_for(lambda: 'cam1' in control.factory.sessions)
    assert control.factory.live('cam1').spec.sub_rtsp_url is None


@pytest.mark.parametrize('path, payload', [
    ('/cameras/cam1', {'rtspUrl': 'rtsp://x', 'subRtspUrl': 5}),
    ('/cameras/cam1', {'rtspUrl': 'rtsp://x', 'subRtspUrl': 'rtsp://' + 'a' * mh.MAX_RTSP_URL_LENGTH}),
    ('/cameras/..%2Fetc', {'rtspUrl': 'rtsp://x'}),
    ('/cameras/bad id', {'rtspUrl': 'rtsp://x'}),
    ('/cameras/cam1', {}),
    ('/cameras/cam1', {'rtspUrl': ''}),
    ('/cameras/cam1', {'rtspUrl': 123}),
    ('/cameras/cam1', {'rtspUrl': 'rtsp://x', 'backendUrl': 5}),
    ('/cameras/cam1', ['rtspUrl']),
])
def test_control_rejects_invalid_registrations(control, path, payload):
    assert control.call('PUT', path, json=payload).status_code == 400
    assert control.host.snapshot() == {}


def test_control_rejects_malformed_and_oversized_bodies(control):
    r = control.call('PUT', '/cameras/cam1', data=b'{no es json', headers={**control.headers,
                                                                            'Content-Type': 'application/json'})
    assert r.status_code == 400
    big = {'rtspUrl': 'rtsp://x/' + 'a' * (mh.MAX_BODY_BYTES + 10)}
    assert control.call('PUT', '/cameras/cam1', json=big).status_code == 413
    assert control.call('GET', '/otra-cosa').status_code == 404
    assert control.host.snapshot() == {}


def test_control_server_needs_a_token(host_factory):
    with pytest.raises(ValueError):
        mh.make_control_server(host_factory(Factory()), '', 0)


def test_main_refuses_to_start_without_a_control_token(monkeypatch, capsys):
    monkeypatch.delenv(mh.CONTROL_TOKEN_ENV, raising=False)
    assert mh.main(['--mode', 'patente']) == 2
    assert mh.CONTROL_TOKEN_ENV in capsys.readouterr().err


def test_default_control_ports_follow_the_mode(monkeypatch):
    monkeypatch.setattr(mh.settings, 'LPR_HOST_CONTROL_PORT_BASE', 8100)
    assert mh.default_control_port('patente') == 8100
    assert mh.default_control_port('guardia') == 8101


def test_apply_thread_limits_sets_env_without_overriding_the_operator(monkeypatch):
    for var in (*mh.THREAD_ENV_VARS, *mh.OMP_ENV_DEFAULTS):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setenv('OMP_NUM_THREADS', '1')

    mh.apply_thread_limits(3)

    import os
    assert os.environ['OMP_NUM_THREADS'] == '1'
    assert os.environ['MKL_NUM_THREADS'] == '3' and os.environ['OPENBLAS_NUM_THREADS'] == '3'
    # Los hilos OpenMP de NCNN duermen entre inferencias en vez de girar en vacio.
    assert os.environ['OMP_WAIT_POLICY'] == 'passive'


def test_apply_thread_limits_respects_an_operator_wait_policy(monkeypatch):
    monkeypatch.setenv('OMP_WAIT_POLICY', 'active')
    mh.apply_thread_limits(1)
    import os
    assert os.environ['OMP_WAIT_POLICY'] == 'active'


def test_each_mode_takes_its_own_inference_threads(monkeypatch):
    monkeypatch.setattr(mh.settings, 'LPR_INFERENCE_THREADS', 2)
    monkeypatch.setattr(mh.settings, 'LPR_GUARDIAN_INFERENCE_THREADS', 1)
    assert mh.inference_threads_for('patente') == 2
    assert mh.inference_threads_for('guardia') == 1


def test_restart_policy_backoff_is_exponential_and_capped():
    policy = mh.RestartPolicy(5, 300.0, 2.0, 60.0)
    assert [policy.delay(n) for n in (1, 2, 3, 6, 10)] == [2.0, 4.0, 8.0, 60.0, 60.0]


# --- Content-Length y autenticacion previa a leer el cuerpo ---------------------------
def _raw_request(control, head_lines, body=b''):
    import socket
    port = int(control.base.rsplit(':', 1)[1])
    sock = socket.create_connection(('127.0.0.1', port), timeout=5)
    try:
        sock.sendall(('\r\n'.join(head_lines) + '\r\n\r\n').encode() + body)
        return sock.recv(4096).decode('latin-1')
    finally:
        sock.close()


@pytest.mark.parametrize('length', ['abc', '-1', '1e3', '12 34', '١٢'])
def test_invalid_content_length_is_rejected_with_400(control, length):
    reply = _raw_request(control, ['PUT /cameras/cam1 HTTP/1.1', 'Host: x', f'{mh.CONTROL_TOKEN_HEADER}: {TOKEN}',
                                   f'Content-Length: {length}'])
    assert reply.startswith('HTTP/1.1 400')
    assert control.host.snapshot() == {}


def test_unauthenticated_request_is_rejected_before_the_body_is_read(control):
    # Content-Length enorme y ni un byte de cuerpo: si se leyera antes de autenticar, el
    # servidor se quedaria esperando; la respuesta 401 llega igual (y no un 413).
    reply = _raw_request(control, ['PUT /cameras/cam1 HTTP/1.1', 'Host: x', 'Content-Length: 99999999'])
    assert reply.startswith('HTTP/1.1 401')
    assert control.host.snapshot() == {}


def test_unauthenticated_oversized_body_gets_401_not_413(control):
    r = control.call('PUT', '/cameras/cam1', headers={}, json={'rtspUrl': 'rtsp://x/' + 'a' * (mh.MAX_BODY_BYTES + 10)})
    assert r.status_code == 401
