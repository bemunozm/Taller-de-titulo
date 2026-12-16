"""Worker del Guardián: captura RTSP -> `GuardianPipeline` -> envío al backend.

Las decisiones (movimiento, YOLO, intrusión/merodeo, cooldowns, re-enlace de
tracks) viven en `guardian_pipeline.py` y `guardian_rules.py`, que comparte con
`lpr/tools/guardian_replay.py`. Aquí queda solo lo que toca el mundo:

* captura con reconexión y detección de stream congelado;
* zonas del backend en un hilo daemon de fondo (la captura NUNCA espera al GET);
* armado y POST de la anomalía (sin escribir nada a disco: Ley 21.719);
* bitácora peatonal: si la cámara tiene `passageLine` muestrea más rápido y envía cada
  paso (entrada/salida) a `POST /pedestrian-passages`, sin IA ni anomalía;
* interlock del portón: si la cámara tiene una zona `gate-safety` informa al backend, desde un
  hilo de fondo, si hay una persona en la puerta peatonal (`gate_safety.py`);
* módulo de rostro (niveles `bestshot` y `shadow`): si el nivel efectivo (mínimo entre `LPR_FACE_MODE` y el
  `faceMode` de la cámara) lo pide, un hilo PROPIO busca el mejor rostro de cada persona seguida
  (`face_collector.py`) y el paso lo lleva como imagen aparte; nunca corre en el bucle de captura. En
  `shadow`, además, al cerrar el paso se vectoriza y compara con la galería de enrolados
  (`face_identity.py`, en el hilo de envío del paso y con presupuesto) y el resultado viaja como `identity`;
  no se muestra ni decide nada;
* heartbeat con métricas de rendimiento.
"""
import base64
import concurrent.futures
import logging
import sys
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import cv2
import numpy as np
import requests  # noqa: F401  (los tests parchean `guardian_worker.requests.get`)

from lpr.api.client import (
    consumes_dedupe,
    fetch_camera_json,
    passage_delivery_settled,
    is_success,
    post_anomaly,
    post_gate_safety_presence,
    post_pedestrian_passage,
)
from lpr.face.gallery import get_gallery_service
from lpr.face.shared_models import get_shared_models
from lpr.processor.face_collector import (
    FACE_MODE_OFF,
    FACE_MODE_SHADOW,
    FaceCollector,
    FaceShot,
    FaceShots,
    face_mode_at_least,
    min_face_mode,
    parse_face_mode,
)
from lpr.processor.face_identity import ShadowIdentifier
from lpr.processor.gate_safety import GateSafetyMonitor, GateSafetyReporter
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
    ZONE_GATE_SAFETY,
    max_gap_for_poll_interval,
    parse_guardian_zones,
)
from lpr.settings import settings
from lpr.utils.capture import failed_read_needs_reconnect, read_timed_out, reconnect_capture
from lpr.utils.direction import DirectionLine
from lpr.utils.images import encode_evidence_b64

HEARTBEAT_SECONDS = 30.0
# Si el hilo de envio de pasos ya tiene mas de N pasos pendientes (cada uno puede esperar el presupuesto de la
# comparacion de rostro), los siguientes se envian SIN comparar: la comparacion nunca acumula retraso.
MAX_PENDING_PASSAGES_FOR_IDENTITY = 3
FACE_SHOT_JPEG_QUALITY = 90                # recortes alineados 112x112 de auditoría (`face_shots`)


def _box_area(box) -> float:
    return max(0.0, float(box[2]) - float(box[0])) * max(0.0, float(box[3]) - float(box[1]))
BACKLOG_WARN_INTERVAL_S = 60.0
# Un cuadro idéntico durante más de esto en una cámara con zona gate-safety = stream congelado.
GATE_FROZEN_FRAME_SECONDS = 4.0


def frozen_gate_frame(is_repeat: bool, seconds_since_new_frame: float) -> bool:
    """¿Este cuadro es una repetición congelada que no debe evaluarse para la puerta peatonal?"""
    return bool(is_repeat) and seconds_since_new_frame > GATE_FROZEN_FRAME_SECONDS
FIRST_ZONES_FETCH_TIMEOUT = 3.0
# Refetch de zonas: nunca más seguido que esto (aunque la config diga menos).
MIN_ZONES_REFETCH_SECONDS = 5.0
# Tras un fallo el hilo reintenta a 2, 4, 8 s... hasta el intervalo normal.
ZONES_BACKOFF_BASE_SECONDS = 2.0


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
    _passages_pending = 0                      # pasos encolados o en envio (protegido por `_photos_lock`)
    _backlog_warned_at = float('-inf')
    _invalid_passage_raw: Any = None
    _gate_reporter: Optional[GateSafetyReporter] = None
    _gate_reset_requested = False
    _gate_discard_sig: Any = None
    # Módulo de rostro: nivel que el backend fijó a ESTA cámara y colector (perezoso).
    _face_camera_mode = FACE_MODE_OFF
    _face_collector: Optional[FaceCollector] = None
    _invalid_face_mode_raw: Any = None
    # Nivel `shadow`: comparador de rostros (perezoso) y si esta camara figura como dueña de la galería.
    _shadow_identifier: Optional[ShadowIdentifier] = None
    _gallery_wanted = False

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
        # Interlock del portón: el monitor decide la presencia; el reportero la informa al backend
        # desde su propio hilo (se arranca con el primer cuadro de una cámara con zona gate-safety).
        self.pipeline = GuardianPipeline(
            model=self.model, rules=self.rules, gate=MotionGate(),
            device=getattr(self.cfg, 'device', None), imgsz=int(settings.LPR_GUARDIAN_IMGSZ),
            safety=GateSafetyMonitor(clear_seconds=float(settings.LPR_GATE_SAFETY_CLEAR_SECONDS)),
            gate_min_overlap=float(settings.LPR_GATE_SAFETY_MIN_OVERLAP))
        self._gate_reporter = GateSafetyReporter(
            self._send_gate_presence, heartbeat_seconds=float(settings.LPR_GATE_SAFETY_HEARTBEAT_SECONDS),
            name=str(getattr(self.cfg, 'camera_id', 'cam')))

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
        raw_zones = data.get('guardianZones', [])
        zones = parse_guardian_zones(raw_zones)
        self._check_gate_zone_discards(raw_zones, zones)
        line = self._parse_passage_line(data.get('passageLine'))
        changed = self.rules.set_zones(zones)
        if self.rules.set_passage_line(line):
            logging.info('Línea de paso del Guardián de %s %s (muestreo a %.1f fps)', self.cfg.camera_id,
                         'configurada' if line is not None else 'quitada', 1.0 / self._sampling_interval())
        self._apply_sampling()
        self._apply_face_mode(data.get('faceMode'))
        if enabled != self.guardian_enabled:
            self.guardian_enabled = enabled
            if not enabled:
                logging.warning('Guardián deshabilitado en BD para %s — no se procesarán frames.',
                                self.cfg.camera_id)
        if changed:
            logging.info('Zonas del Guardián de %s actualizadas: %d (intrusión=%d, merodeo=%d, puerta-portón=%d)',
                         self.cfg.camera_id, len(zones),
                         sum(1 for z in zones if z.type == 'intrusion'),
                         sum(1 for z in zones if z.type == 'loitering'),
                         sum(1 for z in zones if z.type == ZONE_GATE_SAFETY))

    @property
    def face_mode(self) -> str:
        """Nivel EFECTIVO del módulo de rostro: el mínimo entre el techo global (`LPR_FACE_MODE`) y el
        que el backend fijó a esta cámara."""
        return min_face_mode(str(settings.LPR_FACE_MODE), self._face_camera_mode)

    @property
    def _face_wanted(self) -> bool:
        """El rostro solo tiene finalidad si hay nivel efectivo `bestshot` Y línea de paso: sin línea nunca
        se genera un paso, así que capturar rostros sería gastar CPU (y guardar biometría) sin destino."""
        return self.face_mode != FACE_MODE_OFF and self.rules.passage_line is not None

    def _apply_face_mode(self, raw: Any) -> None:
        """`faceMode` del backend. Ausente = `off` (un backend viejo no lo manda); un valor que este
        worker no conoce se trata como `off` con UN warning por valor (el refetch lo trae cada pocos
        segundos). Al pasar a `off` se sueltan los candidatos."""
        if raw is None:
            mode = FACE_MODE_OFF
            self._invalid_face_mode_raw = None
        else:
            mode = parse_face_mode(raw)
            if mode is None:
                if raw != self._invalid_face_mode_raw:
                    logging.warning('faceMode desconocido para %s, se trata como off: %r', self.cfg.camera_id, raw)
                self._invalid_face_mode_raw = raw
                mode = FACE_MODE_OFF
            else:
                self._invalid_face_mode_raw = None
        if mode != self._face_camera_mode:
            logging.info('Modo de rostro de %s: %s -> %s (techo del worker: %s)', self.cfg.camera_id,
                         self._face_camera_mode, mode, settings.LPR_FACE_MODE)
        self._face_camera_mode = mode
        if not self._face_wanted and self._face_collector is not None:
            self._face_collector.reset()
        self._sync_gallery()

    @property
    def _shadow_wanted(self) -> bool:
        """Nivel efectivo `shadow` (con línea de paso): al cerrar el paso se compara el rostro con la galería."""
        return self._face_wanted and face_mode_at_least(self.face_mode, FACE_MODE_SHADOW)

    def _sync_gallery(self) -> None:
        """Avisa al servicio de galería del proceso si ESTA cámara necesita la galería (una sola, compartida,
        con un único hilo de refresco): corre solo mientras alguna cámara esté en `shadow`. Nunca lanza."""
        wanted = self._shadow_wanted
        if wanted == self._gallery_wanted:
            return
        try:
            get_gallery_service().set_wanted(id(self), wanted, str(getattr(self.cfg, 'backend_url', '') or ''))
            self._gallery_wanted = wanted
        except Exception:
            logging.exception('Error avisando a la galería de rostros de %s', self.cfg.camera_id)

    def _shadow_identifier_or_create(self) -> ShadowIdentifier:
        if self._shadow_identifier is None:
            self._shadow_identifier = ShadowIdentifier(
                lambda: get_shared_models(), lambda: get_gallery_service(),
                threshold=float(settings.LPR_FACE_MATCH_THRESHOLD),
                min_margin=float(settings.LPR_FACE_MATCH_MIN_MARGIN),
                budget_seconds=float(settings.LPR_FACE_MATCH_BUDGET_SECONDS),
                name=str(getattr(self.cfg, 'camera_id', 'cam')),
                aggregation=str(settings.LPR_FACE_AGGREGATION), topk=int(settings.LPR_FACE_TOPK),
                norm_weight=float(settings.LPR_FACE_NORM_WEIGHT),
                norm_candidates=int(settings.LPR_FACE_NORM_CANDIDATES),
                send_detail=bool(settings.LPR_FACE_SEND_AUDIT_DETAIL),
                crop_user_ids=bool(settings.LPR_FACE_AUDIT_CROP_USER_IDS),
                crop_margin=float(settings.LPR_FACE_AUDIT_CROP_MARGIN))
        return self._shadow_identifier

    def _face_collector_or_create(self) -> FaceCollector:
        if self._face_collector is None:
            self._face_collector = FaceCollector(
                min_quality=float(settings.LPR_FACE_MIN_QUALITY),
                head_fraction=float(settings.LPR_FACE_HEAD_FRACTION),
                min_width_ratio=float(settings.LPR_FACE_MIN_WIDTH_RATIO),
                max_width_ratio=float(settings.LPR_FACE_MAX_WIDTH_RATIO),
                ambiguity_ratio=float(settings.LPR_FACE_AMBIGUITY_RATIO),
                pool_size=int(settings.LPR_FACE_POOL_SIZE), shots=int(settings.LPR_FACE_SHOTS),
                window_s=float(settings.LPR_FACE_CROSSING_WINDOW_S),
                min_separation_s=float(settings.LPR_FACE_SHOT_MIN_SEPARATION_S),
                name=str(getattr(self.cfg, 'camera_id', 'cam')))
        return self._face_collector

    def _check_gate_zone_discards(self, raw_zones: Any, zones) -> None:
        """Si el backend manda una zona `gate-safety` que este worker descarta por inválida, el
        backend igual espera señal de esta cámara: se grita (ERROR, una vez por payload distinto)
        en vez de callar. Mismas reglas de validez que `hasGateSafetyZone`
        (contracts/guardian-zones.cases.json)."""
        if not isinstance(raw_zones, (list, tuple)):
            return
        sent = sum(1 for item in raw_zones if isinstance(item, dict) and item.get('type') == ZONE_GATE_SAFETY)
        kept = sum(1 for zone in zones if zone.type == ZONE_GATE_SAFETY)
        if sent <= kept:
            self._gate_discard_sig = None
            return
        signature = repr(raw_zones)
        if signature != self._gate_discard_sig:
            self._gate_discard_sig = signature
            logging.error('[GATE-SAFETY] %s: %d zona(s) gate-safety DESCARTADA(S) por inválidas (polígono con menos '
                          'de 3 puntos o con un punto no numérico). El backend sigue esperando señal de esta '
                          'cámara: la apertura del portón quedará retenida hasta corregir la zona',
                          self.cfg.camera_id, sent - kept)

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
        `LPR_GUARDIAN_PASSAGE_FPS` si hay línea de paso, o el de `LPR_GATE_SAFETY_FPS` si hay una
        zona `gate-safety` (la presencia debe medirse y confirmarse en segundos), cuando eso es más
        rápido (nunca más lento)."""
        interval = self._base_interval()
        if self.rules.passage_line is not None:
            interval = min(interval, 1.0 / float(settings.LPR_GUARDIAN_PASSAGE_FPS))
        if getattr(self.rules, 'has_gate_safety', False):
            interval = min(interval, 1.0 / float(settings.LPR_GATE_SAFETY_FPS))
        return interval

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
                        self._gate_reset_requested = True   # tras reconectar, la puerta se re-confirma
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
                previous_sig = last_frame_sig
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
                    self._gate_reset_requested = True
                    continue

                self._maybe_heartbeat(now)

                # Un FPS bajo es suficiente para tracking de personas/merodeo (ej: 2 a 5 FPS)
                if now - last_frame_ts < self._sampling_interval():
                    time.sleep(0.005)
                    continue
                last_frame_ts = now

                # Interlock: un cuadro repetido durante varios segundos es un stream congelado, no
                # una puerta libre. No se evalúa (sin latido de presencia) y, al reanudar, la puerta
                # se re-confirma desde cero. Solo cámaras con zona gate-safety: el resto, igual que antes.
                if getattr(self.rules, 'has_gate_safety', False) and frozen_gate_frame(
                        sig is not None and sig == previous_sig, now - last_successful_read_ts):
                    self._gate_reset_requested = True
                    continue
                self.submit_frame(frame)
        finally:
            self._stop_zones.set()
            if self._gate_reporter is not None:
                self._gate_reporter.stop()
            try:
                self.executor.shutdown(wait=False)
            except Exception:
                pass
            self._flush_passages(wait=True)
            if self._face_collector is not None:
                self._face_collector.shutdown()
            self._release_shadow()

    def _release_shadow(self) -> None:
        """Apagado: esta cámara deja de pedir la galería y se cierra su hilo de comparación."""
        try:
            if self._gallery_wanted:
                get_gallery_service().set_wanted(id(self), False)
                self._gallery_wanted = False
            if self._shadow_identifier is not None:
                self._shadow_identifier.shutdown()
        except Exception:
            logging.exception('Error liberando el módulo de rostro de %s', self.cfg.camera_id)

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
            self._drop_gate_safety()   # deshabilitado: la presencia deja de informarse (backend: señal vencida)
            return
        if self._gate_reset_requested:
            self._gate_reset_requested = False
            self._drop_gate_safety()   # reconexión / congelamiento: "libre" ya no vale, se re-confirma
        now = time.monotonic()
        result = self.pipeline.process(frame, now)
        self._report_gate_safety(result)
        self._offer_faces(frame, now, result)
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

    # -- módulo de rostro (nivel bestshot) ----------------------------------
    def _offer_faces(self, frame: np.ndarray, now: float, result: Any) -> None:
        """Ofrece el cuadro al colector de rostros. No espera: el trabajo va a su hilo propio y, si ese
        hilo sigue ocupado, el cuadro se descarta para rostro. Un fallo aquí jamás afecta al resto.
        Sin línea de paso no se ofrece nada (nunca habría paso al que adjuntar el rostro). Un cuadro sin
        personas también se ofrece: así el colector expira los candidatos de tracks que nunca cruzaron."""
        if not self._face_wanted:
            return
        tracks = getattr(result, 'person_tracks', None)
        if tracks is None:
            return
        try:
            self._face_collector_or_create().submit(frame, now, self._canonical_people(tracks))
        except Exception:
            logging.exception('Error ofreciendo el cuadro al módulo de rostro de %s', self.cfg.camera_id)

    def _canonical_people(self, tracks) -> List[Tuple[int, Tuple[float, float, float, float], float]]:
        """Las personas del cuadro con su identidad CANÓNICA en lugar del `track_id` crudo de ByteTrack.

        Punto de enganche: el motor de reglas (`GuardianRules`) ya sabe qué id nuevo reemplaza a cuál
        (re-enlace: mismo lugar, hasta `relink_seconds` después de perderse) y hereda su estado; aquí se le
        pide esa identidad (`person_ids`, tras `pipeline.process`, que ya corrió `rules.update` de este
        cuadro). El colector guarda por ella y el paso (`PassageDecision.person_id`) la usa para tomar los
        recortes, así que un cambio de id a mitad del recorrido ni pierde ni mezcla recortes. Si dos tracks
        crudos del cuadro comparten identidad se conserva el de caja mayor. Reglas sin identidad = el id crudo."""
        lookup = getattr(self.rules, 'person_ids', None)
        mapping: Dict[int, int] = {}
        if callable(lookup):
            try:
                mapping = dict(lookup([t[0] for t in tracks]))
            except Exception:
                logging.exception('Error leyendo la identidad de las personas de %s', self.cfg.camera_id)
        people: Dict[int, Tuple[int, Tuple[float, float, float, float], float]] = {}
        for track_id, box, conf in tracks:
            key = int(mapping.get(track_id, track_id))
            current = people.get(key)
            if current is None or _box_area(box) > _box_area(current[1]):
                people[key] = (key, box, conf)
        return list(people.values())

    def _take_face(self, track_id: int) -> Optional[FaceShot]:
        """El mejor rostro del track del paso (libera sus candidatos) o None. Solo con el nivel
        efectivo `bestshot`; nunca lanza: sin rostro el paso se envía igual."""
        collector = self._face_collector
        if collector is None:
            return None
        try:
            shot = collector.take(track_id)
        except Exception:
            logging.exception('Error leyendo el rostro del paso de %s', self.cfg.camera_id)
            return None
        return shot if self.face_mode != FACE_MODE_OFF else None

    def _take_face_shots(self, track_id: int, crossed_at: Optional[float] = None,
                         limit: Optional[int] = None) -> FaceShots:
        """Como `_take_face` pero con los recortes alineados de los candidatos de la ventana del cruce. Libera la
        persona. Nunca lanza: sin rostro el paso se envía igual (y sin `identity`). Un colector que solo conoce
        `take` (API anterior) entrega solo el mejor rostro."""
        collector = self._face_collector
        if collector is None:
            return FaceShots(best=None, aligned=[], detecting=False)
        try:
            if hasattr(collector, 'take_shots'):
                shots = collector.take_shots(track_id, crossed_at=crossed_at, limit=limit)
            else:
                shots = FaceShots(best=collector.take(track_id), aligned=[])
        except Exception:
            logging.exception('Error leyendo el rostro del paso de %s', self.cfg.camera_id)
            return FaceShots(best=None, aligned=[], detecting=False)
        return shots if self.face_mode != FACE_MODE_OFF else FaceShots(best=None, aligned=[], detecting=False)

    def _identity_backlogged(self) -> bool:
        """True (con un aviso acotado) si el hilo de envio tiene mas de `MAX_PENDING_PASSAGES_FOR_IDENTITY` pasos
        pendientes: este paso se envia sin comparar para no acumular retraso."""
        with self._photos_lock:
            pending = self._passages_pending
        if pending <= MAX_PENDING_PASSAGES_FOR_IDENTITY:
            return False
        now = time.monotonic()
        if now - self._backlog_warned_at >= BACKLOG_WARN_INTERVAL_S:
            self._backlog_warned_at = now
            logging.warning('[FACE] %s: %d pasos pendientes de envio: los pasos se envian sin comparar el rostro '
                            'hasta que la cola baje', self.cfg.camera_id, pending)
        return True

    def _attach_face_shots(self, payload: Dict[str, Any], shots: FaceShots) -> None:
        """`face_shots` del paso (auditoría): hasta K recortes alineados 112x112 como JPEG (calidad 90) con su
        calidad, puntaje del detector, norma del vector (o null) y `dt` (segundos respecto del cruce), en el MISMO
        orden que `identity.crops`. Solo en modo `shadow`, si el paso lleva `identity` y hubo recortes; con
        `LPR_FACE_SEND_AUDIT_DETAIL` apagado tampoco viaja el detalle de `identity`. Nunca lanza: ante cualquier
        problema el paso sale sin el detalle (y sin `identity.crops`, que quedaría desalineado)."""
        identity = payload.get('identity')
        if (not bool(settings.LPR_FACE_SEND_AUDIT_DETAIL) or not self._shadow_wanted or not isinstance(identity, dict)
                or not shots.items):
            if isinstance(identity, dict):
                identity.pop('crops', None)
            return
        try:
            out: List[Dict[str, Any]] = []
            for item in shots.top():
                ok, buf = cv2.imencode('.jpg', item.aligned, [int(cv2.IMWRITE_JPEG_QUALITY), FACE_SHOT_JPEG_QUALITY])
                if not ok:
                    raise ValueError('no se pudo codificar un recorte alineado')
                norm = item.norm if item.norm is not None and np.isfinite(item.norm) else None
                out.append({'jpeg_b64': base64.b64encode(buf.tobytes()).decode('ascii'),
                            'quality': round(min(1.0, max(0.0, float(item.quality))), 4),
                            'det_score': round(min(1.0, max(0.0, float(item.det_score))), 4),
                            'norm': None if norm is None else round(float(norm), 3),
                            'dt': round(min(600.0, max(-600.0, float(item.dt))), 3)})
            if out:
                payload['face_shots'] = out
                if isinstance(identity, dict) and len(identity.get('crops') or ()) != len(out):
                    identity.pop('crops', None)         # nunca desalineado con `face_shots`
        except Exception:
            logging.exception('Error preparando los recortes de rostro del paso de %s', self.cfg.camera_id)
            if isinstance(identity, dict):
                identity.pop('crops', None)

    def _identify_passage(self, shots: FaceShots) -> Optional[Dict[str, Any]]:
        """`identity` del paso (nivel `shadow`) o None. Corre en el hilo de envío del paso, con presupuesto
        (`LPR_FACE_MATCH_BUDGET_SECONDS`); nunca lanza ni retrasa el paso más allá de él."""
        try:
            return self._shadow_identifier_or_create().identify(shots)
        except Exception:
            logging.exception('Error comparando el rostro del paso de %s', self.cfg.camera_id)
            return None

    # -- interlock del portón: presencia en la puerta peatonal --------------
    def _report_gate_safety(self, result: Any) -> None:
        """Cada cuadro procesado de una cámara con zona `gate-safety` actualiza el casillero del
        reportero (no bloquea: el HTTP va en su hilo). Estado sin confirmar = no se informa nada;
        sin zona = se suelta el estado."""
        reporter = self._gate_reporter
        if reporter is None:
            return
        if not getattr(result, 'gate_active', False):
            reporter.clear()
            return
        state = getattr(result, 'gate_state', None)
        if getattr(result, 'gate_changed', False):
            logging.info('[GATE-SAFETY] %s: puerta peatonal %s', self.cfg.camera_id,
                         'OCUPADA' if state else ('LIBRE' if state is False else 'sin confirmar (sin visión)'))
        if state is not None:
            reporter.report(state)

    def _drop_gate_safety(self) -> None:
        if self._gate_reporter is not None:
            self._gate_reporter.clear()
        safety = getattr(self.pipeline, 'safety', None)
        if safety is not None:
            safety.reset()   # al rehabilitarse, la puerta vuelve a "sin confirmar" y se re-confirma

    def _send_gate_presence(self, occupied: bool, observed_at_ms: int) -> bool:
        """Envío de UN reporte de presencia (lo llama el hilo del reportero). `cameraId` es el id
        real de la cámara (sin el sufijo `_guardia` del manager), igual que las anomalías."""
        payload = {
            'cameraId': self.cfg.camera_id.replace('_guardia', ''),
            'occupied': bool(occupied),
            'observedAt': int(observed_at_ms),
        }
        status = post_gate_safety_presence(self.cfg.backend_url, payload, dry_run=self.cfg.dry_run)
        return is_success(status)

    def _snapshot_b64(self, frame: np.ndarray, bbox, label: str, what: str) -> Optional[str]:
        """Contexto visual: el frame completo con la caja dibujada (JPEG HD en base64: resolución
        nativa, calidad `LPR_EVIDENCE_JPEG_QUALITY`), para anomalías y pasos por igual. Solo en
        memoria: nada se escribe a disco ni se sube desde aquí (el backend la guarda en R2). El
        tope de tamaño del backend lo cuida `encode_evidence_b64` (calidad, luego resolución,
        luego sin foto). Si falla el anotado se envía el recorte; sin `include_snapshot` no hay
        foto."""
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
            return encode_evidence_b64(annotated, what)
        except Exception:
            logging.exception('Error anotando/convirtiendo el frame de %s; se envía el recorte', what)
            try:
                return encode_evidence_b64(frame[y1c:y2c, x1c:x2c], what)
            except Exception:
                logging.exception('Error convirtiendo el recorte a B64')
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
            self._passages_pending += 1
        try:
            fut = self._passage_executor.submit(self._send_passage, photo)
        except RuntimeError:
            # Ya se está apagando: el hilo de envío no acepta más; se envía aquí mismo.
            try:
                self._send_passage(photo)
            finally:
                self._passage_done()
            return
        fut.add_done_callback(self._on_passage_sent)

    def _passage_done(self) -> None:
        with self._photos_lock:
            self._passages_pending = max(0, self._passages_pending - 1)

    def _on_passage_sent(self, fut) -> None:
        self._passage_done()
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
                snapshot_b64 = self._snapshot_b64(
                    photo.frame, photo.bbox, f'P-{decision.track_id} {decision.direction}', 'el paso')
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
        shadow = self._shadow_wanted
        # La persona del paso por su identidad canónica (estable ante cambios de id de ByteTrack).
        person = getattr(decision, 'person_id', -1)
        person = person if person >= 0 else decision.track_id
        # En `shadow` se piden más candidatos que K: `ShadowIdentifier` los reordena por la norma del vector.
        limit = max(int(settings.LPR_FACE_SHOTS), int(settings.LPR_FACE_NORM_CANDIDATES)) if shadow else None
        shots = self._take_face_shots(person, decision.crossed_at, limit)
        if shadow and shots.detecting and not self._identity_backlogged():
            identity = self._identify_passage(shots)
            if identity is not None:
                payload['identity'] = identity
        face = shots.best_now()
        if face is not None:
            payload['face_jpeg_b64'] = face.b64()
            payload['face_quality'] = round(min(1.0, max(0.0, face.quality)), 4)
        self._attach_face_shots(payload, shots)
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
