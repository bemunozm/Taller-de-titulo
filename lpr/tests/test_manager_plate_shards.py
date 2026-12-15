"""Reparto de las camaras de patentes en varios procesos (`LPR_PLATE_HOST_GROUPS`).

Cubre el parseo de la variable (`lpr/host_shards.py`), el enrutamiento de cada camara a su
proceso en el manager, el arranque/supervision de N procesos patente y que SIN la variable
todo queda como antes (un solo proceso patente).
"""
import pytest
from fastapi.testclient import TestClient

from lpr import mode_host
from lpr.api import manager as mgr
from lpr.host_shards import (
    PlateGroups, control_port, host_key, parse_plate_host_groups, split_host_key,
)
from lpr.tests.test_manager_supervisor import (
    FakeProc, FakeResponse, _clear_state, _fast_supervisor, _post_register, _register, _unregister, _wire_manager,
)

A, B, C, D = 'aaaa-1111', 'bbbb-2222', 'cccc-3333', 'dddd-4444'


# --- parseo -----------------------------------------------------------------------------------
@pytest.mark.parametrize('raw', [None, '', '   ', ' ; ;; , ; '])
def test_empty_or_blank_variable_means_no_groups(raw):
    parsed = parse_plate_host_groups(raw)
    assert parsed == PlateGroups() and parsed.shard_count == 0
    assert parsed.shard_of(A, 'x') == 0


def test_groups_are_split_by_semicolon_and_ids_by_comma():
    parsed = parse_plate_host_groups(f'{A},{B};{C}')
    assert parsed.groups == ((A, B), (C,))
    assert [parsed.shard_of(i) for i in (A, B, C, D)] == [1, 1, 2, 0]


def test_whitespace_and_empty_entries_are_ignored():
    parsed = parse_plate_host_groups(f'  {A} , ,{B}  ;; ; {C} ;')
    assert parsed.groups == ((A, B), (C,))


def test_duplicate_ids_keep_the_first_occurrence_and_are_reported():
    parsed = parse_plate_host_groups(f'{A},{B};{B},{C};{A}')
    assert parsed.groups == ((A, B), (C,))        # el grupo que quedaria vacio desaparece
    assert parsed.duplicates == (B, A)
    assert parsed.shard_of(B) == 1                # gana el primero


def test_a_group_left_empty_by_duplicates_is_dropped_and_shards_are_renumbered():
    parsed = parse_plate_host_groups(f'{A};{A};{C}')
    assert parsed.groups == ((A,), (C,))
    assert parsed.shard_of(C) == 2


def test_camera_is_matched_by_id_or_mount_path_and_id_wins():
    parsed = parse_plate_host_groups(f'{A};mount-b')
    assert parsed.shard_of('zzz', 'mount-b') == 2
    assert parsed.shard_of(A, 'mount-b') == 1
    assert parsed.shard_of('zzz', None) == 0


def test_unmatched_reports_listed_ids_without_a_camera():
    parsed = parse_plate_host_groups(f'{A},{B};{C}')
    assert parsed.unmatched([A, None, 'otra']) == (B, C)


def test_host_keys_and_ports_do_not_collide():
    assert host_key('patente') == 'patente' and host_key('patente', 2) == 'patente-2'
    assert split_host_key('patente') == ('patente', 0) and split_host_key('patente-3') == ('patente', 3)
    modes = mode_host.MODES
    ports = [control_port(8100, modes, 'patente'), control_port(8100, modes, 'guardia'),
             control_port(8100, modes, 'patente', 1), control_port(8100, modes, 'patente', 2)]
    assert ports == [8100, 8101, 8102, 8103]


def test_mode_host_default_control_port_follows_the_shard():
    assert mode_host.default_control_port('patente') + 0 == int(mode_host.settings.LPR_HOST_CONTROL_PORT_BASE)
    assert (mode_host.default_control_port('patente', 2)
            == int(mode_host.settings.LPR_HOST_CONTROL_PORT_BASE) + len(mode_host.MODES) + 1)


def test_mode_host_rejects_a_shard_on_the_guardian():
    with pytest.raises(SystemExit):
        mode_host.main(['--mode', 'guardia', '--shard', '1'])


# --- manager ----------------------------------------------------------------------------------
class PortChannel:
    """Canal de control falso: cada proceso (por puerto) guarda sus camaras."""

    def __init__(self):
        self.by_port = {}
        self.calls = []

    def __call__(self, info, method, path, body=None, timeout=5.0):
        cams = self.by_port.setdefault(info['port'], {})
        self.calls.append((info['port'], method, path))
        if method == 'GET' and path == '/status':
            return FakeResponse(200, {'mode': info['mode'], 'pid': info['proc'].pid, 'cameras': dict(cams)})
        cam_id = path.rsplit('/', 1)[-1]
        if method == 'PUT':
            cams[cam_id] = {'status': 'running', 'restarts': 0, 'start_time': 1.0}
        elif method == 'DELETE':
            cams.pop(cam_id, None)
        return FakeResponse(200, {'status': 'ok'})

    def cameras_by_port(self):
        return {port: sorted(cams) for port, cams in self.by_port.items() if cams}


def _wire_shards(monkeypatch, tmp_path, groups, popen=None):
    channel, spawned = _wire_manager(monkeypatch, tmp_path, popen=popen)
    port_channel = PortChannel()
    monkeypatch.setattr(mgr, '_host_request', port_channel)
    monkeypatch.setattr(mgr.settings, 'LPR_HOST_CONTROL_PORT_BASE', 8100)
    monkeypatch.setattr(mgr.settings, 'LPR_PLATE_HOST_GROUPS', groups)
    return port_channel, spawned


def _cmds(spawned):
    return [s['cmd'][3:] for s in spawned]


def test_without_the_variable_every_plate_camera_shares_one_process(tmp_path, monkeypatch):
    channel, spawned = _wire_shards(monkeypatch, tmp_path, '')
    try:
        with TestClient(mgr.APP) as client:
            for cam in (A, B, C, D):
                _register(client, cam)
            assert _cmds(spawned) == [['--mode', 'patente', '--port', '8100']]   # sin --shard
            assert set(mgr._HOSTS) == {'patente'}
            assert channel.cameras_by_port() == {8100: sorted([A, B, C, D])}
    finally:
        _clear_state()


def test_listed_cameras_go_to_their_own_process_and_the_rest_to_the_default(tmp_path, monkeypatch):
    channel, spawned = _wire_shards(monkeypatch, tmp_path, f'{A},{B};{C}')
    try:
        with TestClient(mgr.APP) as client:
            for cam in (A, B, C, D):
                assert _register(client, cam).json()['status'] == 'started'
            assert set(mgr._HOSTS) == {'patente', 'patente-1', 'patente-2'}
            assert sorted(_cmds(spawned)) == sorted([
                ['--mode', 'patente', '--port', '8100'],
                ['--mode', 'patente', '--port', '8102', '--shard', '1'],
                ['--mode', 'patente', '--port', '8103', '--shard', '2'],
            ])
            # cada camara queda en UN solo proceso
            assert channel.cameras_by_port() == {8100: [D], 8102: sorted([A, B]), 8103: [C]}
            assert mgr._HOSTS['patente-1']['log_path'] == str(tmp_path / 'worker_host_patente-1.log')
            assert (tmp_path / 'worker_host_patente-2.bootstrap.log').exists()
    finally:
        _clear_state()


def test_guardian_cameras_are_never_sharded(tmp_path, monkeypatch):
    channel, spawned = _wire_shards(monkeypatch, tmp_path, f'{A}_guardia;{A}')
    try:
        with TestClient(mgr.APP) as client:
            _register(client, f'{A}_guardia', mode='guardia')
            assert set(mgr._HOSTS) == {'guardia'}
            assert _cmds(spawned) == [['--mode', 'guardia', '--port', '8101']]
    finally:
        _clear_state()


def test_camera_is_matched_by_mount_path(tmp_path, monkeypatch):
    channel, spawned = _wire_shards(monkeypatch, tmp_path, 'puerta-norte')
    try:
        with TestClient(mgr.APP) as client:
            client.post('/register-camera', json={'cameraId': A, 'rtspUrl': 'rtsp://u:p@c/s',
                                                  'mountPath': 'puerta-norte', 'mode': 'patente'})
            mgr._supervise_once()
            assert channel.cameras_by_port() == {8102: [A]}
    finally:
        _clear_state()


def test_unknown_listed_id_is_ignored_and_logged(tmp_path, monkeypatch, caplog):
    channel, spawned = _wire_shards(monkeypatch, tmp_path, f'{A},fantasma')
    try:
        with TestClient(mgr.APP) as client:
            _register(client, A)
            assert set(mgr._HOSTS) == {'patente-1'}      # el id fantasma no crea nada
            with caplog.at_level('WARNING', logger=mgr.logger.name):
                mgr._warn_unmatched_plate_group_ids([A])
            assert 'fantasma' in caplog.text
    finally:
        _clear_state()


def test_shard_process_without_cameras_is_stopped_and_its_slot_freed(tmp_path, monkeypatch):
    channel, spawned = _wire_shards(monkeypatch, tmp_path, f'{A}')
    try:
        with TestClient(mgr.APP) as client:
            _register(client, A)
            _register(client, B)
            assert set(mgr._HOSTS) == {'patente', 'patente-1'}
            _unregister(client, A)
            assert set(mgr._HOSTS) == {'patente'}
            by_port = {s['cmd'][6]: s['proc'] for s in spawned}
            assert by_port['8102'].poll() == 0 and by_port['8100'].poll() is None
    finally:
        _clear_state()


def test_each_shard_is_supervised_and_restarted_on_its_own(tmp_path, monkeypatch):
    channel, spawned = _wire_shards(monkeypatch, tmp_path, f'{A}')
    _fast_supervisor(monkeypatch)
    try:
        with TestClient(mgr.APP) as client:
            _register(client, A)
            _register(client, B)
            default_proc, shard_proc = mgr._HOSTS['patente']['proc'], mgr._HOSTS['patente-1']['proc']
            shard_proc._exit_code = 1                            # cae SOLO el shard
            mgr._supervise_once()
            assert mgr._HOSTS['patente-1']['status'] == 'restarting'
            assert mgr._HOSTS['patente']['proc'] is default_proc and mgr._HOSTS['patente']['status'] == 'running'
            mgr._supervise_once()                                # backoff 0: relanza y vuelve a registrar
            mgr._supervise_once()
            new = mgr._HOSTS['patente-1']
            assert new['status'] == 'running' and new['proc'] is not shard_proc
            assert new['cmd'][-2:] == ['--shard', '1'] and new['port'] == 8102
            assert new['restarts'] == 1 and mgr._HOSTS['patente']['restarts'] == 0
            assert channel.cameras_by_port() == {8100: [B], 8102: [A]}
    finally:
        _clear_state()


def test_health_and_status_report_every_host(tmp_path, monkeypatch):
    channel, spawned = _wire_shards(monkeypatch, tmp_path, f'{A};{B}')
    try:
        with TestClient(mgr.APP) as client:
            for cam in (A, B, C):
                _register(client, cam)
            body = client.get('/health').json()
            assert {k: v['cameras'] for k, v in body['hosts'].items()} == {'patente': 1, 'patente-1': 1, 'patente-2': 1}
            assert body['running_workers'] == 3
            assert {k: v['log'] for k, v in body['hosts'].items()}['patente-2'].endswith('worker_host_patente-2.log')
            status = client.get('/status').json()
            pids = {cam: status[cam]['pid'] for cam in (A, B, C)}
            assert len(set(pids.values())) == 3                  # tres procesos distintos
    finally:
        _clear_state()


def test_threads_env_applies_per_shard_process(tmp_path, monkeypatch):
    channel, spawned = _wire_shards(monkeypatch, tmp_path, f'{A}')
    monkeypatch.setattr(mgr.settings, 'LPR_INFERENCE_THREADS', 3)
    monkeypatch.delenv('OMP_NUM_THREADS', raising=False)
    try:
        with TestClient(mgr.APP) as client:
            _register(client, A)
            _register(client, B)
            assert [s['env']['OMP_NUM_THREADS'] for s in spawned] == ['3', '3']
    finally:
        _clear_state()


def test_a_camera_that_changes_group_ends_up_in_a_single_process(tmp_path, monkeypatch):
    channel, spawned = _wire_shards(monkeypatch, tmp_path, f'{A},{C}')
    try:
        with TestClient(mgr.APP) as client:
            _register(client, A)
            _register(client, C)
            assert channel.cameras_by_port() == {8102: sorted([A, C])}
            monkeypatch.setattr(mgr.settings, 'LPR_PLATE_HOST_GROUPS', f'{C};{A}')   # A pasa al shard 2
            assert _post_register(client, A).json()['status'] == 'started'
            for _ in range(3):
                mgr._supervise_once()
            # el shard 1 la da de baja y el 2 la recibe: nunca en dos procesos a la vez
            assert channel.cameras_by_port() == {8102: [C], 8103: [A]}
    finally:
        _clear_state()
