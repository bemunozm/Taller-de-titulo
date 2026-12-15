"""Cache en disco de los exports NCNN de los YOLO.

Un export NCNN es una red de FORMA FIJA (`imgsz=[h, w]`): hay uno por (pesos, forma).
La clave es el hash del CONTENIDO del `.pt` mas `<h>x<w>`, asi que cambiar los pesos
nunca sirve un export viejo. Reglas:

- Atomico: se exporta en un directorio temporal dentro de la propia cache y se
  publica con un `rename`; nadie ve un export a medias (aunque el proceso muera).
- Con lock de hilo (un proceso) y de archivo (varios: el host de patentes y el del
  Guardian son procesos distintos y pueden pedir el mismo export a la vez). El lock
  es UNO por cache, no por clave: serializa todos los exports, que de todos modos
  compiten por los mismos nucleos y escriben archivos de depuracion de `pnnx` en el
  cwd del proceso.
- El exportador es inyectable (`exporter(pt, shape, work_dir) -> directorio`): los
  tests no necesitan ultralytics ni ncnn.
"""
from __future__ import annotations

import contextlib
import hashlib
import logging
import os
import re
import shutil
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Callable, Dict, Iterator, Optional, Tuple

Shape = Tuple[int, int]
Exporter = Callable[[Path, Shape, Path], Path]

PARAM_FILE = 'model.ncnn.param'
BIN_FILE = 'model.ncnn.bin'
METADATA_FILE = 'metadata.yaml'
LOCK_FILE = '.export.lock'
TMP_PREFIX = '.export-'
# Espera maxima por el lock de export antes de rendirse (otro export lento, ~10-15 s).
LOCK_TIMEOUT_SECONDS = 600.0


class ExportError(RuntimeError):
    """No se pudo producir (o validar) un export NCNN."""


def default_cache_dir() -> Path:
    """`$XDG_CACHE_HOME/vigilia-lpr/models` (la imagen fija XDG_CACHE_HOME a un dir
    del usuario `vigilia`); sin XDG, `~/.cache/vigilia-lpr/models`."""
    base = os.environ.get('XDG_CACHE_HOME') or str(Path.home() / '.cache')
    return Path(base) / 'vigilia-lpr' / 'models'


_digest_memo: Dict[Tuple[str, int, int], str] = {}
_digest_lock = threading.Lock()


def model_digest(pt_path: Path) -> str:
    """sha256 (16 hex) del contenido del `.pt`. Se memoriza por (ruta, tamano, mtime):
    cada camara abre su propia instancia del mismo archivo."""
    path = Path(pt_path).resolve()
    stat = path.stat()
    key = (str(path), stat.st_size, stat.st_mtime_ns)
    with _digest_lock:
        cached = _digest_memo.get(key)
    if cached is not None:
        return cached
    sha = hashlib.sha256()
    with open(path, 'rb') as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b''):
            sha.update(chunk)
    digest = sha.hexdigest()[:16]
    with _digest_lock:
        _digest_memo[key] = digest
    return digest


NCNN_DIR_SUFFIX = '_ncnn_model'


def entry_name(pt_path: Path, shape: Shape) -> str:
    stem = re.sub(r'[^A-Za-z0-9_-]', '_', Path(pt_path).stem)[:40] or 'model'
    # El sufijo NO es decorativo: ultralytics reconoce un export NCNN solo por el nombre del
    # directorio (`*_ncnn_model`); con otro nombre rechaza el modelo al primer cuadro.
    return f'{stem}-{model_digest(pt_path)}-{int(shape[0])}x{int(shape[1])}{NCNN_DIR_SUFFIX}'


def is_ready(directory: Path) -> bool:
    return (directory / PARAM_FILE).is_file() and (directory / BIN_FILE).is_file()


def exported_shape(directory: Path) -> Optional[Shape]:
    """`imgsz` que ultralytics anota en el `metadata.yaml` del export (`[h, w]`);
    None si no se puede leer. Sin PyYAML: el archivo es plano y el campo es una lista."""
    try:
        text = (directory / METADATA_FILE).read_text(encoding='utf-8')
    except OSError:
        return None
    match = re.search(r'(?m)^imgsz:\s*\n\s*-\s*(\d+)\s*\n\s*-\s*(\d+)', text)
    if match is None:
        match = re.search(r'(?m)^imgsz:\s*\[\s*(\d+)\s*,\s*(\d+)\s*\]', text)
    return (int(match.group(1)), int(match.group(2))) if match else None


class FileLock:
    """Lock de archivo entre procesos (flock en POSIX, msvcrt en Windows), con timeout.
    Lo suelta el SO si el proceso muere: un export colgado no deja la cache bloqueada."""

    def __init__(self, path: Path, timeout: float = LOCK_TIMEOUT_SECONDS) -> None:
        self.path = Path(path)
        self.timeout = float(timeout)
        self._handle = None

    def acquire(self) -> None:
        deadline = time.monotonic() + self.timeout
        handle = open(self.path, 'a+b')
        while True:
            try:
                self._try_lock(handle)
                self._handle = handle
                return
            except OSError:
                if time.monotonic() >= deadline:
                    handle.close()
                    raise ExportError(f'timeout esperando el lock de export ({self.path.name})')
                time.sleep(0.1)

    def release(self) -> None:
        handle, self._handle = self._handle, None
        if handle is None:
            return
        try:
            self._unlock(handle)
        finally:
            handle.close()

    @staticmethod
    def _try_lock(handle) -> None:
        if sys.platform == 'win32':
            import msvcrt
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)

    @staticmethod
    def _unlock(handle) -> None:
        if sys.platform == 'win32':
            import msvcrt
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
        else:
            import fcntl
            fcntl.flock(handle.fileno(), fcntl.LOCK_UN)

    def __enter__(self) -> 'FileLock':
        self.acquire()
        return self

    def __exit__(self, *_exc) -> None:
        self.release()


# Lock de hilo, compartido por todas las caches del proceso (ver el docstring del modulo).
_process_lock = threading.Lock()


class ExportCache:
    def __init__(self, root: Path, lock_timeout: float = LOCK_TIMEOUT_SECONDS) -> None:
        self.root = Path(root)
        self.lock_timeout = float(lock_timeout)

    def path_for(self, pt_path: Path, shape: Shape) -> Path:
        return self.root / entry_name(pt_path, shape)

    @staticmethod
    def is_ready(directory: Path) -> bool:
        return is_ready(directory)

    @contextlib.contextmanager
    def _exclusive(self) -> Iterator[None]:
        self.root.mkdir(parents=True, exist_ok=True)
        with _process_lock:
            with FileLock(self.root / LOCK_FILE, self.lock_timeout):
                yield

    def ensure(self, pt_path: Path, shape: Shape, exporter: Exporter) -> Path:
        """Directorio del export de `(pt_path, shape)`; lo produce si no existe.

        Bloquea mientras otro hilo/proceso exporta (y al volver revisa si ya lo dejo
        listo: se exporta una sola vez). Un fallo del exportador deja la cache limpia."""
        dest = self.path_for(pt_path, shape)
        if is_ready(dest):
            return dest
        with self._exclusive():
            if is_ready(dest):
                return dest  # lo publico otro hilo/proceso mientras esperabamos el lock
            self._clean_leftovers()
            work = Path(tempfile.mkdtemp(prefix=TMP_PREFIX, dir=self.root))
            try:
                produced = Path(exporter(Path(pt_path), (int(shape[0]), int(shape[1])), work))
                if not is_ready(produced):
                    raise ExportError(f'el export de {Path(pt_path).name} {shape[0]}x{shape[1]} no produjo '
                                      f'{PARAM_FILE}/{BIN_FILE}')
                written = exported_shape(produced)
                if written is not None and written != (int(shape[0]), int(shape[1])):
                    raise ExportError(f'el export dice forma {written[0]}x{written[1]}, se pidio '
                                      f'{shape[0]}x{shape[1]}')
                if dest.exists():
                    shutil.rmtree(dest, ignore_errors=True)  # incompleto/corrupto (no por nosotros)
                os.replace(produced, dest)
            finally:
                shutil.rmtree(work, ignore_errors=True)
        return dest

    def _clean_leftovers(self) -> None:
        """Con el lock tomado nadie esta exportando: todo `.export-*` es resto de un
        proceso que murio a mitad."""
        for leftover in self.root.glob(f'{TMP_PREFIX}*'):
            shutil.rmtree(leftover, ignore_errors=True)


# ---------------------------------------------------------------------------
# Exportador real (ultralytics + pnnx). Se importa de forma perezosa.
# ---------------------------------------------------------------------------
def _pnnx_name() -> str:
    return 'pnnx.exe' if sys.platform == 'win32' else 'pnnx'


def ensure_pnnx() -> None:
    """ultralytics 8.3.0 busca `pnnx` en el cwd o en `site-packages/ultralytics/` y, si no
    esta, intenta bajarlo de GitHub (sin salida a internet se cuelga o falla tarde). Aqui se
    falla rapido con un mensaje claro; si el paquete pip `pnnx` esta instalado se enlaza."""
    import ultralytics
    root = Path(ultralytics.__file__).resolve().parent
    target = root / _pnnx_name()
    if target.is_file():
        return
    try:
        import pnnx  # type: ignore[import-not-found]
        source = Path(pnnx.__file__).resolve().parent / _pnnx_name()
    except ImportError:
        source = None
    if source is not None and source.is_file():
        try:
            os.symlink(source, target)
            return
        except (OSError, NotImplementedError):
            try:
                shutil.copy2(source, target)
                return
            except OSError:
                pass
    raise ExportError('no hay binario pnnx (se esperaba en %s; instala el paquete pip `pnnx` o copialo ahi): '
                      'sin el no se puede exportar a NCNN' % target)


def export_with_ultralytics(pt_path: Path, shape: Shape, work_dir: Path) -> Path:
    """Exporta `pt_path` a NCNN con `imgsz=[h, w]` dentro de `work_dir` y devuelve el
    directorio resultante. ultralytics escribe junto al `.pt` de origen, asi que el `.pt`
    se copia primero al directorio de trabajo (la cache es escribible; el original no tiene por que serlo)."""
    # Debe fijarse ANTES de importar ultralytics (lo lee al importar); respeta al operador.
    os.environ.setdefault('YOLO_AUTOINSTALL', 'False')
    ensure_pnnx()
    from ultralytics import YOLO  # perezoso: CI y tests no lo tienen
    local = Path(work_dir) / 'model.pt'
    shutil.copyfile(pt_path, local)
    started = time.monotonic()
    YOLO(str(local)).export(format='ncnn', imgsz=[int(shape[0]), int(shape[1])], half=False,
                            device='cpu', verbose=False)
    produced = Path(work_dir) / 'model_ncnn_model'
    logging.info('Export NCNN %s %dx%d listo en %.1f s', Path(pt_path).name, shape[0], shape[1],
                 time.monotonic() - started)
    return produced
