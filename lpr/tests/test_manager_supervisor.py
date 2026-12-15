"""Tests del manager con un proceso compartido por modo (`api/manager.py`).

El manager ya no lanza un proceso por camara: mantiene UN proceso por modo
(`patente` / `guardia`, `lpr.mode_host`) que aloja todas las camaras de ese modo
como hilos, y les empuja el estado deseado por un canal HTTP en loopback.

`api/manager.py` no importa cv2/torch/ultralytics, asi que es seguro de importar y
testear aqui. Los subprocesos reales se reemplazan por un doble (`FakeProc`) via
monkeypatch de `subprocess.Popen`, y el canal de control por `FakeHostChannel`:
testear la supervision no debe depender de spawnear procesos ni de modelos.
"""
from fastapi.testclient import TestClient

from lpr.api import manager as mgr


class FakeProc:
    """Doble de `subprocess.Popen` con el subconjunto de API que usa el
    supervisor: poll/wait/terminate/kill + pid."""

    _next_pid = 1000

    def __init__(self, exit_code=None):
        FakeProc._next_pid += 1
        self.pid = FakeProc._next_pid
        self._exit_code = exit_code

    def poll(self):
        return self._exit_code

    def terminate(self):
        if self._exit_code is None:
            self._exit_code = 0

    def kill(self):
        self._exit_code = -9

    def wait(self, timeout=None):
        return self._exit_code


class FakeResponse:
    def __init__(self, status_code=200, payload=None):
        self.status_code = status_code
        self._payload = payload if payload is not None else {}

    def json(self):
        return self._payload


class FakeHostChannel:
    """Doble del canal de control de los procesos: guarda lo que se registra en cada
    uno (por modo) y responde como `lpr.mode_host` (GET /status, PUT/DELETE
    /cameras/<id>)."""

    def __init__(self):
        self.by_mode = {}   # modo -> {cameraId -> estado que reporta el proceso}
        self.calls = []     # (metodo, ruta, cuerpo)
        self.reachable = True

    @property
    def cameras(self):
        """Vista de todos los modos (los dicts internos son los mismos: mutables)."""
        merged = {}
        for cams in self.by_mode.values():
            merged.update(cams)
        return merged

    def pop(self, cam_id):
        for cams in self.by_mode.values():
            cams.pop(cam_id, None)

    def clear(self):
        self.by_mode.clear()

    def __call__(self, info, method, path, body=None, timeout=5.0):
        if not self.reachable:
            raise mgr.requests.ConnectionError('refused')
        self.calls.append((method, path, body))
        cams = self.by_mode.setdefault(info['mode'], {})
        if method == 'GET' and path == '/status':
            return FakeResponse(200, {'mode': info['mode'], 'pid': info['proc'].pid, 'rssMb': 321.5,
                                      'threads': 7, 'cameras': dict(cams)})
        cam_id = path.rsplit('/', 1)[-1]
        if method == 'PUT':
            cams[cam_id] = {'status': 'running', 'restarts': 0, 'start_time': 1.0}
            return FakeResponse(200, {'status': 'started'})
        if method == 'DELETE':
            cams.pop(cam_id, None)
            return FakeResponse(200, {'status': 'stopped'})
        return FakeResponse(404)

    def puts(self):
        return [path.rsplit('/', 1)[-1] for method, path, _ in self.calls if method == 'PUT']


def _clear_state():
    with mgr._LOCK:
        for info in mgr._HOSTS.values():
            mgr._close_bootstrap_handle(info)
        mgr._HOSTS.clear()
        mgr._CAMERAS.clear()


def _fast_supervisor(monkeypatch, max_restarts=5):
    monkeypatch.setattr(mgr.settings, 'LPR_SUPERVISOR_BACKOFF_BASE_SECONDS', 0.0)
    monkeypatch.setattr(mgr.settings, 'LPR_SUPERVISOR_BACKOFF_MAX_SECONDS', 0.0)
    monkeypatch.setattr(mgr.settings, 'LPR_SUPERVISOR_MAX_RESTARTS', max_restarts)
    monkeypatch.setattr(mgr.settings, 'LPR_SUPERVISOR_RESTART_WINDOW_SECONDS', 300)


def _wire_manager(monkeypatch, tmp_path, popen=None):
    """Manager aislado: sin secreto, logs en tmp, Popen y canal de control falsos."""
    channel = FakeHostChannel()
    spawned = []

    def fake_popen(cmd, **kwargs):
        proc = popen() if popen else FakeProc(exit_code=None)
        spawned.append({'cmd': cmd, 'env': kwargs.get('env', {}), 'proc': proc})
        return proc

    monkeypatch.setattr(mgr, 'LOG_DIR', tmp_path)
    monkeypatch.setattr(mgr, 'ALLOW_NO_SECRET', True)
    monkeypatch.setattr(mgr, 'BACKEND_URL', 'http://backend.test/api/v1')
    monkeypatch.setattr(mgr.subprocess, 'Popen', fake_popen)
    monkeypatch.setattr(mgr, '_host_request', channel)
    # El supervisor real (hilo) queda apagado: los tests lo avanzan a mano con `_supervise_once`.
    monkeypatch.setattr(mgr, '_supervisor_loop', lambda: None)
    _clear_state()
    return channel, spawned


def _post_register(client, camera_id, mode='patente', rtsp='rtsp://user:pass@cam/stream'):
    return client.post('/register-camera', json={'cameraId': camera_id, 'rtspUrl': rtsp, 'mode': mode})


def _register(client, camera_id, mode='patente', rtsp='rtsp://user:pass@cam/stream'):
    """Registra y deja pasar un ciclo del supervisor (que es quien empuja la camara)."""
    response = _post_register(client, camera_id, mode, rtsp)
    mgr._supervise_once()
    return response


def _unregister(client, camera_id):
    response = client.post('/unregister-camera', json={'cameraId': camera_id})
    mgr._supervise_once()
    return response


def test_start_host_process_builds_expected_entry(tmp_path, monkeypatch):
    monkeypatch.setattr(mgr, 'LOG_DIR', tmp_path)
    monkeypatch.setattr(mgr.settings, 'LPR_INFERENCE_THREADS', 2)
    monkeypatch.setattr(mgr.settings, 'LPR_GUARDIAN_INFERENCE_THREADS', 3)
    monkeypatch.setattr(mgr.settings, 'LPR_HOST_CONTROL_PORT_BASE', 8100)
    for var in (*mgr.THREAD_ENV_VARS, *mgr.OMP_ENV_DEFAULTS):
        monkeypatch.delenv(var, raising=False)
    captured = {}

    def fake_popen(cmd, **kwargs):
        captured.update(cmd=cmd, env=kwargs['env'])
        return FakeProc()

    monkeypatch.setattr(mgr.subprocess, 'Popen', fake_popen)

    info = mgr._start_host_process('guardia')
    try:
        assert captured['cmd'][1:] == ['-m', 'lpr.mode_host', '--mode', 'guardia', '--port', '8101']
        # el token viaja por el entorno (no por argv, que `ps` muestra) y es efimero
        assert captured['env'][mgr.CONTROL_TOKEN_ENV] == info['token'] and len(info['token']) >= 32
        assert all(info['token'] not in part for part in captured['cmd'])
        # El Guardian toma sus propios hilos (aloja hasta ~10 camaras), no los del modo patente.
        assert all(captured['env'][var] == '3' for var in mgr.THREAD_ENV_VARS)
        assert captured['env']['OMP_WAIT_POLICY'] == 'passive'
        assert info['status'] == 'running' and info['restarts'] == 0 and info['mode'] == 'guardia'
        assert info['synced'] is False
        assert (tmp_path / 'worker_host_guardia.bootstrap.log').exists()
    finally:
        mgr._close_bootstrap_handle(info)


def test_thread_env_does_not_override_what_the_operator_set(tmp_path, monkeypatch):
    monkeypatch.setattr(mgr, 'LOG_DIR', tmp_path)
    monkeypatch.setattr(mgr.settings, 'LPR_INFERENCE_THREADS', 2)
    monkeypatch.setenv('OMP_NUM_THREADS', '5')
    captured = {}
    monkeypatch.setattr(mgr.subprocess, 'Popen', lambda cmd, **kw: captured.update(env=kw['env']) or FakeProc())

    info = mgr._start_host_process('patente')
    try:
        assert captured['env']['OMP_NUM_THREADS'] == '5'
    finally:
        mgr._close_bootstrap_handle(info)


def test_cameras_of_the_same_mode_share_one_process(tmp_path, monkeypatch):
    channel, spawned = _wire_manager(monkeypatch, tmp_path)
    try:
        with TestClient(mgr.APP) as client:
            for cam in ('cam1', 'cam2', 'cam3', 'cam4'):
                assert _register(client, cam).json()['status'] == 'started'
            assert len(spawned) == 1                        # UN proceso para 4 camaras
            _register(client, 'cam1_guardia', mode='guardia')
            assert len(spawned) == 2                        # y uno por el otro modo
            assert {s['cmd'][4] for s in spawned} == {'patente', 'guardia'}

            assert sorted(channel.cameras) == ['cam1', 'cam1_guardia', 'cam2', 'cam3', 'cam4']
            # la URL RTSP se empuja por el canal de control, nunca por argv
            assert all('rtsp://' not in ' '.join(s['cmd']) for s in spawned)
            assert all(body['rtspUrl'] == 'rtsp://user:pass@cam/stream'
                       for method, _, body in channel.calls if method == 'PUT')
            assert all(body['backendUrl'] == 'http://backend.test/api/v1'
                       for method, _, body in channel.calls if method == 'PUT')
    finally:
        _clear_state()


def test_register_same_camera_twice_is_already_running(tmp_path, monkeypatch):
    channel, spawned = _wire_manager(monkeypatch, tmp_path)
    try:
        with TestClient(mgr.APP) as client:
            assert _register(client, 'cam1').json()['status'] == 'started'
            again = _register(client, 'cam1').json()
            assert again['status'] == 'already_running' and again['pid'] == spawned[0]['proc'].pid
            assert channel.puts() == ['cam1']
    finally:
        _clear_state()


def test_register_after_failure_inside_the_host_revives_the_camera(tmp_path, monkeypatch):
    channel, _ = _wire_manager(monkeypatch, tmp_path)
    try:
        with TestClient(mgr.APP) as client:
            _register(client, 'cam1')
            channel.cameras['cam1']['status'] = 'failed'
            mgr._sync_host('patente')                      # el supervisor NO la reanima sola
            assert channel.puts() == ['cam1']
            mgr._sync_host('patente')
            assert channel.puts() == ['cam1']
            assert _register(client, 'cam1').json()['status'] == 'started'  # la intervencion manual si
            assert channel.puts() == ['cam1', 'cam1']
    finally:
        _clear_state()


def test_unregister_removes_only_that_camera_and_keeps_the_process(tmp_path, monkeypatch):
    channel, spawned = _wire_manager(monkeypatch, tmp_path)
    try:
        with TestClient(mgr.APP) as client:
            _register(client, 'cam1')
            _register(client, 'cam2')
            r = _unregister(client, 'cam1')
            assert r.json() == {'status': 'stopped'}
            assert sorted(channel.cameras) == ['cam2']
            assert spawned[0]['proc'].poll() is None          # el proceso sigue para cam2
            assert _unregister(client, 'nope').json() == {'status': 'not_found'}
    finally:
        _clear_state()


def test_unregister_the_last_camera_of_a_mode_stops_its_process(tmp_path, monkeypatch):
    channel, spawned = _wire_manager(monkeypatch, tmp_path)
    try:
        with TestClient(mgr.APP) as client:
            _register(client, 'cam1')
            _register(client, 'cam1_guardia', mode='guardia')
            _unregister(client, 'cam1')
            by_mode = {s['cmd'][4]: s['proc'] for s in spawned}
            assert by_mode['patente'].poll() == 0             # terminado (libera RAM de torch)
            assert by_mode['guardia'].poll() is None
            assert 'patente' not in mgr._HOSTS and 'guardia' in mgr._HOSTS
            # una cámara nueva del modo relanza su proceso
            _register(client, 'cam9')
            assert len(spawned) == 3
    finally:
        _clear_state()


def test_register_rejects_unknown_mode_and_bad_ids(tmp_path, monkeypatch):
    _wire_manager(monkeypatch, tmp_path)
    try:
        with TestClient(mgr.APP) as client:
            assert _register(client, 'cam1', mode='otro').status_code == 400
            assert _register(client, '../etc/passwd').status_code == 400
            assert client.post('/register-camera', json={'cameraId': 'c', 'rtspUrl': ''}).status_code == 400
            assert mgr._HOSTS == {} and mgr._CAMERAS == {}
    finally:
        _clear_state()


def test_register_camera_rejects_over_max_cameras(tmp_path, monkeypatch):
    channel, spawned = _wire_manager(monkeypatch, tmp_path)
    monkeypatch.setattr(mgr.settings, 'LPR_MAX_PROCS', 2)
    try:
        with TestClient(mgr.APP) as client:
            assert _register(client, 'cam1').status_code == 200
            assert _register(client, 'cam2').status_code == 200
            assert _register(client, 'cam3').status_code == 503
            assert _register(client, 'cam2').json()['status'] == 'already_running'  # re-registrar no cuenta
            assert 'cam3' not in channel.cameras
    finally:
        _clear_state()


def test_supervisor_pushes_cameras_once_the_process_answers(tmp_path, monkeypatch):
    channel, _ = _wire_manager(monkeypatch, tmp_path)
    channel.reachable = False                                # el proceso aun importa torch
    try:
        with TestClient(mgr.APP) as client:
            _register(client, 'cam1')
            _register(client, 'cam2')
            assert channel.cameras == {}
            assert mgr._HOSTS['patente']['synced'] is False
            assert mgr._supervisor_wait_seconds() == 1.0     # revisa rapido mientras arranca

            channel.reachable = True
            mgr._supervise_once()
            assert sorted(channel.cameras) == ['cam1', 'cam2']
            assert mgr._HOSTS['patente']['synced'] is True
            assert mgr._supervisor_wait_seconds() == float(mgr.settings.LPR_SUPERVISOR_INTERVAL)
    finally:
        _clear_state()


def test_supervisor_restarts_a_dead_process_and_registers_its_cameras_again(tmp_path, monkeypatch):
    _fast_supervisor(monkeypatch)
    channel, spawned = _wire_manager(monkeypatch, tmp_path)
    try:
        with TestClient(mgr.APP) as client:
            _register(client, 'cam1')
            _register(client, 'cam2')
            first = spawned[0]['proc']
            old_token = mgr._HOSTS['patente']['token']

            first._exit_code = 137                           # el proceso muere (p. ej. OOM)
            channel.clear()
            mgr._supervise_processes_once()
            info = mgr._HOSTS['patente']
            assert info['status'] == 'restarting' and info['restarts'] == 1
            assert info['proc'] is first                      # aun no se relanzo, solo se agendo

            mgr._supervise_once()                             # backoff=0: relanza y re-registra
            info = mgr._HOSTS['patente']
            assert info['status'] == 'running' and info['proc'] is spawned[1]['proc']
            assert info['restarts'] == 1                      # el contador no se resetea al reiniciar con exito
            assert info['token'] != old_token                 # token nuevo en cada arranque
            assert sorted(channel.cameras) == ['cam1', 'cam2']
    finally:
        _clear_state()


def test_supervisor_gives_up_after_max_restarts(tmp_path, monkeypatch):
    _fast_supervisor(monkeypatch, max_restarts=2)
    channel, spawned = _wire_manager(monkeypatch, tmp_path)
    try:
        with TestClient(mgr.APP) as client:
            _register(client, 'cam1')

            # dos caidas dentro del tope: debe reiniciar ambas veces
            for _ in range(2):
                mgr._HOSTS['patente']['proc']._exit_code = 1
                mgr._supervise_processes_once()               # detecta la caida, agenda reinicio
                assert mgr._HOSTS['patente']['status'] == 'restarting'
                mgr._supervise_processes_once()               # ejecuta el reinicio
                assert mgr._HOSTS['patente']['status'] == 'running'

            # tercera caida: supera el tope -> 'failed' y no reintenta mas
            mgr._HOSTS['patente']['proc']._exit_code = 1
            mgr._supervise_processes_once()
            info = mgr._HOSTS['patente']
            assert info['status'] == 'failed' and info['restarts'] == 2

            proc_before = info['proc']
            mgr._supervise_processes_once()
            assert mgr._HOSTS['patente']['proc'] is proc_before
            assert client.get('/health').json()['workers'][0]['status'] == 'failed'

            # el registro manual reemplaza el proceso caido
            spawned_before = len(spawned)
            assert _register(client, 'cam1', rtsp='rtsp://user:pass@cam/otra').json()['status'] == 'started'
            assert len(spawned) == spawned_before + 1
            assert mgr._HOSTS['patente']['status'] == 'running'
    finally:
        _clear_state()


def test_health_and_status_report_per_camera_and_hide_credentials(tmp_path, monkeypatch):
    channel, spawned = _wire_manager(monkeypatch, tmp_path)
    try:
        with TestClient(mgr.APP) as client:
            _register(client, 'cam-alive')
            _register(client, 'cam-crashing')
            _register(client, 'cam-pending')
            channel.cameras['cam-crashing'].update(status='restarting', restarts=2)
            mgr._sync_host('patente')
            mgr._HOSTS['patente']['snapshot'].pop('cam-pending')   # el proceso aun no la confirmo

            body = client.get('/health').json()
            assert body['ok'] is True and body['running_workers'] == 1
            by_cam = {w['cameraId']: w for w in body['workers']}
            assert by_cam['cam-alive']['alive'] is True and by_cam['cam-alive']['status'] == 'running'
            assert by_cam['cam-crashing']['alive'] is False and by_cam['cam-crashing']['restarts'] == 2
            assert by_cam['cam-crashing']['status'] == 'restarting'
            assert by_cam['cam-pending']['status'] == 'pending'
            assert body['hosts']['patente'] == {
                'pid': spawned[0]['proc'].pid, 'alive': True, 'status': 'running', 'restarts': 0,
                'cameras': 3, 'rssMb': 321.5, 'threads': 7,
                'log': str(tmp_path / 'worker_host_patente.log'),
            }

            status = client.get('/status').json()
            assert set(status) == {'cam-alive', 'cam-crashing', 'cam-pending'}
            assert status['cam-alive']['pid'] == spawned[0]['proc'].pid
            assert status['cam-alive']['mode'] == 'patente'
            assert 'rtsp' not in str(status) and 'pass' not in str(status)
    finally:
        _clear_state()


def test_health_marks_cameras_dead_when_their_process_is_dead():
    _clear_state()
    try:
        with mgr._LOCK:
            mgr._CAMERAS['cam-a'] = {'cameraId': 'cam-a', 'rtspUrl': 'rtsp://x', 'mode': 'patente',
                                     'mountPath': None, 'registered_at': 1.0}
            mgr._HOSTS['patente'] = {
                'proc': FakeProc(exit_code=1), 'mode': 'patente', 'restarts': 2, 'status': 'restarting',
                'log_path': 'x.log', 'start_time': 1.0, 'synced': True,
                'snapshot': {'cam-a': {'status': 'running', 'restarts': 0}},
            }

        with TestClient(mgr.APP) as client:
            body = client.get('/health').json()

        assert body['running_workers'] == 0
        worker = body['workers'][0]
        assert worker['alive'] is False and worker['status'] == 'restarting'   # el del proceso manda
    finally:
        _clear_state()


def test_sync_removes_cameras_the_process_still_has_but_nobody_wants(tmp_path, monkeypatch):
    channel, _ = _wire_manager(monkeypatch, tmp_path)
    try:
        with TestClient(mgr.APP) as client:
            _register(client, 'cam1')
            channel.by_mode['patente']['huerfana'] = {'status': 'running', 'restarts': 0, 'start_time': 1.0}
            mgr._sync_host('patente')
            assert 'huerfana' not in channel.cameras and 'cam1' in channel.cameras
    finally:
        _clear_state()


def test_shutdown_terminates_every_process(tmp_path, monkeypatch):
    channel, spawned = _wire_manager(monkeypatch, tmp_path)
    try:
        with TestClient(mgr.APP) as client:
            _register(client, 'cam1')
            _register(client, 'cam1_guardia', mode='guardia')
        assert all(s['proc'].poll() is not None for s in spawned)
        assert mgr._HOSTS == {} and mgr._CAMERAS == {}
    finally:
        _clear_state()


# --- Registro rapido y sin carreras ------------------------------------------------
def test_register_and_unregister_do_no_network_io_and_answer_ok(tmp_path, monkeypatch):
    channel, spawned = _wire_manager(monkeypatch, tmp_path)
    try:
        with TestClient(mgr.APP) as client:
            r = _post_register(client, 'cam1')
            assert r.status_code == 200 and r.json()['status'] == 'started'
            assert channel.calls == []                     # nada de GET/PUT bajo _SYNC_LOCKS
            assert mgr._HOSTS['patente']['proc'] is spawned[0]['proc']

            assert client.post('/unregister-camera', json={'cameraId': 'cam1'}).json() == {'status': 'stopped'}
            assert channel.calls == []
            assert spawned[0]['proc'].poll() is None       # el supervisor lo detiene despues
            mgr._supervise_once()
            assert spawned[0]['proc'].poll() == 0 and 'patente' not in mgr._HOSTS
    finally:
        _clear_state()


def test_stop_host_does_not_stop_a_mode_that_got_a_camera_meanwhile(tmp_path, monkeypatch):
    channel, spawned = _wire_manager(monkeypatch, tmp_path)
    try:
        with TestClient(mgr.APP) as client:
            _register(client, 'cam1')
            client.post('/unregister-camera', json={'cameraId': 'cam1'})   # modo vacio
            _post_register(client, 'cam2')                                 # alta inmediata
            mgr._stop_host('patente')                                      # decision tomada antes del alta
            assert spawned[0]['proc'].poll() is None
            assert mgr._HOSTS['patente']['status'] == 'running'
            mgr._supervise_once()
            assert 'cam2' in channel.cameras                               # no quedo huerfana
    finally:
        _clear_state()


def test_register_while_the_host_is_stopping_is_accepted_and_a_new_host_is_started(tmp_path, monkeypatch):
    channel, spawned = _wire_manager(monkeypatch, tmp_path)
    try:
        with TestClient(mgr.APP) as client:
            _register(client, 'cam1')
            mgr._HOSTS['patente']['status'] = 'stopping'                   # _stop_host en curso
            r = _post_register(client, 'cam2')
            assert r.status_code == 200 and 'cam2' in mgr._CAMERAS         # antes: 503
            assert len(spawned) == 1
            del mgr._HOSTS['patente']                                      # _stop_host termino
            mgr._supervise_once()
            assert len(spawned) == 2 and mgr._HOSTS['patente']['status'] == 'running'
            assert 'cam2' in channel.cameras
    finally:
        _clear_state()


def test_replacing_a_failed_host_inherits_the_restart_budget(tmp_path, monkeypatch):
    _wire_manager(monkeypatch, tmp_path)
    try:
        with TestClient(mgr.APP) as client:
            _register(client, 'cam1')
            host = mgr._HOSTS['patente']
            host.update(status='failed', restarts=5, restart_window_start=123.0)
            host['proc']._exit_code = 1
            _post_register(client, 'cam1', rtsp='rtsp://otra')
            new = mgr._HOSTS['patente']
            assert new is not host and new['status'] == 'running'
            assert new['restarts'] == 5 and new['restart_window_start'] == 123.0
    finally:
        _clear_state()


def test_max_cameras_default_is_8():
    from lpr.settings import Settings
    assert Settings.model_fields['LPR_MAX_PROCS'].default == 8
