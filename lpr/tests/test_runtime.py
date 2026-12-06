"""Runtime de inferencia (`lpr/detector/runtime.py`): forma de la red, invariante de forma
NCNN, fallback a torch, cambio de backend en caliente y hilos.

Todo con dobles (`runtime_doubles.py`): no hace falta ncnn, ultralytics ni pesos reales.
La invariante central: una red NCNN NUNCA ve una forma distinta a la suya (en produccion
seria un core dump que tumba a todas las camaras del host).
"""
import random
import threading
import time

import pytest

from lpr.detector import runtime as rt
from lpr.detector.ncnn_cache import ExportError
from lpr.processor.pipeline import scaled_imgsz
from runtime_doubles import (
    CoreDump, frame, make_runtime, make_weights, wait_for_exports, wait_until,
)


# ----------------------------------------------------------------------------
# Forma de la red
# ----------------------------------------------------------------------------
@pytest.mark.parametrize('image_hw, imgsz, multiple, expected', [
    ((1080, 1920), 1920, 64, (1088, 1920)),    # detector de patentes, cuadro completo
    ((360, 640), 640, 32, (384, 640)),         # presencia (sub-stream)
    ((1080, 1920), 960, 32, (544, 960)),       # Guardian
    ((736, 1280), 640, 64, (384, 640)),        # tracker de vehiculos sobre un recorte
    ((1280, 736), 640, 64, (640, 384)),        # recorte vertical: el lado mayor es el alto
    ((700, 1200), 1216, 64, (768, 1216)),      # recorte de zona con su imgsz escalado a 32
])
def test_formas_conocidas(image_hw, imgsz, multiple, expected):
    assert rt.shape_for(image_hw, imgsz, multiple) == expected


def test_la_forma_es_multiplo_y_la_escala_efectiva_nunca_baja():
    """Para cualquier recorte, la escala del letterbox exacto de NCNN, min(H/alto, W/ancho),
    es >= imgsz/lado_mayor, que es la de torch (lado mayor a `imgsz`, relleno minimo)."""
    rng = random.Random(7)
    for _ in range(3000):
        height, width = rng.randint(32, 2200), rng.randint(32, 4000)
        imgsz = rng.choice([320, 640, 960, 1280, 1920, 2560])
        multiple = rng.choice([32, 64])
        new_h, new_w = rt.shape_for((height, width), imgsz, multiple)
        assert new_h % multiple == 0 and new_w % multiple == 0 and min(new_h, new_w) >= multiple
        torch_scale = imgsz / max(height, width)
        ncnn_scale = min(new_h / height, new_w / width)
        assert ncnn_scale >= torch_scale - 1e-9, (height, width, imgsz, multiple)
        # y no se pasa de largo: a lo sumo un paso de redondeo por eje
        assert new_h < height * torch_scale + multiple + 1e-6
        assert new_w < width * torch_scale + multiple + 1e-6


def test_la_forma_del_detector_de_patentes_conserva_la_escala_de_hoy():
    """Con zona, el pipeline pide `imgsz = scaled_imgsz(...)` (lado mayor del recorte a la
    escala del cuadro completo): la red rectangular NO baja esa escala por pixel."""
    rng = random.Random(11)
    for _ in range(2000):
        frame_h, frame_w = rng.choice([(1080, 1920), (1440, 2560), (720, 1280), (2160, 3840)])
        detector_imgsz = rng.choice([640, 1280, 1536, 1920])
        crop_h, crop_w = rng.randint(64, frame_h), rng.randint(64, frame_w)
        imgsz = scaled_imgsz(detector_imgsz, max(frame_h, frame_w), max(crop_h, crop_w))
        new_h, new_w = rt.shape_for((crop_h, crop_w), imgsz, 64)
        target_scale = detector_imgsz / max(frame_h, frame_w)
        assert min(new_h / crop_h, new_w / crop_w) >= target_scale - 1e-9


def test_ceil_to_no_salta_un_paso_por_error_de_punto_flotante():
    assert rt.ceil_to(1088.0000000001, 64) == 1088
    assert rt.ceil_to(1088.5, 64) == 1152
    assert rt.ceil_to(1, 32) == 32


# ----------------------------------------------------------------------------
# Torch: igual que antes
# ----------------------------------------------------------------------------
def test_torch_pasa_imgsz_y_device_tal_cual_y_nunca_toca_ncnn(tmp_path):
    runtime, doubles = make_runtime(tmp_path, 'torch')
    doubles.ncnn_loader = lambda _d: pytest.fail('LPR_RUNTIME=torch no debe cargar NCNN')
    runtime._exporter = lambda *_a: pytest.fail('LPR_RUNTIME=torch no debe exportar')
    model = runtime.open(make_weights(tmp_path))
    model.predict(frame(360, 640), imgsz=640, device='cpu', verbose=False)
    (_method, _image, kwargs), = doubles.torch_models[0].calls
    assert kwargs == {'imgsz': 640, 'device': 'cpu', 'verbose': False}
    assert model.runtime == 'torch' and doubles.exports == []


def test_torch_carga_los_pesos_al_abrir_y_un_fallo_se_ve_de_inmediato(tmp_path):
    runtime, doubles = make_runtime(tmp_path, 'torch')
    runtime.open(make_weights(tmp_path))
    assert len(doubles.torch_models) == 1            # como antes: se carga al armar la camara

    def broken(_path):
        raise OSError('pesos corruptos')

    (tmp_path / 'b').mkdir()
    runtime2, _doubles2 = make_runtime(tmp_path / 'b', 'torch')
    runtime2.torch_loader = broken
    with pytest.raises(OSError, match='corruptos'):
        runtime2.open(make_weights(tmp_path / 'b'))


def test_con_ncnn_los_modelos_se_cargan_al_primer_cuadro_no_al_abrir(tmp_path):
    runtime, doubles = make_runtime(tmp_path)
    runtime.open(make_weights(tmp_path))
    assert doubles.torch_models == [] and doubles.ncnn_models == []


def test_el_directorio_del_export_se_calcula_una_sola_vez(tmp_path, monkeypatch):
    runtime, _doubles = make_runtime(tmp_path)
    model = runtime.open(make_weights(tmp_path))
    calls = []
    original = runtime.cache.path_for
    monkeypatch.setattr(runtime.cache, 'path_for', lambda *a: calls.append(a) or original(*a))
    model.predict(frame(360, 640), imgsz=640)          # (el primer cuadro resuelve y exporta)
    calls.clear()
    for _ in range(5):
        model.predict(frame(360, 640), imgsz=640)
    assert calls == []                                # sin hash ni stat del .pt por cuadro


def test_torch_sin_imgsz_no_lo_inventa(tmp_path):
    runtime, doubles = make_runtime(tmp_path, 'torch')
    runtime.open(make_weights(tmp_path))(frame(10, 10), verbose=False)
    assert 'imgsz' not in doubles.torch_models[0].calls[0][2]


# ----------------------------------------------------------------------------
# NCNN: la invariante de forma
# ----------------------------------------------------------------------------
def test_ncnn_solo_recibe_su_propia_forma_pida_lo_que_pida_el_llamador(tmp_path):
    runtime, doubles = make_runtime(tmp_path)
    model = runtime.open(make_weights(tmp_path), multiple=32)
    # Un `imgsz` raro del llamador (entero, lista, absurdo) solo elige la forma de la red:
    # nunca se le pasa a una red ya exportada con otra.
    for imgsz in (640, [1, 1], 99999, None, 640):
        kwargs = {} if imgsz is None else {'imgsz': imgsz}
        model.predict(frame(360, 640), **kwargs)
    # (StrictNcnnModel lanzaria CoreDump y el test fallaria si llegara otra forma)
    assert len(doubles.ncnn_models) >= 3
    for net in doubles.ncnn_models:
        assert net.calls and {tuple(call[2]['imgsz']) for call in net.calls} == {net.shape}
    assert doubles.ncnn_models[0].shape == (384, 640)


def test_el_device_no_llega_a_ncnn_ni_con_runtime_ncnn_forzado(tmp_path):
    runtime, doubles = make_runtime(tmp_path, 'ncnn')
    model = runtime.open(make_weights(tmp_path))
    model.predict(frame(360, 640), imgsz=640, device='cuda:0')  # StrictNcnnModel falla si llega `device`
    assert model.runtime == 'ncnn'


def test_una_forma_nueva_usa_una_red_nueva_y_ninguna_ve_otra_forma(tmp_path):
    runtime, doubles = make_runtime(tmp_path)
    model = runtime.open(make_weights(tmp_path), multiple=64)
    sizes = [(1080, 1920), (1080, 1920), (700, 1200), (736, 1280), (1080, 1920), (500, 900), (700, 1200)]
    for height, width in sizes:
        model.predict(frame(height, width), imgsz=1920)
    for net in doubles.ncnn_models:
        assert net.calls, 'toda red creada se uso'
        assert {tuple(call[2]['imgsz']) for call in net.calls} == {net.shape}
    # una red por cambio de forma consecutivo (ninguna se reutiliza con otra forma)
    wanted = [rt.shape_for(s, 1920, 64) for s in sizes]
    runs = [shape for index, shape in enumerate(wanted) if index == 0 or shape != wanted[index - 1]]
    assert [net.shape for net in doubles.ncnn_models] == runs and len(runs) >= 3


def test_si_el_llamador_no_pide_imgsz_se_usa_el_lado_mayor_por_defecto(tmp_path):
    runtime, doubles = make_runtime(tmp_path)
    runtime.open(make_weights(tmp_path))(frame(360, 640))
    assert doubles.ncnn_models[0].shape == rt.shape_for((360, 640), rt.DEFAULT_IMGSZ, 32)


def test_un_export_con_otra_forma_en_su_metadata_no_se_carga(tmp_path):
    runtime, doubles = make_runtime(tmp_path)
    doubles.metadata_override = (320, 640)  # el export dice 320x640 pero se pidio 384x640
    model = runtime.open(make_weights(tmp_path))
    model.predict(frame(360, 640), imgsz=640)
    assert doubles.ncnn_models == [] and model.runtime == 'torch'


# ----------------------------------------------------------------------------
# Modos y fallback a torch
# ----------------------------------------------------------------------------
def test_auto_sin_ncnn_usa_torch(tmp_path):
    runtime, doubles = make_runtime(tmp_path, ncnn=False)
    model = runtime.open(make_weights(tmp_path))
    model.predict(frame(360, 640), imgsz=640)
    assert model.runtime == 'torch' and doubles.exports == [] and doubles.ncnn_models == []


def test_ncnn_forzado_sin_el_paquete_falla_ruidosamente(tmp_path):
    with pytest.raises(RuntimeError, match='ncnn'):
        make_runtime(tmp_path, 'ncnn', ncnn=False)


def test_modo_invalido_se_rechaza(tmp_path):
    with pytest.raises(ValueError):
        rt.ModelRuntime('onnx', tmp_path)


@pytest.mark.parametrize('device, gpu', [('cuda:0', False), ('mps', False), (None, True)])
def test_auto_con_gpu_se_queda_con_torch(tmp_path, device, gpu):
    runtime, doubles = make_runtime(tmp_path, gpu=gpu)
    model = runtime.open(make_weights(tmp_path))
    kwargs = {} if device is None else {'device': device}
    model.predict(frame(360, 640), imgsz=640, **kwargs)
    assert model.runtime == 'torch' and doubles.exports == []
    # y el dispositivo pedido le llega a torch
    if device is not None:
        assert doubles.torch_models[0].calls[0][2]['device'] == device


def test_auto_con_device_cpu_usa_ncnn(tmp_path):
    runtime, _doubles = make_runtime(tmp_path, gpu=True)
    model = runtime.open(make_weights(tmp_path))
    model.predict(frame(360, 640), imgsz=640, device='cpu')
    assert model.runtime == 'ncnn'


def test_un_fallo_de_export_deja_torch_y_avisa_una_vez_por_forma(tmp_path, caplog):
    runtime, doubles = make_runtime(tmp_path)
    doubles.export_error = RuntimeError('pnnx se cayo')
    model = runtime.open(make_weights(tmp_path))
    with caplog.at_level('WARNING'):
        for _ in range(6):
            model.predict(frame(360, 640), imgsz=640)
    assert model.runtime == 'torch'
    assert doubles.exports == [(384, 640)]  # sin reintentos en bucle
    warnings = [r for r in caplog.records if r.levelname == 'WARNING' and '384x640' in r.getMessage()]
    assert len(warnings) == 1 and 'pnnx se cayo' in warnings[0].getMessage()
    # otra forma = otro aviso (y otro intento), una sola vez
    with caplog.at_level('WARNING'):
        for _ in range(3):
            model.predict(frame(720, 1280), imgsz=1280)
    assert doubles.exports == [(384, 640), rt.shape_for((720, 1280), 1280, 32)]
    assert len([r for r in caplog.records if r.levelname == 'WARNING' and '736x1280' in r.getMessage()]) == 1


def test_ncnn_forzado_con_fallo_de_export_lanza(tmp_path):
    runtime, doubles = make_runtime(tmp_path, 'ncnn')
    doubles.export_error = RuntimeError('pnnx se cayo')
    model = runtime.open(make_weights(tmp_path))
    with pytest.raises(ExportError, match='pnnx'):
        model.predict(frame(360, 640), imgsz=640)
    with pytest.raises(ExportError):  # recordado: no reintenta, sigue fallando fuerte
        model.predict(frame(360, 640), imgsz=640)
    assert doubles.exports == [(384, 640)] and doubles.torch_models == []


def test_ncnn_forzado_exporta_en_sincronico_y_usa_ncnn_de_inmediato(tmp_path):
    runtime, doubles = make_runtime(tmp_path, 'ncnn', background=True)
    model = runtime.open(make_weights(tmp_path))
    model.predict(frame(360, 640), imgsz=640)
    assert model.runtime == 'ncnn' and doubles.torch_models == []


def test_si_la_red_ncnn_no_carga_se_cae_a_torch_y_en_forzado_lanza(tmp_path):
    runtime, doubles = make_runtime(tmp_path)
    doubles.load_error = OSError('param corrupto')
    model = runtime.open(make_weights(tmp_path))
    model.predict(frame(360, 640), imgsz=640)
    assert model.runtime == 'torch'

    (tmp_path / 'otro').mkdir()
    runtime2, doubles2 = make_runtime(tmp_path / 'otro', 'ncnn')
    doubles2.load_error = OSError('param corrupto')
    with pytest.raises(ExportError, match='cargar'):
        runtime2.open(make_weights(tmp_path / 'otro')).predict(frame(360, 640), imgsz=640)


def test_si_la_primera_inferencia_ncnn_falla_ese_cuadro_sale_por_torch_y_no_se_reintenta(tmp_path, caplog):
    """ultralytics carga la red al primer cuadro, no al construir el modelo: un export que
    no sirve (paso en el VPS con un directorio mal nombrado) falla AHI. Ese cuadro no se
    pierde y la forma no se reintenta en cada cuadro."""
    runtime, doubles = make_runtime(tmp_path)
    doubles.infer_error = TypeError('is not a supported model format')
    model = runtime.open(make_weights(tmp_path), stateful=True)
    with caplog.at_level('WARNING'):
        for _ in range(5):
            result = model.track(frame(360, 640), imgsz=640, device='cpu')
            assert result is not None and model.runtime == 'torch'
    assert len(doubles.ncnn_models) == 1                      # un solo intento
    assert len(doubles.torch_models) == 1                     # y un solo tracker torch (sin recrearlo)
    (method, _image, kwargs), = doubles.torch_models[0].calls[:1]
    assert method == 'track' and kwargs == {'imgsz': 640, 'device': 'cpu'}   # la llamada original, intacta
    assert sum('primera inferencia' in r.message for r in caplog.records) == 1


def test_una_red_ncnn_que_ya_funciono_propaga_sus_errores_sin_cambiar_de_backend(tmp_path):
    runtime, doubles = make_runtime(tmp_path)
    model = runtime.open(make_weights(tmp_path))
    model.predict(frame(360, 640), imgsz=640)
    doubles.ncnn_models[0].infer_error = ValueError('cuadro corrupto')
    with pytest.raises(ValueError):
        model.predict(frame(360, 640), imgsz=640)
    assert model.runtime == 'ncnn' and doubles.torch_models == []


def test_ncnn_forzado_no_esconde_un_fallo_de_la_primera_inferencia(tmp_path):
    runtime, doubles = make_runtime(tmp_path, 'ncnn')
    doubles.infer_error = TypeError('is not a supported model format')
    with pytest.raises(TypeError):
        runtime.open(make_weights(tmp_path)).predict(frame(360, 640), imgsz=640)
    assert doubles.torch_models == []


def test_los_hilos_se_fijan_al_crear_la_red_ncnn_y_el_parche_se_retira(monkeypatch):
    """NCNN fija los hilos de las convoluciones al CARGAR: cambiarlos despues no sirve (y
    ensucia stderr en cada inferencia). Mientras carga, toda `ncnn.Net` nace ya configurada."""
    import sys
    import types

    class Net:
        def __init__(self):
            self.opt = types.SimpleNamespace(num_threads=4)   # el default: todos los nucleos

    fake = types.ModuleType('ncnn')
    fake.Net = Net
    monkeypatch.setitem(sys.modules, 'ncnn', fake)

    with rt.ncnn_load_threads(1):
        inside = fake.Net()            # lo que hace ultralytics al cargar el export
    assert inside.opt.num_threads == 1 and isinstance(inside, Net)
    assert fake.Net is Net and fake.Net().opt.num_threads == 4   # fuera del bloque, intacto

    with pytest.raises(RuntimeError):
        with rt.ncnn_load_threads(2):
            raise RuntimeError('la carga fallo')
    assert fake.Net is Net                                       # tambien si la carga falla


def test_la_primera_inferencia_ncnn_corre_con_los_hilos_fijados_en_la_carga(tmp_path, monkeypatch):
    seen = []

    @rt.contextmanager
    def spy(threads):
        seen.append(threads)
        yield

    monkeypatch.setattr(rt, 'ncnn_load_threads', spy)
    runtime, _ = make_runtime(tmp_path)
    model = runtime.open(make_weights(tmp_path), threads=2)
    for _ in range(3):
        model.predict(frame(360, 640), imgsz=640)
    assert seen == [2]    # solo en la primera (ahi se carga la red); despues, sin lock global


def test_el_directorio_del_export_lleva_el_sufijo_que_ultralytics_exige(tmp_path):
    runtime, _ = make_runtime(tmp_path)
    assert runtime.cache.path_for(make_weights(tmp_path), (384, 640)).name.endswith('384x640_ncnn_model')


# ----------------------------------------------------------------------------
# Forma que cambia en caliente: sin bloquear, torch mientras se exporta
# ----------------------------------------------------------------------------
def test_sin_export_en_cache_no_se_bloquea_el_hilo_de_inferencia(tmp_path):
    runtime, doubles = make_runtime(tmp_path, background=True)
    doubles.export_gate = threading.Event()
    model = runtime.open(make_weights(tmp_path))

    started = time.monotonic()
    model.predict(frame(360, 640), imgsz=640)
    assert time.monotonic() - started < 2.0          # el export (bloqueado) no frena la inferencia
    assert model.runtime == 'torch'
    wait_until(lambda: doubles.exports)
    for _ in range(3):
        model.predict(frame(360, 640), imgsz=640)
    assert doubles.exports == [(384, 640)]           # un solo export en curso, no uno por cuadro
    assert len(doubles.torch_models[0].calls) == 4

    doubles.export_gate.set()
    wait_for_exports(runtime)
    generation = model.generation
    model.predict(frame(360, 640), imgsz=640)
    assert model.runtime == 'ncnn' and model.generation == generation + 1
    assert doubles.ncnn_models[0].shape == (384, 640)


def test_un_modelo_sin_estado_conserva_su_instancia_torch(tmp_path):
    runtime, doubles = make_runtime(tmp_path)
    doubles.export_error = RuntimeError('x')
    model = runtime.open(make_weights(tmp_path), stateful=False)
    model.predict(frame(360, 640), imgsz=640)
    assert len(doubles.torch_models) == 1
    # NCNN listo para otra forma -> ncnn; de vuelta a la forma sin export -> la MISMA instancia torch
    doubles.export_error = None
    model.predict(frame(720, 1280), imgsz=1280)
    assert model.runtime == 'ncnn'
    model.predict(frame(360, 640), imgsz=640)
    assert model.runtime == 'torch' and len(doubles.torch_models) == 1


def test_un_modelo_con_estado_no_reutiliza_nunca_un_tracker_viejo(tmp_path):
    runtime, doubles = make_runtime(tmp_path)
    doubles.export_error = RuntimeError('x')
    model = runtime.open(make_weights(tmp_path), stateful=True)
    model.track(frame(360, 640), imgsz=640)
    doubles.export_error = None
    model.track(frame(720, 1280), imgsz=1280)          # forma con export -> ncnn
    model.track(frame(360, 640), imgsz=640)            # forma sin export -> torch: instancia NUEVA
    assert [m.kind for m in (doubles.torch_models + doubles.ncnn_models)].count('torch') == 2


def test_mejora_a_ncnn_solo_cuando_el_guardia_lo_permite_pero_el_cambio_de_forma_es_forzoso(tmp_path):
    runtime, doubles = make_runtime(tmp_path)
    live = {'tracks': True}
    model = runtime.open(make_weights(tmp_path), stateful=True)
    model.set_switch_guard(lambda: not live['tracks'])
    doubles.export_error = RuntimeError('x')
    model.track(frame(360, 640), imgsz=640)            # export fallido -> torch
    runtime._failed.clear()                            # (el export de esta forma ahora funciona)
    doubles.export_error = None
    for _ in range(4):
        model.track(frame(360, 640), imgsz=640)        # con tracks vivos NO se cambia de backend
    assert model.runtime == 'torch' and model.generation == 1
    live['tracks'] = False
    model.track(frame(360, 640), imgsz=640)
    assert model.runtime == 'ncnn' and model.generation == 2

    # ya en NCNN y con tracks vivos, una forma distinta NO puede seguir en la red vieja:
    live['tracks'] = True
    doubles.export_error = RuntimeError('x')           # sin export para la forma nueva -> torch (forzoso)
    model.track(frame(720, 1280), imgsz=1280)
    assert model.runtime == 'torch' and model.generation == 3
    assert all({tuple(c[2]['imgsz']) for c in net.calls} == {net.shape} for net in doubles.ncnn_models)


# ----------------------------------------------------------------------------
# Hilos de NCNN
# ----------------------------------------------------------------------------
def test_los_hilos_de_ncnn_se_fijan_antes_de_la_primera_inferencia(tmp_path):
    runtime, doubles = make_runtime(tmp_path)
    model = runtime.open(make_weights(tmp_path), threads=2)
    model.predict(frame(360, 640), imgsz=640)
    model.predict(frame(360, 640), imgsz=640)
    # el fake arranca con 64 (todos los nucleos): la primera inferencia ya vio 2
    assert doubles.ncnn_models[0].threads_seen == [2, 2]


def test_los_hilos_se_reaplican_si_se_crea_otro_predictor(tmp_path):
    runtime, doubles = make_runtime(tmp_path)
    model = runtime.open(make_weights(tmp_path), threads=3)
    model.predict(frame(360, 640), imgsz=640)
    net = doubles.ncnn_models[0]
    net.predictor.model.net.opt.num_threads = 99      # lo pisa un predictor nuevo / otro codigo
    model.predict(frame(360, 640), imgsz=640)
    assert net.threads_seen[-1] == 3 and net.predictor.model.net.opt.num_threads == 3


def test_fijar_hilos_nunca_tumba_la_inferencia(tmp_path, caplog):
    runtime, doubles = make_runtime(tmp_path)
    model = runtime.open(make_weights(tmp_path), threads=2)
    model.predict(frame(360, 640), imgsz=640)
    doubles.ncnn_models[0].predictor.model = object()   # sin `net`
    with caplog.at_level('WARNING'):
        model.predict(frame(360, 640), imgsz=640)
        model.predict(frame(360, 640), imgsz=640)
    assert len([r for r in caplog.records if 'hilos de NCNN' in r.getMessage()]) == 1


# ----------------------------------------------------------------------------
# Fachada de modelo ultralytics y telemetria
# ----------------------------------------------------------------------------
def test_predictor_y_describe_siguen_al_backend_activo(tmp_path):
    runtime, doubles = make_runtime(tmp_path)
    model = runtime.open(make_weights(tmp_path), threads=2)
    assert model.predictor is None and 'sin usar' in model.describe()
    model.track(frame(360, 640), imgsz=640)
    assert model.predictor is doubles.ncnn_models[0].predictor
    assert 'ncnn 384x640' in model.describe() and '2 hilos' in model.describe()
    assert model.active_shape == (384, 640)


def test_usage_cuenta_lo_que_se_uso_de_verdad(tmp_path):
    runtime, doubles = make_runtime(tmp_path, background=True)
    doubles.export_gate = threading.Event()
    model = runtime.open(make_weights(tmp_path))
    model.predict(frame(360, 640), imgsz=640)
    model.predict(frame(360, 640), imgsz=640)
    doubles.export_gate.set()
    wait_for_exports(runtime)
    model.predict(frame(360, 640), imgsz=640)
    assert runtime.usage() == {'yolo11n torch': 2, 'yolo11n ncnn 384x640': 1}


def test_get_runtime_lee_los_settings(tmp_path, monkeypatch):
    from lpr.settings import settings
    monkeypatch.setattr(settings, 'LPR_RUNTIME', 'torch')
    monkeypatch.setattr(settings, 'LPR_MODEL_CACHE', str(tmp_path / 'c'))
    rt.configure_runtime(None)
    try:
        runtime = rt.get_runtime()
        assert runtime.mode == 'torch' and runtime.cache.root == tmp_path / 'c'
        assert rt.get_runtime() is runtime
    finally:
        rt.configure_runtime(None)


def test_cli_warm_pre_exporta_las_formas(tmp_path, monkeypatch):
    runtime, doubles = make_runtime(tmp_path, 'ncnn')
    weights = make_weights(tmp_path)
    monkeypatch.setattr(rt, 'ModelRuntime', lambda *_a, **_k: runtime)
    assert rt.main(['warm', '--model', str(weights), '--shape', '384x640', '--shape', '544x960']) == 0
    assert doubles.exports == [(384, 640), (544, 960)]
    with pytest.raises(SystemExit):
        rt.main(['warm', '--model', str(weights), '--shape', '400x640'])   # no es multiplo de 32


def test_el_doble_estricto_aborta_con_una_forma_ajena_y_el_runtime_no_lo_traga(tmp_path):
    """Valida el propio doble: una red con otra forma aborta (BaseException) y nada la captura."""
    runtime, doubles = make_runtime(tmp_path)
    model = runtime.open(make_weights(tmp_path))
    model.predict(frame(360, 640), imgsz=640)
    doubles.ncnn_models[0].shape = (32, 32)   # simula una red que NO es la que el runtime cree
    with pytest.raises(CoreDump):
        model.predict(frame(360, 640), imgsz=640)


# ----------------------------------------------------------------------------
# Pesos invalidos al armar la camara, sin traza por cuadro
# ----------------------------------------------------------------------------
import zipfile  # noqa: E402

from lpr.detector.runtime import ModelUnavailable, validate_weights  # noqa: E402


def _checkpoint(path, content=b'x' * 64):
    with zipfile.ZipFile(path, 'w') as archive:
        archive.writestr('best/data.pkl', content)
    return path


def test_validate_weights_acepta_un_checkpoint_y_rechaza_lo_roto(tmp_path):
    validate_weights(_checkpoint(tmp_path / 'ok.pt'))
    with pytest.raises(FileNotFoundError):
        validate_weights(tmp_path / 'no-existe.pt')
    (tmp_path / 'vacio.pt').write_bytes(b'')
    with pytest.raises(OSError, match='truncados'):
        validate_weights(tmp_path / 'vacio.pt')
    good = _checkpoint(tmp_path / 'trunc.pt', b'y' * 4096).read_bytes()
    (tmp_path / 'trunc.pt').write_bytes(good[: len(good) // 2])
    with pytest.raises(OSError, match='truncados'):
        validate_weights(tmp_path / 'trunc.pt')
    with zipfile.ZipFile(tmp_path / 'otro.pt', 'w') as archive:
        archive.writestr('algo.txt', 'x')
    with pytest.raises(OSError, match='data.pkl'):
        validate_weights(tmp_path / 'otro.pt')


def test_con_ncnn_utilizable_unos_pesos_malos_fallan_al_abrir_sin_cargar_torch(tmp_path):
    runtime, doubles = make_runtime(tmp_path)
    with pytest.raises(FileNotFoundError):
        runtime.open(tmp_path / 'no-existe.pt')
    (tmp_path / 'roto.pt').write_bytes(b'basura')
    with pytest.raises(OSError):
        runtime.open(tmp_path / 'roto.pt')
    runtime.open(_checkpoint(tmp_path / 'ok.pt'))           # valido: abre
    assert doubles.torch_models == [] and doubles.ncnn_models == []


@pytest.mark.parametrize('kwargs', [dict(ncnn=False), dict(gpu=True)])
def test_sin_ncnn_utilizable_se_carga_al_abrir_con_el_error_de_antes(tmp_path, kwargs):
    """Sin el paquete, o con GPU: identico al comportamiento previo (carga al abrir, error original)."""
    runtime, doubles = make_runtime(tmp_path, **kwargs)
    runtime.open(make_weights(tmp_path))                    # ni siquiera pide un zip valido
    assert len(doubles.torch_models) == 1

    class Boom(Exception):
        pass

    def broken(_path):
        raise Boom('pesos corruptos')

    runtime.torch_loader = broken
    with pytest.raises(Boom):
        runtime.open(make_weights(tmp_path, 'b.pt'))


def test_un_fallo_persistente_de_torch_registra_un_error_y_no_una_traza_por_cuadro(tmp_path, caplog):
    runtime, doubles = make_runtime(tmp_path)
    doubles.export_error = RuntimeError('x')               # NCNN no sirve -> cae a torch
    model = runtime.open(_checkpoint(tmp_path / 'ok.pt'))

    def broken(_path):
        raise OSError('pesos corruptos por dentro')

    runtime.torch_loader = broken
    with caplog.at_level('ERROR'):
        for _ in range(5):
            with pytest.raises(ModelUnavailable):
                model.predict(frame(360, 640), imgsz=640)
    assert len([r for r in caplog.records if r.levelname == 'ERROR']) == 1


def test_los_llamadores_degradan_en_silencio_con_el_modelo_inutilizable(tmp_path, caplog, monkeypatch):
    import importlib
    import sys
    import types
    for name, attrs in (('ultralytics', {'YOLO': object}), ('huggingface_hub', {'hf_hub_download': None})):
        try:
            importlib.import_module(name)
        except ImportError:
            module = types.ModuleType(name)
            for key, value in attrs.items():
                setattr(module, key, value)
            monkeypatch.setitem(sys.modules, name, module)
    from lpr.detector.yolo_detector import detect
    from lpr.processor.vehicle_presence import VehicleBoxDetector

    class Dead:
        def predict(self, *_a, **_k):
            raise ModelUnavailable('x')

        track = predict
        __call__ = predict

    assert detect(Dead(), frame(10, 10)) == []
    presence = VehicleBoxDetector(model=Dead())
    with caplog.at_level('ERROR'):
        assert presence.detect(frame(10, 10)) == [] and presence.available is False
    from lpr.processor.vehicle_tracker import VehicleTracker
    tracker = VehicleTracker(model=Dead())
    with caplog.at_level('ERROR'):
        assert tracker.update(frame(10, 10), now=0.0) == [] and tracker.available is False
    assert [r for r in caplog.records if r.levelname == 'ERROR'] == []


def test_el_guardian_no_traza_por_cuadro_con_el_modelo_inutilizable(caplog):
    from lpr.processor import guardian_pipeline as gp
    from lpr.processor.guardian_rules import GuardianConfig, GuardianRules

    class Dead:
        def track(self, *_a, **_k):
            raise ModelUnavailable('x')

    class Gate:
        def check(self, *_a):
            return gp.GateDecision(run=True, motion=True, retained=False)

    pipeline = gp.GuardianPipeline(Dead(), GuardianRules(GuardianConfig()), Gate())
    with caplog.at_level('ERROR'):
        result = pipeline.process(frame(100, 100), 0.0)
    assert result.ran_inference is False and caplog.records == []


# ----------------------------------------------------------------------------
# Reintento acotado de un fallo transitorio de NCNN
# ----------------------------------------------------------------------------
def _clocked_runtime(tmp_path, **kwargs):
    import runtime_doubles as rd
    clock = {'t': 0.0}
    doubles = rd.Doubles()
    runtime = rt.ModelRuntime('auto', tmp_path / 'cache', exporter=doubles.exporter, ncnn_probe=lambda: True,
                              gpu_probe=lambda: False, torch_loader=doubles.torch_loader,
                              ncnn_loader=doubles.ncnn_loader, background=False,
                              clock=lambda: clock['t'], retry_seconds=600.0, max_attempts=3, **kwargs)
    return runtime, doubles, clock


def test_un_fallo_transitorio_se_reintenta_tras_el_plazo_y_con_tope(tmp_path, caplog):
    runtime, doubles, clock = _clocked_runtime(tmp_path)
    model = runtime.open(make_weights(tmp_path))
    doubles.load_error = OSError('oom puntual')
    with caplog.at_level('WARNING'):
        model.predict(frame(360, 640), imgsz=640)
        assert model.runtime == 'torch'
        clock['t'] = 599.0
        model.predict(frame(360, 640), imgsz=640)
        assert model.runtime == 'torch' and doubles.ncnn_models == []   # aun no toca
        doubles.load_error = None
        clock['t'] = 601.0
        model.predict(frame(360, 640), imgsz=640)
    assert model.runtime == 'ncnn'                                       # reintento: ahora si
    assert len([r for r in caplog.records if r.levelname == 'WARNING']) == 1

    # un fallo realmente roto: tope de 3 intentos y despues no cicla
    runtime2, doubles2, clock2 = _clocked_runtime(tmp_path / 'b')
    (tmp_path / 'b').mkdir(exist_ok=True)
    doubles2.load_error = OSError('roto')
    model2 = runtime2.open(make_weights(tmp_path / 'b'))
    with caplog.at_level('WARNING'):
        caplog.clear()
        for step in range(10):
            clock2['t'] = step * 700.0
            model2.predict(frame(360, 640), imgsz=640)
    assert len([r for r in caplog.records if r.levelname == 'WARNING']) == 3
    assert model2.runtime == 'torch'


def test_el_reintento_de_un_modelo_con_estado_respeta_el_guardia(tmp_path):
    runtime, doubles, clock = _clocked_runtime(tmp_path)
    live = {'v': True}
    model = runtime.open(make_weights(tmp_path), stateful=True)
    model.set_switch_guard(lambda: not live['v'])
    doubles.load_error = OSError('x')
    model.track(frame(360, 640), imgsz=640)
    doubles.load_error = None
    clock['t'] = 700.0
    for _ in range(3):
        model.track(frame(360, 640), imgsz=640)
    assert model.runtime == 'torch'                  # con tracks vivos no se cambia de backend
    live['v'] = False
    model.track(frame(360, 640), imgsz=640)
    assert model.runtime == 'ncnn'


def test_la_primera_inferencia_fallida_tambien_se_reintenta(tmp_path):
    runtime, doubles, clock = _clocked_runtime(tmp_path)
    model = runtime.open(make_weights(tmp_path))
    model.predict(frame(360, 640), imgsz=640)        # ncnn activo
    net = doubles.ncnn_models[0]
    assert model.runtime == 'ncnn'
    # simula una red que falla en su primera inferencia: slot sin verificar
    model2 = runtime.open(make_weights(tmp_path, 'otro.pt', b'otro'))
    boom = {'on': True}
    original = doubles.ncnn_loader

    def flaky_loader(directory):
        fake = original(directory)
        real_predict = fake.predict

        def predict(image, **kwargs):
            if boom['on']:
                raise RuntimeError('oom')
            return real_predict(image, **kwargs)

        fake.predict = predict
        return fake

    runtime.ncnn_loader = flaky_loader
    model2.predict(frame(360, 640), imgsz=640)
    assert model2.runtime == 'torch'
    boom['on'] = False
    clock['t'] = 700.0
    model2.predict(frame(360, 640), imgsz=640)
    assert model2.runtime == 'ncnn' and net is not None


# ----------------------------------------------------------------------------
# Cache perezosa
# ----------------------------------------------------------------------------
def test_la_cache_no_se_resuelve_con_runtime_torch_ni_sin_ncnn(tmp_path, monkeypatch):
    from lpr.detector import ncnn_cache

    def boom():
        raise RuntimeError('sin HOME ni XDG')

    monkeypatch.setattr(rt, 'default_cache_dir', boom)
    runtime = rt.ModelRuntime('torch', torch_loader=lambda p: object())
    runtime.open(make_weights(tmp_path))                 # no lanza: la cache no se toca
    rt.ModelRuntime('auto', ncnn_probe=lambda: False, torch_loader=lambda p: object()).open(make_weights(tmp_path))
    with pytest.raises(RuntimeError, match='sin HOME'):  # solo al usarla de verdad
        _ = rt.ModelRuntime('auto', ncnn_probe=lambda: True).cache
    assert ncnn_cache.default_cache_dir is not boom


# ----------------------------------------------------------------------------
# Varias formas en un modelo sin estado (busqueda de patentes por vehiculo)
# ----------------------------------------------------------------------------
def test_con_shape_cache_alternar_formas_no_recarga_la_red(tmp_path):
    runtime, doubles = make_runtime(tmp_path, 'ncnn')
    weights = make_weights(tmp_path)
    model = runtime.open(weights, multiple=64, shape_cache=4)
    for _ in range(3):
        model(frame(384, 640), imgsz=640)
        model(frame(512, 768), imgsz=768)
        model(frame(1080, 1920), imgsz=1920)
    # una red por forma; cada una solo vio SU forma (StrictNcnnModel aborta con otra)
    assert sorted(m.shape for m in doubles.ncnn_models) == [(384, 640), (512, 768), (1088, 1920)]
    assert all(len(m.calls) == 3 for m in doubles.ncnn_models)


def test_sin_shape_cache_el_comportamiento_es_el_de_siempre_una_red_nueva_por_cambio(tmp_path):
    runtime, doubles = make_runtime(tmp_path, 'ncnn')
    model = runtime.open(make_weights(tmp_path), multiple=64)
    for _ in range(2):
        model(frame(384, 640), imgsz=640)
        model(frame(512, 768), imgsz=768)
    assert len(doubles.ncnn_models) == 4


def test_shape_cache_tiene_tope_y_un_modelo_con_estado_no_lo_usa(tmp_path):
    runtime, doubles = make_runtime(tmp_path, 'ncnn')
    model = runtime.open(make_weights(tmp_path), multiple=64, shape_cache=2)
    for height, width in [(384, 640), (512, 768), (640, 960)]:
        model(frame(height, width), imgsz=width)
    assert len(model._ncnn_slots) == 2 and (384, 640) not in model._ncnn_slots
    stateful = runtime.open(make_weights(tmp_path, 'veh.pt'), multiple=64, stateful=True, shape_cache=4)
    stateful.track(frame(384, 640), imgsz=640)
    assert stateful._ncnn_slots == {}


def test_prefetch_exporta_las_formas_y_la_primera_llamada_ya_va_por_ncnn(tmp_path):
    runtime, doubles = make_runtime(tmp_path, 'auto')           # inline: background=False
    model = runtime.open(make_weights(tmp_path), multiple=64, shape_cache=4)
    model.prefetch([(384, 640), (512, 768)])
    assert doubles.exports == [(384, 640), (512, 768)]
    model(frame(384, 640), imgsz=640)
    assert model.runtime == 'ncnn' and doubles.torch_models == []


def test_prefetch_sin_ncnn_utilizable_no_hace_nada(tmp_path):
    runtime, doubles = make_runtime(tmp_path, 'torch')
    model = runtime.open(make_weights(tmp_path), multiple=64)
    model.prefetch([(384, 640)])
    assert doubles.exports == []


def test_alternar_formas_con_shape_cache_loguea_a_lo_sumo_una_vez_por_forma_y_backend(tmp_path, caplog):
    import logging
    runtime, doubles = make_runtime(tmp_path, 'auto', background=True)
    model = runtime.open(make_weights(tmp_path), multiple=64, shape_cache=4)
    runtime.export_blocking(model.pt_path, (384, 640))              # A lista (NCNN)
    doubles.export_gate = threading.Event()                          # B no: se sirve con torch mientras tanto
    with caplog.at_level(logging.INFO):
        for _ in range(8):
            model(frame(384, 640), imgsz=640)
            model(frame(512, 768), imgsz=768)
    lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith('Backend de')]
    assert len(lines) == len(set(lines)) <= 2, lines                 # `ncnn 384x640` y `torch`, una vez cada uno
    doubles.export_gate.set()
    wait_for_exports(runtime)


def test_prefetch_y_shape_ready_no_duplican_el_export_de_una_forma(tmp_path):
    runtime, doubles = make_runtime(tmp_path, 'auto', background=True)
    model = runtime.open(make_weights(tmp_path), multiple=64, shape_cache=4)
    doubles.export_gate = threading.Event()
    # 1) prefetch exporta A (bloqueado en el gate): shape_ready(A) NO programa otro export
    model.prefetch([(384, 640)])
    wait_until(lambda: doubles.exports == [(384, 640)])
    assert model.shape_ready((384, 640)) is False
    model.prefetch([(384, 640)])                                     # ni otro prefetch
    time.sleep(0.1)
    assert doubles.exports == [(384, 640)]
    assert not [t for t in threading.enumerate() if t.name == 'ncnn-export']
    # 2) shape_ready(B) programa su export; un prefetch de B no lo duplica
    assert model.shape_ready((512, 768)) is False
    wait_until(lambda: any(d.name.endswith('512x768_ncnn_model') for d in runtime._inflight))
    model.prefetch([(512, 768)])
    time.sleep(0.1)
    doubles.export_gate.set()
    wait_for_exports(runtime)
    assert sorted(doubles.exports) == [(384, 640), (512, 768)]
    assert model.shape_ready((384, 640)) is True and model.shape_ready((512, 768)) is True
