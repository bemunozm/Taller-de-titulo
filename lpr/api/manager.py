from __future__ import annotations

import os
import re
import asyncio
import sys
import time
import hmac
import json
import secrets
import threading
import subprocess
import logging
from datetime import datetime, timezone
from enum import Enum
from pathlib import Path
from typing import Dict, Iterable, Optional
import requests

from fastapi import FastAPI, HTTPException, Request, status, Depends
from starlette.concurrency import run_in_threadpool
from pydantic import BaseModel, Field
from lpr.mode_host import (
    CONTROL_TOKEN_ENV, CONTROL_TOKEN_HEADER, MAX_RTSP_URL_LENGTH, OMP_ENV_DEFAULTS, THREAD_ENV_VARS, MODES as HOST_MODES,
    inference_threads_for,
)
from lpr.host_shards import control_port, host_key, parse_plate_host_groups, split_host_key
from lpr.settings import settings
from lpr.utils.logging_setup import configure_logging
from lpr.utils.legacy_evidence import purge_legacy_evidence

# Logging con rotación acotada (sin esto el log del manager crecía sin cota).
# Ver utils/logging_setup.py — LPR_LOG_MAX_BYTES / LPR_LOG_BACKUP_COUNT.
configure_logging('manager', add_console=True)
logger = logging.getLogger(__name__)

APP = FastAPI(title="LPR Worker Manager")


class RegisterPayload(BaseModel):
    cameraId: str
    rtspUrl: str
    mountPath: Optional[str] = None
    mode: str = 'patente'
    # Sub-stream explicito (modo reposo del LPR). Con WORKERS_READ_FROM_MEDIAMTX el
    # backend lo manda porque el worker ya no puede derivarlo de la URL de origen. Un
    # backend viejo no lo manda: el worker cae a derivarlo (comportamiento anterior).
    # Lleva credenciales: nunca se loguea.
    subRtspUrl: Optional[str] = Field(default=None, repr=False)


def _is_rtsp_url(value: Optional[str]) -> bool:
    """El manager solo abre RTSP(S): ffmpeg acepta file://, http://, concat:, etc., y una URL
    de otro esquema seria lectura de archivos locales o SSRF desde el contenedor."""
    return isinstance(value, str) and value.lower().startswith(('rtsp://', 'rtsps://'))


class UnregisterPayload(BaseModel):
    cameraId: str


_LOCK = threading.Lock()
# Un proceso por MODO (`patente`, `guardia`) que aloja todas las cámaras de ese modo
# como hilos (lpr/mode_host.py); antes era un proceso por cámara (~1 GB de torch c/u).
# Con `LPR_PLATE_HOST_GROUPS` hay además procesos `patente` adicionales (`patente-1`,
# `patente-2`...): la clave de este dict es la CLAVE DE PROCESO (`host_key`), no el modo.
# clave -> { proc, port, token, start_time, cmd, mode, log_path, bootstrap_log_handle,
#           restarts, restart_window_start, status, pending_restart_at,
#           synced, snapshot, host_info, snapshot_at }
_HOSTS: Dict[str, Dict] = {}
# Estado DESEADO: cameraId -> { cameraId, rtspUrl, subRtspUrl, mode, mountPath, registered_at }.
# Sobrevive a la caída de un proceso: al relanzarlo se le vuelven a registrar.
_CAMERAS: Dict[str, Dict] = {}
# Serializa la reconciliación (registro/baja/supervisor) de cada modo.
_SYNC_LOCKS: Dict[str, threading.Lock] = {mode: threading.Lock() for mode in HOST_MODES}
_SYNC_LOCKS_GUARD = threading.Lock()


def _sync_lock(key: str) -> threading.Lock:
    """Candado de reconciliación del proceso `key` (los shards extra se crean al vuelo)."""
    with _SYNC_LOCKS_GUARD:
        lock = _SYNC_LOCKS.get(key)
        if lock is None:
            lock = _SYNC_LOCKS[key] = threading.Lock()
        return lock
# Canal de control hacia los procesos: solo loopback, sin proxies del entorno.
_HOST_HTTP = requests.Session()
_HOST_HTTP.trust_env = False

# Cámaras registradas explícitamente cuyo empuje al proceso aún no se confirmó: se
# re-empujan aunque el proceso las tenga en `failed` (un POST /register-camera es la
# intervención manual). El registro no hace I/O: lo empuja el supervisor.
_PENDING_PUSH: set = set()

# Serializa las altas/bajas explícitas con la reconciliación: la comprobación "¿cambió desde que
# empezó mi ciclo?" y el alta deben ser atómicas. Orden de candados: _REGISTRY_LOCK -> _LOCK.
_REGISTRY_LOCK = threading.RLock()
# cameraId -> número de secuencia de su última alta/baja. La reconciliación no toca una cámara que
# cambió después de que empezó (si no, resucitaría una cámara recién dada de baja).
_CHANGE_SEQ: Dict[str, int] = {}
_SEQ = 0

_SHUTDOWN_EVENT = threading.Event()
# Despierta al supervisor antes de su intervalo (p. ej. tras registrar una cámara).
_WAKE_EVENT = threading.Event()
_SUPERVISOR_THREAD: Optional[threading.Thread] = None
_LEGACY_CLEANUP_THREAD: Optional[threading.Thread] = None
_RECONCILE_THREAD: Optional[threading.Thread] = None
# Propio y nuevo en cada arranque: un reconciliador rezagado nunca registra tras el apagado.
_RECONCILE_STOP = threading.Event()

# Reintentos de la reconciliación contra el backend.
RECONCILE_RETRY_BASE_SECONDS = 2.0
RECONCILE_RETRY_MAX_SECONDS = 30.0
# 401/403 y otras respuestas que no se arreglan solas: ritmo lento.
RECONCILE_REJECTED_RETRY_SECONDS = 300.0
# Pasado este plazo sin ninguna reconciliación exitosa, /health marca `reconcileOverdue`
# (el HEALTHCHECK del contenedor lo trata como unhealthy).
RECONCILE_GRACE_SECONDS = 180.0
_STARTED_AT: Optional[float] = None  # time.monotonic() del arranque
_LAST_RECONCILED_AT: Optional[float] = None  # epoch del último éxito

LOG_DIR = Path(__file__).parent.parent / 'logs'
LOG_DIR.mkdir(parents=True, exist_ok=True)

# Ya validado por `Settings` (hallazgo M4): o es None (no configurado) o es un
# secreto real de al menos 32 caracteres; un valor débil o de ejemplo impide
# arrancar con un ValidationError.
SECRET = settings.WORKER_MANAGER_SECRET
BACKEND_URL = settings.WORKER_BACKEND_URL
# Escape hatch SOLO para desarrollo local. En producción el manager escucha en
# la red del condominio y controla la apertura del portón: sin secreto, cualquiera
# en la LAN podría registrar/dar de baja cámaras.
ALLOW_NO_SECRET = bool(settings.WORKER_MANAGER_ALLOW_NO_SECRET)

if not SECRET and not ALLOW_NO_SECRET:
    logger.error(
        'WORKER_MANAGER_SECRET no está configurado: el manager RECHAZARÁ toda petición '
        '(fail-closed). Configura el secreto, o pon WORKER_MANAGER_ALLOW_NO_SECRET=true '
        'solo para desarrollo local.'
    )
elif not SECRET and ALLOW_NO_SECRET:
    logger.warning('WORKER_MANAGER_ALLOW_NO_SECRET=true: manager SIN autenticación. NO usar en producción.')

# cameraId legítimo = UUID o UUID_guardia → solo alfanuméricos, guion y guion bajo.
# Rechazar cualquier otra cosa cierra el path traversal vía nombres de archivo.
_CAMERA_ID_RE = re.compile(r'^[A-Za-z0-9_-]+$')


def _check_secret(request: Request):
    if not SECRET:
        if ALLOW_NO_SECRET:
            return True
        # fail-closed: un secreto ausente NO abre el manager
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                            detail='manager mal configurado: falta WORKER_MANAGER_SECRET')
    auth = request.headers.get('authorization') or request.headers.get('x-worker-secret')
    if not auth:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail='missing auth')
    # support 'Bearer <secret>' or raw header
    if auth.lower().startswith('bearer '):
        token = auth.split(None, 1)[1]
    else:
        token = auth
    # comparación timing-safe
    if not hmac.compare_digest(str(token), str(SECRET)):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail='invalid secret')
    return True


def _sanitize_fname(s: str) -> str:
    # keep alnum and -_. otherwise replace with '_'
    out = []
    for c in s:
        if c.isalnum() or c in '-_.':
            out.append(c)
        else:
            out.append('_')
    return ''.join(out)


def _host_port(key: str) -> int:
    mode, shard = split_host_key(key)
    return control_port(int(settings.LPR_HOST_CONTROL_PORT_BASE), HOST_MODES, mode, shard)


def _plate_groups():
    return parse_plate_host_groups(settings.LPR_PLATE_HOST_GROUPS)


def _host_key_for(cam: Dict) -> str:
    """Proceso que le toca a una cámara registrada: las de patentes listadas en
    `LPR_PLATE_HOST_GROUPS` (por cameraId o mountPath) van a su proceso extra; el resto
    (y todo el Guardián) al proceso de su modo. Solo depende de la cámara y de la
    variable, así que una cámara cae siempre en un único proceso."""
    mode = cam['mode']
    if mode != 'patente':
        return mode
    return host_key(mode, _plate_groups().shard_of(cam.get('cameraId'), cam.get('mountPath')))


def _stop_wait_seconds() -> float:
    """Cuánto esperar a que un proceso por modo termine solo (libera las patentes
    pendientes de sus cámaras) antes de matarlo: su propio plazo + un margen."""
    return float(settings.LPR_HOST_STOP_TIMEOUT_SECONDS) + 7.0


def _start_host_process(key: str) -> Dict:
    """Lanza el proceso compartido `key` (`lpr.mode_host`; `patente`, `guardia` o un
    shard extra `patente-N`) y arma la entrada de `_HOSTS`. Un proceso por modo aloja todas las cámaras de ese modo
    (un hilo por cámara), en vez de un proceso por cámara.

    Reutilizado por `register_camera` (arranque nuevo) y por el supervisor
    (reinicio tras caída). El llamador debe tener `_LOCK` tomado.
    """
    try:
        LOG_DIR.mkdir(parents=True, exist_ok=True)
    except Exception:
        pass

    # `log_path`: el proceso configura su PROPIO logging con rotación acotada sobre
    # este archivo (utils/logging_setup.py; el nombre del hilo identifica la cámara).
    # El manager NO escribe aquí — solo lo reporta como referencia.
    mode, shard = split_host_key(key)
    log_path = LOG_DIR / f"worker_host_{key}.log"
    # `bootstrap_log_path`: captura el stdout/stderr crudo del subproceso SOLO para
    # el arranque (tracebacks de import, crashes antes de configurar su logger). Se
    # trunca ('wb') en cada arranque/reinicio para que nunca crezca sin cota.
    bootstrap_log_path = LOG_DIR / f"worker_host_{key}.bootstrap.log"

    try:
        bootstrap_log_file = open(bootstrap_log_path, 'wb')
    except Exception as e:
        raise HTTPException(status_code=500, detail=f'failed to open bootstrap log file {bootstrap_log_path}: {e}')

    port = _host_port(key)
    token = secrets.token_urlsafe(32)
    try:
        # ensure the subprocess can import the `lpr` package:
        # package_dir = <repo>/lpr, project_root = parent of lpr (repo root)
        package_dir = Path(__file__).parent.parent.resolve()
        project_root = package_dir.parent
        env = os.environ.copy()
        # prepend project_root (repo root) to PYTHONPATH so `-m lpr.mode_host` can find the package
        proj_str = str(project_root)
        old_pp = env.get('PYTHONPATH', '')
        if proj_str not in [p for p in old_pp.split(os.pathsep) if p]:
            env['PYTHONPATH'] = proj_str + (os.pathsep + old_pp if old_pp else '')
        # Token efímero del canal de control (loopback); distinto en cada arranque.
        env[CONTROL_TOKEN_ENV] = token
        # Acotar los hilos de cálculo ANTES de que torch/OpenMP se importen en el hijo.
        threads = str(inference_threads_for(mode))
        for var in THREAD_ENV_VARS:
            env.setdefault(var, threads)
        for var, value in OMP_ENV_DEFAULTS.items():
            env.setdefault(var, value)

        cmd = [sys.executable or 'python', '-m', 'lpr.mode_host', '--mode', mode, '--port', str(port)]
        if shard:
            cmd += ['--shard', str(shard)]
        proc = subprocess.Popen(cmd, stdout=bootstrap_log_file, stderr=subprocess.STDOUT, env=env, cwd=proj_str)
        logger.info(f"--- [STARTED] Host {key} (PID {proc.pid}, control 127.0.0.1:{port}) ---")
        logger.info(f"--- [LOGS] {log_path} (bootstrap: {bootstrap_log_path}) ---")
    except Exception as e:
        try:
            bootstrap_log_file.close()
        except Exception:
            pass
        raise HTTPException(status_code=500, detail=f'failed to start {key} host: {e}')

    now = time.time()
    return {
        'proc': proc,
        'mode': mode,
        'port': port,
        'token': token,
        'start_time': now,
        'cmd': cmd,
        'log_path': str(log_path),
        'bootstrap_log_handle': bootstrap_log_file,
        'restarts': 0,
        'restart_window_start': now,
        'status': 'running',
        'pending_restart_at': None,
        # `synced`: el proceso ya contestó y se le empujó el estado deseado.
        'synced': False,
        'snapshot': {},
        'host_info': {},
        'snapshot_at': None,
    }


def _close_bootstrap_handle(info: Dict):
    handle = info.get('bootstrap_log_handle')
    if handle is not None:
        try:
            handle.close()
        except Exception:
            pass


def _host_request(info: Dict, method: str, path: str, body: Optional[Dict] = None, timeout: float = 5.0):
    """Llamada al canal de control de un proceso por modo (loopback + token)."""
    return _HOST_HTTP.request(
        method,
        f"http://127.0.0.1:{info['port']}{path}",
        json=body,
        headers={CONTROL_TOKEN_HEADER: info['token']},
        timeout=timeout,
        allow_redirects=False,
    )


def _host_alive(info: Optional[Dict]) -> bool:
    return info is not None and info.get('proc') is not None and info['proc'].poll() is None


def _cameras_of_mode(key: str) -> Dict[str, Dict]:
    """Estado deseado de un proceso (`key`: modo o shard extra). El llamador debe tener
    `_LOCK` tomado."""
    return {cid: dict(cam) for cid, cam in _CAMERAS.items() if _host_key_for(cam) == key}


def _sync_host(mode: str, force: Iterable[str] = ()) -> bool:
    """Reconcilia el proceso del modo con el estado deseado (`_CAMERAS`): registra
    las cámaras que le faltan, da de baja las que sobran y refresca el estado cacheado
    para `/status` y `/health`. Devuelve False si el proceso no está listo (todavía
    arrancando o caído); el supervisor reintenta.

    `force`: cámaras registradas explícitamente — se re-empujan aunque el proceso las
    tenga en `failed` (un `POST /register-camera` es la intervención manual que el
    supervisor exige tras agotar los reinicios). Sin `force`, una cámara `failed` NO se
    reinicia sola desde aquí: se respeta el tope de reinicios.
    """
    forced = set(force)
    with _sync_lock(mode):
        with _LOCK:
            info = _HOSTS.get(mode)
            if info is None or info['status'] != 'running' or not _host_alive(info):
                return False
            desired = _cameras_of_mode(mode)
            forced |= _PENDING_PUSH & set(desired)
        try:
            resp = _host_request(info, 'GET', '/status', timeout=3.0)
            if resp.status_code != 200:
                logger.warning('Host %s respondió %s a GET /status', mode, resp.status_code)
                return False
            remote = resp.json().get('cameras', {})
        except (requests.RequestException, ValueError):
            return False  # todavía arrancando (importa torch) o sin responder

        try:
            for cid, cam in desired.items():
                if cid in remote and cid not in forced:
                    continue
                payload = {'rtspUrl': cam['rtspUrl'], 'backendUrl': BACKEND_URL or None}
                if cam.get('subRtspUrl'):
                    payload['subRtspUrl'] = cam['subRtspUrl']
                resp = _host_request(info, 'PUT', f'/cameras/{cid}', body=payload, timeout=10.0)
                if resp.status_code != 200:
                    logger.error('Host %s rechazó registrar %s: HTTP %s', mode, cid, resp.status_code)
                else:
                    with _LOCK:
                        _PENDING_PUSH.discard(cid)
            for cid in remote:
                if cid not in desired:
                    _host_request(info, 'DELETE', f'/cameras/{cid}', timeout=_stop_wait_seconds())
            resp = _host_request(info, 'GET', '/status', timeout=3.0)
            fresh = resp.json() if resp.status_code == 200 else None
        except (requests.RequestException, ValueError):
            logger.warning('Falló la sincronización con el host %s; se reintenta', mode, exc_info=True)
            return False

        with _LOCK:
            if _HOSTS.get(mode) is info and fresh is not None:
                info['snapshot'] = fresh.get('cameras', {})
                info['host_info'] = {k: v for k, v in fresh.items() if k != 'cameras'}
                info['snapshot_at'] = time.time()
                info['synced'] = True
        return True


def _stop_host(mode: str) -> None:
    """Termina el proceso del modo (que libera las patentes pendientes de sus
    cámaras al recibir SIGTERM) y lo quita de `_HOSTS`."""
    with _LOCK:
        info = _HOSTS.get(mode)
        if info is None:
            return
        # Una cámara registrada entre la decisión de parar y este lock (baja de la última
        # + alta inmediata) la dejaría huérfana: solo se para un modo realmente vacío.
        if _cameras_of_mode(mode):
            return
        info['status'] = 'stopping'
        proc = info['proc']
        logger.info(f"--- [STOPPING] Host {mode} (PID {proc.pid}) ---")
        try:
            proc.terminate()
        except Exception:
            pass
    try:
        proc.wait(timeout=_stop_wait_seconds())
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass
    with _LOCK:
        # un registro concurrente no puede haber reemplazado la entrada ('stopping' lo veta)
        if _HOSTS.get(mode) is info:
            _close_bootstrap_handle(info)
            del _HOSTS[mode]


def _mark_changed(camera_id: str) -> None:
    """Anota un alta/baja. El llamador debe tener `_LOCK` tomado."""
    global _SEQ
    _SEQ += 1
    _CHANGE_SEQ[camera_id] = _SEQ


@APP.post('/register-camera')
def register_camera(payload: RegisterPayload, auth: bool = Depends(_check_secret)):
    if not payload.rtspUrl:
        raise HTTPException(status_code=400, detail='rtspUrl required')
    if not _is_rtsp_url(payload.rtspUrl):
        raise HTTPException(status_code=400, detail='rtspUrl must be rtsp:// or rtsps://')
    if payload.subRtspUrl and not _is_rtsp_url(payload.subRtspUrl):
        raise HTTPException(status_code=400, detail='subRtspUrl must be rtsp:// or rtsps://')
    camera_id = payload.cameraId
    # Validar el cameraId antes de usarlo para construir nombres de archivo
    # (defensa contra path traversal).
    if not camera_id or not _CAMERA_ID_RE.fullmatch(camera_id):
        raise HTTPException(status_code=400, detail='invalid cameraId')
    mode = payload.mode
    if mode not in HOST_MODES:
        raise HTTPException(status_code=400, detail=f'invalid mode (expected one of {", ".join(HOST_MODES)})')
    # El sub-stream es del LPR: el Guardian lee un solo stream y nunca lo usa.
    sub_rtsp_url = (payload.subRtspUrl or None) if mode == 'patente' else None
    if sub_rtsp_url is not None and len(sub_rtsp_url) > MAX_RTSP_URL_LENGTH:
        raise HTTPException(status_code=400, detail='subRtspUrl too long')

    # Sin I/O de red ni esperas: el backend da 5 s (WORKER_MANAGER_TIMEOUT) y hace un
    # solo POST. Aquí solo se actualiza el estado deseado y se despierta al supervisor,
    # que arranca el proceso si falta y empuja la cámara (ver `_supervise_once`).
    new_cam = {
        'cameraId': camera_id,
        'rtspUrl': payload.rtspUrl,
        'subRtspUrl': sub_rtsp_url,
        'mode': mode,
        'mountPath': payload.mountPath,
        'registered_at': time.time(),
    }
    # Proceso que le toca (el de su modo o un shard extra de patentes, ver LPR_PLATE_HOST_GROUPS).
    host_id = _host_key_for(new_cam)
    with _REGISTRY_LOCK, _LOCK:
        _mark_changed(camera_id)
        existing = _CAMERAS.get(camera_id)
        host = _HOSTS.get(host_id)

        if (existing is not None and existing['mode'] == mode and existing['rtspUrl'] == payload.rtspUrl
                and existing.get('subRtspUrl') == sub_rtsp_url and _host_key_for(existing) == host_id):
            camera_state = (host or {}).get('snapshot', {}).get(camera_id, {}).get('status')
            if (host is not None and host['status'] not in ('failed', 'stopping')
                    and camera_state not in ('failed', 'stopped')):
                return {'status': 'already_running', 'pid': host['proc'].pid}

        if existing is None:
            max_cameras = int(settings.LPR_MAX_PROCS)
            if len(_CAMERAS) >= max_cameras:
                raise HTTPException(
                    status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                    detail=f'límite de cámaras concurrentes alcanzado ({max_cameras}); no se registra {camera_id}',
                )

        # Proceso del modo: uno muerto/fallido (sin reinicio pendiente) se cosecha y
        # reemplaza, en vez de mentir con 'already_running'. Uno que se está deteniendo
        # no se toca: cuando termine, el supervisor arranca otro porque ya hay cámaras.
        if host is not None and host['status'] != 'restarting' and (host['status'] == 'failed' or (
                host['status'] != 'stopping' and not _host_alive(host))):
            try:
                host['proc'].wait(timeout=1)
            except Exception:
                pass
            _close_bootstrap_handle(host)
            del _HOSTS[host_id]
            old = host
            host = _start_host_process(host_id)
            # No se elude el tope de reinicios: el reemplazo hereda el contador y la ventana.
            host['restarts'] = old.get('restarts', 0)
            host['restart_window_start'] = old.get('restart_window_start', host['restart_window_start'])
            _HOSTS[host_id] = host
        elif host is None:
            host = _start_host_process(host_id)
            _HOSTS[host_id] = host

        _CAMERAS[camera_id] = new_cam
        _PENDING_PUSH.add(camera_id)
        pid = host['proc'].pid if host is not None else None
        log_path = host['log_path'] if host is not None else None

    _WAKE_EVENT.set()
    return {'status': 'started', 'pid': pid, 'log': log_path}


@APP.post('/unregister-camera')
def unregister_camera(payload: UnregisterPayload, auth: bool = Depends(_check_secret)):
    camera_id = payload.cameraId
    with _REGISTRY_LOCK, _LOCK:
        _mark_changed(camera_id)
        cam = _CAMERAS.pop(camera_id, None)
        if cam is None:
            return {'status': 'not_found'}
        mode = cam['mode']
        _PENDING_PUSH.discard(camera_id)
    logger.info(f"--- [UNREGISTER] Camera {camera_id} ({mode}) ---")
    # Sin I/O: el supervisor da de baja el hilo (o el proceso, si el modo queda vacío).
    _WAKE_EVENT.set()
    return {'status': 'stopped'}


def _camera_views() -> Dict[str, Dict]:
    """Estado de cada cámara registrada, combinando lo deseado (`_CAMERAS`) con el
    último estado que reportó su proceso. El llamador debe tener `_LOCK` tomado."""
    out: Dict[str, Dict] = {}
    for camera_id, cam in _CAMERAS.items():
        mode = cam['mode']
        host = _HOSTS.get(_host_key_for(cam))
        alive = _host_alive(host)
        snap = (host or {}).get('snapshot', {}).get(camera_id)
        if host is None:
            cam_status = 'stopped'
        elif host['status'] in ('restarting', 'failed', 'stopping'):
            cam_status = host['status']
        elif snap is not None:
            cam_status = snap.get('status', 'unknown')
        else:
            cam_status = 'pending'  # registrada; el proceso aún no la confirmó
        out[camera_id] = {
            'pid': host['proc'].pid if host is not None else None,
            'start_time': (snap or {}).get('start_time') or (host or {}).get('start_time') or cam['registered_at'],
            'mode': mode,
            # NO exponer la URL RTSP (credenciales de la cámara).
            'log': host['log_path'] if host is not None else None,
            'alive': bool(alive and cam_status in ('starting', 'running')),
            'restarts': (snap or {}).get('restarts', 0),
            'status': cam_status,
            'hostRestarts': host.get('restarts', 0) if host is not None else 0,
        }
    return out


def _host_views() -> Dict[str, Dict]:
    """Resumen por proceso (clave `patente`, `guardia`, `patente-1`...). El llamador debe
    tener `_LOCK` tomado."""
    out: Dict[str, Dict] = {}
    for mode, host in _HOSTS.items():
        info = host.get('host_info') or {}
        out[mode] = {
            'pid': host['proc'].pid,
            'alive': _host_alive(host),
            'status': host['status'],
            'restarts': host.get('restarts', 0),
            'cameras': len(_cameras_of_mode(mode)),
            'rssMb': info.get('rssMb'),
            'threads': info.get('threads'),
            'log': host['log_path'],
        }
    return out


@APP.get('/status')
def get_status(auth: bool = Depends(_check_secret)):
    with _LOCK:
        return _camera_views()


# --- Enrolamiento facial: POST /face/analyze -------------------------------------------------
# Servicio con candado PROPIO (no `_LOCK`): un analisis lento no bloquea register-camera/status.
# El manager no importa cv2/onnx al arrancar: todo `lpr.face.enroll_*` se importa al primer uso.
_ENROLL_SERVICE = None
_ENROLL_GATE = None
_ENROLL_SERVICE_INIT_LOCK = threading.Lock()


def _get_enroll_service():
    global _ENROLL_SERVICE
    with _ENROLL_SERVICE_INIT_LOCK:
        if _ENROLL_SERVICE is None:
            from lpr.face.enroll_service import build_default_service
            _ENROLL_SERVICE = build_default_service()
        return _ENROLL_SERVICE


def _enroll_model_id() -> str:
    from lpr.face.enroll_service import model_id
    return model_id(settings.LPR_FACE_DETECTOR_FILE, settings.LPR_FACE_EMBEDDER_FILE)


async def _read_limited_body(request: Request, limit: int) -> bytes:
    declared = request.headers.get('content-length')
    if declared and declared.isdigit() and int(declared) > limit:
        raise HTTPException(status_code=413, detail='body too large')
    chunks = []
    total = 0
    async for chunk in request.stream():
        total += len(chunk)
        if total > limit:
            raise HTTPException(status_code=413, detail='body too large')
        chunks.append(chunk)
    return b''.join(chunks)


def _get_enroll_gate():
    global _ENROLL_GATE
    with _ENROLL_SERVICE_INIT_LOCK:
        if _ENROLL_GATE is None:
            from lpr.face.enroll_admission import AdmissionGate
            _ENROLL_GATE = AdmissionGate(int(settings.LPR_FACE_ENROLL_MAX_CONCURRENT),
                                         int(settings.LPR_FACE_ENROLL_MAX_QUEUE))
        return _ENROLL_GATE


def _run_enroll_analysis(raw_jpeg: bytes, expected_pose: str, gate, deadline: float):
    """Wait for a turn, decode + analyse + build the answer (blocking: runs in the thread pool).

    Owns the admission slot (taken by the endpoint): it is given back here, when the work really ends,
    even if the HTTP answer (503 on the request budget) was already sent. The image is decoded INSIDE
    the turn, so the number of decoded images alive is bounded by the gate's capacity."""
    from lpr.face.enroll_request import EnrollRequestError, build_response, decode_image
    from lpr.face.enroll_service import EnrollmentTimeout, EnrollmentUnavailable
    started = time.monotonic()
    wait = max(0.0, min(float(settings.LPR_FACE_ENROLL_WAIT_SECONDS), deadline - started))
    try:
        if not gate.acquire_turn(wait):
            raise HTTPException(status_code=503, detail='face analysis timed out')
        try:
            if time.monotonic() >= deadline:
                # The turn came after the request expired: drop it without decoding or analysing.
                raise HTTPException(status_code=503, detail='face analysis timed out')
            image = decode_image(raw_jpeg)
            result = _get_enroll_service().analyze(
                image, expected_pose, lock_timeout=float(settings.LPR_FACE_ENROLL_WAIT_SECONDS), deadline=deadline)
            body = build_response(result, _enroll_model_id())
        finally:
            gate.release_turn()
    except EnrollRequestError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail)
    except EnrollmentTimeout:
        raise HTTPException(status_code=503, detail='face analysis timed out')
    except EnrollmentUnavailable:
        raise HTTPException(status_code=503, detail='face models unavailable')
    finally:
        gate.leave()
    # One line per request; never the image, the vector or the crop.
    # yaw/pitch/face_px/quality are bare measurements (no identifiers) logged to calibrate the pose classes.
    logger.info('[FACE-ENROLL] expected=%s accepted=%s reason=%s detected=%s yaw=%s pitch=%s face_px=%s '
                'quality=%s ms=%d', expected_pose, result.accepted, result.reason, result.detected_pose,
                _fmt4(result.yaw), _fmt4(result.pitch), _fmt4(result.face_px), _fmt4(result.quality),
                int((time.monotonic() - started) * 1000))
    return body


def _fmt4(value: Optional[float]) -> str:
    return '-' if value is None else f'{float(value):.4f}'


async def _discard_body(request: Request, limit: int) -> None:
    """Consume (without keeping or parsing) what the client is still sending, so a refusal reaches it
    as an HTTP answer and not as a connection reset. Bounded by `limit`."""
    total = 0
    async for chunk in request.stream():
        total += len(chunk)
        if total > limit:
            break


def _log_enroll_job_failure(task) -> None:
    # The HTTP answer may already be gone (request budget): nothing else would read this outcome.
    if not task.cancelled() and task.exception() is not None and not isinstance(task.exception(), HTTPException):
        logger.error('[FACE-ENROLL] analysis failed after its request ended', exc_info=task.exception())


@APP.post('/face/analyze')
async def face_analyze(request: Request, auth: bool = Depends(_check_secret)):
    """Contract: 200 analysis | 400 invalid body/image | 413 too large | 429 `face analysis busy` (no room,
    retry later) | 503 `face analysis timed out` (waited too long / request budget) or
    `face models unavailable` | 500. The request budget (`LPR_FACE_ENROLL_REQUEST_BUDGET_SECONDS`) runs
    from the arrival of the request; the backend's own timeout must be longer."""
    from lpr.face.enroll_request import EnrollRequestError, check_dimensions, max_body_bytes, parse_payload
    deadline = time.monotonic() + float(settings.LPR_FACE_ENROLL_REQUEST_BUDGET_SECONDS)
    max_image = int(settings.LPR_FACE_ENROLL_MAX_IMAGE_BYTES)
    limit = max_body_bytes(max_image)
    gate = _get_enroll_gate()
    if not gate.try_admit():
        await _discard_body(request, limit)
        raise HTTPException(status_code=429, detail='face analysis busy')
    handed_off = False
    try:
        body = await _read_limited_body(request, limit)
        try:
            payload = json.loads(body)
        except (ValueError, UnicodeDecodeError):
            raise HTTPException(status_code=400, detail='body must be valid JSON')
        try:
            expected_pose, raw_jpeg = parse_payload(payload, max_image)
            check_dimensions(raw_jpeg)
        except EnrollRequestError as exc:
            raise HTTPException(status_code=exc.status, detail=exc.detail)
        del body, payload
        job = asyncio.ensure_future(run_in_threadpool(_run_enroll_analysis, raw_jpeg, expected_pose, gate, deadline))
        handed_off = True                   # the job gives the slot back, whatever happens to this request
    finally:
        if not handed_off:
            gate.leave()
    job.add_done_callback(_log_enroll_job_failure)
    try:
        # shield: on timeout the work (e.g. a model load) is NOT cancelled, it finishes for the next request.
        return await asyncio.wait_for(asyncio.shield(job), timeout=max(0.0, deadline - time.monotonic()))
    except asyncio.TimeoutError:
        raise HTTPException(status_code=503, detail='face analysis timed out')
    except HTTPException:
        raise
    except Exception:
        logger.exception('[FACE-ENROLL] analysis failed')
        raise HTTPException(status_code=500, detail='face analysis failed')


def _run_embed_aligned(raws, degrade: bool, spec, gate, deadline: float):
    """Wait for a turn, decode the crops + embed them (+ their degraded variants) and build the answer. Same
    ownership of the admission slot, same errors and same models/lock as `_run_enroll_analysis`."""
    from lpr.face import embed_aligned as ea
    from lpr.face.enroll_request import EnrollRequestError
    from lpr.face.enroll_service import EnrollmentTimeout, EnrollmentUnavailable
    started = time.monotonic()
    wait = max(0.0, min(float(settings.LPR_FACE_ENROLL_WAIT_SECONDS), deadline - started))
    try:
        if not gate.acquire_turn(wait):
            raise HTTPException(status_code=503, detail='face analysis timed out')
        try:
            if time.monotonic() >= deadline:
                raise HTTPException(status_code=503, detail='face analysis timed out')
            crops = [ea.decode_crop(raw) for raw in raws]
            base, derived = _get_enroll_service().embed_aligned(
                crops, spec if degrade else None, lock_timeout=float(settings.LPR_FACE_ENROLL_WAIT_SECONDS),
                deadline=deadline)
            body = ea.build_response(_enroll_model_id(), base, derived)
        finally:
            gate.release_turn()
    except EnrollRequestError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail)
    except EnrollmentTimeout:
        raise HTTPException(status_code=503, detail='face analysis timed out')
    except EnrollmentUnavailable:
        raise HTTPException(status_code=503, detail='face models unavailable')
    finally:
        gate.leave()
    # One line per request; never a crop or a vector.
    logger.info('[FACE-EMBED] crops=%d degrade=%s variants=%d ms=%d', len(raws), degrade,
                0 if not derived else len(derived), int((time.monotonic() - started) * 1000))
    return body


@APP.post('/face/embed-aligned')
async def face_embed_aligned(request: Request, auth: bool = Depends(_check_secret)):
    """AdaFace vectors of <= 10 already-aligned 112x112 crops (optionally with degraded variants).

    Same contract of errors and the same admission/queue/budget as `POST /face/analyze`: 200 | 400 invalid
    body/crop | 413 too large | 429 `face analysis busy` | 503 `face analysis timed out` / `face models
    unavailable` | 500. Body and answer: `lpr/face/embed_aligned.py`."""
    from lpr.face import embed_aligned as ea
    from lpr.face.enroll_request import EnrollRequestError
    deadline = time.monotonic() + float(settings.LPR_FACE_ENROLL_REQUEST_BUDGET_SECONDS)
    limit = ea.max_body_bytes()
    gate = _get_enroll_gate()
    if not gate.try_admit():
        await _discard_body(request, limit)
        raise HTTPException(status_code=429, detail='face analysis busy')
    handed_off = False
    try:
        body = await _read_limited_body(request, limit)
        try:
            payload = json.loads(body)
        except (ValueError, UnicodeDecodeError):
            raise HTTPException(status_code=400, detail='body must be valid JSON')
        try:
            raws, degrade, spec = ea.parse_payload(payload)
        except EnrollRequestError as exc:
            raise HTTPException(status_code=exc.status, detail=exc.detail)
        del body, payload
        job = asyncio.ensure_future(run_in_threadpool(_run_embed_aligned, raws, degrade, spec, gate, deadline))
        handed_off = True
    finally:
        if not handed_off:
            gate.leave()
    job.add_done_callback(_log_enroll_job_failure)
    try:
        return await asyncio.wait_for(asyncio.shield(job), timeout=max(0.0, deadline - time.monotonic()))
    except asyncio.TimeoutError:
        raise HTTPException(status_code=503, detail='face analysis timed out')
    except HTTPException:
        raise
    except Exception:
        logger.exception('[FACE-EMBED] embedding failed')
        raise HTTPException(status_code=500, detail='face embedding failed')


@APP.get('/')
def index():
    return {'ok': True}


@APP.get('/health')
def health():
    """Health honesto: cuenta solo cámaras con su hilo VIVO dentro de un proceso
    vivo (`alive`), no entradas del registro (que pueden estar `pending`,
    `restarting` o `failed`)."""
    with _LOCK:
        views = _camera_views()
        hosts = _host_views()
    workers = [
        {
            'cameraId': cam_id,
            'alive': view['alive'],
            'restarts': view['restarts'],
            'mode': view['mode'],
            'status': view['status'],
        }
        for cam_id, view in views.items()
    ]
    alive_count = sum(1 for w in workers if w['alive'])
    return {'ok': True, 'running_workers': alive_count, 'workers': workers, 'hosts': hosts,
            **_reconcile_health()}


def _reconcile_health() -> Dict:
    last = _LAST_RECONCILED_AT
    overdue = bool(BACKEND_URL) and last is None and _STARTED_AT is not None \
        and time.monotonic() - _STARTED_AT > RECONCILE_GRACE_SECONDS
    return {
        'reconciled': last is not None,
        'lastReconciledAt': None if last is None else datetime.fromtimestamp(last, timezone.utc).isoformat(),
        'reconcileOverdue': overdue,
    }


# ---------------------------------------------------------------------------
# Supervisor de procesos (Fase 3.C — operabilidad)
# ---------------------------------------------------------------------------
# Antes: Popen y nunca poll()/wait() -> zombies, y /health mentía. Este hilo
# cosecha procesos muertos, loguea el exit code, y reinicia con backoff
# exponencial hasta un tope de reinicios por proceso dentro de una ventana.
# Superado el tope, el proceso se deja caído (status='failed') sin más
# reintentos automáticos — evita un loop de reinicio infinito.
#
# Ahora supervisa UN proceso por modo (no uno por cámara). Cada cámara dentro de él
# la reinicia el propio proceso (mismo backoff/tope, ver lpr/mode_host.py). Tras
# relanzar un proceso, `_sync_host` le vuelve a registrar todas sus cámaras.

def _backoff_seconds(restarts: int) -> float:
    base = float(settings.LPR_SUPERVISOR_BACKOFF_BASE_SECONDS)
    cap = float(settings.LPR_SUPERVISOR_BACKOFF_MAX_SECONDS)
    return min(base * (2 ** max(0, restarts - 1)), cap)


def _supervise_processes_once():
    now = time.time()
    with _LOCK:
        items = list(_HOSTS.items())

    for mode, info in items:
        with _LOCK:
            current = _HOSTS.get(mode)
            if current is None or current is not info:
                # se borró/reemplazó entre la copia y ahora (unregister o
                # reinicio concurrente) — nada que hacer con esta entrada vieja
                continue

            if info['status'] == 'failed':
                continue

            if info['status'] == 'stopping':
                # _stop_host en curso lo está terminando fuera del lock; no tocar.
                continue

            if info['status'] == 'restarting':
                pending_at = info.get('pending_restart_at')
                if pending_at is not None and now < pending_at:
                    continue
                restarts = info['restarts']
                restart_window_start = info['restart_window_start']
                try:
                    new_info = _start_host_process(mode)
                except HTTPException as e:
                    logger.error('Reinicio del host %s falló al lanzar el proceso: %s', mode, e.detail)
                    info['pending_restart_at'] = now + _backoff_seconds(restarts)
                    continue
                new_info['restarts'] = restarts
                new_info['restart_window_start'] = restart_window_start
                _HOSTS[mode] = new_info
                logger.warning(
                    'Host %s reiniciado (intento %d/%d)',
                    mode, restarts, int(settings.LPR_SUPERVISOR_MAX_RESTARTS),
                )
                continue

            proc = info['proc']
            rc = proc.poll()
            if rc is None:
                continue  # vivo, nada que hacer

            # murió: cosechar (evitar zombie) y decidir si reiniciar
            try:
                proc.wait(timeout=1)
            except Exception:
                pass
            logger.error('Host %s (PID %s) terminó con código %s', mode, proc.pid, rc)
            _close_bootstrap_handle(info)

            window = float(settings.LPR_SUPERVISOR_RESTART_WINDOW_SECONDS)
            if now - info['restart_window_start'] > window:
                info['restarts'] = 0
                info['restart_window_start'] = now

            max_restarts = int(settings.LPR_SUPERVISOR_MAX_RESTARTS)
            if info['restarts'] >= max_restarts:
                info['status'] = 'failed'
                logger.error(
                    'Host %s superó %d reinicios en %.0fs — se deja caído (status=failed); '
                    'requiere intervención manual (POST /unregister-camera + /register-camera)',
                    mode, max_restarts, window,
                )
                continue

            info['restarts'] += 1
            info['status'] = 'restarting'
            delay = _backoff_seconds(info['restarts'])
            info['pending_restart_at'] = now + delay
            logger.warning(
                'Host %s caído, reintentando en %.1fs (intento %d/%d)',
                mode, delay, info['restarts'], max_restarts,
            )


def _sync_all_hosts():
    with _LOCK:
        modes = [m for m, h in _HOSTS.items() if h['status'] == 'running']
    for mode in modes:
        try:
            _sync_host(mode)
        except Exception:
            logger.exception('Error sincronizando el host %s', mode)


def _start_missing_hosts():
    """Procesos con cámaras deseadas y sin proceso (se detuvo mientras se registraba una
    cámara, o el registro lo dejó para después): se arranca el proceso."""
    with _LOCK:
        wanted = sorted({_host_key_for(cam) for cam in _CAMERAS.values()})
        for key in wanted:
            if key in _HOSTS:
                continue
            try:
                _HOSTS[key] = _start_host_process(key)
            except HTTPException as e:
                logger.error('No se pudo arrancar el host %s: %s', key, e.detail)


def _stop_idle_hosts():
    """Libera el proceso de un modo sin cámaras (cada uno retiene cientos de MB de torch)."""
    with _LOCK:
        idle = [m for m, h in _HOSTS.items() if h['status'] != 'stopping' and not _cameras_of_mode(m)]
    for mode in idle:
        _stop_host(mode)  # revalida bajo lock: una cámara recién registrada lo cancela


def _supervise_once():
    _supervise_processes_once()
    _stop_idle_hosts()
    _start_missing_hosts()
    _sync_all_hosts()


def _supervisor_wait_seconds() -> float:
    """Mientras algún proceso aún no confirma sus cámaras (está importando torch), se
    revisa cada segundo para que arranquen sin esperar al intervalo normal."""
    with _LOCK:
        pending = bool(_PENDING_PUSH) or any(
            h['status'] == 'running' and not h['synced'] for h in _HOSTS.values())
    return 1.0 if pending else float(settings.LPR_SUPERVISOR_INTERVAL)


def _supervisor_loop():
    while not _SHUTDOWN_EVENT.is_set():
        _WAKE_EVENT.wait(_supervisor_wait_seconds())
        _WAKE_EVENT.clear()
        if _SHUTDOWN_EVENT.is_set():
            break
        try:
            _supervise_once()
        except Exception:
            logger.exception('Error en el ciclo del supervisor')


# ---------------------------------------------------------------------------
# Limpieza de la evidencia vieja en disco
# ---------------------------------------------------------------------------
# El worker ya no escribe evidencia a disco (las fotos viajan al backend, que las sube a R2).
# Los JPG/.json con patentes en claro que dejaron las versiones anteriores en el volumen
# `LPR_DETECTIONS_DIR` se borran UNA vez al arrancar, en su propio hilo (no bloquea el arranque).

def _legacy_cleanup():
    directory = settings.LPR_DETECTIONS_DIR
    try:
        result = purge_legacy_evidence(directory)
    except Exception:
        logger.exception('Error limpiando la evidencia vieja de %s', directory)
        return
    if result['deleted'] or result['failed']:
        logger.info(
            'Limpieza de evidencia vieja en %s: %d archivos borrados (%.1f MB), %d sin poder borrar',
            directory, result['deleted'], result['freed_bytes'] / (1024 * 1024), result['failed'],
        )


def _terminate_all_children():
    """Termina y cosecha todos los procesos por modo, para no dejar huérfanos al
    bajar el manager (cada uno libera las patentes pendientes de sus cámaras al
    recibir SIGTERM)."""
    with _LOCK:
        items = list(_HOSTS.items())

    for mode, info in items:
        proc = info.get('proc')
        if proc is None:
            continue
        try:
            if proc.poll() is None:
                proc.terminate()
        except Exception:
            pass

    for mode, info in items:
        proc = info.get('proc')
        if proc is None:
            continue
        try:
            proc.wait(timeout=_stop_wait_seconds())
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass
        _close_bootstrap_handle(info)

    with _LOCK:
        _HOSTS.clear()
        _CAMERAS.clear()
        _PENDING_PUSH.clear()


def _log_plate_groups() -> None:
    """Deja en el log qué reparto de cámaras de patentes quedó activo (y sus duplicados)."""
    groups = _plate_groups()
    if not groups.groups:
        return
    for shard, group in enumerate(groups.groups, start=1):
        logger.info('LPR_PLATE_HOST_GROUPS: host %s (control 127.0.0.1:%d) = %s',
                    host_key('patente', shard), _host_port(host_key('patente', shard)), ', '.join(group))
    if groups.duplicates:
        logger.warning('LPR_PLATE_HOST_GROUPS: ids repetidos, se conserva su primera aparición: %s',
                       ', '.join(groups.duplicates))


def _warn_unmatched_plate_group_ids(known_ids) -> None:
    unmatched = _plate_groups().unmatched(known_ids)
    if unmatched:
        logger.warning('LPR_PLATE_HOST_GROUPS: ids sin cámara LPR en el backend (se ignoran): %s',
                       ', '.join(unmatched))


@APP.on_event('startup')
def _start_background_threads():
    global _SUPERVISOR_THREAD, _LEGACY_CLEANUP_THREAD, _RECONCILE_THREAD, _RECONCILE_STOP
    global _STARTED_AT, _LAST_RECONCILED_AT
    _STARTED_AT = time.monotonic()
    _LAST_RECONCILED_AT = None
    _log_plate_groups()
    _SHUTDOWN_EVENT.clear()
    _WAKE_EVENT.clear()
    _SUPERVISOR_THREAD = threading.Thread(target=_supervisor_loop, name='lpr-supervisor', daemon=True)
    _SUPERVISOR_THREAD.start()
    _LEGACY_CLEANUP_THREAD = threading.Thread(target=_legacy_cleanup, name='lpr-legacy-cleanup', daemon=True)
    _LEGACY_CLEANUP_THREAD.start()
    # En segundo plano: un backend que aún no resuelve (reinicio del servidor) no frena uvicorn.
    _RECONCILE_STOP = threading.Event()
    _RECONCILE_THREAD = threading.Thread(target=_reconcile_loop, args=(_RECONCILE_STOP,), name='lpr-reconcile',
                                         daemon=True)
    _RECONCILE_THREAD.start()


@APP.on_event('shutdown')
def _stop_background_threads():
    _SHUTDOWN_EVENT.set()
    _WAKE_EVENT.set()
    _RECONCILE_STOP.set()
    if _RECONCILE_THREAD is not None:
        _RECONCILE_THREAD.join(timeout=6)
    if _SUPERVISOR_THREAD is not None:
        _SUPERVISOR_THREAD.join(timeout=5)
    if _LEGACY_CLEANUP_THREAD is not None:
        _LEGACY_CLEANUP_THREAD.join(timeout=5)
    _terminate_all_children()
    if _ENROLL_SERVICE is not None:
        _ENROLL_SERVICE.close()


def _backend_auth_headers() -> Dict[str, str]:
    """Headers de autenticación del manager contra el backend.

    Fase 4 · P2: la única credencial es la API key de servicio en `x-api-key`
    (la misma `LPR_SERVICE_API_KEY` que usa el worker en `api/client.py`). El
    Bearer JWT legacy se retiró: el backend ya no lo acepta.
    """
    api_key = settings.LPR_SERVICE_API_KEY
    return {'x-api-key': api_key} if api_key else {}


class ReconcileOutcome(str, Enum):
    OK = 'ok'
    PARTIAL = 'partial'          # la lista llegó, pero alguna fuente falló de forma transitoria
    UNAVAILABLE = 'unavailable'  # red/DNS/timeout/429/5xx: reintentar pronto
    REJECTED = 'rejected'        # 401/403 u otra respuesta que no se arregla sola: reintentar lento
    DISABLED = 'disabled'        # sin backend o sin API key: nada que reintentar


class _BackendRejected(Exception):
    def __init__(self, status_code: int):
        super().__init__(status_code)
        self.status_code = status_code


def _is_transient_status(status_code: int) -> bool:
    return status_code == 429 or status_code >= 500


def _register_if_needed(payload: RegisterPayload, cycle_seq: int, stop: threading.Event) -> None:
    """Alta idempotente desde la reconciliación. No llama a `register_camera` si la cámara ya
    está registrada con la misma configuración (así no se re-empuja ni se revive una `failed`,
    que respeta su tope de reinicios), ni si cambió por un alta/baja posterior al inicio del
    ciclo."""
    with _REGISTRY_LOCK:
        if stop.is_set():
            return
        with _LOCK:
            if _CHANGE_SEQ.get(payload.cameraId, 0) > cycle_seq:
                return
            existing = _CAMERAS.get(payload.cameraId)
            sub_url = payload.subRtspUrl if payload.mode == 'patente' else None
            if (existing is not None and existing['mode'] == payload.mode and existing['rtspUrl'] == payload.rtspUrl
                    and existing.get('subRtspUrl') == sub_url
                    and _host_key_for(existing) == _host_key_for(
                        {'cameraId': payload.cameraId, 'mode': payload.mode, 'mountPath': payload.mountPath})):
                return
        register_camera(payload, True)


def reconcile_with_backend(stop: Optional[threading.Event] = None) -> ReconcileOutcome:
    """Consulta el backend y registra las cámaras con enableLpr / enableGuardian que faltan o
    cambiaron. No detiene cámaras que el backend ya no lista (eso lo hace el push de baja).

    Usa `GET /workers/cameras` y `GET /workers/cameras/{id}/source`, acotados
    al condominio de la API key (`x-api-key: LPR_SERVICE_API_KEY`). Una key sin
    condominio recibe 403; sin key, 401.
    """
    global _LAST_RECONCILED_AT
    if not BACKEND_URL:
        return ReconcileOutcome.DISABLED
    headers = _backend_auth_headers()
    if not headers:
        logger.error(
            'LPR_SERVICE_API_KEY no está configurada: no se pueden reconciliar las cámaras con el '
            'backend (GET /workers/cameras exige x-api-key).'
        )
        return ReconcileOutcome.DISABLED
    with _LOCK:
        cycle_seq = _SEQ
    try:
        outcome = _reconcile_pass(BACKEND_URL.rstrip('/'), headers, cycle_seq, stop or threading.Event())
    except _BackendRejected as e:
        logger.error(
            'Reconciliación de cámaras falló: el backend respondió %s '
            '(401 = key inválida/expirada, 403 = key sin condominio).', e.status_code,
        )
        return ReconcileOutcome.REJECTED
    except (requests.RequestException, ValueError) as e:
        logger.error('Error reconciliando cámaras con el backend: %s: %s', type(e).__name__, e)
        return ReconcileOutcome.UNAVAILABLE
    except Exception:
        logger.exception('Error reconciliando cámaras con el backend')
        return ReconcileOutcome.UNAVAILABLE
    if outcome in (ReconcileOutcome.OK, ReconcileOutcome.PARTIAL):
        first = _LAST_RECONCILED_AT is None
        _LAST_RECONCILED_AT = time.time()
        if first:
            logger.info('Cámaras reconciliadas con el backend (%s)', outcome.value)
    return outcome


def _reconcile_pass(url_base: str, headers: Dict[str, str], cycle_seq: int,
                    stop: threading.Event) -> ReconcileOutcome:
    resp = requests.get(f'{url_base}/workers/cameras', timeout=5, headers=headers, allow_redirects=False)
    if resp.status_code != 200:
        if _is_transient_status(resp.status_code):
            logger.error('Reconciliación de cámaras falló: GET /workers/cameras -> %s', resp.status_code)
            return ReconcileOutcome.UNAVAILABLE
        raise _BackendRejected(resp.status_code)
    cams = resp.json()
    if not isinstance(cams, list):
        logger.error('Reconciliación de cámaras falló: GET /workers/cameras no devolvió una lista')
        return ReconcileOutcome.UNAVAILABLE
    lpr_ids = set()
    handled = 0
    transient = 0
    for cam in cams:
        if stop.is_set():
            break
        try:
            cam_id = cam.get('id') or cam.get('mountPath')
            if not cam_id:
                continue

            # Decidir qué modos arrancar
            enable_lpr = cam.get('enableLpr', False)
            if enable_lpr:
                lpr_ids.update((cam.get('id'), cam.get('mountPath')))
            enable_guardian = cam.get('enableGuardian', False)

            if not (enable_lpr or enable_guardian):
                continue

            # Intentar obtener source desencriptada
            try:
                sresp = requests.get(f"{url_base}/workers/cameras/{cam_id}/source", timeout=5, headers=headers,
                                     allow_redirects=False)
            except requests.RequestException as e:
                transient += 1
                logger.warning('Sin source para la cámara %s: %s', cam_id, type(e).__name__)
                continue
            if sresp.status_code != 200:
                logger.warning('Sin source para la cámara %s: GET /workers/cameras/:id/source -> %s', cam_id, sresp.status_code)
                if sresp.status_code in (401, 403):
                    raise _BackendRejected(sresp.status_code)
                if _is_transient_status(sresp.status_code):
                    transient += 1
                continue
            sbody = sresp.json()
            src = sbody.get('sourceUrl')
            if not src:
                continue
            if not _is_rtsp_url(src):
                # sin citar la URL: lleva credenciales
                logger.error('Camara %s omitida en la reconciliacion: sourceUrl no es rtsp:// ni rtsps://', cam_id)
                continue
            # Con WORKERS_READ_FROM_MEDIAMTX el backend manda tambien el sub-stream
            # (solo para el LPR). Un backend viejo no lo manda.
            sub_src = sbody.get('subSourceUrl')
            if not isinstance(sub_src, str) or not sub_src:
                sub_src = None
            elif not _is_rtsp_url(sub_src):
                logger.error('Camara %s omitida en la reconciliacion: subSourceUrl no es rtsp:// ni rtsps://', cam_id)
                continue
            handled += 1

            # Arrancar LPR si aplica
            if enable_lpr:
                try:
                    payload = RegisterPayload(cameraId=cam_id, rtspUrl=src, mountPath=cam.get('mountPath'),
                                              subRtspUrl=sub_src)
                    _register_if_needed(payload, cycle_seq, stop)
                except Exception as e:
                    logger.error(f"Error arrancando LPR para {cam_id} en la reconciliación: {e}")

            # Arrancar Guardián si aplica
            if enable_guardian:
                try:
                    # Usar ID con sufijo para no colisionar con LPR en el manager
                    payload = RegisterPayload(
                        cameraId=f"{cam_id}_guardia",
                        rtspUrl=src,
                        mountPath=cam.get('mountPath'),
                        mode='guardia'
                    )
                    _register_if_needed(payload, cycle_seq, stop)
                except Exception as e:
                    logger.error(f"Error arrancando Guardián para {cam_id} en la reconciliación: {e}")

        except _BackendRejected:
            raise
        except Exception as e:
            logger.error(f"Error procesando cámara {cam.get('id')} en la reconciliación: {e}")
            continue
    if _LAST_RECONCILED_AT is None:
        _warn_unmatched_plate_group_ids(lpr_ids)
    if not transient:
        return ReconcileOutcome.OK
    # Sin ninguna fuente obtenida no se avanzó nada: no cuenta como reconciliado.
    return ReconcileOutcome.PARTIAL if handled else ReconcileOutcome.UNAVAILABLE


def _reconcile_delay(outcome: ReconcileOutcome, failures: int, interval: float) -> float:
    if outcome is ReconcileOutcome.REJECTED:
        return RECONCILE_REJECTED_RETRY_SECONDS
    cap = RECONCILE_RETRY_MAX_SECONDS
    if outcome is ReconcileOutcome.PARTIAL:
        # Casi todo está arriba: una fuente que falla siempre no debe insistir cada 30 s.
        cap = max(cap, interval)
    return min(RECONCILE_RETRY_BASE_SECONDS * (2 ** min(failures - 1, 16)), cap)


def _reconcile_loop(stop: threading.Event) -> None:
    """Reintenta hasta el primer éxito; después reconcilia cada
    `LPR_RECONCILE_INTERVAL_SECONDS` (0 = no repetir)."""
    failures = 0
    while not stop.is_set():
        outcome = reconcile_with_backend(stop)
        if outcome is ReconcileOutcome.DISABLED:
            return
        interval = float(settings.LPR_RECONCILE_INTERVAL_SECONDS)
        if outcome is ReconcileOutcome.OK:
            failures = 0
            if interval <= 0:
                return
            delay = interval
        else:
            failures += 1
            delay = _reconcile_delay(outcome, failures, interval)
        if stop.wait(delay):
            return


if __name__ == '__main__':
    # run uvicorn when executed directly
    import uvicorn

    uvicorn.run('lpr.api.manager:APP', host=settings.WORKER_MANAGER_HOST, port=int(settings.WORKER_MANAGER_PORT), reload=False)
