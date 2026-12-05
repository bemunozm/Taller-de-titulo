"""Cache de exports NCNN (`lpr/detector/ncnn_cache.py`): clave por contenido, export
atomico, un solo export con hilos y procesos concurrentes, y limpieza de restos.

El exportador es un doble: no hace falta ncnn ni ultralytics.
"""
import subprocess
import sys
import textwrap
import threading
from pathlib import Path

import pytest

from lpr.detector import ncnn_cache as nc
from runtime_doubles import Doubles, make_weights


def _cache(tmp_path):
    return nc.ExportCache(tmp_path / 'cache')


def test_la_clave_es_el_contenido_del_pt_mas_la_forma(tmp_path):
    a = make_weights(tmp_path, 'a.pt', b'mismo-contenido')
    b = make_weights(tmp_path, 'b.pt', b'mismo-contenido')
    c = make_weights(tmp_path, 'c.pt', b'otro-contenido')
    assert nc.model_digest(a) == nc.model_digest(b) != nc.model_digest(c)
    assert nc.entry_name(a, (384, 640)).endswith(f'-{nc.model_digest(a)}-384x640_ncnn_model')
    assert nc.entry_name(a, (384, 640)) != nc.entry_name(a, (544, 960))
    assert nc.entry_name(a, (384, 640)) != nc.entry_name(c, (384, 640))


def test_cambiar_los_pesos_en_el_mismo_archivo_cambia_la_clave(tmp_path):
    weights = make_weights(tmp_path, content=b'v1')
    first = nc.entry_name(weights, (384, 640))
    weights.write_bytes(b'v2-con-otro-tamano')
    assert nc.entry_name(weights, (384, 640)) != first


def test_el_nombre_del_archivo_se_sanea(tmp_path):
    weights = make_weights(tmp_path, 'raro nombre!.v1n.pt')
    assert nc.entry_name(weights, (32, 32)).startswith('raro_nombre__v1n-')


def test_default_cache_dir_respeta_xdg(monkeypatch, tmp_path):
    monkeypatch.setenv('XDG_CACHE_HOME', str(tmp_path / 'xdg'))
    assert nc.default_cache_dir() == tmp_path / 'xdg' / 'vigilia-lpr' / 'models'
    monkeypatch.delenv('XDG_CACHE_HOME')
    assert nc.default_cache_dir() == Path.home() / '.cache' / 'vigilia-lpr' / 'models'


def test_ensure_exporta_una_vez_y_publica_atomico(tmp_path):
    cache, doubles = _cache(tmp_path), Doubles()
    weights = make_weights(tmp_path)
    first = cache.ensure(weights, (384, 640), doubles.exporter)
    again = cache.ensure(weights, (384, 640), doubles.exporter)
    assert first == again == cache.path_for(weights, (384, 640)) and nc.is_ready(first)
    assert doubles.exports == [(384, 640)]
    # nada a medias en la cache: solo el export publicado y el archivo del lock
    names = sorted(p.name for p in cache.root.iterdir())
    assert names == sorted([first.name, nc.LOCK_FILE])


def test_otra_forma_u_otros_pesos_exportan_de_nuevo(tmp_path):
    cache, doubles = _cache(tmp_path), Doubles()
    cache.ensure(make_weights(tmp_path, content=b'a'), (384, 640), doubles.exporter)
    cache.ensure(make_weights(tmp_path, content=b'a'), (544, 960), doubles.exporter)
    cache.ensure(make_weights(tmp_path, 'otro.pt', content=b'b'), (384, 640), doubles.exporter)
    assert doubles.exports == [(384, 640), (544, 960), (384, 640)]


def test_un_fallo_no_deja_restos_ni_entrada_y_se_puede_reintentar(tmp_path):
    cache, doubles = _cache(tmp_path), Doubles()
    weights = make_weights(tmp_path)
    doubles.export_error = RuntimeError('pnnx se cayo')
    with pytest.raises(RuntimeError):
        cache.ensure(weights, (384, 640), doubles.exporter)
    assert not cache.path_for(weights, (384, 640)).exists()
    assert [p.name for p in cache.root.iterdir() if p.name.startswith(nc.TMP_PREFIX)] == []
    doubles.export_error = None
    assert nc.is_ready(cache.ensure(weights, (384, 640), doubles.exporter))


def test_un_export_incompleto_se_rechaza(tmp_path):
    cache = _cache(tmp_path)

    def empty_exporter(_pt, _shape, work):
        out = Path(work) / 'out'
        out.mkdir()
        return out

    with pytest.raises(nc.ExportError, match='no produjo'):
        cache.ensure(make_weights(tmp_path), (384, 640), empty_exporter)


def test_un_export_que_declara_otra_forma_se_rechaza(tmp_path):
    cache, doubles = _cache(tmp_path), Doubles()
    doubles.metadata_override = (352, 640)
    with pytest.raises(nc.ExportError, match='352x640'):
        cache.ensure(make_weights(tmp_path), (384, 640), doubles.exporter)


def test_restos_de_un_proceso_muerto_se_limpian_en_el_siguiente_export(tmp_path):
    cache, doubles = _cache(tmp_path), Doubles()
    stale = cache.root / f'{nc.TMP_PREFIX}abandonado'
    stale.mkdir(parents=True)
    (stale / 'model.pt').write_bytes(b'x')
    cache.ensure(make_weights(tmp_path), (384, 640), doubles.exporter)
    assert not stale.exists()


def test_una_entrada_incompleta_se_reemplaza(tmp_path):
    cache, doubles = _cache(tmp_path), Doubles()
    weights = make_weights(tmp_path)
    broken = cache.path_for(weights, (384, 640))
    broken.mkdir(parents=True)
    (broken / nc.PARAM_FILE).write_text('solo el param')     # sin .bin: no esta lista
    assert nc.is_ready(cache.ensure(weights, (384, 640), doubles.exporter))


def test_hilos_concurrentes_piden_el_mismo_export_y_se_hace_una_vez(tmp_path):
    cache, doubles = _cache(tmp_path), Doubles()
    weights = make_weights(tmp_path)
    started = threading.Barrier(6)
    results, errors = [], []
    original = doubles.exporter

    def slow_exporter(pt, shape, work):
        threading.Event().wait(0.3)
        return original(pt, shape, work)

    def worker():
        try:
            started.wait(5)
            results.append(cache.ensure(weights, (384, 640), slow_exporter))
        except BaseException as exc:  # noqa: BLE001 - se reporta abajo
            errors.append(exc)

    threads = [threading.Thread(target=worker) for _ in range(6)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(15)
    assert errors == [] and len(results) == 6 and len(set(results)) == 1
    assert doubles.exports == [(384, 640)]


def test_el_lock_de_archivo_excluye_y_vence(tmp_path):
    lock_path = tmp_path / 'x.lock'
    first = nc.FileLock(lock_path, timeout=5)
    first.acquire()
    try:
        with pytest.raises(nc.ExportError, match='timeout'):
            nc.FileLock(lock_path, timeout=0.3).acquire()
    finally:
        first.release()
    with nc.FileLock(lock_path, timeout=1):  # liberado: otro lo puede tomar
        pass


def test_dos_procesos_piden_el_mismo_export_y_se_hace_una_vez(tmp_path):
    """El host de patentes y el del Guardian son procesos distintos: el lock de archivo
    (no solo el de hilo) debe serializarlos."""
    weights = make_weights(tmp_path)
    counter = tmp_path / 'exports.log'
    script = tmp_path / 'child.py'
    script.write_text(textwrap.dedent('''
        import sys, time
        from pathlib import Path
        from lpr.detector.ncnn_cache import ExportCache, PARAM_FILE, BIN_FILE, METADATA_FILE

        root, weights, counter = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])

        def exporter(pt, shape, work):
            with open(counter, 'a') as log:
                log.write('export\\n')
            time.sleep(1.0)
            out = Path(work) / 'out'
            out.mkdir()
            (out / PARAM_FILE).write_text('p')
            (out / BIN_FILE).write_bytes(b'b')
            (out / METADATA_FILE).write_text('imgsz:\\n- %d\\n- %d\\n' % shape)
            return out

        print(ExportCache(root).ensure(weights, (384, 640), exporter))
    '''), encoding='utf-8')
    import os
    env = {**os.environ, 'PYTHONPATH': str(Path(__file__).resolve().parents[2]),
           'LPR_ENV_FILE': str(tmp_path / 'no.env')}
    procs = [subprocess.Popen([sys.executable, str(script), str(tmp_path / 'cache'), str(weights), str(counter)],
                              env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
             for _ in range(2)]
    outs = [p.communicate(timeout=60) for p in procs]
    assert [p.returncode for p in procs] == [0, 0], outs
    assert counter.read_text().count('export') == 1
    assert len({out[0].strip() for out in outs}) == 1


@pytest.mark.parametrize('text, expected', [
    ('imgsz:\n- 384\n- 640\nbatch: 1\n', (384, 640)),
    ('names:\n  0: x\nimgsz:\n  - 736\n  - 1280\n', (736, 1280)),
    ('imgsz: [544, 960]\n', (544, 960)),
    ('sin forma\n', None),
])
def test_exported_shape_lee_el_metadata_de_ultralytics(tmp_path, text, expected):
    directory = tmp_path / 'export'
    directory.mkdir()
    (directory / nc.METADATA_FILE).write_text(text, encoding='utf-8')
    assert nc.exported_shape(directory) == expected


def test_exported_shape_sin_metadata_es_none(tmp_path):
    assert nc.exported_shape(tmp_path) is None


def test_ensure_pnnx_falla_rapido_y_claro_sin_el_binario(tmp_path, monkeypatch):
    import types
    fake = types.ModuleType('ultralytics')
    fake.__file__ = str(tmp_path / 'ultralytics' / '__init__.py')
    (tmp_path / 'ultralytics').mkdir()
    monkeypatch.setitem(sys.modules, 'ultralytics', fake)
    monkeypatch.setitem(sys.modules, 'pnnx', None)   # `import pnnx` -> ImportError
    with pytest.raises(nc.ExportError, match='pnnx'):
        nc.ensure_pnnx()


def test_ensure_pnnx_enlaza_el_binario_del_paquete_pip(tmp_path, monkeypatch):
    import types
    ultra = types.ModuleType('ultralytics')
    (tmp_path / 'ultralytics').mkdir()
    ultra.__file__ = str(tmp_path / 'ultralytics' / '__init__.py')
    pkg = types.ModuleType('pnnx')
    (tmp_path / 'pnnx').mkdir()
    pkg.__file__ = str(tmp_path / 'pnnx' / '__init__.py')
    (tmp_path / 'pnnx' / nc._pnnx_name()).write_bytes(b'#!binary')
    monkeypatch.setitem(sys.modules, 'ultralytics', ultra)
    monkeypatch.setitem(sys.modules, 'pnnx', pkg)
    nc.ensure_pnnx()
    assert (tmp_path / 'ultralytics' / nc._pnnx_name()).is_file()


def test_el_exportador_real_copia_el_pt_y_exporta_con_la_forma(tmp_path, monkeypatch):
    """Sin ultralytics real: un `YOLO` doble verifica los argumentos del export y que el
    `.pt` original no se toca (ultralytics escribe junto al archivo de origen)."""
    import types
    calls = {}

    class FakeYolo:
        def __init__(self, path):
            calls['path'] = Path(path)

        def export(self, **kwargs):
            calls['export'] = kwargs
            out = calls['path'].parent / f'{calls["path"].stem}_ncnn_model'
            out.mkdir()
            (out / nc.PARAM_FILE).write_text('p')

    fake = types.ModuleType('ultralytics')
    fake.YOLO = FakeYolo
    fake.__file__ = str(tmp_path / 'ultralytics' / '__init__.py')
    (tmp_path / 'ultralytics').mkdir()
    (tmp_path / 'ultralytics' / nc._pnnx_name()).write_bytes(b'x')
    monkeypatch.setitem(sys.modules, 'ultralytics', fake)
    weights = make_weights(tmp_path, content=b'pesos')
    work = tmp_path / 'work'
    work.mkdir()
    produced = nc.export_with_ultralytics(weights, (544, 960), work)
    assert produced == work / 'model_ncnn_model' and (produced / nc.PARAM_FILE).is_file()
    assert calls['path'].parent == work and calls['path'].read_bytes() == weights.read_bytes()
    assert calls['export'] == dict(format='ncnn', imgsz=[544, 960], half=False, device='cpu', verbose=False)
    assert sorted(p.name for p in tmp_path.glob('*.pt')) == ['yolo11n.pt']   # el original sigue solo
