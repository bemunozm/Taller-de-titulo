import logging
import os
import re
from pathlib import Path
from typing import Any, Dict, List, Literal, Mapping, Optional
from types import SimpleNamespace
from pydantic import BaseModel, Field, field_validator

from lpr.utils.direction import DirectionLine
try:
    # pydantic v2+: BaseSettings moved to pydantic-settings package
    from pydantic import BaseSettings  # type: ignore
except Exception:
    try:
        from pydantic_settings import BaseSettings  # type: ignore
    except Exception:
        # fallback: try older pydantic import (v1)
        from pydantic import BaseSettings  # type: ignore


# Secreto compartido backend <-> manager (Fase 4 · P2, hallazgo M4). Mismas
# reglas que backend/src/config/env.validation.ts: secreto real de al menos 32
# caracteres y sin valores de ejemplo. Los mensajes nunca incluyen el valor.
MIN_MANAGER_SECRET_LENGTH = 32
_PLACEHOLDER_PATTERNS = (
    re.compile(r'change[-_ ]?me'),
    re.compile(r'^your[-_]'),
    re.compile(r'^<.*>$'),
    re.compile(r'example'),
    re.compile(r'placeholder'),
    re.compile(r'^(?:changeme|todo|xxx+)$'),
)


def is_placeholder_secret(value: str) -> bool:
    """True si `value` parece un valor de relleno (p. ej. el del .env.example)."""
    normalized = value.strip().lower()
    return any(pattern.search(normalized) for pattern in _PLACEHOLDER_PATTERNS)


def _bad_face_mode(value: object) -> str:
    logging.warning('[SETTINGS] LPR_FACE_MODE=%r is not valid (off | bestshot | shadow): the face module stays OFF',
                    value)
    return 'off'


class Settings(BaseSettings):
    # Manager / backend
    # URL base de la API del backend, CON el prefijo global (p. ej.
    # http://localhost:3000/api/v1). El manager consulta `/workers/cameras`.
    WORKER_BACKEND_URL: Optional[str] = Field(None, min_length=1)
    # Secreto que el backend envía al manager (Authorization: Bearer). Sin
    # valor, el manager rechaza toda petición (fail-closed) salvo el escape
    # hatch de abajo. Con valor, debe ser un secreto real (ver
    # `_validate_manager_secret`): un valor débil impide arrancar.
    WORKER_MANAGER_SECRET: Optional[str] = None
    # Escape hatch solo-dev: permite arrancar el manager SIN secreto. En
    # producción debe quedar en False (fail-closed).
    WORKER_MANAGER_ALLOW_NO_SECRET: bool = False
    WORKER_MANAGER_PORT: int = 8000
    WORKER_MANAGER_HOST: str = '0.0.0.0'
    WORKER_MANAGER_RELOAD: bool = False
    WORKER_MANAGER_WORKERS: int = 1

    # Supervisión de procesos (Fase 3.C — operabilidad). El manager hacía
    # Popen y nunca poll()/wait(): un worker caído quedaba zombie y /health
    # mentía. Este hilo cosecha procesos muertos y los reinicia con backoff,
    # hasta un tope de reinicios por cámara dentro de una ventana.
    # Cada cuántos segundos el manager vuelve a pedir las cámaras al backend tras el primer
    # éxito, para recuperar las que falten. 0 = solo al arrancar (con sus reintentos).
    LPR_RECONCILE_INTERVAL_SECONDS: float = Field(300.0, ge=0)
    LPR_SUPERVISOR_INTERVAL: float = Field(5.0, gt=0)
    LPR_SUPERVISOR_MAX_RESTARTS: int = Field(5, ge=0)
    LPR_SUPERVISOR_RESTART_WINDOW_SECONDS: float = Field(300.0, gt=0)
    LPR_SUPERVISOR_BACKOFF_BASE_SECONDS: float = Field(2.0, gt=0)
    LPR_SUPERVISOR_BACKOFF_MAX_SECONDS: float = Field(60.0, gt=0)
    # Límite duro de CÁMARAS (workers) concurrentes que el manager acepta registrar,
    # sumando los dos modos. Ya no cuenta procesos: hay UN proceso por modo
    # (`patente` y `guardia`) y cada cámara es un hilo dentro de él (lpr/mode_host.py).
    # El nombre se conserva por compatibilidad con .env/compose existentes.
    LPR_MAX_PROCS: int = Field(8, ge=1)
    # Hilos del ThreadPoolExecutor DENTRO de cada worker de cámara (no confundir
    # con LPR_MAX_PROCS, que cuenta cámaras). Declarada acá porque Settings
    # rechaza variables extra del .env; antes los workers la leían de os.environ
    # y ponerla en el .env impedía arrancar.
    LPR_MAX_WORKERS: int = Field(1, ge=1)
    # Hilos de cálculo POR INFERENCIA (torch intra-op, OpenCV, BLAS/OpenMP y el
    # intra-op de onnxruntime del OCR). Con varias cámaras infiriendo a la vez en el
    # mismo proceso, dejar que cada llamada use varios núcleos solo sobresuscribe la
    # CPU: con torch, medido en 4 vCPU Neoverse-N1 con 4 cámaras, 1 hilo da +35 % de fps
    # totales que 2 o 4 (con NCNN en el proceso de patentes 2 hilos sí ayudan). Sube a 2+
    # solo si hay pocas cámaras y núcleos de sobra. El manager lo exporta como
    # OMP_NUM_THREADS/MKL_NUM_THREADS/OPENBLAS_NUM_THREADS al lanzar el proceso (sin
    # pisar lo que defina el operador) y el proceso lo aplica a torch/OpenCV/ORT.
    LPR_INFERENCE_THREADS: int = Field(1, ge=1, le=64)
    # Lo mismo para el proceso del GUARDIAN (hasta ~10 camaras infiriendo a la vez en un
    # proceso: ahi 1 hilo por inferencia es lo que escala). Va aparte de la anterior porque
    # el modo patente puede usar 2 (pocas camaras, mas nucleos libres) sin afectar al Guardian.
    LPR_GUARDIAN_INFERENCE_THREADS: int = Field(1, ge=1, le=64)
    # Runtime de los YOLO (detector de patentes, vehiculos, Guardian):
    #   auto  = NCNN si el paquete `ncnn` importa (en CPU, 2.5-4x mas rapido que torch con las
    #           mismas cajas); si no, o con una GPU, torch. Si falta el export de una forma se
    #           sigue con torch mientras se exporta en segundo plano.
    #   torch = siempre torch (.pt), como antes.
    #   ncnn  = siempre NCNN; falla ruidosamente si no esta el paquete o un export no se puede hacer.
    LPR_RUNTIME: Literal['auto', 'torch', 'ncnn'] = 'auto'
    # Directorio ESCRIBIBLE de los exports NCNN (clave: hash del .pt + forma). Vacio =
    # $XDG_CACHE_HOME/vigilia-lpr/models (~/.cache/vigilia-lpr/models sin XDG).
    LPR_MODEL_CACHE: Optional[str] = None
    # Puerto base (loopback, NO se publica) del canal de control entre el manager y
    # cada proceso por modo: patente = base, guardia = base + 1.
    LPR_HOST_CONTROL_PORT_BASE: int = Field(8100, ge=1024, le=65000)
    # Grupos de camaras de patentes por proceso ADICIONAL (ver lpr/host_shards.py): `a,b;c` =
    # 2 procesos extra. Vacia = un solo proceso patente. Puertos de control: base+2, base+3...
    LPR_PLATE_HOST_GROUPS: str = Field('', max_length=4096)
    # Tiempo máximo (s) que un proceso por modo espera a que sus cámaras liberen las
    # patentes pendientes al detenerse; el manager le da un margen extra antes de matarlo.
    LPR_HOST_STOP_TIMEOUT_SECONDS: float = Field(8.0, gt=0, le=120)

    # LPR worker
    LPR_RTSP_URL: Optional[str] = None
    LPR_CAMERA_ID: Optional[str] = None
    LPR_BACKEND_URL: Optional[str] = None
    # Frecuencia de muestreo del stream (fotogramas por segundo que se envían
    # al detector). Precedencia de la fuente (ver `resolve_sample_fps`):
    #   1. `lprSettings.sampleFps` de la cámara (se fusiona en `apply_camera_settings`),
    #   2. LPR_SAMPLE_FPS,
    #   3. LPR_POLL_INTERVAL (obsoleto, en segundos: fps = 1 / valor),
    #   4. el argv `poll_interval` que pasa el manager,
    #   5. 1 fps.
    # Antes `LPR_POLL_INTERVAL` tenía default 1.0 y `x or y` hacía que el argv
    # NUNCA se usara. Ahora ambos son None si no se configuran.
    LPR_SAMPLE_FPS: Optional[float] = Field(None, gt=0, le=30)
    LPR_POLL_INTERVAL: Optional[float] = Field(None, gt=0)
    # Resolución de entrada del detector (YOLO `imgsz`). 640 es el default de
    # ultralytics y lo que corría en producción; el portón 1920x1080 necesita
    # 1920 para ver patentes de ~40-80 px (evaluación 2026-10-20).
    LPR_DETECTOR_IMGSZ: int = Field(640, ge=32, le=4096)
    # Donde busca el detector la PATENTE en cada cuadro:
    #   zone    = en todo el rectangulo de la zona de deteccion (lo de siempre).
    #   vehicle = solo dentro de las cajas de los vehiculos (+ margen), a la misma escala por
    #             pixel y con ~5x menos pixeles; sin vehiculos, ROI demasiado grande o varios
    #             cuadros seguidos sin patente, ese cuadro usa la zona completa.
    #   shadow  = publica lo de `zone` y ademas corre `vehicle` para comparar (una linea INFO
    #             por camara cada 60 s; cuesta la suma de ambas busquedas).
    LPR_PLATE_SEARCH: Literal['zone', 'vehicle', 'shadow'] = 'zone'
    # Margen que se agrega a cada lado de la caja del vehiculo (fraccion de su ancho/alto, minimo
    # 32 px) antes de buscar la patente, y cuadros seguidos sin ninguna patente (con vehiculos
    # presentes) tras los cuales UN cuadro se busca en la zona completa.
    LPR_PLATE_SEARCH_MARGIN: float = Field(0.15, ge=0, le=1)
    LPR_PLATE_SEARCH_FALLBACK_FRAMES: int = Field(3, ge=1, le=100)
    # Red de seguridad de `vehicle`: pasado este tiempo (segundos del cuadro) desde el ultimo
    # cuadro de zona completa, el cuadro siguiente la usa aunque los ROI "funcionen" (motos o autos
    # lejanos que el modelo de vehiculos no ve mientras otro vehiculo mantiene los ROI con patentes).
    # NO se puede desactivar (gt=0): es la red de seguridad de `vehicle`.
    LPR_PLATE_SEARCH_FULL_EVERY_SECONDS: float = Field(1.0, gt=0, le=5)
    # Que hace `vehicle`/`shadow` cuando TODOS los vehiculos que tocan la zona estan estacionados
    # (detenidos sin patente en su ROI):
    #   skip = ese cuadro no busca patentes (lista vacia); solo la revision periodica de zona completa
    #          (`LPR_PLATE_SEARCH_FULL_EVERY_SECONDS`) y el resto de las reglas siguen mirando la zona.
    #   zone = zona completa en cada cuadro (el comportamiento anterior): sirve para volver atras sin codigo.
    # Solo tiene efecto con `LPR_PLATE_SEARCH=vehicle|shadow`.
    LPR_PLATE_SEARCH_PARKED: Literal['skip', 'zone'] = 'skip'
    # Etapas del pipeline POR CAMARA de patentes:
    #   2 = V (zona + seguimiento de vehiculos) y P (busqueda de patentes + OCR + voto + emision) corren
    #       en dos hilos: V del cuadro N+1 mientras P procesa el N (cola de capacidad 1, orden FIFO).
    #       Sube los fps efectivos cuando sobra CPU; ver docs/modulos/vision.md.
    #   1 = un cuadro a la vez, secuencial (el comportamiento anterior): para volver atras sin codigo.
    # Con 2, cada camara puede tener dos inferencias en vuelo: revisa `LPR_INFERENCE_THREADS`.
    LPR_PIPELINE_STAGES: int = Field(2, ge=1, le=2)
    # Lado mayor de entrada del YOLO del Guardian (personas). 960 = balance velocidad/alcance
    # que corria hasta ahora; bajarlo acelera pero pierde personas lejanas.
    LPR_GUARDIAN_IMGSZ: int = Field(960, ge=32, le=4096)
    # Modulo de rostro del Guardian (`lpr/face/`): el worker Guardian lo usa en el nivel `bestshot`
    # (`LPR_FACE_MODE` + `Camera.guardianFaceMode`; `processor/face_collector.py`) y
    # `lpr/tools/face_replay.py` sirve para medir offline. Los pesos NO van al repo ni se
    # descargan: se leen de LPR_FACE_MODELS_DIR (vacio = no configurado -> FaceModelsUnavailable
    # al cargar). Nombres de archivo configurables; hilos de ONNX Runtime acotados (con varias
    # camaras en el proceso, sin tope cada sesion abre un pool del tamano de la maquina).
    LPR_FACE_MODELS_DIR: str = ''
    LPR_FACE_DETECTOR_FILE: str = 'scrfd_10g_bnkps.onnx'
    LPR_FACE_EMBEDDER_FILE: str = 'adaface_ir101_webface12m.onnx'
    # sha256 (64 hex) OPCIONAL de cada archivo de pesos. Vacio = no se verifica (un aviso unico en
    # el log). Definido y distinto del archivo = `FaceModelsUnavailable`: el rostro queda apagado en
    # el worker, que sigue funcionando. Se calcula una vez por carga de pesos (por bloques).
    LPR_FACE_DETECTOR_SHA256: str = ''
    LPR_FACE_EMBEDDER_SHA256: str = ''
    LPR_FACE_THREADS: int = Field(1, ge=1, le=64)
    # Lado del letterbox cuadrado de entrada de SCRFD (multiplo de 32).
    LPR_FACE_DETECTOR_SIZE: int = Field(640, ge=64, le=2048, multiple_of=32)
    # Enrolamiento facial (`POST /face/analyze` del manager, `lpr/face/enroll_service.py`): los modelos
    # se cargan en la primera peticion y se liberan tras este tiempo sin uso (RAM). Tope de la foto
    # JPEG ya decodificada de base64 (se valida antes de decodificar).
    LPR_FACE_ENROLL_IDLE_SECONDS: float = Field(300.0, ge=5.0, le=86400.0)
    # Default 2_200_000 > 2 MiB (2_097_152, lo que acepta el backend): un archivo en el tope del backend
    # nunca debe ser rechazado aqui (hay un test que lo exige).
    LPR_FACE_ENROLL_MAX_IMAGE_BYTES: int = Field(2_200_000, ge=10_000, le=20_000_000)
    # Admision: analisis simultaneos, peticiones que pueden esperar turno (mas alla: 429 inmediato),
    # espera maxima por turno / candado del servicio (503) y plazo total de una peticion (503; el
    # backend debe esperar al menos este tiempo + un margen antes de dar su propio timeout).
    LPR_FACE_ENROLL_MAX_CONCURRENT: int = Field(1, ge=1, le=8)
    LPR_FACE_ENROLL_MAX_QUEUE: int = Field(2, ge=0, le=32)
    LPR_FACE_ENROLL_WAIT_SECONDS: float = Field(15.0, ge=0.5, le=300.0)
    LPR_FACE_ENROLL_REQUEST_BUDGET_SECONDS: float = Field(25.0, ge=1.0, le=600.0)
    # Nivel del modulo de rostro en este worker (Fase 2). Es el TECHO global: el nivel efectivo de
    # una camara es el minimo entre este y el `faceMode` que el backend le fija. `off` (por
    # defecto) = ningun worker carga modelos de rostro; `bestshot` = adjunta al paso peatonal la
    # mejor foto del rostro (no identifica a nadie ni calcula vectores); `shadow` = ademas compara
    # el rostro con la galeria de enrolados y adjunta el resultado al paso (no muestra ni decide nada).
    LPR_FACE_MODE: Literal['off', 'bestshot', 'shadow'] = 'off'
    # Calidad minima (0..1, `lpr/face/quality.py`) para que un rostro sea candidato a mejor foto.
    LPR_FACE_MIN_QUALITY: float = Field(0.25, ge=0.0, le=1.0)
    # Fraccion superior de la caja de la persona donde se busca el rostro Y donde se acepta (0,4 = cabeza y
    # torso alto; con 1 = cuerpo completo SCRFD adjudicaba rostros de otra gente, ver
    # `lpr/face/association.py`). El ancho del rostro debe ser una fraccion plausible del de la persona
    # (MIN..MAX); un rostro que otra persona libre reclama con >= AMBIGUITY de su ajuste se descarta.
    LPR_FACE_HEAD_FRACTION: float = Field(0.4, gt=0.0, le=1.0)
    LPR_FACE_MIN_WIDTH_RATIO: float = Field(0.10, gt=0.0, le=1.0)
    LPR_FACE_MAX_WIDTH_RATIO: float = Field(0.70, gt=0.0, le=2.0)
    LPR_FACE_AMBIGUITY_RATIO: float = Field(0.85, gt=0.0, le=1.0)
    # Recortes del paso (`lpr/face/selection.py`): el colector guarda un POOL por persona (no sabe aun cuando
    # cruzara la linea) y al enviar el paso se eligen primero los de +-WINDOW s del cruce y se COMPLETA con los
    # mejores del resto del track (la ventana es preferencia, no limite; los de fuera van marcados por su `dt`),
    # separados al menos SEPARATION s (0,2 = un cuadro a 5 fps; 0,25 salta un cuadro de cada dos y costo 0,08 de
    # puntaje en la medicion del 2026-12-16).
    LPR_FACE_POOL_SIZE: int = Field(16, ge=1, le=64)
    LPR_FACE_SHOTS: int = Field(5, ge=1, le=5)
    LPR_FACE_CROSSING_WINDOW_S: float = Field(1.5, gt=0.0, le=30.0)
    LPR_FACE_SHOT_MIN_SEPARATION_S: float = Field(0.2, ge=0.0, le=5.0)
    # Mejor toma por la NORMA del vector AdaFace (`processor/face_identity.py`): hasta NORM_CANDIDATES recortes
    # (los de la ventana primero) se vectorizan en un lote y se reordenan por
    # NORM_WEIGHT * norma/norma_maxima + (1 - NORM_WEIGHT) * calidad barata (la ventana primero). 0 candidatos =
    # solo se vectorizan los K y manda la calidad barata. Cada recorte cuesta ~77-93 ms en produccion (10 = ~0,9 s
    # del presupuesto de 3 s). Un peso de 0,8 o 1,0 se midio peor (baja el puntaje de un residente identificado).
    LPR_FACE_NORM_CANDIDATES: int = Field(10, ge=0, le=16)
    LPR_FACE_NORM_WEIGHT: float = Field(0.7, ge=0.0, le=1.0)
    # Como se junta la evidencia de los recortes (`lpr/face/matcher.py`): `topk` (por defecto: promedio de la
    # similitud de los TOPK mejores recortes por calidad, sin mayoria), `vote` (mayoria de recortes + medias, lo
    # anterior) o `mean` (promedio ponderado de los vectores). Un valor desconocido cae a `topk`.
    LPR_FACE_AGGREGATION: Literal['topk', 'vote', 'mean'] = 'topk'
    LPR_FACE_TOPK: int = Field(3, ge=1, le=5)
    # Detalle de auditoria que el paso lleva al backend: `face_shots` (<= 5 recortes alineados + metadatos) y
    # `identity.aggregation` / `identity.crops`. Apagarlo no cambia nada mas.
    LPR_FACE_SEND_AUDIT_DETAIL: bool = True
    # `identity.crops[].top1_user_id` = el vecino mas cercano de cada recorte AUNQUE la persona no se
    # identifique (hace falta para calibrar). Apagado va en null y solo viajan los puntajes. El backend
    # lo guarda tras el permiso `biometrics.review`.
    LPR_FACE_AUDIT_CROP_USER_IDS: bool = True
    # `top1_user_id` por recorte solo si top1 >= umbral - este margen (por debajo va null, con los puntajes).
    LPR_FACE_AUDIT_CROP_MARGIN: float = 0.10
    # Nivel `shadow` (identificacion en sombra, `lpr/face/gallery.py` + `processor/face_identity.py`).
    # Galeria de vectores de los enrolados: SOLO en memoria, un hilo por proceso la refresca cada
    # `LPR_FACE_GALLERY_REFETCH_SECONDS` (minimo efectivo 15 s) y, si no logra refrescarla en
    # `LPR_FACE_GALLERY_MAX_AGE_SECONDS`, se VACIA (falla cerrado: una persona revocada no debe seguir
    # reconociendose). Umbral y margen son ESTIMACIONES SIN CALIBRAR (el unico dato real son seis
    # recortes de una misma persona en esta camara, con similitudes entre 0,19 y 0,64): se calibran con
    # `lpr/tools/face_replay.py`. El presupuesto acota cuanto puede retrasar el envio del paso la
    # vectorizacion + comparacion (excedido: el paso se envia sin `identity`).
    LPR_FACE_GALLERY_REFETCH_SECONDS: float = Field(60.0, gt=0.0, le=3600.0)
    LPR_FACE_GALLERY_MAX_AGE_SECONDS: float = Field(900.0, ge=30.0, le=86400.0)
    # Rangos = los del backend (`identity.threshold` / `identity.minMargin`: 0..1, ver
    # `contracts/pedestrian-passage.json`); un test los compara. Un valor fuera de rango impide arrancar
    # (validacion estricta, como el resto de numericos: no hay patron tolerante para ellos). Los defaults
    # (0,35 / 0,05) difieren a proposito de `DEFAULT_THRESHOLD` / `DEFAULT_MIN_MARGIN` de `face/matcher.py`
    # (0,45 / 0,08, conservadores para la herramienta offline `face_replay`): en sombra se prefiere medir
    # mas candidatos para calibrar, y como no muestra ni decide nada un umbral laxo no tiene efecto operativo.
    LPR_FACE_MATCH_THRESHOLD: float = Field(0.35, ge=0.0, le=1.0)
    LPR_FACE_MATCH_MIN_MARGIN: float = Field(0.05, ge=0.0, le=1.0)
    LPR_FACE_MATCH_BUDGET_SECONDS: float = Field(3.0, ge=0.1, le=30.0)
    # Cuadros por segundo a los que muestrea el Guardian una camara que tiene "linea de paso"
    # (bitacora peatonal): a 1 fps una persona cruza una linea en 1-2 cuadros y el cruce no es
    # fiable. Sin linea la camara muestrea como siempre. Si la camara ya muestrea mas rapido,
    # se respeta esa cadencia (nunca baja).
    LPR_GUARDIAN_PASSAGE_FPS: float = Field(5.0, ge=1.0, le=15.0)
    # Interlock del portón (zona "gate-safety" de la camara de la puerta peatonal): la presencia
    # se informa al backend cada LPR_GATE_SAFETY_HEARTBEAT_SECONDS (y al instante en cada cambio);
    # pasar a "libre" exige LPR_GATE_SAFETY_CLEAR_SECONDS sostenidos con inferencia y sin personas;
    # la camara muestrea a >= LPR_GATE_SAFETY_FPS (nunca mas lento); una persona cuenta si sus pies o
    # su centro caen en la zona o si al menos LPR_GATE_SAFETY_MIN_OVERLAP de su caja la toca.
    LPR_GATE_SAFETY_CLEAR_SECONDS: float = Field(2.0, ge=0.5, le=30.0)
    LPR_GATE_SAFETY_HEARTBEAT_SECONDS: float = Field(1.0, ge=0.5, le=2.0)
    LPR_GATE_SAFETY_FPS: float = Field(2.0, ge=1.0, le=15.0)
    LPR_GATE_SAFETY_MIN_OVERLAP: float = Field(0.15, gt=0.0, le=1.0)
    # Dispositivo del detector ("cpu", "cuda:0"...). None = automático de
    # ultralytics. Es del HOST (hardware), por eso es global y no por cámara.
    LPR_DEVICE: Optional[str] = None
    LPR_OCR_DEVICE: str = Field('cpu', min_length=1)
    # Filtro de forma del recorte de la patente (antes hardcodeado). `MAX_W`
    # vacío = sin tope. Defaults conservadores = el comportamiento previo.
    LPR_CROP_MIN_W: int = Field(30, ge=0)
    LPR_CROP_MAX_W: Optional[int] = Field(None, ge=1)
    LPR_CROP_MIN_H: int = Field(10, ge=0)
    LPR_CROP_MIN_AREA: int = Field(300, ge=0)
    LPR_CROP_MIN_RATIO: float = Field(2.0, gt=0)
    LPR_CROP_MAX_RATIO: float = Field(12.0, gt=0)
    # Seguimiento + voto (reemplaza `plate_sightings`/`should_confirm`): lecturas
    # concordantes de UN mismo vehículo necesarias para emitir, y segundos sin
    # ver la patente tras los cuales el seguimiento se cierra.
    LPR_CONFIRM_READS: int = Field(3, ge=1, le=10)
    LPR_TRACK_MAX_GAP_SECONDS: float = Field(1.5, gt=0)
    # Participación mínima del texto ganador (ponderada por confianza OCR) para emitir.
    LPR_MIN_WINNER_SHARE: float = Field(0.6, ge=0, le=1)
    # Direccion por linea de cruce: tras confirmar la patente, la emision espera
    # hasta este tiempo a que el VEHICULO cruce la linea configurada; vencido,
    # emite con el mejor respaldo (motion > width > unknown). 0 = no esperar.
    # Solo por entorno (no por camara): el backend no lo gobierna.
    LPR_DIRECTION_WAIT_SECONDS: float = Field(4.0, ge=0, le=30)
    # Modelo COCO para seguir vehiculos (ByteTrack). Vacio = el `yolo11n.pt` de lpr/.
    LPR_VEHICLE_MODEL: str = ''
    # Seguimiento de vehiculos (ByteTrack) y voto por vehiculo. Solo por entorno.
    # Segundos que ByteTrack conserva un vehiculo perdido (`track_buffer` = ceil(s * sample_fps)).
    LPR_VEHICLE_LOST_SECONDS: float = Field(3.0, gt=0, le=30)
    # Un id nuevo que nace cerca de uno perdido hace <= estos segundos hereda su id
    # canonico (el vehiculo es el mismo). 0 = sin reenlace.
    LPR_VEHICLE_RELINK_SECONDS: float = Field(2.0, ge=0, le=10)
    # Cruces de vehiculo (con o sin patente): cada vehiculo que cruza la linea de direccion de una
    # camara LPR se envia UNA vez a POST /detections/vehicle-crossings (total de vehiculos que entran
    # o salen, base del porcentaje de lectura de patentes). False = el worker no emite cruces. Solo por
    # entorno. Las camaras sin directionLine valida nunca emiten cruces.
    LPR_EMIT_VEHICLE_CROSSINGS: bool = True
    # Tras confirmar la patente de un vehiculo vivo con participacion ganadora < 0.8,
    # espera hasta estos segundos por mas lecturas antes de emitir. 0 = no esperar.
    LPR_VOTE_SETTLE_SECONDS: float = Field(1.0, ge=0, le=10)
    # True (defecto): el texto se decide con las lecturas hasta el fin de la espera de
    # asentamiento; las de la espera de direccion no votan (solo alimentan el aviso de
    # 'posible lectura corregida'). False: votan todas.
    LPR_VOTE_FREEZE_AFTER_SETTLE: bool = True
    LPR_DRY_RUN: bool = False
    LPR_DETECTOR_MODEL: str = 'morsetechlab/yolov11-license-plate-detection'
    LPR_OCR_MODEL: str = 'cct-s-v1-global-model'
    LPR_MIN_DET_CONF: float = 0.3
    # El worker YA NO escribe evidencia a disco (todas las fotos viajan al backend, que las sube
    # a R2). Este directorio solo se usa para BORRAR, una vez al arrancar el manager, los
    # archivos que dejaron las versiones anteriores (JPG de detección, su .json con la patente
    # en claro y los crops): ver `lpr/utils/retention.py`.
    LPR_DETECTIONS_DIR: str = './lpr/detecciones'
    # OBSOLETOS desde el seguimiento + voto (sin efecto en el worker): LPR_DET_HIGH_CONF,
    # LPR_OCR_HIGH_CONF, LPR_MIN_CHAR_CONF_RATIO, LPR_DET_CONF_THRESHOLD,
    # LPR_OCR_CONF_THRESHOLD, LPR_CONFIRM_FRAMES, LPR_CONFIRM_SECONDS,
    # LPR_SIGHTING_TTL_SECONDS, LPR_COMBINED_ALPHA, LPR_COMBINED_THRESHOLD y
    # LPR_MIN_EVENT_INTERVAL. Se declaran igual porque Settings rechaza variables
    # extra: quitarlas rompería el arranque de un .env existente.
    LPR_DET_HIGH_CONF: float = 0.55
    LPR_OCR_HIGH_CONF: float = 0.98
    LPR_MIN_EVENT_INTERVAL: float = 2.0
    LPR_FORCE_SAVE_ON_OCR: bool = True
    LPR_SAVE_ONLY_ON_PLATE: bool = True
    LPR_MIN_CHAR_CONF_RATIO: float = 0.6
    LPR_DEDUP_SECONDS: float = 120.0
    LPR_DET_CONF_THRESHOLD: float = 0.55
    LPR_OCR_CONF_THRESHOLD: float = 0.98
    LPR_CONFIRM_FRAMES: int = 3
    LPR_CONFIRM_SECONDS: float = 5.0
    # Ventana de avistamiento: tras este tiempo sin ver una patente, se olvida
    # su conteo. Acota `plate_sightings` al paso ACTUAL de un vehículo para que
    # la confirmación multi-frame no se degrade con el uptime del proceso.
    LPR_SIGHTING_TTL_SECONDS: float = 30.0
    LPR_COMBINED_ALPHA: float = 0.75
    LPR_COMBINED_THRESHOLD: float = 0.3
    # plate regex may be empty in .env; treat empty as unset/None
    LPR_PLATE_REGEX: Optional[str] = None
    LPR_MIN_CHAR_CONF: float = Field(0.30, ge=0, le=1)
    # False = el worker no envía ninguna imagen (ni el recorte ni el cuadro completo).
    LPR_INCLUDE_SNAPSHOT: bool = True
    # Calidad JPEG de TODA la evidencia (cuadro completo y recorte de la patente, anomalías y
    # pasos peatonales). Siempre a la resolución nativa del cuadro: no se reduce ni recomprime
    # para ahorrar espacio. Solo baja si una imagen no cabe en el tope del backend
    # (`lpr/utils/images.py`).
    LPR_EVIDENCE_JPEG_QUALITY: int = Field(90, ge=50, le=100)
    # ÚNICA credencial del LPR contra el backend (Fase 4 · P2: se retiraron
    # WORKER_BACKEND_TOKEN y LPR_WORKER_TOKEN, que mandaban un Bearer JWT que
    # el backend ya no acepta). API key de servicio (plugin `apiKey` de
    # better-auth) enviada en el header `x-api-key` por:
    #   - el worker, en la ingesta (POST /detections/plates,
    #     /detections/plates/attempts, POST/GET /anomalies);
    #   - el manager, al reconciliar (GET /workers/cameras y
    #     /workers/cameras/:id/source).
    # Debe emitirla un admin CON condominio vía
    # `POST /api/v1/auth/service-api-keys` (permiso
    # "auth.manage-service-tokens"): la key queda acotada a ese condominio y
    # sin él /workers/* responde 403. La key en texto plano se muestra una
    # sola vez en esa respuesta.
    LPR_SERVICE_API_KEY: Optional[str] = None

    # Reconexión RTSP (Fase 3.C — operabilidad). Antes el stream se abría una
    # sola vez: si caía, `cap.read()` devolvía False para siempre (o
    # bloqueaba indefinidamente sin timeouts) y el worker quedaba "vivo" pero
    # ciego. Ver `utils/capture.py`.
    LPR_STREAM_OPEN_TIMEOUT_MS: int = Field(10000, gt=0)
    LPR_STREAM_READ_TIMEOUT_MS: int = Field(8000, gt=0)
    # Lecturas fallidas consecutivas antes de forzar una reconexión.
    LPR_STREAM_MAX_READ_FAILURES: int = Field(15, ge=1)
    # Si no llega un frame nuevo en N segundos, forzar reconexión aunque
    # `read()` no esté devolviendo False (stream congelado).
    LPR_STREAM_STALE_SECONDS: float = Field(20.0, gt=0)
    # Intentos de reapertura por ciclo de reconexión antes de rendirse y
    # terminar el proceso (para que el supervisor del manager lo reinicie).
    LPR_STREAM_RECONNECT_MAX_ATTEMPTS: int = Field(5, ge=1)
    LPR_STREAM_RECONNECT_BACKOFF_SECONDS: float = Field(2.0, gt=0)

    # Modo reposo (solo LPR). Con True el worker demuxa el HD sin decodificar y
    # decodifica el sub-stream (ruta sin `-hd`) a ~2 fps; el HD solo se decodifica
    # y analiza mientras hay un vehiculo en movimiento dentro de la zona. Requiere
    # PyAV y una URL HD terminada en `-hd`; si falta algo, el bucle de siempre.
    LPR_REST_MODE: bool = False
    # Segundos sin vehiculo en movimiento en la zona para volver a reposo.
    LPR_REST_IDLE_SECONDS: float = Field(4.0, gt=0, le=120)
    # Cobertura minima (s) del anillo de paquetes HD (>= 2 GOPs con GOP de 2 s).
    LPR_REST_RING_SECONDS: float = Field(5.0, ge=3, le=30)
    # Cuadros por segundo del chequeo de presencia sobre el sub-stream.
    LPR_REST_SUB_FPS: float = Field(2.0, gt=0, le=10)
    # Tope (s) que un vehiculo QUIETO dentro de la zona (o una patente sin resolver)
    # puede mantener activo el HD, contado desde el ultimo movimiento. Evita que un auto
    # estacionado en la zona deje el HD decodificando para siempre. Si es menor que la
    # ventana idle efectiva, rige esta. El movimiento nuevo siempre reactiva.
    LPR_REST_MAX_ACTIVE_SECONDS: float = Field(90.0, gt=0, le=3600)
    # Hilos del decoder del HD en modo reposo (compiten con la inferencia por los nucleos).
    LPR_REST_HD_DECODE_THREADS: int = Field(2, ge=1, le=16)

    # Guardián — refetch periódico de zonas/config (Fase 3.C). Antes
    # `_fetch_zones()` solo corría en `__init__`: editar zonas o el toggle
    # `enableGuardian` en la UI no tenía efecto hasta reiniciar el proceso.
    LPR_ZONES_REFETCH_SECONDS: float = Field(60.0, gt=0)

    # OBSOLETOS desde que las fotos van a R2 por el backend (sin efecto en el worker): el worker
    # ya no escribe evidencia a disco ni sube a Cloudinary, así que no hay retención de disco
    # que configurar. LPR_SAVE_CROPS_DIR, LPR_SAVE_FRAMES_DIR, LPR_RETENTION_* y CLOUDINARY_*.
    # Se declaran igual porque Settings rechaza variables extra del .env: quitarlas rompería el
    # arranque de un .env existente. Se pueden borrar de los .env y de esta lista cuando ya no
    # queden .env viejos.
    LPR_SAVE_CROPS_DIR: Optional[str] = None
    LPR_SAVE_FRAMES_DIR: Optional[str] = None
    LPR_RETENTION_DAYS: Optional[float] = None
    LPR_RETENTION_MAX_MB: Optional[float] = None
    LPR_RETENTION_CHECK_INTERVAL_SECONDS: Optional[float] = None

    # Logging
    LOG_LEVEL: str = 'INFO'
    # Rotación de logs (Fase 3.C): antes el log crecía sin cota (~48MB/día/cámara
    # medido con verbose=True en YOLO). Ver utils/logging_setup.py.
    LPR_LOG_MAX_BYTES: int = Field(10_000_000, gt=0)
    LPR_LOG_BACKUP_COUNT: int = Field(3, ge=0)

    CLOUDINARY_CLOUD_NAME: Optional[str] = None
    CLOUDINARY_API_KEY: Optional[str] = None
    CLOUDINARY_API_SECRET: Optional[str] = None
    CLOUDINARY_UPLOAD: Optional[bool] = None
    CLOUDINARY_DELETE_LOCAL: Optional[bool] = None
    CLOUDINARY_UPLOAD_RETRIES: Optional[int] = None
    CLOUDINARY_RETRY_BACKOFF: Optional[float] = None

    class Config:
        # `LPR_ENV_FILE` permite apuntar a otro archivo (los tests lo fijan a uno
        # inexistente para no leer el `.env` local con credenciales reales). Sin
        # definir, es `lpr/.env`: el comportamiento de producción no cambia.
        env_file = os.environ.get('LPR_ENV_FILE') or str(Path(__file__).parent / '.env')
        env_file_encoding = 'utf-8'
        # Los errores de validación no repiten el valor recibido: un secreto
        # inválido no debe terminar en logs.
        hide_input_in_errors = True

    @field_validator('LPR_SAMPLE_FPS', 'LPR_POLL_INTERVAL', 'LPR_DEVICE', 'LPR_CROP_MAX_W', 'LPR_MODEL_CACHE',
                     mode='before')
    @classmethod
    def _empty_is_unset(cls, value: object) -> object:
        # Un `.env` con `LPR_CROP_MAX_W=` (vacío) significa "sin configurar".
        if isinstance(value, str) and not value.strip():
            return None
        return value

    @field_validator('LPR_PLATE_SEARCH', mode='before')
    @classmethod
    def _plate_search_default_when_empty(cls, value: object) -> object:
        # `LPR_PLATE_SEARCH=` (vacio) = sin configurar = `zone`; otro valor desconocido SI falla.
        if isinstance(value, str):
            return value.strip().lower() or 'zone'
        return value

    @field_validator('LPR_PLATE_SEARCH_PARKED', mode='before')
    @classmethod
    def _plate_search_parked_default_when_empty(cls, value: object) -> object:
        # Vacio = sin configurar = `skip`; otro valor desconocido SI falla (no se adivina una politica de seguridad).
        if isinstance(value, str):
            return value.strip().lower() or 'skip'
        return value

    @field_validator('LPR_PIPELINE_STAGES', mode='before')
    @classmethod
    def _pipeline_stages_default_when_empty(cls, value: object) -> object:
        # Vacio = sin configurar = 2; otro valor distinto de 1 o 2 SI falla.
        if isinstance(value, str):
            return value.strip() or 2
        return value

    @field_validator('LPR_FACE_MODE', mode='before')
    @classmethod
    def _face_mode_is_forgiving(cls, value: object) -> object:
        # Un tipeo en LPR_FACE_MODE no debe impedir que arranque ningun proceso del LPR (tambien el
        # del porton): se normaliza (espacios/mayusculas) y un valor desconocido cae a `off`.
        # Logica inline (no importa `processor.face_collector`: importaria `lpr.face` desde aqui).
        if value is None:
            return 'off'
        mode = value.strip().lower() if isinstance(value, str) else value
        if mode == '':
            return 'off'
        return mode if mode in ('off', 'bestshot', 'shadow') else _bad_face_mode(value)

    @field_validator('LPR_FACE_AGGREGATION', mode='before')
    @classmethod
    def _face_aggregation_is_forgiving(cls, value: object) -> object:
        # Igual que LPR_FACE_MODE: un tipeo no debe impedir que arranque ningun proceso del LPR.
        if isinstance(value, str):
            mode = value.strip().lower()
            if mode in ('topk', 'vote', 'mean'):
                return mode
            logging.warning('[SETTINGS] LPR_FACE_AGGREGATION=%r is not valid (topk | vote | mean): using topk', value)
        elif value is not None:
            logging.warning('[SETTINGS] LPR_FACE_AGGREGATION=%r is not valid (topk | vote | mean): using topk', value)
        return 'topk'

    @field_validator('LPR_RUNTIME', mode='before')
    @classmethod
    def _runtime_is_case_insensitive(cls, value: object) -> object:
        return value.strip().lower() if isinstance(value, str) else value

    @field_validator('WORKER_MANAGER_SECRET', mode='before')
    @classmethod
    def _validate_manager_secret(cls, value: object) -> Optional[str]:
        if value is None:
            return None
        secret = str(value).strip()
        if not secret:
            # Vacío = no configurado (el manager queda fail-closed).
            return None
        if is_placeholder_secret(secret):
            raise ValueError(
                'WORKER_MANAGER_SECRET tiene un valor de ejemplo/placeholder; '
                'genera uno con `openssl rand -base64 32`'
            )
        if len(secret) < MIN_MANAGER_SECRET_LENGTH:
            raise ValueError(
                f'WORKER_MANAGER_SECRET debe tener al menos {MIN_MANAGER_SECRET_LENGTH} '
                'caracteres (genera uno con `openssl rand -base64 32`)'
            )
        return secret

    # validators in BaseSettings are easier in pydantic v2 via model_validators;
    # keep simple helper that resolves relative paths when Settings is created.
    def model_post_init(self, __context):  # pydantic v2 hook
        # resolve commonly used directories to absolute paths relative to package
        pkg_dir = Path(__file__).parent
        project_root = pkg_dir.parent

        def _resolve(p: Optional[str]) -> Optional[str]:
            if not p:
                return p
            pth = Path(p)
            if pth.is_absolute():
                return str(pth)
            s = str(p).lstrip('./\\')
            first = Path(s).parts[0] if Path(s).parts else ''
            if first == 'lpr':
                return str((project_root / Path(s)).resolve())
            return str((pkg_dir / Path(s)).resolve())

        # mutate self in-place (acceptable for settings bootstrap)
        try:
            self.LPR_DETECTIONS_DIR = _resolve(self.LPR_DETECTIONS_DIR)
        except Exception:
            # non-fatal: leave values as-is
            pass


settings = Settings()


# Compatibility: lightweight worker config builder moved here so
# all configuration logic is centralized in settings.py. This replaces the
# previous lpr/config.py implementation. We return a SimpleNamespace instead
# of a dedicated dataclass to keep the public API minimal.
import os


class WorkerConfig(BaseModel):
    mode: str = Field('patente', min_length=1)
    # lleva credenciales: nunca en el repr (un log del config no las filtra)
    rtsp_url: Optional[str] = Field(None, repr=False)
    # Sub-stream explicito del modo reposo (el backend lo manda con WORKERS_READ_FROM_MEDIAMTX);
    # None = el worker lo deriva de `rtsp_url` (-hd -> sin sufijo), como siempre.
    sub_rtsp_url: Optional[str] = Field(None, repr=False)
    camera_id: Optional[str] = Field(None, min_length=1)
    backend_url: Optional[str] = Field(None, min_length=1)
    # Segundos entre fotogramas muestreados (= 1 / sample_fps). Lo usa el bucle
    # de captura; se mantiene derivado de `sample_fps` en un solo lugar.
    poll_interval: float = Field(1.0, gt=0)
    sample_fps: float = Field(1.0, gt=0, le=30)
    ocr_device: str = Field('cpu', min_length=1)
    # Dispositivo del detector; None = automático de ultralytics.
    device: Optional[str] = None
    detector_imgsz: int = Field(640, ge=32, le=4096)
    detector_model: str = Field('morsetechlab/yolov11-license-plate-detection', min_length=1)
    ocr_model: str = Field('cct-s-v1-global-model', min_length=1)
    min_det_conf: float = Field(0.3, ge=0, le=1)
    dry_run: bool = True
    min_crop_w: int = Field(30, ge=0)
    max_crop_w: Optional[int] = Field(None, ge=1)
    min_crop_h: int = Field(10, ge=0)
    min_crop_area: int = Field(300, ge=0)
    min_crop_ratio: float = Field(2.0, gt=0)
    max_crop_ratio: float = Field(12.0, gt=0)
    # --- Configuración por cámara (lprSettings del backend, ver
    # `apply_camera_settings`). Los defaults equivalen a "sin configuración".
    # `action` solo viaja para que el worker sepa el modo: la política de
    # apertura vive en el backend, que es quien abre el portón. Fail-closed:
    # solo `action='access'` EXPLÍCITO decide acceso; sin configuración la
    # cámara solo registra (igual que `isRegisterOnly` del backend).
    action: str = Field('register', pattern='^(register|access)$')
    # entry/exit fijan la dirección; 'both' la infiere por la tendencia del
    # ancho de la caja; 'unknown' (default sin config) no infiere nada.
    direction: str = Field('unknown', pattern='^(entry|exit|both|unknown)$')
    # Polígonos normalizados 0-1 (misma forma que las zonas del Guardián).
    zone: Optional[List[List[Dict[str, float]]]] = None
    confirm_reads: int = Field(3, ge=1, le=10)
    # Grados (antihorario, convencion OpenCV) que se gira el recorte de la placa antes
    # del OCR para enderezar placas inclinadas (contrato `lprSettings.plateRotationDeg`).
    plate_rotation_deg: float = Field(0.0, ge=-45.0, le=45.0, allow_inf_nan=False)
    track_max_gap_seconds: float = Field(1.5, gt=0)
    # Participación mínima (ponderada por confianza OCR) del texto ganador para
    # emitir: un track con lecturas muy divididas no se emite aunque llegue a N.
    min_winner_share: float = Field(0.6, ge=0, le=1)
    # Linea de direccion normalizada 0-1 (contrato `lprSettings.directionLine`):
    # {'from': {'x','y'}, 'to': {'x','y'}, 'exitSide': 'left'|'right'}. None = sin linea.
    direction_line: Optional[Dict[str, Any]] = None
    # Cuando emite una patente confirmada (contrato `lprSettings.emitOn`): 'read' = al
    # confirmar la lectura (default, comportamiento historico); 'lineCrossing' = ademas
    # el vehiculo debe haber CRUZADO `direction_line` en el sentido de `direction`.
    # Fail-closed: 'lineCrossing' sin linea valida no emite nada (ver `PlateTracker`).
    emit_on: str = Field('read', pattern='^(read|lineCrossing)$')
    # Fail-closed: zona de detección inválida y sin una válida previa. La cámara
    # no detecta nada (ver `apply_camera_settings`).
    detection_blocked: bool = False


def resolve_sample_fps(poll_interval_arg: Optional[float] = None) -> float:
    """Fuente de la frecuencia de muestreo, en fps, con precedencia explícita:
    LPR_SAMPLE_FPS > LPR_POLL_INTERVAL (obsoleto, 1/s) > argv `poll_interval` > 1 fps.
    La fuente por cámara (`lprSettings.sampleFps`) se aplica DESPUÉS, encima del
    resultado, en `apply_camera_settings`."""
    if settings.LPR_SAMPLE_FPS:
        return float(settings.LPR_SAMPLE_FPS)
    if settings.LPR_POLL_INTERVAL:
        return 1.0 / float(settings.LPR_POLL_INTERVAL)
    if poll_interval_arg:
        return 1.0 / float(poll_interval_arg)
    return 1.0


def build_worker_config(rtsp_url: Optional[str], camera_id: Optional[str], backend_url: Optional[str], poll_interval: Optional[float], mode: str = 'patente', sub_rtsp_url: Optional[str] = None) -> WorkerConfig:
    """Construye LprConfig a partir de los valores en `settings` y argumentos.

    Esta función mantiene la resolución de rutas relativas respecto al repo
    y al paquete `lpr` para compatibilidad con el código existente.
    """
    rtsp = rtsp_url if rtsp_url is not None else settings.LPR_RTSP_URL
    cam = camera_id if camera_id is not None else settings.LPR_CAMERA_ID
    if not cam:
        cam = 'cam-unknown'
    # Sanear el cameraId: todo path/nombre de archivo se construye a partir de él
    # (defensa contra path traversal si el worker se lanza directo, sin pasar por
    # el validador del manager). Un UUID / UUID_guardia legítimo no se altera.
    cam = re.sub(r'[^A-Za-z0-9_-]', '_', str(cam))
    backend = settings.LPR_BACKEND_URL or backend_url or settings.WORKER_BACKEND_URL or 'http://127.0.0.1:3000/lpr/events'
    fps = resolve_sample_fps(poll_interval)
    dry = bool(settings.LPR_DRY_RUN)
    # build a WorkerConfig pydantic model with the expected attributes
    cfg = WorkerConfig(
        mode=mode,
        rtsp_url=rtsp,
        sub_rtsp_url=sub_rtsp_url or None,
        camera_id=cam,
        backend_url=backend,
        poll_interval=1.0 / fps,
        sample_fps=fps,
        ocr_device=settings.LPR_OCR_DEVICE,
        device=settings.LPR_DEVICE,
        detector_imgsz=settings.LPR_DETECTOR_IMGSZ,
        confirm_reads=settings.LPR_CONFIRM_READS,
        track_max_gap_seconds=settings.LPR_TRACK_MAX_GAP_SECONDS,
        min_winner_share=settings.LPR_MIN_WINNER_SHARE,
        detector_model=(settings.LPR_DETECTOR_MODEL or 'morsetechlab/yolov11-license-plate-detection'),
        ocr_model=(settings.LPR_OCR_MODEL or 'cct-s-v1-global-model'),
        min_det_conf=settings.LPR_MIN_DET_CONF or 0.3,
        dry_run=dry,
        min_crop_w=settings.LPR_CROP_MIN_W,
        max_crop_w=settings.LPR_CROP_MAX_W,
        min_crop_h=settings.LPR_CROP_MIN_H,
        min_crop_area=settings.LPR_CROP_MIN_AREA,
        min_crop_ratio=settings.LPR_CROP_MIN_RATIO,
        max_crop_ratio=settings.LPR_CROP_MAX_RATIO,
    )

    return cfg


# --------------------------------------------------------------------------
# Configuración por cámara (contrato con el backend, `lprSettings`)
# --------------------------------------------------------------------------
# Las reglas de validación están en `contracts/lpr-settings.cases.json` (raíz del
# repo), que comparten backend, frontend y este worker: si cambias una, cambia el
# archivo (ver `tests/test_lpr_settings_contract.py`).
ALLOWED_DETECTOR_IMGSZ = (640, 960, 1280, 1920)
# En modo acceso (`action='access'` EXPLÍCITO: el único que puede abrir el
# portón) menos de 3 lecturas concordantes por vehículo no es aceptable (la
# evaluación con N=2 dio una patente incorrecta). Sin `action` la cámara solo
# registra (fail-closed) y puede bajar de ahí, como con `action='register'`.
MIN_CONFIRM_READS_ACCESS = 3
MAX_ZONE_POLYGONS = 20
MAX_ZONE_POINTS = 100
# Clave interna que `camera_settings_updates` agrega cuando la zona vino rota.
ZONE_INVALID_KEY = '_zone_invalid'
# Idem para `directionLine` (se conserva la previa, como con la zona).
DIRECTION_LINE_INVALID_KEY = '_direction_line_invalid'
EMIT_ON_READ = 'read'
EMIT_ON_LINE_CROSSING = 'lineCrossing'
EMIT_ON_VALUES = (EMIT_ON_READ, EMIT_ON_LINE_CROSSING)


def _as_int(value: Any) -> Optional[int]:
    # bool es subclase de int: `True` no es un entero válido acá.
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return int(value) if float(value).is_integer() else None


def _as_number(value: Any) -> Optional[float]:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value)


def _clean_zone(raw: Any) -> Optional[List[List[Dict[str, float]]]]:
    """Polígonos válidos (3-100 puntos con x, y en 0-1), o None si no hay ninguno
    (o si hay más de MAX_ZONE_POLYGONS)."""
    if not isinstance(raw, list) or len(raw) > MAX_ZONE_POLYGONS:
        return None
    polygons: List[List[Dict[str, float]]] = []
    for polygon in raw:
        if not isinstance(polygon, list) or not 3 <= len(polygon) <= MAX_ZONE_POINTS:
            continue
        points: List[Dict[str, float]] = []
        for point in polygon:
            x = _as_number(point.get('x')) if isinstance(point, dict) else None
            y = _as_number(point.get('y')) if isinstance(point, dict) else None
            if x is None or y is None or not (0.0 <= x <= 1.0 and 0.0 <= y <= 1.0):
                points = []
                break
            points.append({'x': x, 'y': y})
        if points:
            polygons.append(points)
    return polygons or None


def _crop_updates(crop: Mapping[str, Any], warn: Any) -> Dict[str, Any]:
    """Pares de recorte. Cada par va completo o no va: ancho (`minWidth` +
    `maxWidth`, este puede ser null = sin tope) y razón (`minRatio` + `maxRatio`),
    con min <= max. Un par incoherente se descarta SOLO él (vuelve al env); el otro
    par y el resto de la config no se tocan."""
    updates: Dict[str, Any] = {}
    if 'minWidth' in crop or 'maxWidth' in crop:
        min_w = _as_int(crop.get('minWidth'))
        has_max = 'maxWidth' in crop
        max_raw = crop.get('maxWidth')
        max_w = _as_int(max_raw)
        valid = (min_w is not None and 0 <= min_w <= 2000 and has_max
                 and (max_raw is None or (max_w is not None and 1 <= max_w <= 4000 and min_w <= max_w)))
        if valid:
            updates['min_crop_w'] = min_w
            updates['max_crop_w'] = None if max_raw is None else max_w
        else:
            warn('crop.minWidth/maxWidth', {'minWidth': crop.get('minWidth'), 'maxWidth': max_raw})
    if 'minRatio' in crop or 'maxRatio' in crop:
        min_r = _as_number(crop.get('minRatio'))
        max_r = _as_number(crop.get('maxRatio'))
        if (min_r is not None and max_r is not None and 0.1 <= min_r <= 20
                and 0.1 <= max_r <= 20 and min_r <= max_r):
            updates['min_crop_ratio'] = min_r
            updates['max_crop_ratio'] = max_r
        else:
            warn('crop.minRatio/maxRatio', {'minRatio': crop.get('minRatio'), 'maxRatio': crop.get('maxRatio')})
    return updates


def camera_settings_updates(settings_dict: Optional[Mapping[str, Any]]) -> Dict[str, Any]:
    """Traduce `lprSettings` (contrato del backend) a campos de `WorkerConfig`.

    Un campo ausente o `null` no aparece en el resultado (= default del env).
    Excepciones: `crop.maxWidth` y `zone` son opcionales por naturaleza, así
    que `maxWidth: null` (clave presente) quita el tope y `zone: []` quita la
    zona. Un valor inválido se ignora con un warning (nunca lanza): una config
    corrupta no debe tumbar al worker. Una zona que viene pero no es válida NO
    se ignora en silencio: se marca con `ZONE_INVALID_KEY` para que
    `apply_camera_settings` decida (conservar la anterior o no detectar).
    """
    updates: Dict[str, Any] = {}
    if not isinstance(settings_dict, Mapping):
        return updates

    def warn(name: str, value: Any) -> None:
        logging.warning('lprSettings.%s inválido (%r): se ignora', name, value)

    action = settings_dict.get('action')
    if action is not None:
        if action in ('register', 'access'):
            updates['action'] = action
        else:
            warn('action', action)
    # `action` ausente = register (fail-closed: solo 'access' explícito abre).
    effective_action = updates.get('action', 'register')

    direction = settings_dict.get('direction')
    if direction is not None:
        if direction in ('entry', 'exit', 'both'):
            updates['direction'] = direction
        else:
            warn('direction', direction)

    raw_zone = settings_dict.get('zone')
    if raw_zone is not None:
        if raw_zone == []:
            updates['zone'] = None  # limpieza explícita
        else:
            zone = _clean_zone(raw_zone)
            if zone is None:
                warn('zone', raw_zone)
                updates[ZONE_INVALID_KEY] = True
            else:
                updates['zone'] = zone

    raw_line = settings_dict.get('directionLine')
    if raw_line is not None:
        line = DirectionLine.from_settings(raw_line)
        if line is None:
            warn('directionLine', raw_line)
            updates[DIRECTION_LINE_INVALID_KEY] = True
        else:
            updates['direction_line'] = line.to_settings()

    emit_on = settings_dict.get('emitOn')
    if emit_on is not None:
        if emit_on in EMIT_ON_VALUES:
            # 'lineCrossing' sin linea valida SE APLICA igual (fail-closed): el tracker no
            # emite hasta recibir una linea; ignorarlo reabriria el guardado de autos de la calle.
            updates['emit_on'] = emit_on
        else:
            warn('emitOn', emit_on)

    imgsz = settings_dict.get('detectorImgsz')
    if imgsz is not None:
        if _as_int(imgsz) in ALLOWED_DETECTOR_IMGSZ:
            updates['detector_imgsz'] = _as_int(imgsz)
        else:
            warn('detectorImgsz', imgsz)

    fps = settings_dict.get('sampleFps')
    if fps is not None:
        value = _as_number(fps)
        if value is not None and 1.0 <= value <= 15.0:
            updates['sample_fps'] = value
            updates['poll_interval'] = 1.0 / value
        else:
            warn('sampleFps', fps)

    reads = settings_dict.get('confirmReads')
    if reads is not None:
        value_i = _as_int(reads)
        if value_i is None or not 1 <= value_i <= 10:
            warn('confirmReads', reads)
        elif value_i < MIN_CONFIRM_READS_ACCESS and effective_action == 'access':
            logging.warning('lprSettings.confirmReads=%d no se aplica en modo acceso (mínimo %d)',
                            value_i, MIN_CONFIRM_READS_ACCESS)
        else:
            updates['confirm_reads'] = value_i

    rotation = settings_dict.get('plateRotationDeg')
    if rotation is not None:
        value_r = _as_number(rotation)
        if value_r is not None and -45.0 <= value_r <= 45.0:
            updates['plate_rotation_deg'] = value_r
        else:
            warn('plateRotationDeg', rotation)

    crop = settings_dict.get('crop')
    if isinstance(crop, Mapping):
        updates.update(_crop_updates(crop, warn))
    elif crop is not None:
        warn('crop', crop)
    return updates


_CROP_FIELDS = ('min_crop_w', 'max_crop_w', 'min_crop_ratio', 'max_crop_ratio')


def apply_camera_settings(
    cfg: WorkerConfig,
    settings_dict: Optional[Mapping[str, Any]],
    previous: Optional[WorkerConfig] = None,
) -> WorkerConfig:
    """Fusiona los `lprSettings` de una cámara sobre una config base (env).

    Punto ÚNICO de fusión (lo usa el refetch en caliente). Pura: no muta `cfg` ni
    `previous` y devuelve una `WorkerConfig` nueva. Pasar siempre la config BASE
    (la que sale de `build_worker_config`), no la ya fusionada: así una clave que
    desaparece del backend vuelve al default del env.

    `previous` es la config que el worker tiene vigente. Solo sirve para la zona:
    la zona NUNCA se pierde por un dato roto.
    * zona válida -> se aplica;
    * `zone: []` o ausente -> sin zona (cuadro completo, configurado a propósito);
    * zona presente pero inválida -> se conserva la zona válida de `previous`; si
      nunca hubo una, FAIL-CLOSED: `detection_blocked=True` y la cámara no
      detecta (con log de error) en vez de ensanchar la detección a todo el cuadro.
    Un recorte incoherente descarta solo sus claves en conflicto.
    """
    updates = camera_settings_updates(settings_dict)
    zone_invalid = bool(updates.pop(ZONE_INVALID_KEY, False))
    if zone_invalid:
        if previous is not None and previous.zone:
            updates['zone'] = previous.zone
            logging.warning('lprSettings.zone inválida: se conserva la última zona válida')
        else:
            updates['detection_blocked'] = True
            logging.error('lprSettings.zone inválida y sin zona válida previa: la cámara %s NO detectará '
                          'patentes hasta recibir una zona válida (fail-closed)', cfg.camera_id)
    line_invalid = bool(updates.pop(DIRECTION_LINE_INVALID_KEY, False))
    if line_invalid:
        # A diferencia de la zona, sin linea previa NO hay fail-closed: sin linea
        # la direccion cae a los respaldos (ancho / unknown), no se pierde nada.
        if previous is not None and previous.direction_line:
            updates['direction_line'] = previous.direction_line
            logging.warning('lprSettings.directionLine inválida: se conserva la última línea válida')
        else:
            logging.warning('lprSettings.directionLine inválida y sin línea previa: se ignora')
    if not updates:
        return cfg
    merged = cfg
    for name, value in updates.items():
        try:
            merged = WorkerConfig.model_validate({**merged.model_dump(), name: value})
        except Exception:
            logging.warning('lprSettings: %s=%r rechazado por la validación de WorkerConfig', name, value)
    if merged.min_crop_ratio > merged.max_crop_ratio or (
            merged.max_crop_w is not None and merged.max_crop_w < merged.min_crop_w):
        # Solo posible si el propio env es incoherente: se revierte el recorte, no la config.
        logging.warning('Recorte incoherente tras la fusión: se vuelve a los valores base del recorte')
        merged = merged.model_copy(update={f: getattr(cfg, f) for f in _CROP_FIELDS})
    return merged
