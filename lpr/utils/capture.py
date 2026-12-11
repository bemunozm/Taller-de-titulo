"""Apertura/reconexión de captura RTSP con timeouts (Fase 3.C — operabilidad).

Antes `cv2.VideoCapture(rtsp, CAP_FFMPEG)` se abría UNA sola vez en `cli.py`;
si el stream caía, `cap.read()` devolvía `False` para siempre (o bloqueaba
indefinidamente sin timeouts) y el loop solo hacía `continue` — el warning
"reconectando..." mentía, no reabría nada.

Vive en `utils/` (no en `cli.py`) para evitar un ciclo de imports: `cli.py`
importa `LprWorker`/`GuardianWorker` desde `processor/`, y esos workers
también necesitan poder reabrir el stream tras una desconexión — si el
helper viviera en `cli.py`, `processor/worker.py` tendría que importar
`cli.py`, que a su vez importa `processor/worker.py`.
"""
from __future__ import annotations

import logging
import os
import time
from typing import Optional

import cv2

from lpr.settings import settings

# Valores de respaldo por si la build de OpenCV no expone las constantes
# (viejas versiones de opencv-python-headless). Coinciden con los códigos
# numéricos oficiales de cv2.CAP_PROP_OPEN_TIMEOUT_MSEC / READ_TIMEOUT_MSEC.
_CAP_PROP_OPEN_TIMEOUT_MSEC = getattr(cv2, 'CAP_PROP_OPEN_TIMEOUT_MSEC', 53)
_CAP_PROP_READ_TIMEOUT_MSEC = getattr(cv2, 'CAP_PROP_READ_TIMEOUT_MSEC', 54)


def capture_open_params() -> list[int]:
    """Timeouts de apertura y lectura, en la forma que OpenCV sí aplica.

    Tienen que ir como parámetros de `open()`. Un `cap.set(...)` sobre un
    `VideoCapture` todavía sin abrir devuelve False y se ignora (medido con
    opencv-python-headless 4.11.0): regían los 30 s por defecto de OpenCV en
    vez de LPR_STREAM_OPEN_TIMEOUT_MS / LPR_STREAM_READ_TIMEOUT_MS, y una
    conexión muerta tardaba 30 s por lectura en notarse.
    """
    return [
        _CAP_PROP_OPEN_TIMEOUT_MSEC, int(settings.LPR_STREAM_OPEN_TIMEOUT_MS),
        _CAP_PROP_READ_TIMEOUT_MSEC, int(settings.LPR_STREAM_READ_TIMEOUT_MS),
    ]


# Transporte RTSP de las lecturas cv2/FFmpeg. Con los workers leyendo del MediaMTX central
# (`rtspTransports: [tcp]`), FFmpeg intentaria UDP primero y recien despues de un SETUP
# rechazado caeria a TCP: se fija TCP de entrada. `setdefault`: un valor ya presente en el
# entorno (un operador que quiere otras opciones) manda.
CAPTURE_OPTIONS_ENV = 'OPENCV_FFMPEG_CAPTURE_OPTIONS'
CAPTURE_OPTIONS_TCP = 'rtsp_transport;tcp'


def ensure_tcp_transport() -> None:
    """Fija `OPENCV_FFMPEG_CAPTURE_OPTIONS=rtsp_transport;tcp` si nadie lo definio. OpenCV
    lo lee en cada `open()`, asi que basta con hacerlo antes de abrir."""
    os.environ.setdefault(CAPTURE_OPTIONS_ENV, CAPTURE_OPTIONS_TCP)


def open_capture(rtsp_url: str) -> 'cv2.VideoCapture':
    """Abre un `VideoCapture` FFmpeg con timeouts de apertura/lectura (ver
    `capture_open_params`): sin ellos, un stream caído o congelado deja
    `cap.read()` bloqueado 30 s por intento. El transporte RTSP es TCP, de forma
    determinista (ver `ensure_tcp_transport`)."""
    ensure_tcp_transport()
    cap = cv2.VideoCapture()
    cap.open(rtsp_url, cv2.CAP_FFMPEG, capture_open_params())
    return cap


# Fracción del timeout de lectura a partir de la cual una lectura fallida se
# considera "agotó el timeout" (el reloj de FFmpeg y el nuestro no coinciden
# al milisegundo).
_READ_TIMED_OUT_FRACTION = 0.9


def read_timed_out(read_seconds: float) -> bool:
    """¿Este `cap.read()` se quedó bloqueado todo el timeout de lectura?

    Vale también para una lectura que devolvió `ret=True`: con una conexión
    muda (el relay se reinició y no llegó ni un RST), OpenCV 4.11 devuelve
    "éxito" en las dos primeras lecturas, cada una tras bloquearse el timeout
    entero, y recién la tercera falla (medido). Un stream de video sano nunca
    tarda segundos en entregar un cuadro.
    """
    read_timeout_s = float(settings.LPR_STREAM_READ_TIMEOUT_MS) / 1000.0
    return read_seconds >= read_timeout_s * _READ_TIMED_OUT_FRACTION


def failed_read_needs_reconnect(
    consecutive_failures: int, read_seconds: float, seconds_since_frame: float
) -> bool:
    """¿Hay que reabrir el stream tras un `cap.read()` fallido (o que agotó el
    timeout, ver `read_timed_out`)?

    Sí, en cualquiera de estos casos:
    - la lectura agotó el timeout: en un stream de video eso es una conexión
      muerta, no un cuadro perdido. Esperar más lecturas solo suma un timeout
      completo por cada una;
    - pasaron LPR_STREAM_STALE_SECONDS sin un cuadro nuevo (el mismo umbral
      del stream congelado);
    - se acumularon LPR_STREAM_MAX_READ_FAILURES fallos seguidos (fallos
      rápidos: el tope por conteo sigue valiendo).
    """
    if consecutive_failures >= int(settings.LPR_STREAM_MAX_READ_FAILURES):
        return True
    if seconds_since_frame >= float(settings.LPR_STREAM_STALE_SECONDS):
        return True
    return read_timed_out(read_seconds)


def reconnect_capture(rtsp_url: str, old_cap=None) -> Optional['cv2.VideoCapture']:
    """Libera `old_cap` (si corresponde) y reintenta reabrir el stream con
    backoff exponencial acotado (`LPR_STREAM_RECONNECT_MAX_ATTEMPTS`,
    `LPR_STREAM_RECONNECT_BACKOFF_SECONDS`).

    Devuelve el nuevo `VideoCapture` abierto, o `None` si se agotaron los
    intentos — en ese caso el llamador debe terminar el proceso
    (`sys.exit(1)`) para que el supervisor del manager lo reinicie limpio
    (ver `LPR_SUPERVISOR_*` en settings.py y `api/manager.py`).
    """
    if old_cap is not None:
        try:
            old_cap.release()
        except Exception:
            pass

    max_attempts = int(settings.LPR_STREAM_RECONNECT_MAX_ATTEMPTS)
    backoff = float(settings.LPR_STREAM_RECONNECT_BACKOFF_SECONDS)

    for attempt in range(1, max_attempts + 1):
        logging.warning('Reintentando conexión RTSP (intento %d/%d)...', attempt, max_attempts)
        new_cap = open_capture(rtsp_url)
        if new_cap is not None and new_cap.isOpened():
            logging.info('Reconexión RTSP exitosa (intento %d/%d)', attempt, max_attempts)
            return new_cap
        try:
            new_cap.release()
        except Exception:
            pass
        if attempt < max_attempts:
            time.sleep(min(backoff * (2 ** (attempt - 1)), 30.0))

    logging.error('No se pudo reabrir el stream RTSP tras %d intentos', max_attempts)
    return None
