"""Apertura y reconexión de la captura RTSP (`lpr.utils.capture`)."""
from __future__ import annotations

import cv2
import pytest

from lpr.utils import capture


@pytest.fixture
def stream_settings(monkeypatch):
    monkeypatch.setattr(capture.settings, 'LPR_STREAM_OPEN_TIMEOUT_MS', 10000)
    monkeypatch.setattr(capture.settings, 'LPR_STREAM_READ_TIMEOUT_MS', 8000)
    monkeypatch.setattr(capture.settings, 'LPR_STREAM_MAX_READ_FAILURES', 15)
    monkeypatch.setattr(capture.settings, 'LPR_STREAM_STALE_SECONDS', 20.0)


def test_los_timeouts_van_como_parametros_de_open(stream_settings, monkeypatch):
    """`cap.set()` sobre una captura sin abrir se ignora (regían 30 s): van en `open()`."""
    opened = []

    class FakeCapture:
        def set(self, *_args):
            raise AssertionError('los timeouts no se fijan con set(): OpenCV lo ignora antes de abrir')

        def open(self, url, backend, params):
            opened.append((url, backend, list(params)))
            return True

    monkeypatch.setattr(capture.cv2, 'VideoCapture', FakeCapture)
    cap = capture.open_capture('rtsp://relay.test/acceso-hd')
    assert isinstance(cap, FakeCapture)
    assert opened == [(
        'rtsp://relay.test/acceso-hd',
        cv2.CAP_FFMPEG,
        [capture._CAP_PROP_OPEN_TIMEOUT_MSEC, 10000, capture._CAP_PROP_READ_TIMEOUT_MSEC, 8000],
    )]


def test_open_capture_fija_tcp_de_forma_determinista(stream_settings, monkeypatch):
    """Antes de abrir, OPENCV_FFMPEG_CAPTURE_OPTIONS=rtsp_transport;tcp (el MediaMTX central solo sirve TCP)."""
    monkeypatch.delenv('OPENCV_FFMPEG_CAPTURE_OPTIONS', raising=False)
    seen = []

    class FakeCapture:
        def open(self, url, backend, params):
            seen.append(capture.os.environ.get('OPENCV_FFMPEG_CAPTURE_OPTIONS'))
            return True

    monkeypatch.setattr(capture.cv2, 'VideoCapture', FakeCapture)
    capture.open_capture('rtsp://relay.test/acceso-hd')
    assert seen == ['rtsp_transport;tcp']


def test_open_capture_respeta_las_opciones_del_operador(stream_settings, monkeypatch):
    monkeypatch.setenv('OPENCV_FFMPEG_CAPTURE_OPTIONS', 'rtsp_transport;udp')

    class FakeCapture:
        def open(self, url, backend, params):
            return True

    monkeypatch.setattr(capture.cv2, 'VideoCapture', FakeCapture)
    capture.open_capture('rtsp://relay.test/acceso-hd')
    assert capture.os.environ['OPENCV_FFMPEG_CAPTURE_OPTIONS'] == 'rtsp_transport;udp'


@pytest.mark.parametrize(
    ('failures', 'read_seconds', 'since_frame', 'expected'),
    [
        # Fallo rápido y aislado (un cuadro perdido): se reintenta la lectura.
        (1, 0.01, 0.05, False),
        (14, 0.01, 15.0, False),
        # La lectura agotó el timeout de 8 s: conexión muerta, se reabre ya.
        (1, 8.0, 8.1, True),
        (1, 7.3, 7.4, True),
        (1, 7.0, 7.1, False),
        # Fallos rápidos, pero ya van 20 s sin un cuadro nuevo.
        (3, 0.01, 20.0, True),
        # El tope por conteo sigue valiendo.
        (15, 0.01, 1.0, True),
    ],
)
def test_cuando_un_read_fallido_obliga_a_reconectar(stream_settings, failures, read_seconds, since_frame, expected):
    assert capture.failed_read_needs_reconnect(failures, read_seconds, since_frame) is expected


def test_read_timed_out_usa_el_timeout_configurado(stream_settings):
    assert capture.read_timed_out(8.0) and capture.read_timed_out(7.2)
    assert not capture.read_timed_out(7.1) and not capture.read_timed_out(0.04)
