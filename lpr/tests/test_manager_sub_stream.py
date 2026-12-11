"""Sub-stream explicito (`subRtspUrl`) en el manager: registro, idempotencia, push al host
y reconciliacion de arranque. Un backend viejo (sin el campo) sigue funcionando."""
import json

from fastapi.testclient import TestClient

from lpr.api import manager as mgr
from lpr.tests.test_manager_supervisor import _clear_state, _wire_manager

MAIN = 'rtsp://vigilia-vision:s3cr3t@mediamtx:8554/porton'
SUB = 'rtsp://vigilia-vision:s3cr3t@mediamtx:8554/porton__sub'


def _post(client, camera_id='cam1', mode='patente', sub=None, rtsp=MAIN):
    body = {'cameraId': camera_id, 'rtspUrl': rtsp, 'mode': mode}
    if sub is not None:
        body['subRtspUrl'] = sub
    response = client.post('/register-camera', json=body)
    mgr._supervise_once()
    return response


def _puts(channel):
    return [body for method, _, body in channel.calls if method == 'PUT']


def test_con_sub_el_manager_lo_guarda_y_lo_empuja_al_host(tmp_path, monkeypatch):
    channel, _ = _wire_manager(monkeypatch, tmp_path)
    try:
        with TestClient(mgr.APP) as client:
            assert _post(client, sub=SUB).json()['status'] == 'started'
            assert mgr._CAMERAS['cam1']['subRtspUrl'] == SUB
            assert _puts(channel)[0]['rtspUrl'] == MAIN
            assert _puts(channel)[0]['subRtspUrl'] == SUB
    finally:
        _clear_state()


def test_sin_sub_el_push_no_lleva_el_campo_backend_viejo(tmp_path, monkeypatch):
    channel, _ = _wire_manager(monkeypatch, tmp_path)
    try:
        with TestClient(mgr.APP) as client:
            assert _post(client).json()['status'] == 'started'
            assert mgr._CAMERAS['cam1']['subRtspUrl'] is None
            assert 'subRtspUrl' not in _puts(channel)[0]
    finally:
        _clear_state()


def test_idempotencia_compara_tambien_el_sub(tmp_path, monkeypatch):
    channel, _ = _wire_manager(monkeypatch, tmp_path)
    try:
        with TestClient(mgr.APP) as client:
            assert _post(client, sub=SUB).json()['status'] == 'started'
            assert _post(client, sub=SUB).json()['status'] == 'already_running'
            assert len(_puts(channel)) == 1
            # mismo principal, otro sub: el worker debe reiniciarse con el nuevo
            other = SUB.replace('__sub', '__sub2')
            assert _post(client, sub=other).json()['status'] == 'started'
            assert [p.get('subRtspUrl') for p in _puts(channel)] == [SUB, other]
            # se quita el sub: tambien es un cambio
            assert _post(client).json()['status'] == 'started'
            assert 'subRtspUrl' not in _puts(channel)[-1]
    finally:
        _clear_state()


def test_el_guardian_nunca_recibe_sub(tmp_path, monkeypatch):
    channel, _ = _wire_manager(monkeypatch, tmp_path)
    try:
        with TestClient(mgr.APP) as client:
            _post(client, camera_id='cam1_guardia', mode='guardia', sub=SUB)
            assert mgr._CAMERAS['cam1_guardia']['subRtspUrl'] is None
            assert 'subRtspUrl' not in _puts(channel)[0]
    finally:
        _clear_state()


def test_sub_demasiado_largo_se_rechaza(tmp_path, monkeypatch):
    _wire_manager(monkeypatch, tmp_path)
    try:
        with TestClient(mgr.APP) as client:
            response = client.post('/register-camera', json={
                'cameraId': 'cam1', 'rtspUrl': MAIN, 'subRtspUrl': 'rtsp://' + 'a' * 3000})
            assert response.status_code == 400
            assert mgr._CAMERAS == {}
    finally:
        _clear_state()


def test_status_y_health_no_exponen_las_urls(tmp_path, monkeypatch):
    _wire_manager(monkeypatch, tmp_path)
    try:
        with TestClient(mgr.APP) as client:
            _post(client, sub=SUB)
            for path in ('/health', '/status'):
                body = client.get(path)
                assert 's3cr3t' not in body.text and '__sub' not in body.text
    finally:
        _clear_state()


# --------------------------------------------------------------------------- reconcile
class _Resp:
    def __init__(self, status_code, payload):
        self.status_code = status_code
        self._payload = payload

    def json(self):
        return self._payload


def _reconcile(monkeypatch, cameras, sources):
    registered = []

    def get(url, timeout=None, headers=None, allow_redirects=True):
        if url.endswith('/workers/cameras'):
            return _Resp(200, cameras)
        cam_id = url.split('/workers/cameras/')[1].rsplit('/source', 1)[0]
        return _Resp(200, sources[cam_id])

    monkeypatch.setattr(mgr, 'BACKEND_URL', 'http://backend.test/api/v1')
    monkeypatch.setattr(mgr.settings, 'LPR_SERVICE_API_KEY', 'k')
    monkeypatch.setattr(mgr.requests, 'get', get)
    monkeypatch.setattr(mgr, 'register_camera', lambda payload, auth: registered.append(payload))
    mgr.reconcile_with_backend()
    return registered


def test_reconcile_toma_sub_source_url_solo_para_el_lpr(monkeypatch):
    registered = _reconcile(
        monkeypatch,
        [{'id': 'cam-1', 'mountPath': 'porton', 'enableLpr': True, 'enableGuardian': True}],
        {'cam-1': {'sourceUrl': MAIN, 'subSourceUrl': SUB}},
    )
    by_id = {p.cameraId: p for p in registered}
    assert by_id['cam-1'].subRtspUrl == SUB and by_id['cam-1'].mode == 'patente'
    assert by_id['cam-1_guardia'].subRtspUrl is None and by_id['cam-1_guardia'].rtspUrl == MAIN


def test_reconcile_con_backend_viejo_sin_sub_funciona(monkeypatch):
    registered = _reconcile(
        monkeypatch,
        [{'id': 'cam-1', 'mountPath': 'porton', 'enableLpr': True, 'enableGuardian': False}],
        {'cam-1': {'sourceUrl': 'rtsp://relay/porton-hd'}},
    )
    assert [(p.cameraId, p.rtspUrl, p.subRtspUrl) for p in registered] == [
        ('cam-1', 'rtsp://relay/porton-hd', None)]


def test_la_url_con_sub_no_aparece_en_el_repr_del_payload():
    payload = mgr.RegisterPayload(cameraId='c', rtspUrl=MAIN, subRtspUrl=SUB)
    assert '__sub' not in repr(payload) and json.loads(payload.model_dump_json())['subRtspUrl'] == SUB


# --------------------------------------------------------------------------- esquemas
import pytest  # noqa: E402


@pytest.mark.parametrize('bad', [
    'file:///etc/passwd', 'http://169.254.169.254/latest', 'concat:rtsp://a|file:///x',
    'rtmp://x/live', 'srt://x:1', 'udp://0.0.0.0:9000', 'x rtsp://a', '//rtsp://a',
])
def test_register_rechaza_esquemas_que_no_son_rtsp(tmp_path, monkeypatch, bad):
    _wire_manager(monkeypatch, tmp_path)
    try:
        with TestClient(mgr.APP) as client:
            assert client.post('/register-camera', json={'cameraId': 'cam1', 'rtspUrl': bad}).status_code == 400
            assert client.post('/register-camera', json={
                'cameraId': 'cam1', 'rtspUrl': MAIN, 'subRtspUrl': bad}).status_code == 400
            assert mgr._CAMERAS == {}
    finally:
        _clear_state()


@pytest.mark.parametrize('ok', ['rtsp://a/b', 'RTSP://A/B', 'rtsps://a:322/b', 'RtSpS://a/b'])
def test_register_acepta_rtsp_y_rtsps_sin_distinguir_mayusculas(tmp_path, monkeypatch, ok):
    _wire_manager(monkeypatch, tmp_path)
    try:
        with TestClient(mgr.APP) as client:
            response = client.post('/register-camera', json={'cameraId': 'cam1', 'rtspUrl': ok, 'subRtspUrl': ok})
            assert response.status_code == 200
    finally:
        _clear_state()


def test_reconcile_omite_la_camara_con_esquema_ajeno_sin_citar_la_url(monkeypatch, caplog):
    secret_url = 'http://user:s3cr3t-clave@internal/x'
    registered = _reconcile(
        monkeypatch,
        [{'id': 'cam-1', 'enableLpr': True}, {'id': 'cam-2', 'enableLpr': True}, {'id': 'cam-3', 'enableLpr': True}],
        {
            'cam-1': {'sourceUrl': secret_url},
            'cam-2': {'sourceUrl': MAIN, 'subSourceUrl': 'file:///etc/passwd'},
            'cam-3': {'sourceUrl': MAIN, 'subSourceUrl': SUB},
        },
    )
    assert [p.cameraId for p in registered] == ['cam-3']
    assert 's3cr3t-clave' not in caplog.text and 'passwd' not in caplog.text
    assert 'cam-1' in caplog.text and 'cam-2' in caplog.text
