"""Worker del Guardián: captura RTSP -> `GuardianPipeline` -> envío al backend.

Las decisiones (movimiento, YOLO, intrusión/merodeo, cooldowns, re-enlace de
tracks) viven en `guardian_pipeline.py` y `guardian_rules.py`, que comparte con
`lpr/tools/guardian_replay.py`. Aquí queda solo lo que toca el mundo:

* captura con reconexión y detección de stream congelado;
* zonas del backend en un hilo daemon de fondo (la captura NUNCA espera al GET);
* armado y POST de la anomalía (sin escribir nada a disco: Ley 21.719);
* bitácora peatonal: si la cámara tiene `passageLine` muestrea más rápido y envía cada
  paso (entrada/salida) a `POST /pedestrian-passages`, sin IA ni anomalía;
* heartbeat con métricas de rendimiento.
"""
import concurrent.futures
import logging
import sys
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

import cv2
import numpy as np
import requests  # noqa: F401  (los tests parchean `guardian_worker.requests.get`)

from lpr.api.client import (
    consumes_dedupe,
    fetch_camera_json,
    passage_delivery_settled,
    post_anomaly,
    post_pedestrian_passage,
)
from lpr.processor.guardian_pipeline import (
    GuardianPipeline,
    MotionGate,
    effective_device,
    load_model,
)
from lpr.processor.guardian_rules import (
    AnomalyDecision,
    GuardianConfig,
    GuardianRules,
    PassageDecision,
    PassageEvent,
    max_gap_for_poll_interval,
    parse_guardian_zones,
)
from lpr.settings import settings
from lpr.utils.capture import reconnect_capture
from lpr.utils.direction import DirectionLine
from lpr.utils.images import frame_to_pil, pil_to_base64

HEARTBEAT_SECONDS = 30.0
FIRST_ZONES_FETCH_TIMEOUT = 3.0
# Refetch de zonas: nunca más seguido que esto (aunque la config diga menos).
MIN_ZONES_REFETCH_SECONDS = 5.0
# Tras un fallo el hilo reintenta a 2, 4, 8 s... hasta el intervalo normal.
ZONES_BACKOFF_BASE_SECONDS = 2.0
# Foto de un paso de la bitacora peatonal. El backend acepta hasta 600.000 caracteres de
# base64 (`create-pedestrian-passage.dto.ts`): se deja margen. Se intenta a resolución
# nativa; solo si no cabe se reduce a este ancho, y si aun así no cabe va sin foto.
PASSAGE_SNAPSHOT_MAX_WIDTH = 1280
PASSAGE_SNAPSHOT_MAX_CHARS = 590_000


@dataclass
class _PendingPhoto:
    """Mejor cuadro visto hasta ahora para un paso pendiente (una copia por paso)."""
    decision: PassageDecision
    frame: Optional[np.ndarray] = None
    bbox: Optional[Tuple[float, float, float, float]] = None
    conf: float = 0.0


class GuardianWorker:
    # Defaults de clase: los dobles de test sin `__init__` y el primer fetch no los pisan.
    _passage_404_warned = False
    _invalid_passage_raw: Any = None

    def __init__(self, cfg, model: Any = None, model_path: Optional[Path] = None,
                 rules: Optional[GuardianRules] = None, start_zones_thread: bool = True):
        self.cfg = cfg
        if model is None:
            try:
                # Modelo LOCAL (`lpr/yolo11n.pt`), sin descarga en runtime.
                model = load_model(model_path)
            except FileNotFoundError as exc:
                logging.error(
                    'Modelo del Guardián no encontrado (%s): no se descarga nada en runtime. '
                    'Copia yolo11n.pt a lpr/. Terminando para que el supervisor reintente.', exc)
                sys.exit(1)
        self.model = model
        self.rules = rules or GuardianRules(GuardianConfig(
            max_gap_seconds=max_gap_for_poll_interval(getattr(self.cfg, 'poll_interval', None))))
        self.pipeline = GuardianPipeline(
            model=self.model, rules=self.rules, gate=MotionGate(),
            device=getattr(self.cfg, 'device', None), imgsz=int(settings.LPR_GUARDIAN_IMGSZ))

        max_workers = int(settings.LPR_MAX_WORKERS)
        # Parada cooperativa (ver `LprWorker.request_stop`) y prefijo de hilos por camara.
        self._stop_event = threading.Event()
        thread_prefix = f"frames-{getattr(cfg, 'camera_id', 'cam')}"
        try:
            self.executor = concurrent.futures.ThreadPoolExecutor(
                max_workers=max_workers, thread_name_prefix=thread_prefix)
        except Exception:
            self.executor = concurrent.futures.ThreadPoolExecutor(max_workers=1)
        self.processing_future = None
        # Pasos pendientes de foto (passage_id -> mejor cuadro) y su hilo de envío: la
        # codificación JPEG y el POST de un paso no frenan el procesado de cuadros ni las
        # anomalías.
        self._photos: Dict[int, _PendingPhoto] = {}
        self._photos_lock = threading.Lock()
        self._passage_executor = concurrent.futures.ThreadPoolExecutor(
            max_workers=1, thread_name_prefix=f'passage-{thread_prefix}')

        # Métricas del heartbeat. La captura y el hilo de proceso las tocan a la vez.
        self._stats_lock = threading.Lock()
        self.last_heartbeat = time.time()
        self._reads = 0
        self._inferences = 0
        self._inference_ms = 0.0

        # Si el backend deshabilita el Guardián para esta cámara, se respeta.
        # Por defecto habilitado (fail-safe: ante un fetch fallido preferimos
        # vigilar de más que apagar la seguridad en silencio).
        self.guardian_enabled = True
        self.zones_last_fetched = 0.0
        self._zones_ok = False
        self._stop_zones = threading.Event()
        self._zones_thread: Optional[threading.Thread] = None
        self._start_zones_thread = start_zones_thread
        # Primera carga síncrona pero con timeout corto: arrancar con las zonas
        # correctas sin atascar el inicio si el backend no responde.
        self._fetch_zones(timeout=FIRST_ZONES_FETCH_TIMEOUT)

    # ------------------------------------------------------------------
    # Zonas (hilo de fondo)
    # ------------------------------------------------------------------
    @property
    def guardian_zones(self):
        """Zonas vigentes (tipadas), para inspección y tests."""
        return self.rules.zones

    def _fetch_zones(self, timeout: float = 5.0) -> bool:
        """Un intento de carga. Devuelve True si el backend entregó zonas válidas."""
        ok = False
        try:
            # Fase 4 · P5.B/P5.C: la ruta exige la API key de servicio
            # (ServiceApiKeyGuard, acotada al condominio de la key); el helper
            # manda `service_headers`. Sin el header respondía 401 y el Guardián
            # corría SIN zonas (todo el cuadro).
            data = fetch_camera_json(
                self.cfg.backend_url, f"/anomalies/cameras/{self.cfg.camera_id}/zones", timeout=timeout,
            )
            if data is None:
                # El helper ya logueó el motivo (4xx/5xx/red/cuerpo inválido).
                logging.warning(
                    'GET de zonas del Guardián para %s falló: se mantienen las zonas anteriores',
                    self.cfg.camera_id,
                )
            else:
                self._apply_zones(data)
                ok = True
        except Exception as e:
            logging.error('Error obteniendo zonas del Guardián: %s', e)
        finally:
            # Marcar el intento SIEMPRE (éxito o fallo) para que el refetch
            # respete `LPR_ZONES_REFETCH_SECONDS`.
            self.zones_last_fetched = time.time()
            self._zones_ok = ok
        return ok

    def _apply_zones(self, data: dict) -> None:
        """Reemplaza zonas y toggle de una vez (el parseo ocurre ANTES de tocar
        el estado, así el hilo de frames nunca ve zonas a medias)."""
        enabled = data.get('enableGuardian') is not False  # solo un `false` explícito deshabilita
        zones = parse_guardian_zones(data.get('guardianZones', []))
        line = self._parse_passage_line(data.get('passageLine'))
        changed = self.rules.set_zones(zones)
        if self.rules.set_passage_line(line):
            logging.info('Línea de paso del Guardián de %s %s (muestreo a %.1f fps)', self.cfg.camera_id,
                         'configurada' if line is not None else 'quitada', 1.0 / self._sampling_interval())
        self._apply_sampling()
        if enabled != self.guardian_enabled:
            self.guardian_enabled = enabled
            if not enabled:
                logging.warning('Guardián deshabilitado en BD para %s — no se procesarán frames.',
                                self.cfg.camera_id)
        if changed:
            logging.info('Zonas del Guardián de %s actualizadas: %d (intrusión=%d, merodeo=%d)',
                         self.cfg.camera_id, len(zones),
                         sum(1 for z in zones if z.type == 'intrusion'),
                         sum(1 for z in zones if z.type == 'loitering'))

    def _parse_passage_line(self, raw: Any) -> Optional[DirectionLine]:
        """`passageLine` del backend -> línea válida o None. Ausente/null = sin bitácora (un
        backend viejo no la manda). Una línea inválida se ignora con UN warning por valor
        (el refetch la trae cada pocos segundos): no tumba la cámara."""
        if raw is None:
            self._invalid_passage_raw = None
            return None
        line = DirectionLine.from_settings(raw)
        if line is None and raw != self._invalid_passage_raw:
            logging.warning('passageLine inválida para %s, se ignora (sin bitácora peatonal): %r',
                            self.cfg.camera_id, raw)
        self._invalid_passage_raw = None if line is not None else raw
        return line

    def _base_interval(self) -> float:
        return float(getattr(self.cfg, 'poll_interval', None) or 1.0)

    def _sampling_interval(self) -> float:
        """Segundos entre cuadros muestreados: el de la cámara, o el de
        `LPR_GUARDIAN_PASSAGE_FPS` si hay línea de paso y eso es más rápido (nunca más lento)."""
        base = self._base_interval()
        if self.rules.passage_line is None:
            return base
        return min(base, 1.0 / float(settings.LPR_GUARDIAN_PASSAGE_FPS))

    def _apply_sampling(self) -> None:
        """Mantiene la semántica temporal de las anomalías al cambiar la cadencia: `min_hits`
        se escala por (cadencia base / cadencia efectiva). Lo demás ya está en segundos."""
        self.rules.set_sampling_scale(self._base_interval() / self._sampling_interval())

    @staticmethod
    def _refetch_interval() -> float:
        return max(MIN_ZONES_REFETCH_SECONDS, float(settings.LPR_ZONES_REFETCH_SECONDS))

    @staticmethod
    def _zones_delay(refetch_seconds: float, failures: int) -> float:
        """Espera hasta el próximo intento: normal si todo va bien; con fallos,
        backoff corto (2, 4, 8 s...) acotado por el intervalo normal."""
        if failures <= 0:
            return refetch_seconds
        return min(refetch_seconds, ZONES_BACKOFF_BASE_SECONDS * (2 ** (failures - 1)))

    def _zones_loop(self, refetch_seconds: float) -> None:
        # Si la primera carga (síncrona, en __init__) falló, se arranca ya en backoff:
        # un backend que levanta después no deja al Guardián sin zonas minutos.
        failures = 0 if self._zones_ok else 1
        while not self._stop_zones.wait(self._zones_delay(refetch_seconds, failures)):
            failures = 0 if self._fetch_zones() else failures + 1

    def _ensure_zones_thread(self) -> None:
        if not self._start_zones_thread or self._zones_thread is not None:
            return
        refetch = self._refetch_interval()
        self._zones_thread = threading.Thread(
            target=self._zones_loop, args=(refetch,), name='guardian-zones', daemon=True)
        self._zones_thread.start()

    # ------------------------------------------------------------------
    # Captura
    # ------------------------------------------------------------------
    def request_stop(self) -> None:
        """Pide que `start_capture_loop` termine. Seguro desde otro hilo."""
        self._stop_event.set()

    def start_capture_loop(self, cap):
        last_frame_ts = 0
        last_successful_read_ts = time.time()
        last_frame_sig = None
        consecutive_failures = 0
        max_failures = int(settings.LPR_STREAM_MAX_READ_FAILURES)
        stale_seconds = float(settings.LPR_STREAM_STALE_SECONDS)
        self._ensure_zones_thread()
        try:
            while not self._stop_event.is_set():
                ret, frame = cap.read()
                now = time.time()
                if not ret:
                    consecutive_failures += 1
                    logging.warning('Frame no recibido (%d/%d) - reconectando...', consecutive_failures, max_failures)
                    if consecutive_failures >= max_failures:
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
                with self._stats_lock:
                    self._reads += 1
                # Stream CONGELADO: ret=True con el mismo frame en buffer. Firma
                # barata (muestra dispersa); solo un frame NUEVO refresca stale.
                try:
                    sig = frame[::32, ::32].tobytes()
                except Exception:
                    sig = None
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

                self._maybe_heartbeat(now)

                # Un FPS bajo es suficiente para tracking de personas/merodeo (ej: 2 a 5 FPS)
                if now - last_frame_ts < self._sampling_interval():
                    time.sleep(0.005)
                    continue
                last_frame_ts = now

                self.submit_frame(frame)
        finally:
            self._stop_zones.set()
            try:
                self.executor.shutdown(wait=False)
            except Exception:
                pass
            self._flush_passages(wait=True)

    def _maybe_heartbeat(self, now: float) -> None:
        elapsed = now - self.last_heartbeat
        if elapsed <= HEARTBEAT_SECONDS:
            return
        with self._stats_lock:
            reads, inferences, total_ms = self._reads, self._inferences, self._inference_ms
            self._reads = self._inferences = 0
            self._inference_ms = 0.0
        self.last_heartbeat = now
        avg_ms = total_ms / inferences if inferences else 0.0
        logging.info(
            '[HEARTBEAT] %s - captura %.2f fps, inferencias %.2f/s (%.1f ms promedio), device=%s, '
            'tracks activos=%d, zonas=%d, habilitado=%s',
            self.cfg.camera_id, reads / elapsed, inferences / elapsed, avg_ms,
            effective_device(self.model, getattr(self.cfg, 'device', None)),
            self.rules.active_tracks, len(self.rules.zones), self.guardian_enabled)

    # ------------------------------------------------------------------
    # Proceso de frames
    # ------------------------------------------------------------------
    def _on_frame_done(self, fut):
        """Hace visible cualquier excepción del pipeline (ver LprWorker)."""
        try:
            fut.result()
        except Exception:
            logging.exception('Error procesando frame en el Guardián')

    def submit_frame(self, frame: np.ndarray):
        # descartar el frame si el executor sigue ocupado con el anterior
        if self.processing_future is not None and not self.processing_future.done():
            return
        fut = self.executor.submit(self._process_frame, frame)
        fut.add_done_callback(self._on_frame_done)
        self.processing_future = fut

    def _process_frame(self, frame: np.ndarray):
        # Respetar el toggle del backend: si el Guardián está deshabilitado
        # para esta cámara, no se procesa nada.
        if not self.guardian_enabled:
            self._flush_passages()   # nada se procesará más: que los pasos pendientes no se pierdan
            return
        result = self.pipeline.process(frame, time.monotonic())
        if result.ran_inference:
            with self._stats_lock:
                self._inferences += 1
                self._inference_ms += result.inference_ms
            logging.debug('[GUARDIAN] %s personas=%d (%.1f ms, movimiento=%s, retención=%s)',
                          self.cfg.camera_id, result.people, result.inference_ms,
                          result.motion, result.retained)
        for decision in result.decisions:
            self._trigger_anomaly(frame, decision)
        for event in result.passage_events:
            self._on_passage_event(frame, event)

    def _snapshot_b64(self, frame: np.ndarray, bbox, label: str, what: str) -> Optional[str]:
        """Contexto visual: el frame completo con la caja dibujada (JPEG q70, base64), para
        anomalías y pasos por igual. Solo en memoria: nada se escribe a disco. Si falla el
        anotado se envía el recorte; sin `include_snapshot` no hay foto."""
        if not getattr(self.cfg, 'include_snapshot', True):
            return None
        h, w = frame.shape[:2]
        x1, y1, x2, y2 = bbox
        x1c, y1c, x2c, y2c = max(0, int(x1)), max(0, int(y1)), min(w - 1, int(x2)), min(h - 1, int(y2))
        try:
            annotated = frame.copy()
            cv2.rectangle(annotated, (x1c, y1c), (x2c, y2c), (0, 0, 255), 3)
            cv2.putText(annotated, label, (x1c, max(20, y1c - 10)), cv2.FONT_HERSHEY_SIMPLEX,
                        0.8, (0, 0, 255), 2)
            return pil_to_base64(frame_to_pil(annotated), quality=70)
        except Exception:
            logging.exception('Error anotando/convirtiendo el frame de %s; se envía el recorte', what)
            try:
                return pil_to_base64(frame_to_pil(frame[y1c:y2c, x1c:x2c]))
            except Exception:
                logging.exception('Error convirtiendo el recorte a B64')
        return None

    def _passage_snapshot(self, frame: np.ndarray, bbox, label: str) -> Optional[str]:
        """Foto del paso, dentro del tope del backend (`PASSAGE_SNAPSHOT_MAX_CHARS`).

        Se intenta a resolución nativa. El backend rechaza con 400 una foto más larga y un
        400 no se reintenta (el paso se perdería entero), así que solo si no cabe se reduce
        a `PASSAGE_SNAPSHOT_MAX_WIDTH`, y si aun así no cabe el paso se envía SIN foto: vale
        más el registro que la imagen."""
        snapshot = self._snapshot_b64(frame, bbox, label, 'el paso')
        if snapshot is None or len(snapshot) <= PASSAGE_SNAPSHOT_MAX_CHARS:
            return snapshot
        h, w = frame.shape[:2]
        if w > PASSAGE_SNAPSHOT_MAX_WIDTH:
            scale = PASSAGE_SNAPSHOT_MAX_WIDTH / float(w)
            small = cv2.resize(frame, (PASSAGE_SNAPSHOT_MAX_WIDTH, max(1, int(round(h * scale)))),
                               interpolation=cv2.INTER_AREA)
            reduced = self._snapshot_b64(small, tuple(float(v) * scale for v in bbox), label, 'el paso')
            if reduced is not None and len(reduced) <= PASSAGE_SNAPSHOT_MAX_CHARS:
                logging.info('La foto del paso de %s pesaba %d caracteres a resolución nativa: se envía a %d px',
                             self.cfg.camera_id, len(snapshot), PASSAGE_SNAPSHOT_MAX_WIDTH)
                return reduced
        logging.warning('La foto del paso de %s supera el tope (%d caracteres): se envía el paso sin foto',
                        self.cfg.camera_id, PASSAGE_SNAPSHOT_MAX_CHARS)
        return None

    # -- bitácora peatonal: mejor cuadro de la ventana --------------------
    def _on_passage_event(self, frame: Optional[np.ndarray], event: PassageEvent) -> None:
        """`candidate`: este cuadro es el mejor visto hasta ahora para el paso -> se guarda
        UNA copia (reemplaza a la anterior; el tope de pendientes lo pone el motor).
        `ready`: la ventana cerró -> se envía UNA vez con el mejor cuadro."""
        pid = event.decision.passage_id
        if event.kind == 'candidate':
            keep = frame.copy() if frame is not None and getattr(self.cfg, 'include_snapshot', True) else None
            with self._photos_lock:
                self._photos[pid] = _PendingPhoto(event.decision, keep, event.bbox, event.conf)
            return
        with self._photos_lock:
            photo = self._photos.pop(pid, None) or _PendingPhoto(event.decision)
        try:
            fut = self._passage_executor.submit(self._send_passage, photo)
        except RuntimeError:
            # Ya se está apagando: el hilo de envío no acepta más; se envía aquí mismo.
            self._send_passage(photo)
            return
        fut.add_done_callback(self._on_passage_sent)

    @staticmethod
    def _on_passage_sent(fut) -> None:
        try:
            fut.result()
        except Exception:
            logging.exception('Error enviando un paso de la bitácora peatonal')

    def _flush_passages(self, wait: bool = False) -> None:
        """Cierra las ventanas abiertas y envía los pasos pendientes (apagado / deshabilitado)."""
        self.rules.flush_passages()
        for event in self.rules.take_passage_events():
            self._on_passage_event(None, event)
        if wait:
            try:
                self._passage_executor.shutdown(wait=True)
            except Exception:
                logging.exception('Error esperando el envío de los pasos pendientes')

    def _send_passage(self, photo: _PendingPhoto) -> None:
        """Bitácora peatonal: un paso por la línea -> `POST /pedestrian-passages`. NUNCA por
        `post_anomaly` (sin IA, sin notificación, sin identificar a la persona). `crossedAt` es
        el instante del CRUCE; la foto es la del mejor cuadro de la ventana (su caja, no la
        del cruce)."""
        decision = photo.decision
        try:
            snapshot_b64 = None
            if photo.frame is not None and photo.bbox is not None:
                snapshot_b64 = self._passage_snapshot(
                    photo.frame, photo.bbox, f'P-{decision.track_id} {decision.direction}')
            photo.frame = None  # suelta la copia del cuadro cuanto antes
        except Exception:
            logging.exception('Error preparando la foto del paso: se envía sin foto')
            snapshot_b64 = None
        # El reloj de las reglas es monotónico: se traduce a hora real con el desfase actual.
        crossed_at_ms = int((time.time() - (time.monotonic() - decision.crossed_at)) * 1000)
        payload = {
            'cameraId': self.cfg.camera_id.replace('_guardia', ''),
            'direction': decision.direction,
            'crossedAt': crossed_at_ms,
            'trackId': decision.track_id if 0 <= decision.track_id <= 2147483647 else None,
            'confidence': min(1.0, max(0.0, float(decision.conf))),
            'snapshot_jpeg_b64': snapshot_b64,
        }
        logging.info('[VIGILIA-BITACORA] PASO %s en %s. Tracker ID: %s', decision.direction,
                     self.cfg.camera_id, decision.track_id)
        status = post_pedestrian_passage(self.cfg.backend_url, payload, dry_run=self.cfg.dry_run)
        if status == 404:
            # Backend viejo sin el endpoint: se avisa UNA vez (no en cada paso) y se sigue.
            if not self._passage_404_warned:
                self._passage_404_warned = True
                logging.warning('El backend no tiene POST /pedestrian-passages (404): los pasos de %s se '
                                'descartan hasta que se actualice el backend', self.cfg.camera_id)
            return
        self._passage_404_warned = False
        if not passage_delivery_settled(status):
            # No llegó y puede resolverse solo (red, 5xx, 408): se devuelve el cooldown y el ancla
            # previa. NO es un reenvío (el envío ocurre ~1,5 s después del cruce y ya no hay
            # cuerpo que reenviar): si la persona sigue a la vista (<= 6 s del ancla) un cuadro
            # posterior vuelve a detectar el cruce, con el instante de esa re-detección. Si ya
            # no está, el paso se pierde.
            self.rules.forget_passage(decision)
            logging.warning('Paso %s de %s no entregado (estado %s): se re-detectará solo si la persona '
                            'sigue a la vista; si no, se pierde', decision.direction, self.cfg.camera_id, status)
        elif not (200 <= status < 300 or status == -2):
            logging.warning('Paso %s de %s rechazado por el backend (estado %s): no se reintenta',
                            decision.direction, self.cfg.camera_id, status)

    def _trigger_anomaly(self, frame: np.ndarray, decision: AnomalyDecision):
        h, w = frame.shape[:2]
        x1, y1, x2, y2 = decision.bbox
        x1c, y1c, x2c, y2c = max(0, int(x1)), max(0, int(y1)), min(w - 1, int(x2)), min(h - 1, int(y2))
        anomaly_type = decision.type

        # Contexto visual para que la IA vea el entorno (ver `_snapshot_b64`).
        snapshot_b64 = self._snapshot_b64(
            frame, decision.bbox, f'P-{decision.track_id} {anomaly_type} ({int(decision.duration_seconds)}s)',
            'la anomalía')

        meta = {
            'bbox': [x1c, y1c, x2c, y2c],
            'snapshot_jpeg_b64': snapshot_b64,
            'anomaly_type': anomaly_type,
            'duration_seconds': int(decision.duration_seconds),
            'track_id': decision.track_id,
        }

        # El ID puede venir con sufijo '_guardia' si es administrado por el manager.
        # Lo limpiamos para que el backend asocie bien la cámara.
        clean_camera_id = self.cfg.camera_id.replace('_guardia', '')

        payload = {
            'cameraId': clean_camera_id,
            'anomalyType': anomaly_type,
            'confidence': decision.conf,
            'meta': meta,
            # NO se envía la URL RTSP (credenciales de la cámara); el backend
            # identifica la cámara por `cameraId`.
            'detectionTimestamp': int(time.time() * 1000),
        }

        logging.info('[VIGILIA-IA] REPORTANDO ANOMALIA: %s en %s (Real: %s). Tracker ID: %s zona=%s',
                     anomaly_type, self.cfg.camera_id, clean_camera_id, decision.track_id, decision.zone_index)
        status = post_anomaly(self.cfg.backend_url, payload, dry_run=self.cfg.dry_run)
        if not consumes_dedupe(status):
            # El aviso NO llegó (backend caído, 4xx/5xx): sin esto el cooldown se
            # "gastaba" igual y la alerta se perdía. Se olvida para re-alertar.
            # STATUS_MAYBE_SENT sí consume el cooldown (reintentar duplicaría).
            self.rules.forget_emission(decision)
            logging.warning('Anomalía %s de %s no entregada (estado %s): se reintentará en el próximo frame',
                            anomaly_type, self.cfg.camera_id, status)
