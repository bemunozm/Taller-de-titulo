"""Proceso compartido por modo: aloja N camaras, una por hilo.

Antes el manager lanzaba un proceso por camara y por modo (`lpr.execute_worker`),
cada uno con su propio runtime de torch (~0,8-1 GB de RAM). En un VPS de 7,5 GB
no caben ni 4 camaras de patentes y 4 del Guardian. Ahora hay UN proceso por modo
(`patente` y `guardia`) y cada camara es un hilo con su propio worker, sus propias
instancias de modelo y su propio tracker (el estado del seguimiento vive dentro
del modelo: compartirlo mezclaria los ids entre camaras). Lo caro, el runtime de
torch, se carga una sola vez por proceso.

El manager (`lpr/api/manager.py`) lanza este modulo y le habla por un canal de
control HTTP en loopback (`127.0.0.1`), autenticado con un token efimero que recibe
por el entorno (`LPR_HOST_CONTROL_TOKEN`):

    GET    /status          estado de cada camara (y RSS del proceso)
    PUT    /cameras/<id>    registra la camara (o la reinicia si cambio la fuente)
    DELETE /cameras/<id>    detiene la camara y libera sus patentes pendientes

Aislamiento de fallos: cada hilo corre su worker dentro de un `try` que atrapa
excepciones y `SystemExit` (los workers hacen `sys.exit(1)` cuando agotan las
reconexiones). Una camara caida se reinicia sola con el mismo backoff y tope que el
manager aplica a los procesos; no afecta a las demas. Si el proceso entero muere
(OOM, segfault), el supervisor del manager lo relanza y vuelve a registrar todas
sus camaras.

Uso (lo hace el manager; el arranque individual `python -m lpr.execute_worker`
sigue disponible para herramientas y pruebas):

    LPR_HOST_CONTROL_TOKEN=... python -m lpr.mode_host --mode patente --port 8100
"""
from __future__ import annotations

import argparse
import hmac
import json
import logging
import os
import re
import signal
import sys
import threading
import time
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Callable, Dict, Optional, Protocol, Tuple

from lpr.settings import settings

logger = logging.getLogger(__name__)

MODES = ('patente', 'guardia')
CONTROL_TOKEN_ENV = 'LPR_HOST_CONTROL_TOKEN'
CONTROL_TOKEN_HEADER = 'X-Host-Token'
CONTROL_BIND_ADDRESS = '127.0.0.1'
# Mismo criterio que el manager: un cameraId legitimo es UUID o UUID_guardia.
CAMERA_ID_RE = re.compile(r'^[A-Za-z0-9_-]+$')
MAX_BODY_BYTES = 16 * 1024
MAX_DRAIN_BYTES = 1024 * 1024
MAX_RTSP_URL_LENGTH = 2048
THREAD_ENV_VARS = ('OMP_NUM_THREADS', 'MKL_NUM_THREADS', 'OPENBLAS_NUM_THREADS', 'NUMEXPR_NUM_THREADS')
# Variables de OpenMP que NO dependen del numero de hilos. `passive`: los hilos OpenMP
# (el runtime de NCNN trae el suyo, aparte del de torch) duermen entre inferencias en vez de
# girar en vacio (spin) y quemar CPU que necesitan las demas camaras del proceso.
OMP_ENV_DEFAULTS = {'OMP_WAIT_POLICY': 'passive'}


def inference_threads_for(mode: str) -> int:
    """Hilos de calculo por inferencia del proceso de `mode`: el Guardian tiene su propio
    valor (`LPR_GUARDIAN_INFERENCE_THREADS`: aloja hasta ~10 camaras)."""
    if mode == 'guardia':
        return int(settings.LPR_GUARDIAN_INFERENCE_THREADS)
    return int(settings.LPR_INFERENCE_THREADS)


# Estados de una camara dentro del proceso.
STATUS_STARTING = 'starting'
STATUS_RUNNING = 'running'
STATUS_RESTARTING = 'restarting'
STATUS_FAILED = 'failed'
STATUS_STOPPED = 'stopped'
# `add` sobre una camara en estos estados la reinicia aunque la fuente sea la misma.
_REVIVABLE_STATUSES = (STATUS_FAILED, STATUS_STOPPED)


@dataclass(frozen=True)
class CameraSpec:
    """Lo que el manager sabe de una camara. `rtsp_url` lleva credenciales: nunca se
    imprime (`repr=False`) ni se devuelve en el estado."""
    camera_id: str
    rtsp_url: str = field(repr=False)
    mode: str
    backend_url: Optional[str] = field(default=None, repr=False)
    poll_interval: float = 1.0
    # Sub-stream explicito del modo reposo del LPR (lleva credenciales: repr=False).
    sub_rtsp_url: Optional[str] = field(default=None, repr=False)


class CameraSession(Protocol):
    """Un worker vivo de una camara: `run` bloquea hasta que termina o falla."""

    def run(self) -> None: ...

    def stop(self) -> None: ...


SessionFactory = Callable[[CameraSpec], CameraSession]


@dataclass(frozen=True)
class RestartPolicy:
    """Tope y backoff de reinicio de UNA camara (mismas variables que el supervisor
    de procesos del manager: LPR_SUPERVISOR_*)."""
    max_restarts: int
    window_seconds: float
    backoff_base_seconds: float
    backoff_max_seconds: float

    @classmethod
    def from_settings(cls) -> 'RestartPolicy':
        return cls(
            max_restarts=int(settings.LPR_SUPERVISOR_MAX_RESTARTS),
            window_seconds=float(settings.LPR_SUPERVISOR_RESTART_WINDOW_SECONDS),
            backoff_base_seconds=float(settings.LPR_SUPERVISOR_BACKOFF_BASE_SECONDS),
            backoff_max_seconds=float(settings.LPR_SUPERVISOR_BACKOFF_MAX_SECONDS),
        )

    def delay(self, restarts: int) -> float:
        return min(self.backoff_base_seconds * (2 ** max(0, restarts - 1)), self.backoff_max_seconds)


# ---------------------------------------------------------------------------
# Fabrica por defecto: el worker real (lazy: este modulo se importa sin torch)
# ---------------------------------------------------------------------------
# Construir un worker carga modelos (disco + CPU); hacerlo en serie evita el pico
# de RAM de N camaras cargando a la vez al arrancar y las carreras de imports.
_BUILD_LOCK = threading.Lock()


class WorkerSession:
    """Adapta `LprWorker` / `GuardianWorker` a `CameraSession`."""

    def __init__(self, spec: CameraSpec) -> None:
        from lpr.cli import build_worker
        from lpr.settings import build_worker_config

        self._cfg = build_worker_config(
            spec.rtsp_url, spec.camera_id, spec.backend_url, spec.poll_interval, mode=spec.mode,
            sub_rtsp_url=spec.sub_rtsp_url)
        with _BUILD_LOCK:
            self._worker = build_worker(self._cfg)

    def run(self) -> None:
        from lpr.utils.capture import open_capture

        cap = open_capture(self._cfg.rtsp_url)
        try:
            self._worker.start_capture_loop(cap)
        finally:
            try:
                cap.release()
            except Exception:
                logger.debug('cap.release() fallo al cerrar la camara %s', self._cfg.camera_id, exc_info=True)

    def stop(self) -> None:
        self._worker.request_stop()


def default_session_factory(spec: CameraSpec) -> CameraSession:
    return WorkerSession(spec)


# ---------------------------------------------------------------------------
# Un hilo por camara
# ---------------------------------------------------------------------------
class CameraRunner:
    """Corre el worker de UNA camara en su hilo, con reinicio y parada cooperativa."""

    def __init__(self, spec: CameraSpec, factory: SessionFactory, policy: RestartPolicy) -> None:
        self.spec = spec
        self._factory = factory
        self._policy = policy
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._session: Optional[CameraSession] = None
        self._status = STATUS_STARTING
        self._restarts = 0
        self._window_start = time.time()
        self._last_error: Optional[str] = None
        self.start_time = time.time()
        self._thread = threading.Thread(target=self._run, name=f'cam-{spec.camera_id}', daemon=True)

    @property
    def status(self) -> str:
        with self._lock:
            return self._status

    def start(self) -> None:
        self._thread.start()

    def request_stop(self) -> None:
        """Pide la parada y avisa al worker vivo (si ya hay uno). No bloquea."""
        with self._lock:
            self._stop.set()
            session = self._session
        if session is not None:
            try:
                session.stop()
            except Exception:
                logger.exception('No se pudo pedir la parada del worker de %s', self.spec.camera_id)

    def join(self, timeout: float) -> bool:
        """True si el hilo termino dentro de `timeout`."""
        self._thread.join(timeout=timeout)
        return not self._thread.is_alive()

    def snapshot(self) -> Dict[str, Any]:
        with self._lock:
            return {
                'status': self._status,
                'restarts': self._restarts,
                'start_time': self.start_time,
                'lastError': self._last_error,
                'mode': self.spec.mode,
            }

    def _set_status(self, status: str) -> None:
        with self._lock:
            self._status = status

    def _run(self) -> None:
        while not self._stop.is_set():
            self._run_once()
            if self._stop.is_set():
                break
            # El worker termino SIN que se lo pidieran: reconexion agotada, modelo
            # ausente o una excepcion. Se reinicia con backoff hasta el tope.
            now = time.time()
            if now - self._window_start > self._policy.window_seconds:
                self._restarts = 0
                self._window_start = now
            if self._restarts >= self._policy.max_restarts:
                self._set_status(STATUS_FAILED)
                logger.error(
                    'Camara %s supero %d reinicios en %.0fs: se deja caida (status=failed); requiere '
                    'POST /unregister-camera + /register-camera', self.spec.camera_id,
                    self._policy.max_restarts, self._policy.window_seconds)
                return
            with self._lock:
                self._restarts += 1
                self._status = STATUS_RESTARTING
                restarts = self._restarts
            delay = self._policy.delay(restarts)
            logger.warning('Camara %s caida, reintentando en %.1fs (intento %d/%d)', self.spec.camera_id,
                           delay, restarts, self._policy.max_restarts)
            if self._stop.wait(delay):
                break
        self._set_status(STATUS_STOPPED)

    def _run_once(self) -> None:
        camera_id = self.spec.camera_id
        try:
            session = self._factory(self.spec)
        except SystemExit as exc:
            self._record_error(f'SystemExit({exc.code})')
            logger.error('El worker de %s no pudo arrancar (salio con %s)', camera_id, exc.code)
            return
        except Exception as exc:
            self._record_error(type(exc).__name__)
            logger.exception('No se pudo construir el worker de %s', camera_id)
            return

        with self._lock:
            stop_requested = self._stop.is_set()
            if not stop_requested:
                self._session = session
                self._status = STATUS_RUNNING
        if stop_requested:
            # La parada llego mientras se cargaban los modelos: no hay bucle que cortar.
            try:
                session.stop()
            except Exception:
                logger.exception('No se pudo detener el worker recien construido de %s', camera_id)
            return

        try:
            session.run()
            self._record_error('returned')
            if not self._stop.is_set():
                logger.error('El worker de %s termino sin que se lo pidieran', camera_id)
        except SystemExit as exc:
            # Los workers hacen sys.exit(1) al agotar las reconexiones: en un hilo eso
            # solo mata ese hilo, que es justo el aislamiento que se busca.
            self._record_error(f'SystemExit({exc.code})')
            logger.error('El worker de %s salio con codigo %s', camera_id, exc.code)
        except Exception as exc:
            self._record_error(type(exc).__name__)
            logger.exception('El worker de %s fallo', camera_id)
        finally:
            with self._lock:
                self._session = None

    def _record_error(self, label: str) -> None:
        # Solo la clase: el mensaje de una excepcion de OpenCV/FFmpeg puede traer la URL RTSP.
        with self._lock:
            self._last_error = label


# ---------------------------------------------------------------------------
# El conjunto de camaras del proceso
# ---------------------------------------------------------------------------
class CameraHost:
    """Registro de camaras de un modo. `add`/`remove` son seguros desde varios hilos."""

    def __init__(self, mode: str, factory: SessionFactory, policy: RestartPolicy,
                 stop_timeout_seconds: float = 8.0) -> None:
        if mode not in MODES:
            raise ValueError(f'modo invalido: {mode!r}')
        self.mode = mode
        self._factory = factory
        self._policy = policy
        self._stop_timeout = float(stop_timeout_seconds)
        self._lock = threading.Lock()  # protege `_cameras`
        self._op_lock = threading.Lock()  # serializa add/remove/shutdown (esperan a los hilos)
        self._cameras: Dict[str, CameraRunner] = {}
        self.start_time = time.time()

    def add(self, spec: CameraSpec) -> str:
        """Registra la camara. 'started' | 'already_running' | 'replaced'."""
        if spec.mode != self.mode:
            raise ValueError(f'la camara {spec.camera_id} es de modo {spec.mode!r}, este proceso es {self.mode!r}')
        with self._op_lock:
            with self._lock:
                existing = self._cameras.get(spec.camera_id)
            if existing is not None:
                if existing.spec == spec and existing.status not in _REVIVABLE_STATUSES:
                    return 'already_running'
                self._stop_runner(existing)
            runner = CameraRunner(spec, self._factory, self._policy)
            with self._lock:
                self._cameras[spec.camera_id] = runner
            runner.start()
            return 'replaced' if existing is not None else 'started'

    def remove(self, camera_id: str) -> str:
        """Detiene la camara (liberando sus pendientes). 'stopped' | 'not_found'."""
        with self._op_lock:
            with self._lock:
                runner = self._cameras.pop(camera_id, None)
            if runner is None:
                return 'not_found'
            self._stop_runner(runner)
            return 'stopped'

    def snapshot(self) -> Dict[str, Dict[str, Any]]:
        with self._lock:
            runners = dict(self._cameras)
        return {cid: runner.snapshot() for cid, runner in runners.items()}

    def shutdown(self) -> None:
        """Detiene todas las camaras en paralelo y espera hasta `stop_timeout` en total."""
        with self._op_lock:
            with self._lock:
                runners = list(self._cameras.values())
                self._cameras.clear()
            for runner in runners:
                runner.request_stop()
            deadline = time.monotonic() + self._stop_timeout
            for runner in runners:
                if not runner.join(max(0.0, deadline - time.monotonic())):
                    logger.warning('La camara %s no termino a tiempo al apagar', runner.spec.camera_id)

    def _stop_runner(self, runner: CameraRunner) -> None:
        runner.request_stop()
        if not runner.join(self._stop_timeout):
            # El hilo sigue dentro de un `cap.read()` bloqueado; ya tiene la parada
            # pedida y termina cuando el timeout de lectura del stream lo suelte.
            logger.warning('La camara %s no termino en %.0fs tras pedir la parada',
                           runner.spec.camera_id, self._stop_timeout)


# ---------------------------------------------------------------------------
# Canal de control (HTTP en loopback)
# ---------------------------------------------------------------------------
def process_rss_mb() -> Optional[float]:
    """RSS del proceso en MB (Linux); None donde /proc no existe."""
    try:
        with open('/proc/self/statm', 'rb') as handle:
            pages = int(handle.read().split()[1])
        return round(pages * os.sysconf('SC_PAGE_SIZE') / (1024 * 1024), 1)
    except (OSError, ValueError, IndexError, AttributeError):
        return None


def _status_payload(host: CameraHost) -> Dict[str, Any]:
    return {
        'mode': host.mode,
        'pid': os.getpid(),
        'start_time': host.start_time,
        'rssMb': process_rss_mb(),
        'threads': threading.active_count(),
        'cameras': host.snapshot(),
    }


def _parse_camera_spec(camera_id: str, mode: str, body: Any) -> Tuple[Optional[CameraSpec], Optional[str]]:
    if not CAMERA_ID_RE.fullmatch(camera_id):
        return None, 'invalid cameraId'
    if not isinstance(body, dict):
        return None, 'body must be a JSON object'
    rtsp_url = body.get('rtspUrl')
    if not isinstance(rtsp_url, str) or not rtsp_url or len(rtsp_url) > MAX_RTSP_URL_LENGTH:
        return None, 'rtspUrl required'
    backend_url = body.get('backendUrl')
    if backend_url is not None and not isinstance(backend_url, str):
        return None, 'backendUrl must be a string'
    sub_rtsp_url = body.get('subRtspUrl')
    if sub_rtsp_url is not None and (not isinstance(sub_rtsp_url, str) or len(sub_rtsp_url) > MAX_RTSP_URL_LENGTH):
        return None, 'subRtspUrl must be a string'
    return CameraSpec(camera_id=camera_id, rtsp_url=rtsp_url, mode=mode, backend_url=backend_url or None,
                      sub_rtsp_url=sub_rtsp_url or None), None


def make_control_server(host: CameraHost, token: str, port: int,
                        bind_address: str = CONTROL_BIND_ADDRESS) -> ThreadingHTTPServer:
    """Servidor de control. `port=0` deja que el SO elija uno (tests)."""
    if not token:
        raise ValueError('el canal de control exige un token')

    class Handler(BaseHTTPRequestHandler):
        server_version = 'LprModeHost'
        protocol_version = 'HTTP/1.1'

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002 (firma de la base)
            logger.debug('control: ' + format, *args)

        def _send(self, code: int, payload: Dict[str, Any]) -> None:
            raw = json.dumps(payload).encode('utf-8')
            self.send_response(code)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(raw)))
            if self.close_connection:
                # Avisar al cliente: si reutiliza la conexion keep-alive ya cerrada falla.
                self.send_header('Connection', 'close')
            self.end_headers()
            self.wfile.write(raw)

        def _content_length(self) -> Optional[int]:
            """Content-Length como entero >= 0, o None si falta/no es valido (sin cuerpo = 0)."""
            raw = self.headers.get('Content-Length')
            if raw is None or raw.strip() == '':
                return 0
            if not raw.strip().isascii() or not raw.strip().isdigit():
                return None
            return int(raw.strip())

        def _discard_body(self) -> None:
            """Descarta (acotado) un cuerpo ya rechazado: responder y cerrar con datos sin
            leer le llega al cliente como un reset de conexion. Se llama DESPUES de decidir."""
            length = self._content_length() or 0
            remaining = min(length, MAX_DRAIN_BYTES)
            while remaining > 0:
                chunk = self.rfile.read(min(remaining, 64 * 1024))
                if not chunk:
                    break
                remaining -= len(chunk)

        def _authorized(self) -> bool:
            supplied = self.headers.get(CONTROL_TOKEN_HEADER, '')
            if hmac.compare_digest(supplied.encode('utf-8'), token.encode('utf-8')):
                return True
            self.close_connection = True
            self._send(401, {'error': 'unauthorized'})
            self._discard_body()
            return False

        def _camera_id(self) -> Optional[str]:
            prefix = '/cameras/'
            if self.path.startswith(prefix) and len(self.path) > len(prefix):
                return self.path[len(prefix):]
            return None

        def do_GET(self) -> None:  # noqa: N802
            if not self._authorized():
                return
            if self.path == '/status':
                self._send(200, _status_payload(host))
            else:
                self._send(404, {'error': 'not found'})

        def do_PUT(self) -> None:  # noqa: N802
            # Primero se autentica; el cuerpo no se lee hasta que el llamador es de confianza.
            if not self._authorized():
                return
            length = self._content_length()
            if length is None:
                self.close_connection = True
                self._send(400, {'error': 'invalid Content-Length'})
                return
            if length > MAX_BODY_BYTES:
                self.close_connection = True
                self._send(413, {'error': 'body too large'})
                self._discard_body()
                return
            raw = self.rfile.read(length) if length > 0 else b''
            camera_id = self._camera_id()
            if camera_id is None:
                self._send(404, {'error': 'not found'})
                return
            try:
                body = json.loads(raw.decode('utf-8')) if raw else None
            except (ValueError, UnicodeDecodeError):
                self._send(400, {'error': 'invalid JSON'})
                return
            spec, error = _parse_camera_spec(camera_id, host.mode, body)
            if spec is None:
                self._send(400, {'error': error})
                return
            try:
                result = host.add(spec)
            except Exception:
                logger.exception('No se pudo registrar la camara %s', camera_id)
                self._send(500, {'error': 'internal error'})
                return
            self._send(200, {'status': result})

        def do_DELETE(self) -> None:  # noqa: N802
            if not self._authorized():
                return
            camera_id = self._camera_id()
            if camera_id is None or not CAMERA_ID_RE.fullmatch(camera_id):
                self._send(404, {'error': 'not found'})
                return
            self._send(200, {'status': host.remove(camera_id)})

    server = ThreadingHTTPServer((bind_address, port), Handler)
    server.daemon_threads = True
    return server


# ---------------------------------------------------------------------------
# Limites de hilos y arranque del proceso
# ---------------------------------------------------------------------------
def apply_thread_limits(threads: int) -> None:
    """Acota los hilos de calculo del proceso (torch intra-op, OpenCV, OpenMP/BLAS).

    Con varias camaras infiriendo a la vez, dejar que cada llamada use todos los
    nucleos solo sobresuscribe la CPU. Las variables de entorno las exporta el
    manager antes de lanzar el proceso (para que las lean las librerias nativas al
    importarse); aqui se fijan los limites en tiempo de ejecucion.
    """
    threads = max(1, int(threads))
    for name in THREAD_ENV_VARS:
        os.environ.setdefault(name, str(threads))
    for name, value in OMP_ENV_DEFAULTS.items():
        os.environ.setdefault(name, value)
    try:
        import cv2
        cv2.setNumThreads(threads)
    except Exception:
        logger.exception('No se pudo limitar los hilos de OpenCV')
    try:
        import torch
        torch.set_num_threads(threads)
        # Solo se puede fijar una vez y antes de que haya trabajo paralelo.
        try:
            torch.set_num_interop_threads(1)
        except RuntimeError:
            logger.debug('torch.set_num_interop_threads ya estaba fijado')
    except Exception:
        logger.exception('No se pudo limitar los hilos de torch')
    logger.info('Hilos de calculo limitados a %d (torch/OpenCV/OpenMP)', threads)


def default_control_port(mode: str, shard: int = 0) -> int:
    from lpr.host_shards import control_port
    return control_port(int(settings.LPR_HOST_CONTROL_PORT_BASE), MODES, mode, shard)


def main(argv: Optional[list] = None) -> int:
    parser = argparse.ArgumentParser(prog='lpr.mode_host')
    parser.add_argument('--mode', required=True, choices=MODES)
    parser.add_argument('--port', type=int, default=None, help='puerto de control en loopback')
    parser.add_argument('--shard', type=int, default=0, help='proceso patente adicional (0 = el de por defecto)')
    args = parser.parse_args(argv)
    if args.shard < 0 or (args.shard > 0 and args.mode != 'patente'):
        parser.error('--shard solo aplica al modo patente y debe ser >= 0')

    token = os.environ.get(CONTROL_TOKEN_ENV, '')
    if not token:
        # Fail-closed: sin token cualquier proceso local podria registrar camaras.
        print(f'{CONTROL_TOKEN_ENV} no esta definido: no se arranca el canal de control', file=sys.stderr)
        return 2

    from lpr.utils.logging_setup import configure_logging
    # Un archivo por proceso por modo (`worker_host_<modo>.log`); el nombre del hilo
    # identifica la camara (`cam-<id>` / `frames-<id>_N`). Sin consola: el manager ya
    # redirige el stdout a un log de bootstrap acotado.
    # Un shard extra de patentes escribe su propio archivo (`worker_host_patente-1.log`).
    from lpr.host_shards import host_key
    configure_logging('worker', camera_id=f'host_{host_key(args.mode, args.shard)}', add_console=False,
                      include_thread=True)

    apply_thread_limits(inference_threads_for(args.mode))

    host = CameraHost(args.mode, default_session_factory, RestartPolicy.from_settings(),
                      stop_timeout_seconds=float(settings.LPR_HOST_STOP_TIMEOUT_SECONDS))
    port = args.port if args.port is not None else default_control_port(args.mode, args.shard)
    server = make_control_server(host, token, port)

    stop = threading.Event()

    def _on_signal(_signum: int, _frame: Any) -> None:
        stop.set()

    signal.signal(signal.SIGTERM, _on_signal)
    signal.signal(signal.SIGINT, _on_signal)

    server_thread = threading.Thread(target=server.serve_forever, name='host-control', daemon=True)
    server_thread.start()
    logger.info('Proceso por modo %s listo (pid %d, control en %s:%d)', args.mode, os.getpid(),
                CONTROL_BIND_ADDRESS, port)

    # `wait` con timeout: en Windows un wait sin timeout no deja pasar las senales.
    while not stop.wait(0.5):
        pass

    logger.info('Apagando el proceso por modo %s', args.mode)
    server.shutdown()
    host.shutdown()
    server.server_close()
    return 0


if __name__ == '__main__':
    sys.exit(main())
