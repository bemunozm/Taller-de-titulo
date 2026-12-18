import logging
import signal
import time
import re
import sys
import cv2
from typing import Optional
import concurrent.futures
import itertools
import threading
import numpy as np
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, List

from lpr.detector.yolo_detector import Detection
from lpr.utils.images import encode_evidence_b64, frame_to_pil
from lpr.utils.capture import failed_read_needs_reconnect, read_timed_out, reconnect_capture
from lpr.ocr.fast_ocr_adapter import FastPlateOCR
from lpr.processor.pipeline import (
    STATUS_SHAPE_REJECTED, VehicleStage, make_tracker, plate_stage, process_frame, vehicle_stage,
    wants_vehicle_tracking,
)
from lpr.processor.stage_pipeline import TwoStagePipeline
from lpr.processor.plate_tracker import EMIT_ON_LINE_CROSSING, PlateEmission
from lpr.processor.plate_search import make_plate_search
from lpr.processor.vehicle_tracker import VehicleTracker
from lpr.api.client import consumes_dedupe, fetch_camera_json, is_success, post_event, post_vehicle_crossing
from lpr.processor.vehicle_crossings import (
    WOKE_BEFORE_MARGIN_SECONDS, CrossingJob, VehicleCrossing, VehicleCrossingSender, VehicleCrossingTracker,
)
from lpr.utils.zones import polygons_to_pixels
from lpr.processor.rules import analyze_char_confidences
from lpr.settings import apply_camera_settings, settings
from lpr.utils.direction import DirectionLine
from lpr.utils.pii import mask_plate
from lpr.utils.rest_mode import (
    ChangeDetector, LatencyEstimator, MotionGate, RestController, catchup_frame_count, catchup_wait_budget,
    derive_substream_url, format_rest_report,
)
from lpr.utils.sampling import FrameScheduler
from lpr.utils.throughput import ThroughputMeter, format_report


# Campos de la config por cámara que se resumen en el log cuando cambian
# (nunca rtsp_url ni backend_url: llevan credenciales).
_LOGGED_CONFIG_FIELDS = (
    'action', 'direction', 'detector_imgsz', 'sample_fps', 'confirm_reads',
    'track_max_gap_seconds', 'min_crop_w', 'max_crop_w', 'min_crop_ratio', 'max_crop_ratio',
    'detection_blocked', 'direction_line', 'plate_rotation_deg', 'emit_on',
)
# Cambios que obligan a rehacer el `PlateTracker` (el resto de la config se lee por frame).
# `direction_line` NO está: el voto no depende de la línea; `process_frame` se la pasa
# al tracker por frame y este (y el VehicleTracker) descartan solo las trayectorias.
# `sample_fps` tampoco: no rehace el PlateTracker, solo reconfigura el `VehicleTracker`
# (`_ensure_vehicle_tracker`: mismo modelo, `track_buffer` nuevo). Rehacer el PlateTracker
# descarta sus pistas, también las confirmadas que esperaban dirección o asentamiento.
# `emit_on` SI esta: cambia cuando emite el tracker (al leer / al cruzar la linea) y no se lee por frame.
_TRACKER_FIELDS = ('confirm_reads', 'direction', 'track_max_gap_seconds', 'emit_on')
# Modo reposo: un hueco de reposo mayor se comprime a esto en el reloj del pipeline
# (los vehiculos estacionados en la zona conservan su id y no se vuelven a emitir).
REST_CLOCK_BRIDGE_SECONDS = 1.0
# Tope duro de la espera por el cuadro en curso al volcar cuadros del anillo (catch-up).
# La espera real la acota ademas el atraso del cursor respecto del anillo
# (`catchup_wait_budget`): nunca se bloquea a costa de quedarse atras del vivo.
REST_CATCHUP_WAIT_SECONDS = 3.0
# Latencia supuesta del pipeline mientras no hay ninguna medida (primer cuadro tras arrancar).
REST_CATCHUP_DEFAULT_LATENCY = 0.5
# La ventana idle no baja de este multiplo de (latencia del pipeline + intervalo de muestreo):
# la evidencia del HD llega una vez por cuadro procesado; con 2 se tolera un cuadro perdido.
REST_IDLE_LATENCY_FACTOR = 2.0
REST_IDLE_FLOOR_MAX_SECONDS = 60.0
# Aviso (limitado) de una camara `lineCrossing` sin seguimiento de vehiculos.
LINE_CROSSING_BLIND_WARN_SECONDS = 600.0
# Pipeline de dos etapas: espera maxima por el vaciado antes de rehacer el tracker en caliente
# (`_publish_config`) y al detener el worker. Pasado el tiempo se sigue igual: cada cuadro lleva SU
# (cfg, tracker), asi que un cuadro tardio nunca usa un tracker a medio reconstruir.
STAGES_DRAIN_SECONDS = 10.0
# Pipeline de dos etapas: espera maxima de V por la etapa P antes de reenlazar ids de vehiculos (ver
# `VehicleTracker.relink_barrier`): una patente emitida en el cuadro anterior debe estar marcada como consumida.
RELINK_BARRIER_SECONDS = 2.0


@dataclass
class _FrameJob:
    """Un cuadro admitido por el pipeline de dos etapas (entra a V y viaja hasta P)."""
    frame: np.ndarray
    now_ts: Optional[float]
    track_now: Optional[float]
    activation: Optional[int]
    key: int                    # llave de la medicion de latencia (`LatencyEstimator`)
    submitted_at: float         # time.perf_counter() al admitirlo
    lock_wait: float = 0.0      # espera de P por `_pipeline_lock` (un vaciado): no cuenta como latencia


@dataclass
class _FrameCarry:
    """Lo que V le entrega a P para ese cuadro: la foto de (cfg, tracker) tomada por V, asi las dos
    etapas ven la MISMA config aunque un refetch cambie `self.cfg` entre ambas."""
    now_ts: float
    clock_now: float
    cfg: Any
    tracker: Any
    vehicle_tracker: Optional[VehicleTracker]
    stage: VehicleStage
    current_boxes: Optional[List[Any]] = field(default=None)   # cajas vistas en ESTE cuadro (modo reposo)


class _RestRuntime:
    """Estado del bucle de reposo (lectores, compuertas de movimiento, controlador)."""

    def __init__(self, hd, sub, presence, controller, sub_gate, hd_gate, change):
        self.hd = hd
        self.sub = sub
        self.presence = presence
        self.controller = controller
        self.sub_gate = sub_gate
        self.hd_gate = hd_gate
        self.change = change
        self.stop = threading.Event()


class LprWorker:
    def __init__(self, cfg, detector, fast_ocr: Optional[FastPlateOCR]):
        # `base_cfg` es la config del env, INMUTABLE: `apply_camera_settings`
        # siempre fusiona sobre ella (no sobre la ya fusionada) para que una
        # clave que el backend deja de mandar vuelva al default del env.
        self.base_cfg = cfg
        self.cfg = cfg
        self.detector = detector
        self.fast_ocr = fast_ocr
        # seguimiento + voto por vehículo (reemplaza a `plate_sightings`)
        self.tracker = make_tracker(cfg)
        # Seguimiento de vehículos (ByteTrack) para el voto por vehículo y la dirección
        # por línea: UNA instancia por worker (el estado `persist` vive en el modelo),
        # creada perezosamente (con o sin línea). Si el modelo no carga queda
        # `available=False`: sin voto por vehículo y la dirección cae a los respaldos.
        self.vehicle_tracker: Optional[VehicleTracker] = None
        # Ultimo cuadro procesado: la imagen de evidencia de una emision que se
        # libera al detener el worker (`flush_pending`).
        self._last_frame: Optional[np.ndarray] = None
        # `cfg` y `tracker` se publican juntos bajo este lock: el frame en curso
        # toma una foto consistente de ambos y el refetch nunca deja a medias.
        self._runtime_lock = threading.Lock()
        self._enable_lpr: Optional[bool] = None
        self._settings_stop = threading.Event()
        self._settings_thread: Optional[threading.Thread] = None
        # Parada cooperativa del bucle de captura (`request_stop`): el proceso
        # compartido por modo (`lpr/mode_host.py`) aloja varias camaras como hilos
        # y no puede matar un hilo; el bucle comprueba esta marca en cada vuelta.
        self._stop_event = threading.Event()
        self.emitted_cache = {}
        # executor para procesar frames asincrónicamente y future de control
        max_workers = int(settings.LPR_MAX_WORKERS)
        # El prefijo identifica la camara en los logs cuando varias comparten proceso.
        thread_prefix = f"frames-{getattr(cfg, 'camera_id', 'cam')}"
        try:
            self.executor = concurrent.futures.ThreadPoolExecutor(
                max_workers=max_workers, thread_name_prefix=thread_prefix)
        except Exception:
            # fallback a un executor simple si ocurre algo
            self.executor = concurrent.futures.ThreadPoolExecutor(max_workers=1)
        self.processing_future = None
        # Exclusion mutua entre procesar un cuadro (`_process_frame`) y liberar los
        # pendientes (`flush_pending`): ambos mutan el `PlateTracker`. Orden de locks:
        # `_pipeline_lock` -> `_runtime_lock`; nunca se espera un future teniendolo.
        self._pipeline_lock = threading.Lock()
        # Latencia medida por cuadro (catch-up y piso de la ventana idle del modo reposo).
        # El primer cuadro paga la carga de modelos/redes: no entra a la media (el cuadro en
        # curso si cuenta en `effective()`, asi que un pipeline atascado sigue subiendo el piso).
        # Con dos etapas la muestra es de punta a punta (entrada a V -> fin de P, sin la espera por un
        # vaciado), y la llave de cada cuadro evita que las dos mediciones en vuelo se pisen.
        self._latency = LatencyEstimator(warmup_samples=1)
        # activacion del HD -> (tracker, `next_track_id` justo antes de su primer cuadro).
        # Solo se toca bajo `_pipeline_lock`.
        self._activation_first_id: dict = {}
        # Un solo hilo para liberar pendientes al volver a reposo SIN frenar el bucle
        # del sub-stream (`_rest_deactivate`); serializa los vaciados.
        self._flush_executor = concurrent.futures.ThreadPoolExecutor(
            max_workers=1, thread_name_prefix=f"flush-{getattr(cfg, 'camera_id', 'cam')}")
        self._flush_future: Optional[concurrent.futures.Future] = None
        # Modo reposo (None = bucle de captura normal).
        self._rest: Optional[_RestRuntime] = None
        self._rest_lock = threading.RLock()
        # Telemetría de fps efectivos (contadores baratos; un log cada 60 s).
        self._throughput = ThroughputMeter()
        # Busqueda de patentes por vehiculo (`LPR_PLATE_SEARCH`): None = zona completa, como siempre.
        self.plate_search = make_plate_search(settings)
        # Pipeline de dos etapas (`LPR_PIPELINE_STAGES`): None = un cuadro a la vez, como siempre. Los hilos
        # arrancan con el primer cuadro (un worker que nunca recibe cuadros no deja hilos).
        self._frame_keys = itertools.count(1)
        self._stages: Optional[TwoStagePipeline] = None
        if int(getattr(settings, 'LPR_PIPELINE_STAGES', 1)) == 2:
            self._stages = TwoStagePipeline(f"lpr-{getattr(cfg, 'camera_id', 'cam')}", self._stage_v, self._stage_p,
                                            self._on_stages_finished)
        # `lineCrossing`: ultimo estado reportado de descartes y ultimo aviso de tracker ciego.
        self._discard_report_state: tuple = (None, {})
        self._blind_warned_at: Optional[float] = None
        # Cruces de vehiculo (con o sin patente): ver `processor/vehicle_crossings.py`. El tracker lo escribe
        # solo la etapa V (o el hilo del cuadro en el modo secuencial); la etapa P lee `timing_of`.
        self._crossings = VehicleCrossingTracker(
            woke_before_seconds=float(settings.LPR_REST_RING_SECONDS) + WOKE_BEFORE_MARGIN_SECONDS)
        self._crossing_sender: Optional[VehicleCrossingSender] = None
        self._crossing_sender_lock = threading.Lock()
        # Ultimo despertar del modo reposo (epoch s) y diferencia reloj-de-pared - reloj-del-pipeline del
        # ultimo cuadro (el pipeline comprime los huecos del reposo): convierte `_Read.t` a hora real.
        self._woke_at: Optional[float] = None
        self._clock_offset = 0.0
        # Patente emitida por vehiculo (id canonico): un cruce posterior (o ya en cola) la lleva.
        self._plate_by_vehicle: dict = {}

    # ------------------------------------------------------------------
    # Config por cámara (lprSettings) con refetch en caliente
    # ------------------------------------------------------------------
    def _settings_path(self) -> str:
        # El LPR usa el id REAL de la cámara (el Guardián usa `<id>_guardia`).
        # `camera_id` pasó por el saneado de `build_worker_config`, que no altera
        # un UUID legítimo; el manager ya valida el id con `_CAMERA_ID_RE`.
        return f'/workers/cameras/{self.cfg.camera_id}/lpr-settings'

    def refresh_camera_settings(self) -> bool:
        """Un ciclo de pull: pide `lprSettings`, los fusiona sobre la base y
        publica la config nueva. Devuelve True si hubo respuesta válida.

        Ante cualquier fallo (red, 4xx/5xx, cuerpo inválido) CONSERVA la última
        config válida: nunca se cae a "sin zona" por un error transitorio. Si
        nunca hubo una, sigue vigente la base del env.
        """
        data = fetch_camera_json(self.base_cfg.backend_url, self._settings_path(), timeout=5)
        if data is None:
            logging.warning('No se pudo obtener lprSettings de %s: se conserva la config vigente',
                            self.base_cfg.camera_id)
            return False
        enable_lpr = data.get('enableLpr')
        if enable_lpr is False and self._enable_lpr is not False:
            # El manager NO detiene workers por cambios de BD (solo reconcilia al
            # arrancar); acá solo se deja constancia, no se auto-mata el proceso.
            logging.warning('El backend marca enableLpr=false para %s; el worker sigue activo '
                            'hasta que el manager lo detenga', self.base_cfg.camera_id)
        self._enable_lpr = enable_lpr if isinstance(enable_lpr, bool) else self._enable_lpr
        raw = data.get('lprSettings')
        # `previous=self.cfg`: una zona rota conserva la última válida (o, si nunca
        # hubo una, la cámara no detecta: fail-closed), nunca se ensancha al cuadro.
        new_cfg = apply_camera_settings(self.base_cfg, raw if isinstance(raw, dict) else None,
                                        previous=self.cfg)
        self._publish_config(new_cfg)
        return True

    def _publish_config(self, new_cfg) -> None:
        """Reemplazo atómico de `cfg` (y del tracker, solo si hace falta)."""
        old_cfg = self.cfg
        changed = [f for f in _LOGGED_CONFIG_FIELDS
                   if getattr(old_cfg, f, None) != getattr(new_cfg, f, None)]
        zone_changed = getattr(old_cfg, 'zone', None) != getattr(new_cfg, 'zone', None)
        if not changed and not zone_changed:
            return
        rebuild_tracker = any(getattr(old_cfg, f, None) != getattr(new_cfg, f, None)
                              for f in _TRACKER_FIELDS)
        new_tracker = make_tracker(new_cfg) if rebuild_tracker else None
        if (getattr(new_cfg, 'emit_on', 'read') == EMIT_ON_LINE_CROSSING
                and DirectionLine.from_settings(getattr(new_cfg, 'direction_line', None)) is None):
            # Solo llega aqui cuando la config CAMBIO (no en cada refetch): un aviso por cambio.
            logging.warning('Camara %s con emitOn=lineCrossing pero sin directionLine valida: '
                            'NO emitira patentes hasta recibir una linea (fail-closed)', new_cfg.camera_id)
        if new_tracker is not None and self._stages is not None:
            # Rehacer el tracker con cuadros en vuelo: se vacian ambas etapas (los cuadros ya admitidos
            # terminan, y emiten, con el tracker VIEJO) y no entra ninguno hasta el cambio.
            with self._stages.quiesce(STAGES_DRAIN_SECONDS) as drained:
                if not drained:
                    logging.warning('El pipeline de %s no se vacio a tiempo antes de rehacer el tracker; los '
                                    'cuadros en vuelo terminan con el tracker anterior', new_cfg.camera_id)
                self._swap_runtime(new_cfg, new_tracker)
        else:
            self._swap_runtime(new_cfg, new_tracker)
        summary = {f: getattr(new_cfg, f, None) for f in changed}
        if zone_changed:
            summary['zone_polygons'] = len(new_cfg.zone or [])
        logging.info('Config por cámara actualizada para %s: %s%s', new_cfg.camera_id, summary,
                     ' (tracker reiniciado)' if rebuild_tracker else '')

    def _swap_runtime(self, new_cfg, new_tracker) -> None:
        with self._runtime_lock:
            self.cfg = new_cfg
            if new_tracker is not None:
                self.tracker = new_tracker

    def start_settings_sync(self, interval: Optional[float] = None) -> None:
        """Pull inicial (síncrono, antes de abrir la captura) y refetch periódico
        en un hilo demonio que no bloquea el bucle de captura. Reusa
        `LPR_ZONES_REFETCH_SECONDS` como cadencia."""
        if self._settings_thread is not None:
            return
        period = float(interval if interval is not None else settings.LPR_ZONES_REFETCH_SECONDS)
        try:
            self.refresh_camera_settings()
        except Exception:
            logging.exception('Error inesperado obteniendo lprSettings al arrancar')

        def _loop():
            while not self._settings_stop.wait(period):
                try:
                    self.refresh_camera_settings()
                except Exception:
                    logging.exception('Error inesperado refrescando lprSettings')

        self._settings_thread = threading.Thread(target=_loop, name='lpr-settings-sync', daemon=True)
        self._settings_thread.start()

    def flush_pending(self, ended_activation: Optional[int] = None) -> int:
        """Emite las patentes ya CONFIRMADAS que esperaban su direccion. Al detener
        el worker no hay mas cuadros que las cierren: sin esto se perderian.
        Devuelve cuantas emitio.

        `ended_activation` (modo reposo): numero de la activacion del HD que termino. El
        vaciado corre en otro hilo y puede llegar DESPUES de que la camara se reactivo;
        solo cierra las pistas nacidas antes del primer cuadro de la activacion siguiente
        (`_activation_first_id`). Las pistas de esa activacion siguen esperando su
        direccion/asentamiento: cerrarlas aqui las emitiria con direccion de respaldo."""
        if self._stages is not None:
            # Dos etapas: que terminen TODOS los cuadros ya admitidos (en V, en la cola o en P).
            if not self._stages.drain(STAGES_DRAIN_SECONDS):
                logging.warning('El pipeline no se vacio a tiempo antes de liberar los pendientes')
        else:
            future = self.processing_future
            if future is not None:
                try:
                    future.result(timeout=10)  # que termine el cuadro en curso
                except Exception:
                    logging.exception('El cuadro en curso fallo antes de liberar los pendientes')
        # El lock deja a un cuadro que ya estaba en la cola del executor terminar de
        # tocar el tracker antes del vaciado (y viceversa); `flush()` es idempotente
        # (`_finalize` marca la pista), asi que dos vaciados no emiten dos veces.
        with self._pipeline_lock:
            with self._runtime_lock:
                tracker = self.tracker
            before_id = None
            if ended_activation is not None:
                boundary = self._activation_first_id.get(ended_activation + 1)
                if boundary is not None:
                    if boundary[0] is not tracker:
                        return 0   # el tracker se rehizo desde entonces: las pistas viejas ya no existen
                    before_id = boundary[1]
            pending = tracker.flush(before_id) if before_id is not None else tracker.flush()
            frame = self._last_frame
            if pending and frame is None:
                logging.warning('Hay %d patentes pendientes pero ningun cuadro de evidencia', len(pending))
                return 0
            for emission in pending:
                try:
                    self._handle_emission(frame, emission, time.time())
                except Exception:
                    logging.exception('No se pudo emitir una patente pendiente al detener')
            return len(pending)

    def request_stop(self) -> None:
        """Pide que `start_capture_loop` termine (liberando pendientes). Seguro desde
        otro hilo; el bucle sale tras el `cap.read()` en curso (acotado por el timeout
        de lectura del stream)."""
        self._stop_event.set()

    def start_capture_loop(self, cap):
        # SIGTERM (supervisor/manager) normalmente mata el proceso sin ejecutar
        # `finally`; se convierte en SystemExit para poder liberar los pendientes.
        try:
            signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
        except (ValueError, OSError):  # fuera del hilo principal
            pass
        self.start_settings_sync()
        sub_url = self._rest_substream_url()
        if sub_url is not None:
            started, cap = self._start_rest_loop(cap, sub_url)
            if started:
                return
        scheduler = FrameScheduler(1.0)  # el intervalo real se pasa en cada due()
        # Trackea la última lectura EXITOSA del stream (independiente del
        # throttle de poll_interval de abajo) para poder detectar un stream
        # "congelado" (ret=True nunca vuelve a fallar, pero tampoco entrega
        # frames nuevos) además de fallos explícitos de lectura.
        last_successful_read_ts = time.time()
        last_frame_sig = None
        consecutive_failures = 0
        max_failures = int(settings.LPR_STREAM_MAX_READ_FAILURES)
        stale_seconds = float(settings.LPR_STREAM_STALE_SECONDS)
        try:
            while not self._stop_event.is_set():
                read_started = time.time()
                ret, frame = cap.read()
                now = time.time()
                # Una lectura que agotó el timeout es una conexión muerta aunque diga ret=True.
                if not ret or read_timed_out(now - read_started):
                    consecutive_failures += 1
                    if ret:
                        logging.warning('La lectura agotó el timeout (%.1f s) - reconectando...', now - read_started)
                    else:
                        logging.warning('Frame no recibido (%d/%d) - reconectando...', consecutive_failures, max_failures)
                    if failed_read_needs_reconnect(
                            consecutive_failures, now - read_started, now - last_successful_read_ts):
                        cap = reconnect_capture(self.cfg.rtsp_url, cap)
                        if cap is None:
                            logging.error(
                                'No se pudo reconectar el stream RTSP tras varios intentos; '
                                'terminando proceso para que el supervisor lo reinicie limpio'
                            )
                            sys.exit(1)
                        consecutive_failures = 0
                        last_frame_sig = None
                        last_successful_read_ts = time.time()
                    time.sleep(1)
                    continue
                consecutive_failures = 0
                self._report_throughput()
                # Stream CONGELADO: un decoder caído puede seguir devolviendo
                # ret=True con el MISMO frame en buffer. Comparamos una firma
                # barata (muestra dispersa del frame): el ruido del sensor la
                # cambia en un stream vivo, pero es idéntica si está congelado.
                # Solo un frame NUEVO refresca el reloj de "stale".
                try:
                    sig = frame[::32, ::32].tobytes()
                except Exception:
                    sig = None
                prev_sig = last_frame_sig
                if sig is None or sig != last_frame_sig:
                    last_frame_sig = sig
                    last_successful_read_ts = now
                elif (now - last_successful_read_ts) > stale_seconds:
                    logging.warning('Stream congelado (%.0fs sin frames nuevos) - reconectando...',
                                    now - last_successful_read_ts)
                    cap = reconnect_capture(self.cfg.rtsp_url, cap)
                    if cap is None:
                        logging.error('No se pudo reconectar el stream congelado; terminando proceso '
                                      'para que el supervisor lo reinicie limpio')
                        sys.exit(1)
                    last_frame_sig = None
                    last_successful_read_ts = time.time()
                    continue
                # Deadline schedule (no reloj reseteado a `now`); lee el intervalo en
                # cada cuadro para respetar cambios de sample_fps en caliente.
                # Sin sleep: cap.read() bloquea hasta el siguiente cuadro; solo un
                # decoder congelado (cuadro igual, devuelve al instante) cede CPU.
                if not scheduler.due(now, self.cfg.poll_interval):
                    if sig is not None and sig == prev_sig:
                        time.sleep(0.005)
                    continue
                self.submit_frame(frame)
        finally:
            self._settings_stop.set()
            try:
                self.flush_pending()
            except Exception:
                logging.exception('Error liberando las patentes pendientes')
            self._close_stages()
            try:
                self.executor.shutdown(wait=False)
            except Exception:
                pass

    def _close_stages(self) -> None:
        """Detiene los hilos del pipeline de dos etapas (despues del vaciado final)."""
        if self._stages is not None:
            try:
                self._stages.close(STAGES_DRAIN_SECONDS)
            except Exception:
                logging.exception('Error deteniendo el pipeline de dos etapas')
        sender = self._crossing_sender
        if sender is not None:
            try:
                sender.stop(STAGES_DRAIN_SECONDS)
            except Exception:
                logging.exception('Error deteniendo el envio de cruces de vehiculo')

    # ------------------------------------------------------------------
    # Modo reposo (LPR_REST_MODE): HD solo mientras pasa un vehiculo
    # ------------------------------------------------------------------
    def _rest_substream_url(self) -> Optional[str]:
        """URL del sub-stream si el modo reposo esta pedido Y es posible; si no,
        None (y se corre el bucle de siempre, sin cambios)."""
        if not bool(getattr(settings, 'LPR_REST_MODE', False)):
            return None
        # El sub-stream explicito (lo manda el backend cuando el worker lee del MediaMTX
        # central, donde la URL ya no termina en "-hd") manda; si no viene, se deriva.
        url = getattr(self.cfg, 'sub_rtsp_url', None) or derive_substream_url(getattr(self.cfg, 'rtsp_url', None))
        if url is None:
            logging.warning('LPR_REST_MODE activo pero no hay sub-stream (ni explicito ni derivable de una URL '
                            'que termine en "-hd"): se usa el bucle de captura normal')
            return None
        from lpr.utils.stream_reader import av_available
        if not av_available():
            logging.warning('LPR_REST_MODE activo pero PyAV no esta instalado: se usa el bucle de captura normal')
            return None
        return url

    def _start_rest_loop(self, cap, sub_url: str):
        """Bucle de reposo. Devuelve `(True, cap)` cuando termina; `(False, cap)` si no
        pudo arrancar, con una captura cv2 lista para el bucle normal (la original si
        no se llego a soltar, o una reabierta). H3: si la PRIMERA apertura del sub-stream
        o del HD falla (p. ej. 400 por maxReaders) se vuelve al bucle normal; una caida
        posterior sigue con reconexion/backoff y exit(1)."""
        from lpr.processor.vehicle_presence import VehicleBoxDetector
        from lpr.utils.stream_reader import StreamReader

        cfg = self.cfg
        presence = VehicleBoxDetector(model_ref=settings.LPR_VEHICLE_MODEL or None,
                                      device=getattr(cfg, 'device', None))
        if not presence.available:
            logging.error('Modo reposo sin modelo de vehiculos: se usa el bucle de captura normal')
            return False, cap
        open_s = float(settings.LPR_STREAM_OPEN_TIMEOUT_MS) / 1000.0
        attempts = int(settings.LPR_STREAM_RECONNECT_MAX_ATTEMPTS)
        backoff = float(settings.LPR_STREAM_RECONNECT_BACKOFF_SECONDS)
        common = dict(open_timeout_s=open_s,
                      read_timeout_s=float(settings.LPR_STREAM_READ_TIMEOUT_MS) / 1000.0,
                      max_attempts=attempts, backoff_seconds=backoff)
        first_open_wait = attempts * (open_s + backoff * 2) + 5.0
        sub = StreamReader('sub', sub_url, ring_seconds=3.0, ring_bytes=16 * 1024 * 1024, decode_threads=1,
                           **common)
        sub.start()
        if not sub.wait_first_packet(first_open_wait):
            sub.stop()
            logging.warning('Modo reposo: no se pudo abrir el sub-stream de %s; se usa el bucle de captura '
                            'normal (la captura HD original sigue abierta)', cfg.camera_id)
            return False, cap
        try:
            cap.release()  # el relay limita lectores por ruta: se libera el cv2 antes de abrir PyAV
        except Exception:
            pass
        hd = StreamReader('hd', cfg.rtsp_url, ring_seconds=float(settings.LPR_REST_RING_SECONDS),
                          decode_threads=int(settings.LPR_REST_HD_DECODE_THREADS), **common)
        hd.start()
        if not hd.wait_first_packet(first_open_wait):
            hd.stop()
            sub.stop()
            logging.warning('Modo reposo: no se pudo abrir el stream HD de %s (maxReaders u otro error); se '
                            'vuelve al bucle de captura normal reabriendo cv2', cfg.camera_id)
            from lpr.utils.capture import reconnect_capture as _reopen
            new_cap = _reopen(cfg.rtsp_url, None)
            if new_cap is None:
                logging.error('No se pudo reabrir la captura HD tras el fallo del modo reposo; terminando '
                              'proceso para que el supervisor lo reinicie limpio')
                sys.exit(1)
            return False, new_cap
        controller = RestController(float(settings.LPR_REST_IDLE_SECONDS), self._rest_activate,
                                    self._rest_deactivate,
                                    max_hold_seconds=float(settings.LPR_REST_MAX_ACTIVE_SECONDS))
        rt = _RestRuntime(hd, sub, presence, controller, MotionGate(getattr(cfg, 'zone', None)),
                          MotionGate(getattr(cfg, 'zone', None)), ChangeDetector(getattr(cfg, 'zone', None)))
        self._rest = rt
        logging.info('Modo reposo activo para %s (sub-stream derivado, idle=%.1fs, tope de presencia=%.0fs, '
                     'anillo=%.1fs, hilos decode HD=%d)', cfg.camera_id, settings.LPR_REST_IDLE_SECONDS,
                     settings.LPR_REST_MAX_ACTIVE_SECONDS, settings.LPR_REST_RING_SECONDS,
                     settings.LPR_REST_HD_DECODE_THREADS)
        sub.activate()
        hd_thread = threading.Thread(target=self._rest_hd_loop, args=(rt,), name='lpr-rest-hd', daemon=True)
        hd_thread.start()
        try:
            self._rest_sub_loop(rt)
        finally:
            rt.stop.set()
            self._settings_stop.set()
            # H1: el hilo HD deja de decodificar ANTES de cerrar los lectores
            hd_thread.join(timeout=REST_CATCHUP_WAIT_SECONDS + 2.0)
            hd.stop()
            sub.stop()
            # Un vaciado en segundo plano (`_rest_deactivate`) puede estar en curso: se espera
            # antes del vaciado final para no pisarlo (de todos modos es idempotente).
            self._flush_executor.shutdown(wait=True)
            try:
                self.flush_pending()
            except Exception:
                logging.exception('Error liberando las patentes pendientes')
            self._close_stages()
            try:
                self.executor.shutdown(wait=False)
            except Exception:
                pass
        return True, cap

    def _rest_activate(self) -> None:
        self._woke_at = time.time()   # el despertar que cubre a los vehiculos que nazcan ahora
        with self._rest_lock:
            self._rest.hd.activate()
        logging.info('Reposo -> ACTIVO (%s): vehiculo en movimiento en la zona', self.cfg.camera_id)

    def _rest_deactivate(self) -> None:
        """Vuelta a reposo. Corre en el hilo del sub-stream (callback de `tick`), asi que
        NO debe bloquear: solo detiene el decode del HD (instantaneo) y deja la
        liberacion de pendientes a un hilo aparte. `flush_pending` espera al cuadro en
        curso (hasta 10 s) y emite por HTTP: hacerlo aqui congelaba la deteccion de
        movimiento y, via `_rest_lock`, tambien el HD."""
        rt = self._rest
        with self._rest_lock:
            ended = getattr(rt.hd, 'activation', None)   # la activacion que termina
            rt.hd.deactivate()
        reason = getattr(getattr(rt, 'controller', None), 'last_reason', None)
        logging.info('ACTIVO -> reposo (%s%s): liberando patentes pendientes en segundo plano',
                     self.cfg.camera_id, f', {reason}' if reason else '')
        self._flush_future = self._flush_executor.submit(self._flush_after_deactivate, ended)

    def _flush_after_deactivate(self, ended_activation: Optional[int] = None) -> None:
        try:
            emitted = self.flush_pending(ended_activation)
        except Exception:
            logging.exception('Error liberando las patentes pendientes al volver a reposo')
            return
        logging.info('Reposo (%s): %d patentes pendientes liberadas', self.cfg.camera_id, emitted)

    def _rest_idle_floor(self) -> float:
        """Piso de la ventana idle: `REST_IDLE_LATENCY_FACTOR` x (latencia del pipeline +
        intervalo de muestreo). La evidencia del HD (`touch`/`hold`) solo llega cuando un
        cuadro TERMINA de procesarse, o sea cada ~latencia + intervalo; una ventana mas
        corta duerme la camara entre dos cuadros con el auto aun en la zona."""
        latency = self._latency.effective()
        if latency is None:
            return 0.0
        poll = float(getattr(self.cfg, 'poll_interval', 0.0) or 0.0)
        return min(REST_IDLE_FLOOR_MAX_SECONDS, REST_IDLE_LATENCY_FACTOR * (latency + poll))

    def _report_rest(self, rt: _RestRuntime) -> None:
        # Fps efectivo contra el `sample_fps` real, medido solo sobre el tiempo ACTIVO:
        # en reposo no se ofrecen cuadros y eso no es un deficit.
        report = self._throughput.poll(getattr(self.cfg, 'sample_fps', 0.0),
                                       active_total=rt.controller.active_seconds())
        if report is not None:
            self._log_throughput(report, quiet=(report.offered == 0 and not report.active_seconds))
        window = rt.controller.poll_window()
        if window is not None:
            logging.info('%s', format_rest_report(window))

    def _rest_sub_loop(self, rt: _RestRuntime) -> None:
        """Hilo principal: decodifica el sub-stream, chequea presencia y maneja el estado."""
        sched = FrameScheduler(1.0)
        interval = 1.0 / float(settings.LPR_REST_SUB_FPS)
        stale_seconds = float(settings.LPR_STREAM_STALE_SECONDS)
        last_sig = None
        last_change = time.time()
        errors = 0
        last_error_log = 0.0
        while not self._stop_event.is_set():
            if rt.hd.failed or rt.sub.failed:
                logging.error('No se pudo reconectar el stream RTSP (%s) tras varios intentos; terminando '
                              'proceso para que el supervisor lo reinicie limpio',
                              'HD' if rt.hd.failed else 'sub-stream')
                sys.exit(1)
            frames = rt.sub.next_frames(0.5)
            rt.controller.set_idle_floor(self._rest_idle_floor())
            rt.controller.tick()
            self._report_rest(rt)
            for fr in frames:
                rt.controller.sub_decoded += 1
                try:
                    if not sched.due(fr.ts, interval):
                        continue
                    image = fr.bgr()
                    now = time.time()
                    try:
                        sig = image[::16, ::16].tobytes()
                    except Exception:
                        sig = None
                    if sig is None or sig != last_sig:
                        last_sig, last_change = sig, now
                    elif now - last_change > stale_seconds:
                        logging.warning('Sub-stream congelado (%.0fs sin cuadros nuevos) - reconectando...',
                                        now - last_change)
                        rt.sub.request_reconnect()
                        last_change = now
                        continue
                    cfg = self.cfg
                    if getattr(cfg, 'detection_blocked', False):
                        moving = False  # fail-closed igual que la deteccion de patentes
                    else:
                        h, w = image.shape[:2]
                        rt.sub_gate.set_zone(getattr(cfg, 'zone', None))
                        rt.change.set_zone(getattr(cfg, 'zone', None))
                        # Escena quieta: sin YOLO (se refresca cada `refresh_seconds`).
                        moving = (rt.sub_gate.update(rt.presence.detect(image), w, h, fr.ts)
                                  if rt.change.should_detect(image, fr.ts) else False)
                        # Red de seguridad: cambio grande y sostenido aunque YOLO no vea cajas.
                        moving = moving or rt.change.sustained_change
                    rt.controller.observe(moving)
                except Exception:
                    errors += 1
                    if time.time() - last_error_log > 30.0:
                        last_error_log = time.time()
                        logging.exception('Error en el chequeo de presencia del sub-stream (%d errores)', errors)

    def _rest_hd_loop(self, rt: _RestRuntime) -> None:
        """Hilo del HD: mientras esta activo decodifica (desde el ultimo keyframe) y
        muestrea POR TIMESTAMP con el `FrameScheduler` de siempre."""
        sched = FrameScheduler(1.0)
        activation = 0
        last_ts: Optional[float] = None
        skipped = 0.0
        cut_ts: Optional[float] = None    # catch-up: los cuadros anteriores a esta hora no se procesan
        while not rt.stop.is_set():
            try:
                frames = rt.hd.next_frames(0.5)
                for fr in frames:
                    if rt.stop.is_set():
                        break
                    rt.controller.hd_decoded += 1
                    # H6: el lock solo cubre chequeo/estado; el submit (que puede
                    # esperar en el catch-up) va FUERA para no frenar a
                    # `_rest_deactivate` ni a la activacion.
                    with self._rest_lock:
                        if not rt.hd.active:
                            break
                        poll = float(self.cfg.poll_interval)
                        if fr.activation != activation:
                            activation = fr.activation
                            sched = FrameScheduler(1.0)
                            cut_ts = self._plan_catchup(rt, fr, poll) if fr.catchup else None
                        if last_ts is not None and fr.ts <= last_ts:
                            continue  # ya analizado en la activacion anterior
                        if not sched.due(fr.ts, poll):
                            continue
                        if fr.catchup and cut_ts is not None and fr.ts < cut_ts:
                            continue  # no alcanza el presupuesto: se priorizan los mas recientes
                        bridge = max(REST_CLOCK_BRIDGE_SECONDS, 2.0 * poll)   # H8
                        if last_ts is not None and fr.ts - last_ts > bridge:
                            skipped += fr.ts - last_ts - bridge
                        last_ts = fr.ts
                        track_now = fr.ts - skipped
                    wait = self._catchup_wait(rt, fr) if fr.catchup else None
                    # La conversion YUV->BGR (1080p) la hace `submit_frame` solo si el
                    # cuadro se va a procesar (no si se descarta por ocupado).
                    self.submit_frame(self._lazy_image(rt, fr), now_ts=fr.ts, track_now=track_now,
                                      block=bool(wait), max_wait=wait, activation=fr.activation)
            except Exception:
                logging.exception('Error en el hilo HD del modo reposo')
                time.sleep(0.5)

    def _plan_catchup(self, rt: _RestRuntime, fr, poll: float) -> Optional[float]:
        """Plan del catch-up de una activacion (primer cuadro del anillo): hora desde la
        que se procesan los cuadros previos a la activacion. El objetivo es no perder los
        primeros cuadros del vehiculo, pero nunca a costa de quedarse atras del vivo:
        cada cuadro del catch-up tras el primero espera una latencia del pipeline, y el
        presupuesto total de espera es lo que le queda al anillo antes de recortar el GOP
        del cursor (`catchup_wait_budget`). Si no alcanza para todos, se procesan los MAS
        RECIENTES (la patente se lee mejor cerca de la camara). Devuelve None = todos."""
        head_ts = getattr(rt.hd, 'activation_head_ts', None)
        if head_ts is None:
            return None
        ring_s = float(getattr(rt.hd, 'ring_seconds', None) or settings.LPR_REST_RING_SECONDS)
        budget = catchup_wait_budget(head_ts - fr.ts, ring_s, float('inf'))
        latency = self._latency.ema
        count = catchup_frame_count(budget, latency, REST_CATCHUP_DEFAULT_LATENCY)
        cut_ts = head_ts - count * poll
        if cut_ts > fr.ts:
            logging.info('Catch-up acotado (%s): se procesan los ultimos %d cuadros (%.1fs de %.1fs del '
                         'anillo); presupuesto de espera %.1fs, latencia del pipeline %s',
                         self.cfg.camera_id, count, head_ts - cut_ts, head_ts - fr.ts, budget,
                         'sin medir' if latency is None else f'{latency:.2f}s')
        return cut_ts

    def _catchup_wait(self, rt: _RestRuntime, fr) -> float:
        """Espera maxima por el cuadro en curso para enviar un cuadro del catch-up. Se
        recalcula con el atraso REAL del cursor (borde vivo del anillo menos la hora del
        cuadro): cada segundo bloqueado aumenta el atraso, asi que la suma de esperas
        no puede llevar al cursor al borde del anillo (`RingOverrun`). 0 = no bloquear."""
        newest = getattr(rt.hd, 'newest_ts', None)
        if not callable(newest):
            return REST_CATCHUP_WAIT_SECONDS
        newest_ts = newest()
        lag = 0.0 if newest_ts is None else max(0.0, newest_ts - fr.ts)
        ring_s = float(getattr(rt.hd, 'ring_seconds', None) or settings.LPR_REST_RING_SECONDS)
        return catchup_wait_budget(lag, ring_s, REST_CATCHUP_WAIT_SECONDS)

    @staticmethod
    def _lazy_image(rt: _RestRuntime, fr):
        """Conversion perezosa del cuadro para `submit_frame`. Devuelve None (cancela) si
        el HD se desactivo, o paso a otra activacion, mientras se convertia: ese cuadro
        ya no debe procesarse (el vaciado de pendientes ya corrio o va a correr)."""
        activation = fr.activation

        def convert():
            image = fr.bgr()
            hd = rt.hd
            if not hd.active or getattr(hd, 'activation', activation) != activation:
                return None
            return image

        return convert

    def _rest_hd_motion(self, vehicle_tracker, frame: np.ndarray, track_now: float,
                        plate_tracker=None, boxes: Optional[List[Any]] = None) -> None:
        """Evidencia del HD para el modo reposo. MOVIMIENTO (`touch`): el seguimiento de
        vehiculos ve uno moviendose dentro de la zona. PRESENCIA (`hold`): hay un vehiculo
        en la zona aunque este quieto, o pistas de patente abiertas; prolonga el periodo
        activo hasta `LPR_REST_MAX_ACTIVE_SECONDS` desde el ultimo movimiento.

        `boxes` (pipeline de dos etapas): las cajas que la etapa V vio en ESTE cuadro; la etapa P corre
        cuando V ya puede estar en el cuadro siguiente, y `vehicle_tracker.current(track_now)` ya no
        devolveria las de este."""
        rt = getattr(self, '_rest', None)
        if rt is None:
            return
        present = False
        if vehicle_tracker is not None and getattr(vehicle_tracker, 'available', False):
            h, w = frame.shape[:2]
            rt.hd_gate.set_zone(getattr(self.cfg, 'zone', None))
            if boxes is None:
                boxes = [box for _tid, box in vehicle_tracker.current(track_now)]
            if rt.hd_gate.update(boxes, w, h, track_now):
                rt.controller.touch()
            # Presencia (aunque este QUIETO): un auto esperando que abra el porton ya no
            # se mueve, pero su patente puede no estar confirmada todavia.
            present = rt.hd_gate.present(boxes, w, h)
        if not present and plate_tracker is not None and getattr(plate_tracker, 'unresolved_tracks', 0) > 0:
            # Pistas de patente SIN emitir (lecturas sin confirmar, o confirmadas esperando
            # la direccion): las ya emitidas no cuentan aunque su vehiculo siga vivo.
            present = True
        if present:
            rt.controller.hold()

    def _on_frame_done(self, fut):
        """Hace visible cualquier excepción del pipeline.

        Sin este callback, un future descartado se traga la excepción en
        silencio: es el bug estructural que ocultó los fallos del worker
        durante meses (el manejador anterior era código muerto).
        """
        self._throughput.processed()
        try:
            fut.result()
        except Exception:
            logging.exception('Error procesando frame en el worker LPR')

    def _report_throughput(self) -> None:
        """Una línea cada 60 s: cuadros ofrecidos / procesados / descartados por
        ocupado y fps efectivo vs `sample_fps` (WARNING bajo el 80 %)."""
        report = self._throughput.poll(getattr(self.cfg, 'sample_fps', 0.0))
        if report is not None:
            self._log_throughput(report)

    def _log_plate_search(self) -> None:
        """Resumen de la busqueda de patentes por vehiculo/shadow de la ventana (solo si hubo datos)."""
        search = getattr(self, 'plate_search', None)
        if search is None:
            return
        line = search.summary(str(getattr(self.cfg, 'camera_id', '?')))
        if line:
            logging.info('%s', line)

    def _log_line_crossing_counters(self) -> None:
        """Camara `lineCrossing`: descartes de la ventana (y acumulados) por motivo, siempre
        visibles junto al throughput: sin esto una camara muda (linea mal puesta, zona que no
        cubre la linea) no deja rastro. Un tracker nuevo (config en caliente) reinicia la cuenta."""
        with self._runtime_lock:
            tracker = self.tracker
        if not getattr(tracker, 'require_line_crossing', False):
            return
        totals = dict(tracker.discarded_by_reason)
        prev_tracker, prev = self._discard_report_state
        if prev_tracker is not tracker:
            prev = {}
        window = {k: v - prev.get(k, 0) for k, v in totals.items() if v - prev.get(k, 0) > 0}
        self._discard_report_state = (tracker, totals)
        logging.info('Emision por cruce de linea (%s): descartadas en la ventana=%d %s | acumuladas=%d %s',
                     getattr(self.cfg, 'camera_id', '?'), sum(window.values()), window or '',
                     tracker.discarded_no_crossing, totals or '')

    def _warn_line_crossing_blind(self, cfg, vehicle_tracker, now: Optional[float] = None) -> None:
        """`lineCrossing` sin tracker de vehiculos disponible no puede emitir NUNCA (sin
        trayectorias no hay cruce): aviso con limite de frecuencia para no inundar el log."""
        if getattr(cfg, 'emit_on', 'read') != EMIT_ON_LINE_CROSSING:
            return
        if vehicle_tracker is not None and getattr(vehicle_tracker, 'available', False):
            return
        t = time.monotonic() if now is None else now
        last = self._blind_warned_at
        if last is not None and t - last < LINE_CROSSING_BLIND_WARN_SECONDS:
            return
        self._blind_warned_at = t
        logging.warning('Camara %s con emitOn=lineCrossing pero el seguimiento de vehiculos NO esta '
                        'disponible (modelo sin cargar): no emitira patentes hasta que cargue',
                        getattr(cfg, 'camera_id', '?'))

    def _log_throughput(self, report, quiet: bool = False) -> None:
        sender = self._crossing_sender
        if sender is not None and (sender.failed or sender.dropped):
            logging.warning('%s', sender.summary())
        self._log_plate_search()
        self._log_line_crossing_counters()
        if report.low:
            logging.warning('%s - BAJO el 80%% de lo configurado: el voto pierde lecturas '
                            '(contención de GPU/CPU)', format_report(report))
        elif quiet:
            logging.debug('%s', format_report(report))   # reposo sin actividad: nada que informar
        else:
            logging.info('%s', format_report(report))

    def submit_frame(self, frame, now_ts: Optional[float] = None,
                     track_now: Optional[float] = None, block: bool = False,
                     max_wait: Optional[float] = None, activation: Optional[int] = None):
        """`now_ts`/`track_now` (modo reposo): hora del cuadro y hora del reloj del
        pipeline. `block`: cuadros del anillo (catch-up) esperan al anterior en vez
        de descartarse, para no perder el inicio del paso; la espera esta acotada por
        `max_wait` (por defecto `REST_CATCHUP_WAIT_SECONDS`).

        `frame` puede ser un callable que devuelve el ndarray (o None para cancelar): se
        invoca SOLO cuando el cuadro se va a procesar, para no pagar la conversion
        YUV->BGR 1080p de un cuadro que se descartaria por ocupado. Solo el hilo de
        captura/HD llama a este metodo, asi que `processing_future` no puede pasar de
        libre a ocupado entre la decision y el `submit`.

        Con dos etapas (`LPR_PIPELINE_STAGES=2`) "ocupado" es: la etapa V sigue con el cuadro anterior, la
        cola entre V y P esta llena, o hay una pausa (`_publish_config`). `block` espera a que se libere."""
        if self._stages is not None:
            return self._submit_staged(frame, now_ts, track_now, block, max_wait, activation)
        busy = self.processing_future is not None and not self.processing_future.done()
        if busy:
            if not block:
                self._throughput.offered()
                self._throughput.dropped()
                return
            wait = REST_CATCHUP_WAIT_SECONDS if max_wait is None else max(0.0, float(max_wait))
            try:
                self.processing_future.result(timeout=wait)
            except concurrent.futures.TimeoutError:
                self._throughput.offered()
                self._throughput.dropped()
                return
            except Exception:
                pass  # el callback `_on_frame_done` ya lo registra
        if callable(frame):
            frame = frame()
            if frame is None:
                return  # cancelado al convertir (se desactivo el HD): no se ofrecio
        self._throughput.offered()
        if now_ts is None and track_now is None:
            fut = self.executor.submit(self._process_frame, frame)
        elif activation is None:
            fut = self.executor.submit(self._process_frame, frame, now_ts, track_now)
        else:
            fut = self.executor.submit(self._process_frame, frame, now_ts, track_now, activation=activation)
        fut.add_done_callback(self._on_frame_done)
        self.processing_future = fut

    def _submit_staged(self, frame, now_ts: Optional[float], track_now: Optional[float], block: bool,
                       max_wait: Optional[float], activation: Optional[int]) -> None:
        wait = 0.0
        if block:
            wait = REST_CATCHUP_WAIT_SECONDS if max_wait is None else max(0.0, float(max_wait))
        if not self._stages.admit(block=block, max_wait=wait):
            self._throughput.offered()
            self._throughput.dropped()
            return
        try:
            if callable(frame):
                frame = frame()
        except BaseException:
            self._stages.cancel()
            raise
        if frame is None:
            self._stages.cancel()
            return  # cancelado al convertir (se desactivo el HD): no se ofrecio
        self._throughput.offered()
        job = _FrameJob(frame, now_ts, track_now, activation, key=next(self._frame_keys),
                        submitted_at=time.perf_counter())
        self._latency.start(job.key)
        self._stages.start(job)

    def _on_stages_finished(self, job: _FrameJob, failed: Optional[str]) -> None:
        """Cierre de un cuadro del pipeline de dos etapas (exito, error en V o P, o perdido al parar)."""
        self._throughput.processed()
        if failed in ('V', 'stop'):
            self._latency.discard(job.key)
        else:
            self._latency.finish(job.key, exclude=job.lock_wait)

    def _stage_v(self, job: _FrameJob) -> _FrameCarry:
        """Etapa V (hilo propio): foto de (cfg, tracker), seguimiento de vehiculos y sus cajas. Es el unico
        hilo que toca el `VehicleTracker` (salvo `mark_consumed`, que lo protege con su lock)."""
        now_ts = time.time() if job.now_ts is None else job.now_ts
        clock_now = now_ts if job.track_now is None else job.track_now
        with self._runtime_lock:
            cfg, tracker = self.cfg, self.tracker
        vehicle_tracker = self._ensure_vehicle_tracker(cfg)
        self._warn_line_crossing_blind(cfg, vehicle_tracker)
        stage = vehicle_stage(job.frame, cfg, vehicle_tracker, clock_now)
        self._observe_crossings(cfg, vehicle_tracker, job.frame, stage.vehicles, stage.paths, now_ts)
        current_boxes = None
        if getattr(self, '_rest', None) is not None and vehicle_tracker is not None \
                and getattr(vehicle_tracker, 'available', False):
            current_boxes = [box for _tid, box in vehicle_tracker.current(clock_now)]
        return _FrameCarry(now_ts, clock_now, cfg, tracker, vehicle_tracker, stage, current_boxes)

    def _stage_p(self, job: _FrameJob, carry: _FrameCarry) -> None:
        """Etapa P (hilo propio): patentes + OCR + voto + emision, en exclusion mutua con `flush_pending`."""
        waiting_since = time.monotonic()
        with self._pipeline_lock:
            job.lock_wait = time.monotonic() - waiting_since
            frame, tracker = job.frame, carry.tracker
            self._last_frame = frame
            self._clock_offset = carry.now_ts - carry.clock_now
            self._prune_state(carry.now_ts)
            self._note_activation(job.activation, tracker)
            reads, emissions = plate_stage(
                carry.stage, self.detector, self.fast_ocr, carry.cfg, tracker, carry.clock_now,
                save_only_on_plate=bool(settings.LPR_SAVE_ONLY_ON_PLATE),
                vehicle_tracker=carry.vehicle_tracker,
                plate_search=self.plate_search,
            )
            if getattr(self, '_rest', None) is not None:
                self._rest_hd_motion(carry.vehicle_tracker, frame, carry.clock_now, tracker,
                                     boxes=carry.current_boxes)
            self._log_reads(reads)
            for emission in emissions:
                self._handle_emission(frame, emission, carry.now_ts)

    def _note_activation(self, activation: Optional[int], tracker) -> None:
        if activation is not None and activation not in self._activation_first_id:
            # Primer cuadro de esta activacion: las pistas que nazcan de aqui en adelante son suyas.
            self._activation_first_id[activation] = (tracker, tracker.next_track_id)
            for old in [k for k in self._activation_first_id if k < activation - 3]:
                del self._activation_first_id[old]

    @staticmethod
    def _log_reads(reads) -> None:
        for read in reads:
            if read.status == STATUS_SHAPE_REJECTED:
                logging.debug('Crop descartado por tamaño/forma (w=%d h=%d ratio=%.2f)',
                              read.crop_w, read.crop_h, read.crop_ratio)
            else:
                logging.debug('Detección: conf=%.2f | OCR: "%s" conf=%.2f | patente=%s (%s)',
                              read.det_conf, mask_plate(read.raw_text), read.ocr_conf,
                              mask_plate(read.plate), read.status)

    # ------------------------------------------------------------------
    # Cruces de vehiculo (con o sin patente) y tiempos del vehiculo
    # ------------------------------------------------------------------
    def _observe_crossings_sequential(self, cfg, vehicle_tracker, frame: np.ndarray, clock_now: float,
                                      now_ts: float) -> None:
        """Modo de un cuadro a la vez: los vehiculos y trayectorias salen del `VehicleTracker` ya actualizado."""
        self._clock_offset = now_ts - clock_now
        if vehicle_tracker is None or not getattr(vehicle_tracker, 'available', False):
            return
        try:
            snapshot = getattr(vehicle_tracker, 'paths_snapshot', None) or vehicle_tracker.paths
            vehicles, paths = vehicle_tracker.current(clock_now), snapshot()
        except Exception:
            logging.exception('No se pudieron leer los vehiculos del cuadro para los cruces')
            return
        self._observe_crossings(cfg, vehicle_tracker, frame, vehicles, paths, now_ts)

    def _observe_crossings(self, cfg, vehicle_tracker, frame: np.ndarray, vehicles, paths, now_ts: float) -> None:
        """Evalua los cruces del cuadro y encola los nuevos. NUNCA lanza ni bloquea: un fallo aqui no puede
        costar una patente (ni abrir/no abrir el porton)."""
        if (vehicle_tracker is None or not getattr(vehicle_tracker, 'available', False) or not vehicles
                or getattr(cfg, 'detection_blocked', False)):
            return
        try:
            h, w = frame.shape[:2]
            zone = getattr(cfg, 'zone', None)
            polygons = polygons_to_pixels(zone, w, h) if zone else []
            line = DirectionLine.from_settings(getattr(cfg, 'direction_line', None))
            crossings = self._crossings.update(vehicles, paths, line, (w, h), polygons, now_ts, self._woke_at)
            if not crossings or not bool(settings.LPR_EMIT_VEHICLE_CROSSINGS):
                return
            for crossing in crossings:
                self._submit_crossing(frame, crossing)
        except Exception:
            logging.exception('Error evaluando los cruces de vehiculo')

    def _ensure_crossing_sender(self) -> VehicleCrossingSender:
        sender = self._crossing_sender
        if sender is None:
            with self._crossing_sender_lock:
                sender = self._crossing_sender
                if sender is None:
                    sender = self._crossing_sender = VehicleCrossingSender(
                        str(getattr(self.cfg, 'camera_id', 'cam')),
                        post=lambda payload: post_vehicle_crossing(
                            self.cfg.backend_url, payload, dry_run=self.cfg.dry_run),
                        encode=self._encode_evidence,
                        plate_for=self._plate_by_vehicle.get)
        return sender

    def _submit_crossing(self, frame: np.ndarray, crossing: VehicleCrossing) -> None:
        """Encola el cruce con la foto del vehiculo y el cuadro (copias: el cuadro original lo reusa el
        pipeline). Con la cola llena se descarta sin copiar nada."""
        sender = self._ensure_crossing_sender()
        if sender.full:
            sender.dropped += 1
            logging.warning('Cola de cruces de vehiculo llena (%s): cruce descartado [descartados=%d]',
                            getattr(self.cfg, 'camera_id', '?'), sender.dropped)
            return
        crop = annotated = None
        if bool(settings.LPR_INCLUDE_SNAPSHOT):
            h, w = frame.shape[:2]
            x1, y1, x2, y2 = (int(v) for v in crossing.box)
            x1, y1, x2, y2 = max(0, x1), max(0, y1), min(w, x2), min(h, y2)
            if x2 > x1 and y2 > y1:
                crop = frame[y1:y2, x1:x2].copy()
                annotated = frame.copy()
                try:
                    cv2.rectangle(annotated, (x1, y1), (x2, y2), (0, 255, 255), 3)
                except Exception:
                    logging.exception('Error anotando el cuadro del cruce; se envia sin anotar')
        crossing.plate = self._plate_by_vehicle.get(crossing.vehicle_uid)
        sender.submit(CrossingJob(crossing, crop=crop, frame=annotated))

    def _remember_vehicle_plate(self, emission: PlateEmission) -> None:
        uid = emission.vehicle_id
        if uid is None:
            return
        self._plate_by_vehicle[uid] = emission.text
        while len(self._plate_by_vehicle) > 256:   # acotado: se olvida el mas antiguo
            self._plate_by_vehicle.pop(next(iter(self._plate_by_vehicle)), None)

    def _timing_meta(self, emission: PlateEmission, now_ts: float) -> Optional[dict]:
        """`meta.timing` de la lectura (contracts/plate-track-meta.json): instantes del vehiculo en ms epoch.
        Monotonos por construccion (firstSeenAt <= firstPlateReadAt <= detectionTimestamp); si faltan datos
        se omite el bloque entero, nunca se inventa un valor."""
        first_read_t = getattr(emission, 'first_read_t', None)
        timing = self._crossings.timing_of(emission.vehicle_id)
        if first_read_t is None or timing is None:
            return None
        first_read = min(now_ts, float(first_read_t) + self._clock_offset)
        first_seen = min(timing.first_seen_at, first_read)
        out = {'firstSeenAt': int(first_seen * 1000), 'firstPlateReadAt': int(first_read * 1000)}
        if timing.woke_at is not None:
            out['wokeAt'] = int(timing.woke_at * 1000)
        if timing.crossed_at is not None and first_seen <= timing.crossed_at <= now_ts:
            out['crossedAt'] = int(timing.crossed_at * 1000)
        return out

    def _prune_state(self, now_ts: float):
        """Purga `emitted_cache` pasada la ventana de dedupe desde la última
        lectura (el dedupe es deslizante), cuando ya no sirve. El estado de
        confirmación vive en el `PlateTracker`, que cierra solo sus
        seguimientos: los de un vehículo cuando este deja de estar vivo en el
        `VehicleTracker`, y los demás tras `track_max_gap_seconds` sin ver la patente."""
        dedup = float(settings.LPR_DEDUP_SECONDS)
        for plate in [p for p, ts in self.emitted_cache.items()
                      if now_ts - float(ts) > dedup]:
            self.emitted_cache.pop(plate, None)

    def _ensure_vehicle_tracker(self, cfg) -> Optional[VehicleTracker]:
        """Crea el VehicleTracker la primera vez que la cámara lo necesita (carga
        del modelo ~1 s; nunca se reintenta si falló: queda no disponible). Si cambia el
        `track_buffer` efectivo (`sample_fps`) NO se recarga el modelo: se reinicia solo el
        tracker de ultralytics con el yaml nuevo (ver `VehicleTracker.reconfigure`)."""
        fps = float(getattr(cfg, 'sample_fps', 0) or 0) or None
        current = self.vehicle_tracker
        if current is not None and current.available and fps is not None and hasattr(current, 'reconfigure'):
            if current.reconfigure(fps):
                logging.info('sample_fps cambió (%s): se reinicia el seguimiento de vehículos '
                             '(mismo modelo, track_buffer nuevo)', fps)
        if current is None and wants_vehicle_tracking(cfg):
            self.vehicle_tracker = VehicleTracker(
                model_ref=settings.LPR_VEHICLE_MODEL or None,
                device=getattr(cfg, 'device', None),
                sample_fps=fps,
                lost_seconds=float(settings.LPR_VEHICLE_LOST_SECONDS),
                relink_seconds=float(settings.LPR_VEHICLE_RELINK_SECONDS),
            )
            if self._stages is not None:
                self.vehicle_tracker.relink_barrier = lambda: self._stages.wait_predecessors(
                    RELINK_BARRIER_SECONDS)
            logging.info('Seguimiento de vehículos %s para %s',
                         'activo' if self.vehicle_tracker.available else 'NO disponible (sin voto por vehiculo; direccion por ancho)',
                         getattr(cfg, 'camera_id', '?'))
        return self.vehicle_tracker

    def _process_frame(self, frame: np.ndarray, now_ts: Optional[float] = None,
                       track_now: Optional[float] = None, activation: Optional[int] = None):
        """Procesa un cuadro en exclusion mutua con `flush_pending` (ambos mutan el
        `PlateTracker`; el vaciado de `_rest_deactivate` corre en otro hilo). La latencia
        medida es solo la del trabajo del cuadro: empieza al tomar el lock, para que la
        espera por un vaciado (POST largo) no infle el piso de la ventana idle."""
        with self._pipeline_lock:
            self._latency.start()
            try:
                self._process_frame_locked(frame, now_ts, track_now, activation)
            finally:
                self._latency.finish()

    def _process_frame_locked(self, frame: np.ndarray, now_ts: Optional[float] = None,
                              track_now: Optional[float] = None, activation: Optional[int] = None):
        """Detecta (con zona) -> lee -> formato -> seguimiento + voto -> emite.

        La parte pura (hasta el tracker) es `pipeline.process_frame`, la misma
        que corre `tools/replay_eval.py`; acá solo queda lo que tiene efectos:
        dedupe, guardado de la imagen y el POST al backend.
        """
        if now_ts is None:
            now_ts = time.time()
        # Reloj del pipeline: igual a `now_ts`, salvo en reposo (huecos comprimidos).
        clock_now = now_ts if track_now is None else track_now
        self._last_frame = frame
        self._prune_state(now_ts)
        # Foto consistente de (cfg, tracker): un refetch a mitad de frame no
        # mezcla la config nueva con el tracker viejo.
        with self._runtime_lock:
            cfg, tracker = self.cfg, self.tracker
        self._note_activation(activation, tracker)
        vehicle_tracker = self._ensure_vehicle_tracker(cfg)
        self._warn_line_crossing_blind(cfg, vehicle_tracker)
        reads, emissions = process_frame(
            frame, self.detector, self.fast_ocr, cfg, tracker, clock_now,
            save_only_on_plate=bool(settings.LPR_SAVE_ONLY_ON_PLATE),
            vehicle_tracker=vehicle_tracker,
            plate_search=self.plate_search,
        )
        self._observe_crossings_sequential(cfg, vehicle_tracker, frame, clock_now, now_ts)
        if getattr(self, '_rest', None) is not None:
            self._rest_hd_motion(vehicle_tracker, frame, clock_now, tracker)
        self._log_reads(reads)
        for emission in emissions:
            self._handle_emission(frame, emission, now_ts)

    @staticmethod
    def _encode_evidence(image, what: str) -> Optional[str]:
        """JPEG HD en base64 dentro del tope del backend; si falla la codificación la patente
        se envía igual, sin esa foto (el registro no depende de la imagen)."""
        try:
            return encode_evidence_b64(image, what)
        except Exception:
            logging.exception('No se pudo codificar %s; la detección se envía sin esa foto', what)
            return None

    def _annotated_frame_b64(self, frame: np.ndarray, emission: PlateEmission) -> Optional[str]:
        """El cuadro COMPLETO de la mejor lectura, a resolución nativa, con la caja y la
        etiqueta de la lectura dibujadas. Una sola copia del cuadro (el original puede estar
        retenido por el seguimiento) y una sola codificación JPEG por emisión."""
        try:
            annotated = frame.copy()
        except Exception:
            logging.exception('No se pudo copiar el cuadro de la detección; se envía sin esa foto')
            return None
        try:
            # La caja de la mejor lectura, sobre el cuadro en que se leyo.
            fx1, fy1, fx2, fy2 = (int(v) for v in emission.box)
            cv2.rectangle(annotated, (fx1, fy1), (fx2, fy2), (0, 255, 255), 3)
            label = f'{emission.text} det:{emission.det_conf:.2f} ocr:{emission.ocr_conf:.2f}'
            cv2.putText(annotated, label, (fx1, max(20, fy1 - 10)), cv2.FONT_HERSHEY_SIMPLEX, 1.0, (0, 255, 255), 2)
        except Exception:
            logging.exception('Error anotando el cuadro de la detección; se envía sin anotar')
        return self._encode_evidence(annotated, 'el cuadro de la detección')

    def _handle_emission(self, frame: np.ndarray, emission: PlateEmission, now_ts: float):
        """Una emisión por vehículo (seguimiento) ya votada: dedupe, imágenes de
        evidencia en memoria y POST. El dedupe solo se consume si el backend aceptó."""
        plate_clean = emission.text
        self._remember_vehicle_plate(emission)   # aunque sea un duplicado: el vehiculo SI leyo su patente
        # dedupe DESLIZANTE: una emisión descartada refresca la marca, así que
        # la ventana corre desde la ÚLTIMA vez que se vio la patente y no desde
        # la emisión. Un auto que se detiene y reanuda dentro de la ventana no
        # genera un evento nuevo (el backend no sabe si es entrada o salida).
        dedup_seconds = float(settings.LPR_DEDUP_SECONDS)
        last_seen = self.emitted_cache.get(plate_clean)
        if last_seen and (now_ts - last_seen) < dedup_seconds:
            logging.info('Placa "%s" duplicada - vista hace %.1fs', mask_plate(plate_clean), now_ts - last_seen)
            self.emitted_cache[plate_clean] = now_ts
            return

        best = emission.best_ref  # PlateRead de la mejor lectura ganadora
        # Evidencia = el CUADRO de esa mejor lectura (con SU caja): con la espera de
        # direccion o el flush el cuadro actual ya no tiene la patente donde estaba.
        # Sin evidencia (no deberia pasar) se cae al cuadro actual.
        frame = emission.evidence if emission.evidence is not None else frame
        x1c, y1c, x2c, y2c = (int(v) for v in emission.box)
        char_conf = list(best.char_conf) if best is not None else []
        char_stats = analyze_char_confidences(char_conf)

        # construir payload en forma del DTO: campos principales + meta
        meta: dict = {}
        meta['bbox'] = [x1c, y1c, x2c, y2c]
        # Imágenes de evidencia (JPEG HD en base64, solo en memoria: NADA se escribe a disco ni
        # se sube desde aquí; el backend las guarda en R2). Sin `LPR_INCLUDE_SNAPSHOT` no hay
        # ninguna: ni el recorte ni el cuadro completo.
        if bool(settings.LPR_INCLUDE_SNAPSHOT):
            if best is not None and best.pil_crop is not None:
                crop_b64 = self._encode_evidence(best.pil_crop, 'el recorte de la patente')
                if crop_b64 is not None:
                    meta['snapshot_jpeg_b64'] = crop_b64
            frame_b64 = self._annotated_frame_b64(frame, emission)
            if frame_b64 is not None:
                meta['full_frame_jpeg_b64'] = frame_b64
        meta['char_confidences'] = char_conf
        meta['char_conf_min'] = char_stats['min']
        meta['char_conf_mean'] = char_stats['mean']
        meta['direction'] = emission.direction
        meta['direction_source'] = emission.direction_source
        meta['track'] = emission.track_meta()
        meta['confirmed_by'] = 'track-vote'
        timing = self._timing_meta(emission, now_ts)
        if timing is not None:
            meta['timing'] = timing

        payload = {
            'cameraId': self.cfg.camera_id,
            'plate': plate_clean,
            'plate_raw': best.raw_text if best is not None else plate_clean,
            'det_confidence': emission.det_conf,
            'ocr_confidence': emission.ocr_conf,
            'meta': meta,
            # NO se envía la URL RTSP: contiene credenciales de la cámara y
            # el backend identifica la cámara por `cameraId`, no por mountPath.
            'detectionTimestamp': int(now_ts * 1000),  # Timestamp en milisegundos desde epoch
        }

        # Solo logs enmascarados: el payload enviado lleva la patente real, el log no.
        logging.info('Evento: placa=%s cámara=%s dirección=%s (%s) track=%s', mask_plate(plate_clean),
                     payload['cameraId'], emission.direction, emission.direction_source, meta['track'])
        status = post_event(self.cfg.backend_url, payload, dry_run=self.cfg.dry_run)
        if consumes_dedupe(status):
            # Se consume el dedupe si el backend aceptó el evento, o si pudo haberlo
            # recibido (timeout leyendo la respuesta: pudo haber abierto el portón;
            # reabrirlo sería peor que perder el evento). NO se consume solo cuando
            # el request seguro no llegó: antes un fallo bloqueaba la patente 120 s
            # sin que el backend la hubiera recibido nunca.
            self.emitted_cache[plate_clean] = time.time()
            if not is_success(status):
                logging.warning('POST de la patente %s sin respuesta confirmada (estado %s): se consume el '
                                'dedupe para no reabrir', mask_plate(plate_clean), status)
        else:
            logging.warning('POST de la patente %s falló (estado %s): no se consume el dedupe',
                            mask_plate(plate_clean), status)
