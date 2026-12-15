"""Dobles de los tests del runtime NCNN/torch (sin ncnn, ultralytics ni pesos reales).

`StrictNcnnModel` imita la propiedad que hace peligroso a NCNN: llamarlo con una forma
distinta a la que se exporto ABORTA el proceso (aqui: `CoreDump`, que ningun codigo debe
capturar). `make_runtime` arma un `ModelRuntime` con exportador y cargadores falsos.
"""
import re
import threading
import zipfile
from pathlib import Path
from types import SimpleNamespace

import numpy as np

from lpr.detector.ncnn_cache import BIN_FILE, METADATA_FILE, PARAM_FILE
from lpr.detector.runtime import ModelRuntime


class CoreDump(BaseException):
    """El abort() de NCNN: es BaseException para que ningun `except Exception` lo trague."""


class _Scalar:
    def __init__(self, value):
        self._value = value

    def item(self):
        return self._value


class _Box:
    def __init__(self, track_id, xyxy):
        self.id = None if track_id is None else _Scalar(track_id)
        self.xyxy = [SimpleNamespace(tolist=lambda: list(xyxy))]


class _BaseFakeModel:
    """Un modelo de ultralytics falso: registra llamadas, tiene `predictor` tras la primera
    (con `model.net.opt.num_threads` como un AutoBackend NCNN) y reparte ids de ByteTrack
    desde 1 en cada instancia nueva (como un ByteTrack recien creado)."""
    kind = 'base'

    def __init__(self):
        self.calls = []
        self.callbacks = {}
        self.predictor = None
        self.frames = []          # cajas por cuadro: [[(id_crudo, (x1, y1, x2, y2)), ...], ...]
        self.default_boxes = []   # cajas de todo cuadro cuando `frames` esta vacio
        self.threads_seen = []    # num_threads de la red EN el momento de inferir
        self.resets = 0

    def add_callback(self, event, func):
        self.callbacks.setdefault(event, []).append(func)

    def _ensure_predictor(self):
        if self.predictor is None:
            net = SimpleNamespace(opt=SimpleNamespace(num_threads=64))  # NCNN usa todos los nucleos por defecto
            self.predictor = SimpleNamespace(model=SimpleNamespace(net=net), trackers=[self])
        # ultralytics corre `on_predict_start` al comienzo de CADA llamada, tras crear el predictor.
        for func in self.callbacks.get('on_predict_start', []):
            func(self.predictor)

    def reset(self):  # el "tracker" de predictor.trackers
        self.resets += 1

    def _check(self, kwargs):
        pass

    def _run(self, method, image, kwargs):
        self._ensure_predictor()
        self._check(kwargs)
        self.calls.append((method, image, dict(kwargs)))
        try:
            self.threads_seen.append(self.predictor.model.net.opt.num_threads)
        except AttributeError:
            self.threads_seen.append(None)
        boxes = self.frames.pop(0) if self.frames else self.default_boxes
        return [SimpleNamespace(boxes=[_Box(i, b) for i, b in boxes])]

    def predict(self, image, **kwargs):
        return self._run('predict', image, kwargs)

    def track(self, image, **kwargs):
        return self._run('track', image, kwargs)

    def __call__(self, image, **kwargs):
        return self.predict(image, **kwargs)


class FakeTorchModel(_BaseFakeModel):
    kind = 'torch'

    def __init__(self, path):
        super().__init__()
        self.path = path


class StrictNcnnModel(_BaseFakeModel):
    kind = 'ncnn'

    def __init__(self, directory, shape):
        super().__init__()
        self.directory = directory
        self.shape = tuple(shape)
        self.infer_error = None

    def _check(self, kwargs):
        if self.infer_error is not None:
            raise self.infer_error
        if kwargs.get('imgsz') != list(self.shape):
            raise CoreDump(f'forma {kwargs.get("imgsz")} != exportada {list(self.shape)}')
        if 'device' in kwargs:
            raise AssertionError('NCNN corre en CPU: `device` no debe llegar')


class Doubles:
    """Todo lo inyectado en el runtime, para inspeccionarlo desde el test."""

    def __init__(self):
        self.exports = []
        self.torch_models = []
        self.ncnn_models = []
        self.export_gate = None       # threading.Event: si esta, el export espera
        self.export_error = None      # excepcion a lanzar
        self.metadata_override = None  # forma a escribir en metadata.yaml (para probar discrepancias)
        self.load_error = None
        self.infer_error = None       # excepcion de la red NCNN al inferir (ultralytics la carga ahi)
        self.boxes_by_kind = {'torch': [], 'ncnn': []}   # cajas que devuelve cada backend en cada cuadro

    def exporter(self, pt_path, shape, work_dir):
        self.exports.append(tuple(shape))
        if self.export_gate is not None:
            assert self.export_gate.wait(10), 'el test no libero el export'
        if self.export_error is not None:
            raise self.export_error
        out = Path(work_dir) / 'out'
        out.mkdir()
        (out / PARAM_FILE).write_text('param')
        (out / BIN_FILE).write_bytes(b'bin')
        h, w = self.metadata_override or shape
        (out / METADATA_FILE).write_text(f'description: fake\nimgsz:\n- {h}\n- {w}\n', encoding='utf-8')
        return out

    def torch_loader(self, pt_path):
        model = FakeTorchModel(pt_path)
        model.default_boxes = self.boxes_by_kind['torch']
        self.torch_models.append(model)
        return model

    def ncnn_loader(self, directory):
        if self.load_error is not None:
            raise self.load_error
        # Como ultralytics: un directorio que no termina en `_ncnn_model` no es un modelo NCNN.
        match = re.search(r'-(\d+)x(\d+)_ncnn_model$', Path(directory).name)
        assert match, f'ultralytics no reconoceria {Path(directory).name} como export NCNN'
        h, w = (int(v) for v in match.groups())
        model = StrictNcnnModel(directory, (h, w))
        model.infer_error = self.infer_error
        model.default_boxes = self.boxes_by_kind['ncnn']
        self.ncnn_models.append(model)
        return model


def make_runtime(tmp_path, mode='auto', *, ncnn=True, gpu=False, background=False):
    doubles = Doubles()
    runtime = ModelRuntime(mode, tmp_path / 'cache', exporter=doubles.exporter,
                           ncnn_probe=lambda: ncnn, gpu_probe=lambda: gpu,
                           torch_loader=doubles.torch_loader, ncnn_loader=doubles.ncnn_loader,
                           background=background)
    return runtime, doubles


def make_weights(tmp_path, name='yolo11n.pt', content=b'weights-v1'):
    # Un checkpoint de torch minimo (zip con data.pkl): `open()` valida los pesos con NCNN activo.
    path = tmp_path / name
    with zipfile.ZipFile(path, 'w') as archive:
        archive.writestr('model/data.pkl', content)
    return path


def frame(height, width):
    return np.zeros((height, width, 3), dtype=np.uint8)


def wait_until(predicate, timeout=5.0):
    for _ in range(int(timeout / 0.01)):
        if predicate():
            return
        threading.Event().wait(0.01)
    raise AssertionError('la condicion no se cumplio a tiempo')


def wait_for_exports(runtime, timeout=10.0):
    """Espera a que no quede ningun export en segundo plano."""
    deadline = threading.Event()
    for _ in range(int(timeout / 0.01)):
        with runtime._lock:
            if not runtime._inflight:
                return
        deadline.wait(0.01)
    raise AssertionError('el export en segundo plano no termino')
