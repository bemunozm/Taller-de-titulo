import logging
from .settings import build_worker_config as load_from_env_or_args, settings
from .detector.yolo_detector import attach_shape_ready, load_detector, detect
from .ocr.fast_ocr_adapter import FastPlateOCR
from .processor.worker import LprWorker
from .processor.guardian_worker import GuardianWorker
from .utils.capture import open_capture
from .utils.logging_setup import configure_logging
from . import __name__ as pkgname


def build_worker(cfg):
    """Arma el worker del modo de `cfg` con sus PROPIAS instancias de modelo.

    Cada camara necesita las suyas: el detector de vehiculos y el del Guardian
    llevan el estado del tracker dentro del modelo (`persist`), asi que compartirlas
    entre camaras mezclaria los ids. Lo caro (el runtime de torch) se carga una vez
    por proceso; los pesos son pequenos. Lo usan `main()` (un proceso por camara) y
    `lpr/mode_host.py` (un proceso por modo con una camara por hilo).
    """
    if cfg.mode == 'guardia':
        return GuardianWorker(cfg=cfg)
    detector_inst = load_detector(cfg.detector_model)
    # El OCR corre en `cfg.ocr_device` (LPR_OCR_DEVICE) y el detector en
    # `cfg.device` (LPR_DEVICE; None = automático de ultralytics): ambos
    # dependen del hardware del host, por eso salen del env y no de la cámara.
    # El tope de hilos de onnxruntime sigue a LPR_INFERENCE_THREADS (ver settings.py).
    fast_ocr = FastPlateOCR(device=cfg.ocr_device, intra_op_threads=int(settings.LPR_INFERENCE_THREADS))
    worker = LprWorker(cfg=cfg, detector=None, fast_ocr=fast_ocr)
    # detector_callable(frame, min_conf) -> List[Detection]. Lee `imgsz` de
    # `worker.cfg` en CADA llamada (no de la `cfg` capturada) para que un
    # cambio de config por cámara se aplique sin recrear el detector.
    # Con zona de detección el pipeline pasa un `imgsz` ya escalado al recorte.
    # `detector_inst` es un `RuntimeModel` (NCNN o torch según LPR_RUNTIME): con NCNN la
    # forma (h, w) de la red sale del cuadro/recorte y `imgsz` (ver detector/runtime.py).
    worker.detector = lambda frame, min_conf=cfg.min_det_conf, imgsz=None: detect(
        detector_inst, frame, min_conf,
        imgsz=imgsz or worker.cfg.detector_imgsz, device=worker.cfg.device,
    )
    # La busqueda de patentes por vehiculo pregunta si la red de un lienzo ya existe (no carga torch por el).
    attach_shape_ready(worker.detector, detector_inst, lambda: worker.cfg.device)
    return worker


def main(rtsp_url=None, camera_id=None, backend_url=None, poll_interval=None, mode=None):
    # Por defecto 'patente', si mode viene por parámetro, usarlo.
    cfg_mode = mode if mode else 'patente'
    cfg = load_from_env_or_args(rtsp_url, camera_id, backend_url, poll_interval, mode=cfg_mode)

    # Logging con rotación acotada, un archivo por cámara. `add_console=False`:
    # el manager redirige el stdout de este proceso a un log de bootstrap
    # acotado (solo para crashes de arranque) — duplicar aquí TODO el log iría
    # contra el objetivo de esta fase (ver utils/logging_setup.py).
    configure_logging('worker', camera_id=cfg.camera_id, add_console=False)

    worker = build_worker(cfg)

    cap = open_capture(cfg.rtsp_url)
    try:
        worker.start_capture_loop(cap)
    finally:
        try:
            cap.release()
        except Exception:
            pass
