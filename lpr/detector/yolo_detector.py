import os

# Sin auto-instalacion de paquetes con pip en runtime (se lee al importar ultralytics);
# las dependencias, `lapx` incluido, se declaran en requirements.txt.
os.environ.setdefault('YOLO_AUTOINSTALL', 'False')

from ultralytics import YOLO  # noqa: E402
from huggingface_hub import hf_hub_download
from pathlib import Path
from typing import List, Optional, Tuple
import numpy as np
import logging

from lpr.detector.plate_buckets import PLATE_ROI_BUCKETS
from lpr.detector.runtime import MAX_SHAPE_CACHE, ModelUnavailable


class Detection:
    def __init__(self, x1: int, y1: int, x2: int, y2: int, confidence: float):
        self.x1 = int(x1)
        self.y1 = int(y1)
        self.x2 = int(x2)
        self.y2 = int(y2)
        self.confidence = float(confidence)


# Las formas del detector de patentes se redondean a multiplos de 64 (no 32): la zona de
# deteccion la mueve el usuario y cada forma distinta es un export NCNN de ~10 s. Con 64
# hay la mitad de formas posibles por eje, a cambio de <= 63 px de relleno por lado
# (~4 % de calculo en un recorte de 1280x736) y SIN bajar la escala por pixel.
PLATE_SHAPE_MULTIPLE = 64


def resolve_detector_path(model_ref: str) -> str:
    """Ruta local de los pesos: el checkpoint de Hugging Face si `model_ref` es un repo
    (`owner/name`; la ruta del snapshot conserva el `.pt`), o `model_ref` tal cual."""
    path = model_ref
    # Un archivo local se usa tal cual. Sin esto, en Linux una ruta absoluta lleva `/` y se
    # trataba como un repo de Hugging Face: tres intentos de descarga antes de usarla.
    if Path(model_ref).is_file():
        return model_ref
    if '/' in model_ref:
        # intentar descargar checkpoint conocido
        candidates = [
            'license-plate-finetune-v1n.pt', 'license-plate-finetune-v1s.pt', 'license-plate-finetune-v1m.pt',
        ]
        for fn in candidates:
            try:
                logging.info('Intentando descargar %s from %s', fn, model_ref)
                p = hf_hub_download(repo_id=model_ref, filename=fn)
                path = p
                break
            except Exception:
                continue
    return path


def load_detector(model_ref: str):
    """Detector de patentes: un `RuntimeModel` (NCNN o torch segun `LPR_RUNTIME`) que se
    usa como el `YOLO` de antes: `detector(frame, imgsz=..., verbose=False)`. Un nombre sin
    archivo local lo resuelve ultralytics como siempre y queda solo en torch."""
    path = resolve_detector_path(model_ref)
    if not Path(path).is_file():
        return YOLO(path)
    from lpr.detector.runtime import open_model
    from lpr.settings import settings
    if str(settings.LPR_PLATE_SEARCH) == 'zone':
        return open_model(path, multiple=PLATE_SHAPE_MULTIPLE, threads=int(settings.LPR_INFERENCE_THREADS))
    # Busqueda por vehiculo (`vehicle`/`shadow`): ademas de la forma de la zona, el detector se
    # llama con los lienzos fijos de `PLATE_ROI_BUCKETS`. Se conservan las redes por forma (sin
    # recargar al alternar) y sus exports se preparan YA en segundo plano (torch mientras tanto).
    model = open_model(path, multiple=PLATE_SHAPE_MULTIPLE, threads=int(settings.LPR_INFERENCE_THREADS),
                       shape_cache=MAX_SHAPE_CACHE)
    prefetch = getattr(model, 'prefetch', None)
    if prefetch is not None:
        prefetch(list(PLATE_ROI_BUCKETS))
    return model


def attach_shape_ready(detector_callable, model, device_of=lambda: None):
    """Expone en el callable del detector el `shape_ready(forma)` de su `RuntimeModel` (si lo
    tiene; un YOLO plano no): la busqueda de patentes por vehiculo lo consulta. `device_of()`
    da el dispositivo vigente (la config por camara puede cambiar en caliente)."""
    ready = getattr(model, 'shape_ready', None)
    if callable(ready):
        detector_callable.shape_ready = lambda shape: ready(shape, device_of())
    return detector_callable


def detect(detector, frame: np.ndarray, min_conf: float = 0.3,
           imgsz: Optional[int] = None, device: Optional[str] = None) -> List[Detection]:
    # imgsz/device are optional overrides for tools (preview, benchmarks); with
    # both None the call is identical to the production one (ultralytics defaults).
    kwargs = {}
    if imgsz is not None:
        kwargs['imgsz'] = int(imgsz)
    if device is not None:
        kwargs['device'] = device
    try:
        results = detector(frame, verbose=False, **kwargs)
    except ModelUnavailable:
        return []  # el runtime ya registro el error UNA vez: sin deteccion, sin traza por cuadro
    boxes: List[Detection] = []
    for res in results:
        if hasattr(res, 'boxes'):
            for box in res.boxes:
                conf = float(box.conf) if hasattr(box, 'conf') else 0.0
                if conf < min_conf:
                    continue
                xyxy = box.xyxy.cpu().numpy().astype(int)[0] if hasattr(box.xyxy, 'cpu') else np.array(box.xyxy).astype(int)
                x1, y1, x2, y2 = map(int, xyxy[:4])
                boxes.append(Detection(x1, y1, x2, y2, conf))
    return boxes
