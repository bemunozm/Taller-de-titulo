import json
import requests
import logging
import time
from typing import Optional
from lpr.settings import settings
from lpr.utils.pii import mask_plate

# Estados que `post_event`/`_post_request` devuelven cuando NO hubo respuesta HTTP:
# * STATUS_NOT_SENT: el request no llegó al backend (DNS, conexión rechazada,
#   timeout al conectar): es seguro reintentar y NO se consume el dedupe.
# * STATUS_MAYBE_SENT: el request pudo llegar (timeout leyendo la respuesta,
#   conexión cortada a mitad): el backend pudo haberlo procesado y abierto el
#   portón. No se reintenta (duplicaría el evento) y el dedupe SÍ se consume para
#   no reabrir.
STATUS_NOT_SENT = -1
STATUS_MAYBE_SENT = -2

def service_headers() -> dict:
    """Headers de autenticación del worker contra el backend.

    Los endpoints de máquina (ingesta: detections/plates,
    detections/plates/attempts, POST anomalies; y la lectura de zonas del
    Guardián, GET anomalies/cameras/:id/zones) exigen la API key de servicio
    de better-auth en el header `x-api-key` (ServiceApiKeyGuard en el
    backend). Es la única credencial: el Bearer JWT legacy se retiró en la
    Fase 4 (P2). Sin `LPR_SERVICE_API_KEY` el backend responde 401.
    """
    headers = {}
    if settings.LPR_SERVICE_API_KEY:
        headers['x-api-key'] = settings.LPR_SERVICE_API_KEY
    else:
        logging.warning(
            'LPR_SERVICE_API_KEY no está configurada — el backend rechazará este request '
            'con 401 si el endpoint exige API key de servicio (ver docs/modulos/auth-multitenant.md).'
        )
    return headers


def classify_post_exception(exc: BaseException) -> int:
    """`STATUS_NOT_SENT` si el request seguro no llegó al backend; `STATUS_MAYBE_SENT`
    ante cualquier duda (ante la duda, el dedupe se consume: es más seguro perder
    un evento que reabrir el portón)."""
    if isinstance(exc, requests.exceptions.ConnectTimeout):
        return STATUS_NOT_SENT
    if isinstance(exc, requests.exceptions.ReadTimeout):
        return STATUS_MAYBE_SENT
    if isinstance(exc, requests.exceptions.SSLError):
        return STATUS_NOT_SENT  # falla el handshake antes de enviar el cuerpo
    if isinstance(exc, requests.exceptions.ConnectionError):
        # `ConnectionError(MaxRetryError(reason=NewConnectionError|NameResolutionError))`
        # = no se pudo ni abrir la conexión. Un "Connection aborted" (ProtocolError)
        # ocurre con la conexión ya abierta: el request pudo haberse enviado.
        reason = getattr(exc.args[0], 'reason', None) if exc.args else None
        name = type(reason).__name__
        if name in ('NewConnectionError', 'NameResolutionError', 'ConnectTimeoutError'):
            return STATUS_NOT_SENT
        return STATUS_MAYBE_SENT
    return STATUS_MAYBE_SENT


def _redact_dto_for_log(dto: dict) -> dict:
    """Copia del DTO apta para logs: patente enmascarada y sin la imagen base64."""
    safe = dict(dto)
    safe.pop('snapshot_jpeg_b64', None)  # bitácora peatonal: la foto viaja al nivel raíz
    safe.pop('full_frame_jpeg_b64', None)  # cruce de vehículo: el cuadro también va al nivel raíz
    safe.pop('face_jpeg_b64', None)      # y el recorte del rostro (modulo de rostro)
    if 'face_shots' in safe:             # recortes alineados de auditoria: solo cuantos viajan, nunca las imagenes
        shots = safe['face_shots']
        safe['face_shots'] = f'<{len(shots)} recortes>' if isinstance(shots, list) else '<redacted>'
    identity = safe.get('identity')
    if identity is not None:             # identificacion en sombra: de ella solo el motivo (nada de userId/puntajes)
        safe['identity'] = {'reason': identity.get('reason')} if isinstance(identity, dict) else '<redacted>'
    for key in ('plate', 'plate_raw'):
        if key in safe:
            safe[key] = mask_plate(safe[key])
    meta = safe.get('meta')
    if isinstance(meta, dict):
        safe['meta'] = {k: v for k, v in meta.items()
                        if k not in ('snapshot_jpeg_b64', 'full_frame_jpeg_b64', 'char_confidences')}
    return safe


def _post_request(url: str, dto: dict, dry_run: bool = True) -> int:
    """Función base para envíos POST al backend con reintentos y auth.

    Devuelve el código HTTP, `STATUS_NOT_SENT` (-1) o `STATUS_MAYBE_SENT` (-2).
    Solo se reintenta cuando el request seguro no llegó. Nunca sigue redirects:
    el `x-api-key` terminaría en otro host.
    """
    if dry_run:
        logging.info('DRY RUN - evento (no enviado) a %s: %s', url, _redact_dto_for_log(dto))
        return 200

    headers = {'Content-Type': 'application/json', **service_headers()}

    attempts = 3
    backoff = 1.0
    for attempt in range(1, attempts + 1):
        try:
            resp = requests.post(url, json=dto, headers=headers, timeout=10, allow_redirects=False)
            logging.info('POST %s -> %s (attempt %d)', url, resp.status_code, attempt)
            return resp.status_code
        except Exception as exc:
            outcome = classify_post_exception(exc)
            logging.exception('Error POST hacia backend %s (attempt %d, %s)', url, attempt,
                              'no enviado' if outcome == STATUS_NOT_SENT else 'posiblemente enviado')
            if outcome == STATUS_MAYBE_SENT:
                return STATUS_MAYBE_SENT  # reintentar duplicaría el evento
            if attempt < attempts:
                time.sleep(backoff)
                backoff *= 2
    return STATUS_NOT_SENT

# Un backend sin actualizar rechaza con 400 lo que no conoce (claves nuevas) o lo que supera su
# tope (fotos HD); un proxy puede responder 413. El registro vale más que la foto: ante esos
# códigos se reintenta UNA vez por escalón sin la(s) imagen(es) que pudo causar el rechazo. Un
# 400 sin imágenes de por medio no se reintenta (el cuerpo ya no cambiaría).
_IMAGE_REJECTED_STATUSES = (400, 413)
_image_fallback_warned: set = set()
# El rechazo de `identity` es sistematico si el backend no la acepta (sin actualizar, o con una regla que la
# rechaza siempre): un unico WARNING lo esconderia para siempre. Mientras siga ocurriendo se repite a lo sumo
# cada `IDENTITY_REJECT_WARN_INTERVAL_S` con la cuenta de pasos afectados desde el aviso anterior.
IDENTITY_REJECT_WARN_INTERVAL_S = 600.0
_degrade_repeat: dict = {}     # clave de etapa -> [instante del ultimo WARNING, degradaciones desde entonces]


def _without_paths(dto: dict, paths) -> Optional[dict]:
    """Copia de `dto` sin las claves de `paths` (tuplas: ('k',) o ('meta', 'k')); None si
    ninguna estaba presente (no hay nada que quitar)."""
    reduced = dict(dto)
    removed = False
    for path in paths:
        if len(path) == 1:
            if reduced.pop(path[0], None) is not None:
                removed = True
        else:
            inner = reduced.get(path[0])
            if isinstance(inner, dict) and inner.get(path[1]) is not None:
                reduced[path[0]] = {k: v for k, v in inner.items() if k != path[1]}
                removed = True
    return reduced if removed else None


def _post_degrading_images(url: str, dto: dict, dry_run: bool, stages, what: str) -> int:
    """`_post_request` y, si el backend rechaza el cuerpo (400/413), reintenta sin las imágenes
    de cada escalón de `stages` hasta que lo acepte. El aviso lleva clave por etapa (tipo de evento
    `what` + claves que se quitan): la primera vez va en WARNING y las siguientes en INFO, para no
    inundar el log mientras el backend siga sin actualizar; la etapa `identity` es la excepcion: repite
    el WARNING cada 10 min con la cuenta de pasos afectados (nunca datos personales: solo estado HTTP)."""
    status = _post_request(url, dto, dry_run)
    current = dto
    for paths in stages:
        if status not in _IMAGE_REJECTED_STATUSES:
            break
        reduced = _without_paths(current, paths)
        if reduced is None:
            continue
        dropped = ', '.join('.'.join(p) for p in paths)
        stage_key = f'{what}|{dropped}'
        level = logging.INFO if stage_key in _image_fallback_warned else logging.WARNING
        _image_fallback_warned.add(stage_key)
        suffix = ''
        if paths and paths[0] == ('identity',):
            now = time.monotonic()
            entry = _degrade_repeat.setdefault(stage_key, [float('-inf'), 0])
            entry[1] += 1
            if now - entry[0] >= IDENTITY_REJECT_WARN_INTERVAL_S:
                level = logging.WARNING
                suffix = ' (%d pasos afectados desde el ultimo aviso)' % entry[1]
                entry[0], entry[1] = now, 0
            else:
                level = logging.INFO
        logging.log(level, 'El backend rechazó %s con %s: se reintenta sin %s (¿backend sin actualizar o '
                    'foto sobre su tope?)%s', what, status, dropped, suffix)
        status = _post_request(url, reduced, dry_run)
        current = reduced
    return status


def backend_base_url(backend_url: str) -> str:
    """Raíz de la API a partir de la URL de ingesta configurada.

    `backend_url` puede venir como la raíz (`.../api/v1`) o ya apuntando a la
    ingesta (`.../detections`, `.../detections/plates`, `.../anomalies`); las
    rutas de lectura cuelgan siempre de la raíz.
    """
    base = (backend_url or '').rstrip('/')
    for suffix in ('/detections/plates', '/detections', '/anomalies'):
        if base.endswith(suffix):
            return base[: -len(suffix)]
    return base


def fetch_camera_json(backend_url: str, path: str, timeout: float = 5.0,
                      max_bytes: Optional[int] = None) -> Optional[dict]:
    """GET autenticado (API key de servicio) de una ruta de lectura del backend.

    Devuelve el JSON (objeto) solo ante un 200; ante cualquier otra cosa (4xx,
    5xx, red caída, cuerpo no JSON u otro tipo que un objeto) loguea y devuelve
    `None`. NUNCA lanza: los llamadores deciden qué conservar ante un fallo
    (zonas anteriores, última config válida), así que un `None` jamás debe
    interpretarse como "sin configuración". No se loguea el cuerpo ni los
    headers (la respuesta puede traer datos de la cámara; el request, la key).
    No aplica `dry_run`: es lectura, y un dry-run igual debe usar la config real.
    Con `max_bytes` la respuesta se lee en streaming y se rechaza (None) si el cuerpo lo supera.
    """
    url = f"{backend_base_url(backend_url)}/{path.lstrip('/')}"
    try:
        resp = requests.get(url, headers=service_headers(), timeout=timeout, allow_redirects=False,
                            **({'stream': True} if max_bytes is not None else {}))
    except Exception as exc:
        logging.warning('GET %s falló sin respuesta (%s)', path, type(exc).__name__)
        return None
    if resp.status_code != 200:
        logging.warning('GET %s respondió %s', path, resp.status_code)
        return None
    try:
        if max_bytes is not None:
            body = _read_capped(resp, max_bytes)
            if body is None:
                logging.warning('GET %s respondió un cuerpo mayor a %d bytes: se descarta', path, max_bytes)
                return None
            data = json.loads(body)
        else:
            data = resp.json()
    except Exception:
        logging.warning('GET %s respondió 200 con un cuerpo que no es JSON', path)
        return None
    if not isinstance(data, dict):
        logging.warning('GET %s respondió 200 con un JSON que no es un objeto', path)
        return None
    return data


def _read_capped(resp, max_bytes: int) -> Optional[bytes]:
    """Cuerpo de `resp` (stream) o None si supera `max_bytes` (por Content-Length o leyendo)."""
    try:
        declared = int(resp.headers.get('Content-Length', ''))
    except (TypeError, ValueError):
        declared = -1
    if declared > max_bytes:
        resp.close()
        return None
    chunks, total = [], 0
    for chunk in resp.iter_content(chunk_size=65536):
        total += len(chunk)
        if total > max_bytes:
            resp.close()
            return None
        chunks.append(chunk)
    return b''.join(chunks)


def is_success(status_code: int) -> bool:
    """True si el POST fue aceptado (2xx). Negativos = no hubo respuesta HTTP."""
    return 200 <= int(status_code) < 300


def consumes_dedupe(status_code: int) -> bool:
    """¿El worker debe marcar el dedupe de la patente? Sí si el backend la aceptó
    o si pudo haberla recibido (`STATUS_MAYBE_SENT`); no si seguro no llegó."""
    return is_success(status_code) or int(status_code) == STATUS_MAYBE_SENT


def post_event(backend_url: str, payload: dict, dry_run: bool = True) -> int:
    """Envía una detección de patente (LPR) al backend.

    Devuelve el código HTTP (o -1 sin respuesta); usar `is_success` para saber
    si el backend la aceptó: el dedupe del worker solo se consume en ese caso.
    """
    # Asegurar endpoint de detecciones
    url = backend_url.rstrip('/')
    if not url.endswith('/detections/plates'):
        url += '/detections/plates'

    # Build payload according to CreatePlateDetectionDto
    dto = {
        'cameraId': payload.get('cameraId'),
        'plate': payload.get('plate'),
        'plate_raw': payload.get('plate_raw'),
        'det_confidence': payload.get('det_confidence'),
        'ocr_confidence': payload.get('ocr_confidence'),
        'detectionTimestamp': payload.get('detectionTimestamp'),
    }

    # Meta de patente
    meta = {}
    # `direction` ('entry'|'exit'|'unknown'), `direction_source`
    # ('camera'|'line'|'motion'|'width'|'none') y `track` ({id, reads, votes,
    # winner_share, vehicle_id?}) son el contrato de la ingesta con el
    # seguimiento + voto.
    # `snapshot_jpeg_b64` = recorte de la patente; `full_frame_jpeg_b64` = cuadro completo
    # anotado (`contracts/media-storage.json`). El worker YA NO envía `full_frame_path`.
    allowed_meta = ['bbox', 'snapshot_jpeg_b64', 'full_frame_jpeg_b64', 'char_confidences', 'char_conf_min', 'char_conf_mean',
                    'confirmed_by', 'direction', 'direction_source', 'track', 'timing']
    for k in allowed_meta:
        if k in payload: meta[k] = payload.get(k)
    
    # Fusionar meta si existe
    if 'meta' in payload and isinstance(payload['meta'], dict):
        for k, v in payload['meta'].items():
            if k in allowed_meta: meta[k] = v
            
    if meta: dto['meta'] = meta

    return _post_degrading_images(url, dto, dry_run,
                                  stages=[[('meta', 'full_frame_jpeg_b64')], [('meta', 'snapshot_jpeg_b64')],
                                          # Ultimo escalon: un backend sin actualizar rechaza con 400 la clave
                                          # nueva `meta.timing`; la lectura vale mas que sus instantes.
                                          [('meta', 'timing')]],
                                  what='la patente')

# Claves del cuerpo de `POST /detections/vehicle-crossings` (contracts/vehicle-crossings.json, `ingest.body`).
VEHICLE_CROSSING_DTO_KEYS = ('cameraId', 'vehicleUid', 'direction', 'crossedAt', 'firstSeenAt', 'wokeAt', 'plate',
                             'snapshot_jpeg_b64', 'full_frame_jpeg_b64')


def post_vehicle_crossing(backend_url: str, payload: dict, dry_run: bool = True) -> int:
    """Envía un cruce de vehículo (con o sin patente leída) a `POST /detections/vehicle-crossings`.

    Contrato: `contracts/vehicle-crossings.json` (`ingest`). El backend rechaza claves desconocidas, por
    eso el DTO se arma con una lista cerrada; los opcionales ausentes no se mandan. Si rechaza el cuerpo
    por tamaño o por no conocer una clave (400/413) se reintenta sin el cuadro y luego sin el recorte: el
    cruce vale más que sus fotos. Devuelve el código HTTP o `STATUS_NOT_SENT`/`STATUS_MAYBE_SENT`."""
    url = f'{backend_base_url(backend_url)}/detections/vehicle-crossings'
    dto = {key: payload[key] for key in VEHICLE_CROSSING_DTO_KEYS if payload.get(key) is not None}
    return _post_degrading_images(url, dto, dry_run,
                                  stages=[[('full_frame_jpeg_b64',)], [('snapshot_jpeg_b64',)]],
                                  what='el cruce de vehículo')


def passage_delivery_settled(status_code: int) -> bool:
    """¿El paso de la bitácora peatonal queda resuelto (no se reintenta)?

    Sí si el backend lo aceptó, si pudo haberlo recibido (`STATUS_MAYBE_SENT`) o si lo
    rechazó con un 4xx definitivo (400/401/403/404...: reintentar el mismo cuerpo cada
    cuadro solo martillaría al backend). Un 429 también queda resuelto: es el tope de
    ingesta del backend y reenviar la foto en cada cuadro (5 por segundo) lo agravaría.
    Se reintenta solo con `STATUS_NOT_SENT`, 5xx y 408, que sí pueden resolverse solos."""
    code = int(status_code)
    if consumes_dedupe(code):
        return True
    return 400 <= code < 500 and code != 408


# Claves del cuerpo de `POST /pedestrian-passages` (contracts/pedestrian-passage.json, `ingest.keys`).
PASSAGE_DTO_KEYS = ('cameraId', 'direction', 'crossedAt', 'trackId', 'confidence', 'snapshot_jpeg_b64',
                    'face_jpeg_b64', 'face_quality', 'identity', 'face_shots')


def post_pedestrian_passage(backend_url: str, payload: dict, dry_run: bool = True) -> int:
    """Envía un paso de la bitácora peatonal a `POST /pedestrian-passages`.

    Contrato: `contracts/pedestrian-passage.json` (`ingest`). El backend rechaza claves
    desconocidas, por eso el DTO se arma con una lista cerrada de claves. Los opcionales
    ausentes no se mandan. Si el backend rechaza el cuerpo por tamaño (400/413) o por no conocer
    alguna clave (backend sin actualizar), se degrada en cuatro escalones: primero el detalle de
    auditoria (`face_shots` y `identity.crops` / `identity.aggregation`, claves nuevas y opcionales: un
    backend anterior las rechaza pero entiende el resto), luego `identity` entera (la identificacion en
    sombra), luego el rostro (imagen Y calidad: un backend que no conoce `face_jpeg_b64` tampoco conoce
    `face_quality`) y por ultimo la foto del cuadro: el registro del paso vale mas que cualquiera de ellos."""
    url = f'{backend_base_url(backend_url)}/pedestrian-passages'
    dto = {key: payload[key] for key in PASSAGE_DTO_KEYS if payload.get(key) is not None}
    return _post_degrading_images(url, dto, dry_run,
                                  stages=[[('face_shots',), ('identity', 'crops'), ('identity', 'aggregation')],
                                          [('identity',)], [('face_jpeg_b64',), ('face_quality',)],
                                          [('snapshot_jpeg_b64',)]],
                                  what='el paso peatonal')


# El latido de presencia del interlock es de alta frecuencia y caduca en segundos: UN intento,
# timeouts cortos, sin reintentos ni espera (el hilo que lo envía manda el siguiente latido).
GATE_PRESENCE_TIMEOUT = (1.5, 2.0)


def post_gate_safety_presence(backend_url: str, payload: dict, dry_run: bool = True) -> int:
    """Envía la presencia en la puerta peatonal a `POST /gate-safety/presence`.

    Contrato: `contracts/gate-safety.json`. Cuerpo cerrado `{cameraId, occupied, observedAt}`
    (el backend rechaza claves extra). Devuelve el código HTTP o `STATUS_NOT_SENT` si no hubo
    respuesta. NUNCA lanza, no reintenta y no duerme: ver `GATE_PRESENCE_TIMEOUT`."""
    dto = {key: payload[key] for key in ('cameraId', 'occupied', 'observedAt') if key in payload}
    if dry_run:
        logging.debug('DRY RUN - presencia (no enviada): %s', dto)
        return 200
    url = f'{backend_base_url(backend_url)}/gate-safety/presence'
    try:
        resp = requests.post(url, json=dto, headers={'Content-Type': 'application/json', **service_headers()},
                             timeout=GATE_PRESENCE_TIMEOUT, allow_redirects=False)
    except Exception as exc:
        logging.debug('POST gate-safety/presence falló sin respuesta (%s)', type(exc).__name__)
        return STATUS_NOT_SENT
    return resp.status_code


def post_anomaly(backend_url: str, payload: dict, dry_run: bool = True) -> int:
    """Envía una anomalía visual (Guardia) al backend."""
    # Asegurar endpoint de anomalías
    url = backend_url.rstrip('/')
    if '/detections' in url:
        url = url.replace('/detections', '/anomalies')
    elif not url.endswith('/anomalies'):
        url += '/anomalies'

    # El DTO de anomalía es más flexible pero requiere cameraId y anomalyType.
    # NO se envía mountPath: contenía la URL RTSP con credenciales y el backend
    # identifica la cámara por cameraId.
    dto = {
        'cameraId': payload.get('cameraId'),
        'anomalyType': payload.get('anomalyType'),
        'confidence': payload.get('confidence'),
        'detectionTimestamp': payload.get('detectionTimestamp'),
        'meta': payload.get('meta', {})
    }

    return _post_degrading_images(url, dto, dry_run, stages=[[('meta', 'snapshot_jpeg_b64')]],
                                  what='la anomalía')
