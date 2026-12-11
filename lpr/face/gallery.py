"""Galeria de rostros de los enrolados para el nivel `shadow`: SOLO en memoria, una por proceso.

    GET {backend}/workers/face-gallery?model=<model_id>&version=<version conocida>   (x-api-key de servicio)
      -> { version, model, unchanged: true }                                          la version sigue vigente
      -> { version, model, people: [ { userId, vectors: [b64 de 2048 bytes], ... } ] }  en otro caso

Reglas que este modulo garantiza (cubiertas por tests):

* Cada vector se valida (2048 bytes exactos = 512 float32 little-endian, finitos, norma ~ 1); el invalido
  se descarta y la persona que se queda sin vectores tambien. Si `model` no coincide con el `model_id`
  local (otro par de pesos), la galeria queda VACIA con un aviso: vectores de otro modelo no se comparan.
* La galeria vive solo en memoria (`FaceGallery`, identidad = `userId`). NUNCA se escribe a disco y NUNCA se
  registra un vector ni un `userId`: los logs dicen cuantas personas y la version.
* Un unico hilo por proceso (`GalleryService`) la refresca cada `LPR_FACE_GALLERY_REFETCH_SECONDS` (minimo
  15 s) y solo corre mientras alguna camara este en `shadow`; sin camaras en `shadow` se detiene y SUELTA la
  galeria. Los pedidos reutilizan `fetch_camera_json` (sin redirecciones, con timeout, nunca lanza, nunca
  registra el cuerpo).
* Si un pedido falla se conserva la galeria anterior, pero solo hasta `LPR_FACE_GALLERY_MAX_AGE_SECONDS`
  desde el ultimo refresco logrado (un `unchanged` tambien cuenta): pasado ese tope se descarta y
  `current()` devuelve `None` (falla cerrado: no se sigue comparando contra personas que pudieron revocar).
  La caducidad se evalua al LEER, asi que vale aunque el hilo de refresco este caido o bloqueado.
"""
import base64
import binascii
import logging
import math
import threading
import time
from dataclasses import dataclass
from typing import Any, Callable, Hashable, Optional, Set, Tuple
from urllib.parse import quote

import numpy as np

from lpr.face.embedder import EMBEDDING_DIM
from lpr.face.matcher import FaceGallery

VECTOR_BYTES = EMBEDDING_DIM * 4
# Tolerancia de la norma de un vector del backend (`|norma - 1|`): float32 normalizado se desvia ~1e-6.
NORM_TOLERANCE = 0.02
# Topes defensivos (un backend con un error no debe poder agotar la RAM del worker).
MAX_PEOPLE = 10_000
MAX_VECTORS_PER_PERSON = 64
MAX_USER_ID_LENGTH = 128
# Minimo efectivo del refresco (el pedido pesa: la galeria entera si cambio).
MIN_REFETCH_SECONDS = 15.0
FETCH_TIMEOUT_SECONDS = 10.0
# Tope del cuerpo de la respuesta (10.000 personas x 64 vectores x 2.7 KB ya serian ~1.7 GB: un backend con un
# error no debe poder agotar la RAM del worker; una galeria real pesa unos MB).
MAX_RESPONSE_BYTES = 64 * 1024 * 1024
# Tras un fallo se reintenta antes que el intervalo normal (2, 4, 8 s... acotado por el intervalo).
BACKOFF_BASE_SECONDS = 2.0
GALLERY_PATH = '/workers/face-gallery'

Fetcher = Callable[[str, str, float], Optional[dict]]


@dataclass(frozen=True)
class GallerySnapshot:
    """Una galeria vigente. `gallery` no se muta despues de publicarse (se reemplaza entera)."""
    gallery: FaceGallery
    version: str
    model: str
    loaded_at: float          # reloj monotonico del ultimo refresco logrado


@dataclass(frozen=True)
class ParsedGallery:
    """Resultado de interpretar una respuesta. `kind`: 'full' | 'unchanged' | 'model_mismatch' | 'invalid'."""
    kind: str
    version: str = ''
    model: str = ''
    gallery: Optional[FaceGallery] = None
    people: int = 0
    vectors: int = 0
    discarded_vectors: int = 0
    discarded_people: int = 0


# --------------------------------------------------------------------------
# Parseo y validacion (puro)
# --------------------------------------------------------------------------
def decode_vector(raw: Any) -> Optional[np.ndarray]:
    """base64 de 512 float32 little-endian (2048 bytes) -> vector (512,) o None si no es valido
    (no es base64, otro largo, no finito o de norma lejana a 1)."""
    if not isinstance(raw, str) or len(raw) > VECTOR_BYTES * 2:
        return None
    try:
        data = base64.b64decode(raw, validate=True)
    except (binascii.Error, ValueError):
        return None
    if len(data) != VECTOR_BYTES:
        return None
    vector = np.frombuffer(data, dtype='<f4').astype(np.float32)
    if not np.all(np.isfinite(vector)):
        return None
    norm = float(np.linalg.norm(vector))
    if not math.isfinite(norm) or abs(norm - 1.0) > NORM_TOLERANCE:
        return None
    return vector


def build_gallery(people: Any) -> Tuple[FaceGallery, int, int, int]:
    """`people` (lista de `{userId, vectors}`) -> (galeria, vectores validos, vectores descartados, personas
    descartadas). Una persona sin vectores validos, o con un `userId` invalido, no entra. Un `userId`
    repetido junta sus vectores. Un elemento que no es un objeto cuenta como persona descartada."""
    gallery = FaceGallery()
    kept_vectors = discarded_vectors = discarded_people = 0
    if not isinstance(people, list):
        return gallery, 0, 0, 0
    if len(people) > MAX_PEOPLE:
        discarded_people += len(people) - MAX_PEOPLE
        people = people[:MAX_PEOPLE]
    for entry in people:
        user_id = entry.get('userId') if isinstance(entry, dict) else None
        raw_vectors = entry.get('vectors') if isinstance(entry, dict) else None
        if not isinstance(user_id, str) or not user_id or len(user_id) > MAX_USER_ID_LENGTH \
                or not isinstance(raw_vectors, list):
            discarded_people += 1
            continue
        if len(raw_vectors) > MAX_VECTORS_PER_PERSON:
            discarded_vectors += len(raw_vectors) - MAX_VECTORS_PER_PERSON
            raw_vectors = raw_vectors[:MAX_VECTORS_PER_PERSON]
        valid = [v for v in (decode_vector(raw) for raw in raw_vectors) if v is not None]
        discarded_vectors += len(raw_vectors) - len(valid)
        if not valid:
            discarded_people += 1
            continue
        gallery.add(user_id, np.stack(valid))
        kept_vectors += len(valid)
    return gallery, kept_vectors, discarded_vectors, discarded_people


def parse_gallery_response(data: Any, expected_model: str) -> ParsedGallery:
    """Interpreta el cuerpo de `GET /workers/face-gallery`. NUNCA lanza ni registra su contenido."""
    if not isinstance(data, dict):
        return ParsedGallery('invalid')
    version, model = data.get('version'), data.get('model')
    if not isinstance(version, str) or not version or not isinstance(model, str):
        return ParsedGallery('invalid')
    if model != expected_model:
        return ParsedGallery('model_mismatch', version=version, model=model)
    if data.get('unchanged') is True:
        return ParsedGallery('unchanged', version=version, model=model)
    if not isinstance(data.get('people'), list):
        return ParsedGallery('invalid')
    gallery, vectors, discarded_vectors, discarded_people = build_gallery(data['people'])
    return ParsedGallery('full', version=version, model=model, gallery=gallery, people=len(gallery),
                         vectors=vectors, discarded_vectors=discarded_vectors, discarded_people=discarded_people)


def current_model_id() -> str:
    """`model_id` del par de pesos configurado (el mismo que informa `POST /face/analyze`)."""
    from lpr.face.enroll_service import model_id
    from lpr.settings import settings
    return model_id(settings.LPR_FACE_DETECTOR_FILE, settings.LPR_FACE_EMBEDDER_FILE)


def _default_fetch(backend_url: str, path: str, timeout: float) -> Optional[dict]:
    from lpr.api.client import fetch_camera_json
    return fetch_camera_json(backend_url, path, timeout=timeout, max_bytes=MAX_RESPONSE_BYTES)


def _warm_embedder() -> None:
    """Carga el embedder compartido en el hilo de la galeria (no en el del primer paso): con el modelo ya cargado
    el primer paso del dia no gasta su presupuesto en leer pesos. Un fallo se recuerda 30 s y se reintenta.
    Solo se llama cuando la galeria vigente TIENE personas (sin ellas no se vectoriza a nadie)."""
    from lpr.face.shared_models import get_shared_models
    get_shared_models().get_embedder()


# --------------------------------------------------------------------------
# Servicio de la galeria (un hilo por proceso)
# --------------------------------------------------------------------------
class GalleryService:
    """Mantiene la galeria del proceso. `set_wanted(owner, True, url)` la pide (una camara en `shadow`) y
    `set_wanted(owner, False)` la suelta; el hilo corre mientras haya algun dueno.

    `refetch_seconds`, `max_age_seconds`, `model` y `fetch` se resuelven al usarse si no se inyectan
    (settings / `fetch_camera_json`): los tests los fijan y manejan el reloj con `clock`."""

    def __init__(self, fetch: Optional[Fetcher] = None, clock: Callable[[], float] = time.monotonic,
                 refetch_seconds: Optional[float] = None, max_age_seconds: Optional[float] = None,
                 model: Optional[str] = None, use_thread: bool = True,
                 warm_up: Optional[Callable[[], None]] = None) -> None:
        self._fetch = fetch or _default_fetch
        self._warm_up = warm_up or _warm_embedder
        self._clock = clock
        self._refetch_seconds = refetch_seconds
        self._max_age_seconds = max_age_seconds
        self._model = model
        self._use_thread = use_thread
        self._lock = threading.Lock()                    # dueños, snapshot y arranque/parada del hilo
        self._owners: Set[Hashable] = set()
        self._backend_url = ''
        self._snapshot: Optional[GallerySnapshot] = None
        self._thread: Optional[threading.Thread] = None
        self._wake = threading.Event()                   # despierta al hilo (parada)
        self._expired_logged = False
        self._mismatch_logged: Optional[Tuple[str, str]] = None
        self.fetches = 0                                 # pedidos hechos (tests / diagnostico)

    # -- configuracion resuelta perezosamente --------------------------------
    def refetch_seconds(self) -> float:
        raw = self._refetch_seconds
        if raw is None:
            from lpr.settings import settings
            raw = float(settings.LPR_FACE_GALLERY_REFETCH_SECONDS)
        return max(MIN_REFETCH_SECONDS, float(raw))

    def max_age_seconds(self) -> float:
        """Antiguedad maxima de la galeria. Nunca menos de 2 intervalos de refresco mas el timeout del pedido:
        con un tope menor la galeria se vaciaria entre dos refrescos sanos."""
        raw = self._max_age_seconds
        if raw is None:
            from lpr.settings import settings
            raw = float(settings.LPR_FACE_GALLERY_MAX_AGE_SECONDS)
        return max(float(raw), 2.0 * self.refetch_seconds() + FETCH_TIMEOUT_SECONDS)

    def model(self) -> str:
        return self._model if self._model is not None else current_model_id()

    # -- lectura --------------------------------------------------------------
    def current(self) -> Optional[GallerySnapshot]:
        """La galeria vigente o `None` (aun no cargada, sin camaras en `shadow` o caducada)."""
        with self._lock:
            snapshot = self._snapshot
            if snapshot is None:
                return None
            if self._clock() - snapshot.loaded_at > self.max_age_seconds():
                self._snapshot = None
                self._log_expired()
                return None
            return snapshot

    # -- dueños / hilo --------------------------------------------------------
    def set_wanted(self, owner: Hashable, wanted: bool, backend_url: str = '') -> None:
        """Una camara en `shadow` (`wanted`) o que dejo de estarlo. Idempotente; arranca/para el hilo."""
        with self._lock:
            if wanted:
                if not self._owners and backend_url:
                    self._backend_url = backend_url
                self._owners.add(owner)
                self._start_thread_locked()
            else:
                self._owners.discard(owner)
                if not self._owners:
                    self._stop_locked()

    @property
    def owners(self) -> int:
        with self._lock:
            return len(self._owners)

    @property
    def running(self) -> bool:
        thread = self._thread
        return thread is not None and thread.is_alive()

    def stop(self) -> None:
        with self._lock:
            self._owners.clear()
            self._stop_locked()

    def _start_thread_locked(self) -> None:
        if not self._use_thread or self.running:
            return
        self._wake = threading.Event()
        thread = threading.Thread(target=self._loop, args=(self._wake,), name='face-gallery', daemon=True)
        self._thread = thread
        thread.start()

    def _stop_locked(self) -> None:
        self._wake.set()
        self._thread = None
        if self._snapshot is not None:
            logging.info('[FACE] galeria de rostros liberada (ninguna camara en shadow)')
        self._snapshot = None
        self._expired_logged = False
        self._mismatch_logged = None

    def _loop(self, wake: threading.Event) -> None:
        """Hilo UNICO por proceso: refresca ya y luego cada `refetch_seconds` (con backoff si falla)."""
        failures = 0
        while not wake.is_set():
            ok = False
            try:
                ok = self.refresh(wake)
                if not wake.is_set() and self._has_people():
                    self._warm_up()
            except Exception:
                logging.exception('[FACE] error inesperado refrescando la galeria de rostros')
            failures = 0 if ok else failures + 1
            delay = self.refetch_seconds()
            if failures:
                delay = min(delay, BACKOFF_BASE_SECONDS * (2 ** (failures - 1)))
            if wake.wait(delay):
                break
            self.current()                                # caduca la galeria aunque los pedidos fallen

    # -- refresco --------------------------------------------------------------
    def _has_people(self) -> bool:
        snapshot = self.current()
        return snapshot is not None and len(snapshot.gallery) > 0

    def refresh(self, wake: Optional[threading.Event] = None) -> bool:
        """Un pedido. True si el backend respondio con algo valido (galeria nueva, `unchanged` o modelo distinto).
        `wake` es el evento de parada del hilo que lo pide: si se activa mientras el pedido volaba (stop() y luego
        set_wanted(True) crean un hilo nuevo), este hilo viejo NO publica su resultado."""
        with self._lock:
            backend_url = self._backend_url if self._owners else ''
            known = self._snapshot.version if self._snapshot is not None else ''
        if not backend_url:
            return False
        model = self.model()
        path = f'{GALLERY_PATH}?model={quote(model, safe="")}'
        if known:
            path += f'&version={quote(known, safe="")}'
        self.fetches += 1
        data = self._fetch(backend_url, path, FETCH_TIMEOUT_SECONDS)
        if data is None:
            return False                                  # el cliente ya registro el motivo; se conserva la anterior
        parsed = parse_gallery_response(data, model)
        now = self._clock()
        if parsed.kind == 'invalid':
            logging.warning('[FACE] respuesta de la galeria de rostros invalida: se conserva la anterior')
            return False
        if parsed.kind == 'model_mismatch':
            self._publish(GallerySnapshot(FaceGallery(), '', model, now), wake)
            if self._mismatch_logged != (model, parsed.model):
                self._mismatch_logged = (model, parsed.model)
                logging.warning('[FACE] la galeria es de otro modelo de rostro (local=%s, backend=%s): galeria vacia; '
                                'enrola de nuevo con el modelo actual o alinea LPR_FACE_*_FILE', model, parsed.model)
            return True
        self._mismatch_logged = None
        if parsed.kind == 'unchanged':
            with self._lock:
                if wake is not None and wake.is_set():
                    return False                          # hilo detenido: no toca la galeria del hilo nuevo
                snapshot = self._snapshot
                if snapshot is None or snapshot.version != parsed.version:
                    # Dijo "sin cambios" para una version que no tenemos: pedir la galeria entera la proxima vez.
                    self._snapshot = None if snapshot is None else GallerySnapshot(
                        snapshot.gallery, '', snapshot.model, snapshot.loaded_at)
                    inconsistent = True
                else:
                    self._snapshot = GallerySnapshot(snapshot.gallery, snapshot.version, snapshot.model, now)
                    self._expired_logged = False
                    inconsistent = False
            if inconsistent:
                logging.warning('[FACE] la galeria dice "unchanged" para una version que no tengo: se pedira completa')
                return False
            return True
        assert parsed.gallery is not None
        if not self._publish(GallerySnapshot(parsed.gallery, parsed.version, model, now), wake):
            return False
        logging.info('[FACE] galeria de rostros cargada: %d personas, %d vectores, version %s (%d vectores y %d '
                     'personas descartados)', parsed.people, parsed.vectors, parsed.version,
                     parsed.discarded_vectors, parsed.discarded_people)
        return True

    def _publish(self, snapshot: GallerySnapshot, wake: Optional[threading.Event] = None) -> bool:
        with self._lock:
            if not self._owners or (wake is not None and wake.is_set()):
                return False                              # se paro mientras el pedido volaba: no se retiene
            self._snapshot = snapshot
            self._expired_logged = False
            return True

    def _log_expired(self) -> None:
        if not self._expired_logged:
            self._expired_logged = True
            logging.warning('[FACE] la galeria de rostros no se pudo refrescar en %.0f s: se VACIA (no se compara '
                            'hasta tener una vigente)', self.max_age_seconds())


_service: Optional[GalleryService] = None
_service_lock = threading.Lock()


def get_gallery_service() -> GalleryService:
    """La galeria del proceso (una por proceso y condominio: la API key de servicio es del condominio)."""
    global _service
    if _service is None:
        with _service_lock:
            if _service is None:
                _service = GalleryService()
    return _service


def set_gallery_service(service: Optional[GalleryService]) -> None:
    """Sustituye el singleton (tests). `None` lo descarta (y para su hilo)."""
    global _service
    with _service_lock:
        old, _service = _service, service
    if old is not None and old is not service:
        old.stop()
