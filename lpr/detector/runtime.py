"""Runtime de inferencia de los YOLO: NCNN si se puede, torch si no.

En CPU ARM (el VPS de produccion) NCNN corre los mismos YOLO 2.5-4x mas rapido que
torch con las mismas cajas y confianzas. La contrapartida es que una red NCNN tiene
FORMA FIJA: llamarla con otra forma aborta el proceso entero (core dump) y tumba todas
las camaras del host. De ahi el diseno:

- `RuntimeModel` es el unico objeto que ven los demas modulos (hace de modelo
  ultralytics: `predict`, `track`, `__call__`, `predictor`). Cada red NCNN vive en un
  `_Slot` con su forma INMUTABLE y `RuntimeModel` se la impone en cada llamada
  (`imgsz=[h, w]`, ignorando lo que pida el llamador): la forma nunca depende de quien llama.
- Los llamadores siguen pasando `imgsz=<lado mayor>` como con torch; la forma NCNN
  `(h, w)` se deriva del cuadro con `shape_for` (misma escala que torch, lados
  redondeados hacia ARRIBA: la escala efectiva por pixel nunca baja). Con torch el
  `imgsz` pasa tal cual: el comportamiento no cambia.
- Sin export en cache para la forma pedida (p. ej. la zona cambio en caliente) NO se
  bloquea la inferencia ~10 s: se sigue con torch (acepta cualquier forma) mientras un
  hilo de fondo exporta, y se cambia a NCNN cuando esta listo. Un fallo deja torch y se
  avisa UNA vez por forma.
- Cambiar de backend (o de forma) crea otra instancia de modelo, y con ella un estado
  de ByteTrack nuevo: `RuntimeModel.generation` sube en cada cambio para que el dueno del
  seguimiento (`VehicleTracker`) descarte sus ids. Las mejoras torch -> NCNN solo se
  aplican cuando `switch_guard()` dice que no hay vehiculos/personas vivos.

`LPR_RUNTIME`: `auto` (NCNN si `ncnn` importa; si no, torch), `torch`, `ncnn` (falla
ruidosamente: sin el paquete, o si un export no se puede producir; ahi el export es sincrono).
"""
from __future__ import annotations

import logging
import math
import threading
import time
import zipfile
from collections import Counter
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Callable, Dict, Iterator, List, Optional, Set, Tuple

from lpr.detector.ncnn_cache import (
    ExportCache, ExportError, Exporter, Shape, default_cache_dir, entry_name, exported_shape,
    export_with_ultralytics,
)

RUNTIME_AUTO = 'auto'
RUNTIME_TORCH = 'torch'
RUNTIME_NCNN = 'ncnn'
RUNTIME_MODES = (RUNTIME_AUTO, RUNTIME_TORCH, RUNTIME_NCNN)

STRIDE = 32
# Redes NCNN que conserva en memoria un modelo SIN estado que se llama con varias formas (la
# busqueda de patentes por vehiculo, `LPR_PLATE_SEARCH`): sin esto cada cambio de forma cargaba
# la red de nuevo. Tope: la zona + los lienzos de `plate_buckets` caben de sobra.
MAX_SHAPE_CACHE = 8
# Lado mayor por defecto cuando el llamador no pide `imgsz` (el de ultralytics).
DEFAULT_IMGSZ = 640
# Un fallo de NCNN (export, carga o primera inferencia) puede ser transitorio (p. ej. un OOM
# puntual): tras RETRY_SECONDS se reintenta, hasta MAX_ATTEMPTS fallos en total por forma
# (un export realmente roto no cicla para siempre).
RETRY_SECONDS = 600.0
MAX_ATTEMPTS = 3


def ceil_to(value: float, multiple: int) -> int:
    """`value` redondeado hacia arriba a un multiplo de `multiple` (minimo uno). El
    epsilon evita que 1088.0000000001 por error de punto flotante salte un paso entero."""
    return max(multiple, int(math.ceil(value / multiple - 1e-9)) * multiple)


def shape_for(image_hw: Tuple[int, int], imgsz: int, multiple: int = STRIDE) -> Shape:
    """Forma `(h, w)` de la red para un cuadro `(alto, ancho)` y un `imgsz` (lado MAYOR).

    Escala = `imgsz / lado_mayor`; cada lado se redondea hacia arriba a `multiple`. El
    letterbox exacto de ultralytics (`min(H/alto, W/ancho)`) deja entonces una escala
    >= `imgsz / lado_mayor`: la misma que torch o mayor, nunca menor (la precision a
    distancia es el requisito n.o 1). `multiple` > 32 acota cuantas formas distintas
    existen cuando la zona se mueve (cada una es un export de ~10 s)."""
    height, width = max(1, int(image_hw[0])), max(1, int(image_hw[1]))
    scale = float(imgsz) / max(height, width)
    return ceil_to(height * scale, multiple), ceil_to(width * scale, multiple)


def _longest_side(imgsz: Any) -> int:
    """`imgsz` pedido por el llamador como lado mayor; ultralytics tambien admite `[h, w]`."""
    if isinstance(imgsz, (list, tuple)):
        imgsz = max((int(v) for v in imgsz), default=0)
    return int(imgsz or DEFAULT_IMGSZ)


def ncnn_importable() -> bool:
    try:
        import ncnn  # noqa: F401  # type: ignore[import-not-found]
    except Exception:  # ImportError o un .so que no carga en esta arquitectura
        return False
    return True


def _cuda_available() -> bool:
    try:
        import torch
        return bool(torch.cuda.is_available())
    except Exception:
        return False


def _load_torch_model(pt_path: Path) -> Any:
    import os
    os.environ.setdefault('YOLO_AUTOINSTALL', 'False')  # antes de importar ultralytics
    from ultralytics import YOLO  # perezoso: CI y tests no lo tienen
    return YOLO(str(pt_path))


def _load_ncnn_model(directory: Path) -> Any:
    import os
    os.environ.setdefault('YOLO_AUTOINSTALL', 'False')
    from ultralytics import YOLO
    return YOLO(str(directory), task='detect')


class ModelUnavailable(RuntimeError):
    """El modelo no se pudo cargar (ya se registro UN error): los llamadores degradan en
    silencio (sin detecciones / `available=False`) en vez de una traza por cuadro."""


def validate_weights(pt_path: Path) -> None:
    """Chequeo BARATO de unos pesos `.pt` (sin cargar torch, que cuesta ~1 GB de RAM por
    proceso): existen, se pueden leer y son un checkpoint de torch integro (zip con
    `data.pkl`; un archivo truncado pierde el directorio central del final y no abre).
    No prueba que ultralytics los entienda, pero atrapa lo que de verdad pasa: faltan,
    estan vacios, truncados o son otro archivo. Lanza `FileNotFoundError` / `OSError`."""
    path = Path(pt_path)
    if not path.is_file():
        raise FileNotFoundError(f'no existen los pesos {path}')
    try:
        with zipfile.ZipFile(path) as archive:
            names = archive.namelist()
    except (zipfile.BadZipFile, OSError) as exc:
        raise OSError(f'pesos ilegibles o truncados ({path.name}): {exc}') from exc
    if not any(name.endswith('data.pkl') for name in names):
        raise OSError(f'{path.name} no es un checkpoint de torch (falta data.pkl)')


_NCNN_LOAD_LOCK = threading.Lock()


@contextmanager
def ncnn_load_threads(threads: int) -> Iterator[None]:
    """Mientras dura el bloque, toda `ncnn.Net` nueva nace con `opt.num_threads = threads`.

    NCNN fija los hilos de sus convoluciones AL CARGAR la red: cambiar `opt.num_threads`
    despues solo afecta al resto de las capas y hace que NCNN escriba un aviso en stderr en
    cada inferencia ("convolution ... will use load-time value N"). Medido en el VPS: 10
    camaras de Guardian "a 1 hilo" corrian sus convoluciones a 4 hilos cada una. ultralytics
    crea la red (`ncnn.Net()`) sin dar opcion de configurarla antes de `load_param`, asi que
    se envuelve el constructor mientras carga. El lock es global: el parche lo es."""
    try:
        import ncnn
        original = ncnn.Net
    except Exception:  # sin ncnn (tests, torch): nada que fijar
        yield
        return

    def make_net(*args: Any, **kwargs: Any) -> Any:
        net = original(*args, **kwargs)
        net.opt.num_threads = max(1, int(threads))
        return net

    with _NCNN_LOAD_LOCK:
        ncnn.Net = make_net
        try:
            yield
        finally:
            ncnn.Net = original


class _Slot:
    """Un modelo ultralytics cargado. Si es NCNN, `shape` es SU forma y no cambia."""
    __slots__ = ('kind', 'shape', 'model', 'directory', 'verified')

    def __init__(self, kind: str, shape: Optional[Shape], model: Any,
                 directory: Optional[Path] = None) -> None:
        self.kind = kind
        self.shape = shape
        self.model = model
        self.directory = directory
        # ultralytics carga la red al PRIMER cuadro, no al construir el modelo: hasta
        # que una inferencia termina no se sabe si el export sirve.
        self.verified = False


class ModelRuntime:
    """Estado del proceso: modo, cache de exports y exports en curso/fallidos."""

    def __init__(self, mode: str = RUNTIME_AUTO, cache_dir: Optional[Path] = None, *,
                 exporter: Exporter = export_with_ultralytics,
                 ncnn_probe: Callable[[], bool] = ncnn_importable,
                 gpu_probe: Callable[[], bool] = _cuda_available,
                 torch_loader: Callable[[Path], Any] = _load_torch_model,
                 ncnn_loader: Callable[[Path], Any] = _load_ncnn_model,
                 background: bool = True,
                 clock: Callable[[], float] = time.monotonic,
                 retry_seconds: float = RETRY_SECONDS,
                 max_attempts: int = MAX_ATTEMPTS) -> None:
        if mode not in RUNTIME_MODES:
            raise ValueError(f'LPR_RUNTIME invalido: {mode!r} (usa {", ".join(RUNTIME_MODES)})')
        self.mode = mode
        self._cache_dir = Path(cache_dir) if cache_dir else None
        self._cache: Optional[ExportCache] = None
        self._clock = clock
        self._retry_seconds = float(retry_seconds)
        self._max_attempts = int(max_attempts)
        self._attempts: Dict[Path, int] = {}      # fallos por export (con tope)
        self._retry_at: Dict[Path, float] = {}
        self._exporter = exporter
        self._gpu_probe = gpu_probe
        self.torch_loader = torch_loader
        self.ncnn_loader = ncnn_loader
        self._background = background
        self._ncnn_ok: Optional[bool] = None
        self._ncnn_probe = ncnn_probe
        self._lock = threading.Lock()
        self._paths: Dict[Tuple[Path, Shape], Path] = {}  # (pesos, forma) -> directorio del export
        self._ready: Set[Path] = set()
        self._inflight: Set[Path] = set()
        self._failed: Dict[Path, str] = {}
        self._usage: Counter = Counter()
        if mode == RUNTIME_NCNN and not self.ncnn_available():
            raise RuntimeError('LPR_RUNTIME=ncnn pero el paquete `ncnn` no esta disponible (pip install ncnn)')

    @property
    def cache(self) -> ExportCache:
        """Perezosa: con `LPR_RUNTIME=torch` (o sin NCNN) no se toca el HOME/XDG, que en un
        uid sin passwd ni HOME lanzaria sin que la cache se vaya a usar."""
        if self._cache is None:
            self._cache = ExportCache(self._cache_dir or default_cache_dir())
        return self._cache

    # -- disponibilidad -------------------------------------------------------
    def ncnn_available(self) -> bool:
        if self._ncnn_ok is None:
            self._ncnn_ok = bool(self._ncnn_probe())
            if self.mode == RUNTIME_AUTO and not self._ncnn_ok:
                logging.info('LPR_RUNTIME=auto: el paquete ncnn no esta disponible, se usa torch')
        return self._ncnn_ok

    def wants_ncnn(self, device: Optional[str]) -> bool:
        """NCNN solo corre en CPU: con un dispositivo GPU pedido (o una GPU que torch
        usaria sola) `auto` se queda con torch."""
        if self.mode == RUNTIME_TORCH or not self.ncnn_available():
            return False
        if self.mode == RUNTIME_NCNN:
            return True
        if device is not None:
            return str(device).strip().lower() in ('cpu', '')
        return not self._gpu_probe()

    # -- exports --------------------------------------------------------------
    def ncnn_dir(self, pt_path: Path, shape: Shape, *, blocking: bool) -> Optional[Path]:
        """Directorio del export listo para `(pt_path, shape)`, o None si aun no existe
        (se lanza uno en segundo plano). Con `blocking` exporta aqui y lanza `ExportError`."""
        directory = self._paths.get((pt_path, shape))
        if directory is None:  # el hash del .pt y su stat se calculan una vez, no en cada cuadro
            directory = self._paths[(pt_path, shape)] = self.cache.path_for(pt_path, shape)
        with self._lock:
            if directory in self._ready:
                return directory
            failed = self._failed.get(directory)
            if (failed is not None and not blocking and self._attempts.get(directory, 1) < self._max_attempts
                    and self._clock() >= self._retry_at.get(directory, float('inf'))):
                del self._failed[directory]  # reintento acotado: se vuelve a evaluar esta forma
                failed = None
        # Un export que esta en disco pero no cargo (o fallo en su primera inferencia) NO se
        # vuelve a intentar: sin esto se reintentaria en cada cuadro.
        if failed is None and self.cache.is_ready(directory):
            with self._lock:
                self._ready.add(directory)
            return directory
        if failed is not None:
            if blocking:
                raise ExportError(failed)
            return None
        if blocking:
            return self._export_now(pt_path, shape, directory)
        self._schedule(pt_path, shape, directory)
        if not self._background:  # el export corrio en linea (tests, herramientas): ya puede estar listo
            with self._lock:
                return directory if directory in self._ready else None
        return None

    def mark_failed(self, directory: Path, reason: str) -> None:
        with self._lock:
            first = directory not in self._failed
            self._failed[directory] = reason
            self._ready.discard(directory)
            if first:
                self._attempts[directory] = self._attempts.get(directory, 0) + 1
                self._retry_at[directory] = self._clock() + self._retry_seconds
            attempt = self._attempts[directory]
        if first:  # un solo WARNING por intento
            retry = ('' if attempt >= self._max_attempts
                     else f'; se reintenta en {self._retry_seconds / 60:.0f} min')
            logging.warning('NCNN no disponible para %s (%s): se usa torch (intento %d/%d%s)',
                            directory.name, reason, attempt, self._max_attempts, retry)

    def _export_now(self, pt_path: Path, shape: Shape, directory: Path) -> Path:
        try:
            self.cache.ensure(pt_path, shape, self._exporter)
        except Exception as exc:
            self.mark_failed(directory, f'{type(exc).__name__}: {exc}')
            raise ExportError(str(exc)) from exc
        with self._lock:
            self._ready.add(directory)
        return directory

    def _schedule(self, pt_path: Path, shape: Shape, directory: Path) -> None:
        with self._lock:
            if directory in self._inflight:
                return
            self._inflight.add(directory)
        if not self._background:
            self._background_export(pt_path, shape, directory)
            return
        logging.info('Exportando %s a NCNN en segundo plano; mientras tanto se usa torch', directory.name)
        threading.Thread(target=self._background_export, args=(pt_path, shape, directory),
                         name='ncnn-export', daemon=True).start()

    def _background_export(self, pt_path: Path, shape: Shape, directory: Path) -> None:
        try:
            self._export_now(pt_path, shape, directory)
        except ExportError:
            pass  # `_export_now` ya anoto el fallo y avisa una sola vez
        finally:
            with self._lock:
                self._inflight.discard(directory)

    def export_blocking(self, pt_path: Path, shape: Shape) -> Path:
        """Para el pre-calentado de la cache (build de la imagen): exporta y devuelve la ruta."""
        directory = self.ncnn_dir(pt_path, shape, blocking=True)
        assert directory is not None
        return directory

    # -- telemetria -----------------------------------------------------------
    def note_use(self, label: str, backend: str, shape: Optional[Shape]) -> None:
        key = f'{label} {backend}' + (f' {shape[0]}x{shape[1]}' if shape else '')
        with self._lock:
            self._usage[key] += 1

    def usage(self) -> Dict[str, int]:
        """Llamadas servidas por cada (modelo, backend, forma): que se uso DE VERDAD."""
        with self._lock:
            return dict(self._usage)

    def prefetch(self, pt_path: Path, shapes: List[Shape]) -> None:
        """Deja listos los exports de `shapes` en segundo plano (UN hilo, de a uno: no compiten
        entre ellos ni con la inferencia). Sin NCNN utilizable no hace nada. Un fallo lo anota
        `mark_failed` (WARNING una vez por forma) y esa forma queda en torch."""
        if not shapes or not self.wants_ncnn(None):
            return
        pt_path = Path(pt_path)

        def work() -> None:
            for shape in shapes:
                directory = self._paths.get((pt_path, shape))
                if directory is None:
                    directory = self._paths[(pt_path, shape)] = self.cache.path_for(pt_path, shape)
                with self._lock:
                    if directory in self._inflight:
                        continue  # ya se exporta (otro prefetch o `shape_ready`): no se duplica
                    self._inflight.add(directory)  # y `shape_ready` no programa otro mientras este corre
                try:
                    self.ncnn_dir(pt_path, shape, blocking=True)
                except ExportError:
                    pass  # ya anotado; el reintento acotado lo maneja `ncnn_dir`
                except Exception:
                    logging.warning('No se pudo preparar la forma NCNN %dx%d', shape[0], shape[1], exc_info=True)
                finally:
                    with self._lock:
                        self._inflight.discard(directory)

        if not self._background:
            work()
            return
        threading.Thread(target=work, name='ncnn-prefetch', daemon=True).start()

    def open(self, pt_path: Path, *, multiple: int = STRIDE, threads: int = 1,
             stateful: bool = False, shape_cache: int = 0) -> 'RuntimeModel':
        model = RuntimeModel(self, Path(pt_path), multiple=multiple, threads=threads, stateful=stateful,
                             shape_cache=shape_cache)
        if self.wants_ncnn(None):
            # La red NCNN depende de la forma del primer cuadro (no hay nada que cargar ya),
            # pero unos pesos inexistentes/truncados deben fallar AL ARMAR la camara, no en
            # cada cuadro: chequeo barato, sin cargar torch.
            validate_weights(model.pt_path)
        else:
            model.preload()  # sin NCNN utilizable: exactamente como antes (carga al abrir)
        return model


class RuntimeModel:
    """Modelo YOLO con backend intercambiable. Ver el docstring del modulo.

    `stateful`: el llamador usa `track(persist=True)` (el estado vive en la instancia del
    modelo). Entonces cada cambio de backend descarta la instancia anterior (nunca se
    reutiliza un tracker viejo). Un modelo sin estado conserva su instancia torch."""

    def __init__(self, runtime: ModelRuntime, pt_path: Path, *, multiple: int = STRIDE,
                 threads: int = 1, stateful: bool = False, shape_cache: int = 0) -> None:
        self._runtime = runtime
        self.pt_path = Path(pt_path)
        self.label = self.pt_path.stem
        self.multiple = int(multiple)
        self.threads = max(1, int(threads))
        self.stateful = bool(stateful)
        self._lock = threading.RLock()
        self._active: Optional[_Slot] = None
        # Solo modelos sin estado y con `shape_cache` > 0: redes NCNN YA verificadas por forma.
        self._shape_cache = 0 if stateful else min(max(0, int(shape_cache)), MAX_SHAPE_CACHE)
        self._ncnn_slots: Dict[Shape, _Slot] = {}
        self._logged_backends: Set[str] = set()  # con `shape_cache`: cambios de backend ya anotados en INFO
        self._torch_slot: Optional[_Slot] = None
        self._generation = 0
        self._guard: Callable[[], bool] = lambda: True
        self._threads_warned = False
        self._torch_error: Optional[str] = None  # carga de torch fallida (persistente)

    # -- API de modelo ultralytics ----------------------------------------------
    @property
    def generation(self) -> int:
        """Sube cada vez que cambia la instancia activa (backend o forma): el estado de
        ByteTrack de la anterior no existe en la nueva."""
        return self._generation

    @property
    def runtime(self) -> str:
        return self._active.kind if self._active else 'none'

    @property
    def active_shape(self) -> Optional[Shape]:
        return self._active.shape if self._active else None

    @property
    def predictor(self) -> Any:
        return getattr(self._active.model, 'predictor', None) if self._active else None

    def describe(self) -> str:
        slot = self._active
        if slot is None:
            return f'{self.label}: sin usar'
        if slot.kind == RUNTIME_NCNN and slot.shape:
            return f'{self.label}: ncnn {slot.shape[0]}x{slot.shape[1]} ({self.threads} hilos)'
        return f'{self.label}: torch'

    def preload(self) -> None:
        """Carga torch ya (sin NCNN utilizable; con NCNN la red depende de la forma del
        primer cuadro). Un fallo lanza el error original, como antes de existir el runtime."""
        with self._lock:
            self._use_torch(strict=True)

    def prefetch(self, shapes: List[Shape]) -> None:
        """Prepara (exporta en segundo plano) las formas que se van a pedir, para que la primera
        llamada no corra en torch mientras se exporta."""
        self._runtime.prefetch(self.pt_path, shapes)

    def shape_ready(self, shape: Shape, device: Optional[str] = None) -> bool:
        """True si una llamada con la red de forma `shape` NO cargaria torch: ya hay una red NCNN
        verificada para esa forma o su export esta listo. Sin bloquear (si falta, el export se
        programa en segundo plano). Sin NCNN utilizable (torch, GPU, sin paquete) torch ES el
        backend y sirve cualquier forma: True. Lo usa la busqueda de patentes por vehiculo para
        no llamar al detector con un lienzo cuya red aun no existe (cargaria torch, ~1 GB)."""
        if not self._runtime.wants_ncnn(device):
            return True
        shape = (int(shape[0]), int(shape[1]))
        with self._lock:
            active = self._active
            if shape in self._ncnn_slots or (active is not None and active.kind == RUNTIME_NCNN
                                              and active.shape == shape):
                return True
        return self._runtime.ncnn_dir(self.pt_path, shape, blocking=False) is not None

    def set_switch_guard(self, guard: Callable[[], bool]) -> None:
        """`guard()` -> True si es seguro cambiar de torch a NCNN (sin objetos seguidos vivos)."""
        self._guard = guard

    def __call__(self, image: Any, **kwargs: Any) -> Any:
        return self.predict(image, **kwargs)

    def predict(self, image: Any, **kwargs: Any) -> Any:
        return self._run('predict', image, kwargs)

    def track(self, image: Any, **kwargs: Any) -> Any:
        return self._run('track', image, kwargs)

    # -- ejecucion ------------------------------------------------------------
    def _run(self, method: str, image: Any, kwargs: Dict[str, Any]) -> Any:
        with self._lock:
            imgsz = kwargs.pop('imgsz', None)
            slot = self._select(image, imgsz, kwargs.get('device'))
            if slot.kind != RUNTIME_NCNN:
                return self._call(slot, method, image, self._torch_kwargs(kwargs, imgsz))
            # LA invariante: una red NCNN solo ve su propia forma, pida lo que pida el llamador.
            assert slot.shape is not None
            ncnn_kwargs = {k: v for k, v in kwargs.items() if k != 'device'}  # NCNN corre en CPU
            ncnn_kwargs['imgsz'] = [slot.shape[0], slot.shape[1]]
            try:
                result = self._call(slot, method, image, ncnn_kwargs)
            except Exception as exc:
                # Solo la PRIMERA inferencia de una red: ahi es donde ultralytics la carga, y
                # un export que no sirve fallaria igual en cada cuadro. Una red que ya
                # funciono y falla despues es un error del cuadro: se propaga como en torch.
                if slot.verified or self._runtime.mode == RUNTIME_NCNN or slot.directory is None:
                    raise
                self._runtime.mark_failed(slot.directory, f'fallo su primera inferencia: {type(exc).__name__}: {exc}')
                return self._call(self._use_torch(), method, image, self._torch_kwargs(kwargs, imgsz))
            slot.verified = True
            self._remember(slot)
            self._apply_threads(slot.model)
            return result

    @staticmethod
    def _torch_kwargs(kwargs: Dict[str, Any], imgsz: Any) -> Dict[str, Any]:
        return dict(kwargs) if imgsz is None else {**kwargs, 'imgsz': imgsz}

    def _call(self, slot: _Slot, method: str, image: Any, kwargs: Dict[str, Any]) -> Any:
        self._runtime.note_use(self.label, slot.kind, slot.shape)
        if slot.kind == RUNTIME_NCNN and not slot.verified:
            # La red se carga dentro de esta llamada: es el unico momento en que sus hilos
            # se pueden fijar de verdad (ver `ncnn_load_threads`).
            with ncnn_load_threads(self.threads):
                return getattr(slot.model, method)(image, **kwargs)
        return getattr(slot.model, method)(image, **kwargs)

    def _select(self, image: Any, imgsz: Optional[int], device: Optional[str]) -> _Slot:
        runtime = self._runtime
        if not runtime.wants_ncnn(device):
            return self._use_torch()
        shape = shape_for(tuple(image.shape[:2]), _longest_side(imgsz), self.multiple)  # type: ignore[arg-type]
        forced = runtime.mode == RUNTIME_NCNN
        directory = runtime.ncnn_dir(self.pt_path, shape, blocking=forced)  # forced: lanza ExportError
        active = self._active
        if directory is None:
            return self._use_torch()  # sin export aun (o fallido): torch acepta cualquier forma
        if active is not None and active.kind == RUNTIME_NCNN and active.shape == shape:
            return active
        if active is not None and active.kind == RUNTIME_TORCH and not self._guard():
            return active  # mejora torch -> NCNN: solo sin seguimientos vivos
        cached = self._ncnn_slots.get(shape)
        if cached is not None:  # red ya cargada y verificada para esta forma: no se vuelve a cargar
            self._activate(cached, quiet=True)
            return cached
        return self._use_ncnn(shape, directory, forced)

    def _remember(self, slot: _Slot) -> None:
        """Guarda una red NCNN que ya hizo su primera inferencia (la mas vieja sale al pasar el tope)."""
        if not self._shape_cache or slot.kind != RUNTIME_NCNN or slot.shape is None:
            return
        self._ncnn_slots.pop(slot.shape, None)
        self._ncnn_slots[slot.shape] = slot
        while len(self._ncnn_slots) > self._shape_cache:
            oldest = next(iter(self._ncnn_slots))
            if self._ncnn_slots[oldest] is slot:
                break
            del self._ncnn_slots[oldest]

    def _use_torch(self, strict: bool = False) -> _Slot:
        active = self._active
        if active is not None and active.kind == RUNTIME_TORCH:
            return active
        slot = self._torch_slot
        if slot is None:
            if self._torch_error is not None:
                raise ModelUnavailable(self._torch_error)
            try:
                slot = _Slot(RUNTIME_TORCH, None, self._runtime.torch_loader(self.pt_path))
            except Exception as exc:
                if strict:
                    raise  # carga al abrir (sin NCNN): el error original, como antes
                self._torch_error = f'no se pudo cargar {self.pt_path.name}: {type(exc).__name__}: {exc}'
                logging.error('Modelo %s inutilizable (se degrada sin detecciones): %s', self.label,
                              self._torch_error, exc_info=True)  # UNA traza, no una por cuadro
                raise ModelUnavailable(self._torch_error) from exc
            if not self.stateful:
                self._torch_slot = slot
        self._activate(slot)
        return slot

    def _use_ncnn(self, shape: Shape, directory: Path, forced: bool) -> _Slot:
        try:
            written = exported_shape(directory)
            if written is not None and written != shape:
                raise ExportError(f'el export en {directory.name} es {written[0]}x{written[1]}, no {shape[0]}x{shape[1]}')
            model = self._runtime.ncnn_loader(directory)
        except Exception as exc:
            self._runtime.mark_failed(directory, f'no cargo: {type(exc).__name__}: {exc}')
            if forced:
                raise ExportError(f'LPR_RUNTIME=ncnn y no se pudo cargar {directory.name}: {exc}') from exc
            return self._use_torch()
        slot = _Slot(RUNTIME_NCNN, shape, model, directory)
        self._register_threads_callback(model)
        self._activate(slot)
        return slot

    def _activate(self, slot: _Slot, quiet: bool = False) -> None:
        previous = self._active
        self._active = slot
        self._generation += 1
        if self._shape_cache and not quiet:
            # Con varias formas el modelo alterna backends/formas todo el tiempo: INFO solo la
            # primera vez de cada (forma, backend); las demas, DEBUG.
            key = self._slot_name(slot)
            if key in self._logged_backends:
                quiet = True
            else:
                self._logged_backends.add(key)
        if quiet:  # cambio de forma entre redes ya cargadas: normal con varias formas, sin ruido
            logging.debug('Backend de %s: %s', self.label, self._slot_name(slot))
            return
        # La instancia anterior se suelta aqui (su estado de ByteTrack con ella); solo una
        # torch SIN estado se conserva en `_torch_slot` para reusarla.
        if previous is not None:
            logging.info('Backend de %s: %s -> %s', self.label, self._slot_name(previous), self._slot_name(slot))
        else:
            logging.info('Backend de %s: %s', self.label, self._slot_name(slot))

    @staticmethod
    def _slot_name(slot: _Slot) -> str:
        return f'ncnn {slot.shape[0]}x{slot.shape[1]}' if slot.shape else slot.kind

    # -- hilos NCNN -------------------------------------------------------------
    def _register_threads_callback(self, model: Any) -> None:
        """`on_predict_start` corre despues de crear el predictor y antes de la primera
        inferencia: asi ni siquiera esa usa todos los nucleos (el default de NCNN)."""
        add = getattr(model, 'add_callback', None)
        if add is None:
            return
        try:
            add('on_predict_start', lambda predictor: self._set_net_threads(getattr(predictor, 'model', None)))
        except Exception:
            logging.debug('No se pudo registrar el callback de hilos NCNN', exc_info=True)

    def _apply_threads(self, model: Any) -> None:
        predictor = getattr(model, 'predictor', None)
        self._set_net_threads(getattr(predictor, 'model', None))

    def _set_net_threads(self, backend: Any) -> None:
        try:
            options = backend.net.opt
            if options.num_threads != self.threads:
                options.num_threads = self.threads
        except Exception:
            if not self._threads_warned:
                self._threads_warned = True
                logging.warning('No se pudo fijar los hilos de NCNN (%d) para %s', self.threads, self.label)


# ---------------------------------------------------------------------------
# Instancia del proceso
# ---------------------------------------------------------------------------
_runtime: Optional[ModelRuntime] = None
_runtime_lock = threading.Lock()


def get_runtime() -> ModelRuntime:
    """Runtime del proceso, creado con `LPR_RUNTIME` / `LPR_MODEL_CACHE` la primera vez."""
    global _runtime
    with _runtime_lock:
        if _runtime is None:
            from lpr.settings import settings
            cache = getattr(settings, 'LPR_MODEL_CACHE', None)
            _runtime = ModelRuntime(str(settings.LPR_RUNTIME), Path(cache) if cache else None)
        return _runtime


def configure_runtime(runtime: Optional[ModelRuntime]) -> None:
    """Reemplaza (o con None, descarta) el runtime del proceso: tests y herramientas."""
    global _runtime
    with _runtime_lock:
        _runtime = runtime


def open_model(pt_path: Any, *, multiple: int = STRIDE, threads: int = 1, stateful: bool = False,
               shape_cache: int = 0) -> RuntimeModel:
    return get_runtime().open(Path(pt_path), multiple=multiple, threads=threads, stateful=stateful,
                              shape_cache=shape_cache)


def add_runtime_argument(parser: Any) -> None:
    """`--runtime` para las herramientas (replay, benchmark): comparar torch y NCNN con el
    mismo clip. Sin el flag manda `LPR_RUNTIME`."""
    parser.add_argument('--runtime', choices=RUNTIME_MODES, default=None,
                        help='runtime de los YOLO (default: LPR_RUNTIME, "auto"). Con "auto" los primeros '
                             'cuadros de una forma sin export en cache van por torch: para medir NCNN usa "ncnn"')


def apply_runtime_argument(runtime: Optional[str]) -> None:
    """Fija `LPR_RUNTIME` ANTES de cargar ningun modelo (descarta el runtime ya creado)."""
    if runtime:
        from lpr.settings import settings
        settings.LPR_RUNTIME = runtime  # type: ignore[assignment]
        configure_runtime(None)


def usage_summary() -> str:
    """Que backend sirvio de verdad cada llamada: `yolo11n ncnn 384x640 x120, ...`."""
    runtime = get_runtime()
    used = runtime.usage()
    detail = ', '.join(f'{key} x{count}' for key, count in sorted(used.items())) or 'sin llamadas'
    return f'runtime={runtime.mode}: {detail}'


def warm_cache(pt_path: Path, shapes: List[Shape], runtime: Optional[ModelRuntime] = None) -> None:
    """Pre-exporta `shapes` (build de la imagen): deja la cache lista para el primer arranque."""
    runtime = runtime or get_runtime()
    for shape in shapes:
        directory = runtime.export_blocking(Path(pt_path), shape)
        logging.info('cache NCNN lista: %s (%s)', directory.name, entry_name(Path(pt_path), shape))


def _parse_shape(text: str) -> Shape:
    height, _, width = text.lower().partition('x')
    shape = (int(height), int(width))
    if shape[0] % STRIDE or shape[1] % STRIDE or min(shape) <= 0:
        raise ValueError(f'forma {text!r}: cada lado debe ser multiplo de {STRIDE}')
    return shape


def main(argv: Optional[List[str]] = None) -> int:
    """`python -m lpr.detector.runtime warm --model m.pt --shape 384x640 [--shape ...]`."""
    import argparse
    parser = argparse.ArgumentParser(prog='lpr.detector.runtime')
    sub = parser.add_subparsers(dest='command', required=True)
    warm = sub.add_parser('warm', help='pre-exporta formas a la cache NCNN')
    warm.add_argument('--model', required=True)
    warm.add_argument('--shape', action='append', required=True, type=_parse_shape, metavar='HxW')
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format='%(message)s')
    warm_cache(Path(args.model), args.shape, ModelRuntime(RUNTIME_NCNN))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
