"""Runtime NCNN/torch cableado a los cuatro usos: patentes, tracker de vehiculos,
presencia y Guardian (cargadores, cambio de backend en caliente sin romper el tracker,
compuerta de movimiento reducida, recorte unico) y los settings nuevos.

Sin ncnn, ultralytics ni pesos: dobles de `runtime_doubles.py`.
"""
import importlib
import sys
import types
from types import SimpleNamespace

import numpy as np
import pytest

from lpr.detector import runtime as rt
from lpr.processor import guardian_pipeline as gp
from lpr.processor import pipeline
from lpr.processor.vehicle_presence import VehicleBoxDetector
from lpr.processor.vehicle_tracker import VehicleTracker, _load_ultralytics_model
from lpr.settings import Settings, settings
from runtime_doubles import frame, make_runtime, make_weights

NEAR = (10, 10, 50, 50)
FAR = (500, 500, 560, 560)


def _tracker(tmp_path, **kwargs):
    runtime, doubles = make_runtime(tmp_path)
    handle = runtime.open(make_weights(tmp_path), multiple=64, stateful=True)
    return VehicleTracker(model=handle, **kwargs), handle, doubles


# ----------------------------------------------------------------------------
# VehicleTracker sobre un RuntimeModel: el estado de ByteTrack no se mezcla entre backends
# ----------------------------------------------------------------------------
def test_la_forma_del_tracker_sale_del_aspecto_del_recorte(tmp_path):
    tracker, handle, doubles = _tracker(tmp_path)
    doubles.boxes_by_kind['ncnn'] = [(1, NEAR)]
    tracker.update(frame(736, 1280), (100, 50), now=0.0)
    assert handle.active_shape == (384, 640)
    tracker.update(frame(1280, 736), (100, 50), now=0.1)     # recorte vertical
    assert handle.active_shape == (640, 384)


def test_mismo_backend_y_forma_conservan_los_ids_y_la_trayectoria(tmp_path):
    tracker, handle, doubles = _tracker(tmp_path)
    doubles.boxes_by_kind['ncnn'] = [(1, NEAR)]
    for t in (0.0, 0.5, 1.0):
        found = tracker.update(frame(360, 640), now=t)
    assert [tid for tid, _box in found] == [1] and len(tracker.path(1)) == 3
    assert handle.generation == 1


def test_un_cambio_de_forma_forzoso_descarta_los_ids_de_forma_explicita(tmp_path):
    """NCNN con forma A y un vehiculo vivo; la zona cambia a una forma B sin export: se sigue
    con torch (ByteTrack nuevo, ids crudos desde 1). El id crudo 1 de AHORA no es el vehiculo
    de antes: no puede heredar su id canonico ni su trayectoria."""
    tracker, handle, doubles = _tracker(tmp_path)
    doubles.boxes_by_kind['ncnn'] = [(1, NEAR)]
    doubles.boxes_by_kind['torch'] = [(1, FAR)]               # otro vehiculo, id crudo 1 otra vez
    tracker.update(frame(360, 640), now=0.0)                  # forma A (384x640) -> ncnn
    assert handle.runtime == 'ncnn' and set(tracker.paths()) == {1}
    doubles.export_error = RuntimeError('sin export para la forma nueva')
    found = tracker.update(frame(500, 640), now=1.0)          # forma B (512x640) -> torch
    assert handle.runtime == 'torch'
    assert [tid for tid, _box in found] == [2]                # canonico NUEVO, no el 1
    assert set(tracker.paths()) == {2} and tracker.path(1) == ()
    assert tracker.path(2)[0][1:] == ((FAR[0] + FAR[2]) / 2.0, FAR[3])


def test_la_mejora_a_ncnn_espera_a_que_no_haya_vehiculos_vivos(tmp_path):
    tracker, handle, doubles = _tracker(tmp_path)
    doubles.export_error = RuntimeError('x')
    doubles.boxes_by_kind['torch'] = [(1, NEAR)]
    doubles.boxes_by_kind['ncnn'] = [(1, FAR)]
    tracker.update(frame(360, 640), now=0.0)                  # export fallido -> torch
    assert handle.runtime == 'torch'
    handle._runtime._failed.clear()
    doubles.export_error = None
    for t in (1.0, 2.0, 3.0):                                  # el export queda listo, pero hay un vehiculo vivo
        found = tracker.update(frame(360, 640), now=t)
        assert handle.runtime == 'torch' and [tid for tid, _ in found] == [1]
    assert doubles.ncnn_models == []
    found = tracker.update(frame(360, 640), now=30.0)          # el TTL (10 s) lo dio por ido: punto seguro
    assert handle.runtime == 'ncnn'
    assert [tid for tid, _ in found] == [2] and set(tracker.paths()) == {2}


def test_reset_y_reconfigure_actuan_sobre_el_predictor_del_backend_activo(tmp_path):
    tracker, handle, doubles = _tracker(tmp_path, sample_fps=4.0)
    doubles.boxes_by_kind['ncnn'] = [(1, NEAR)]
    tracker.update(frame(360, 640), now=0.0)
    net = doubles.ncnn_models[0]
    net.predictor.trackers = [SimpleNamespace(args=SimpleNamespace(track_buffer=0), max_time_lost=0,
                                              reset=lambda: setattr(net, 'resets', net.resets + 1))]
    assert tracker.reconfigure(8.0) is True
    assert net.predictor.trackers[0].args.track_buffer == tracker.track_buffer and net.resets == 1
    tracker.reset()
    assert net.resets == 2 and tracker.paths() == {}


def test_un_modelo_sin_generation_no_cambia_el_comportamiento():
    class Plain:
        def track(self, image, **kwargs):
            return [SimpleNamespace(boxes=[])]

    tracker = VehicleTracker(model=Plain())
    assert tracker.update('img', now=0.0) == [] and tracker._generation is None


# ----------------------------------------------------------------------------
# Cargadores de los cuatro usos
# ----------------------------------------------------------------------------
@pytest.fixture
def opened(monkeypatch):
    calls = []

    def fake_open_model(path, **kwargs):
        calls.append((str(path), kwargs))
        return 'handle'

    monkeypatch.setattr(rt, 'open_model', fake_open_model)
    monkeypatch.setattr(settings, 'LPR_INFERENCE_THREADS', 2)
    monkeypatch.setattr(settings, 'LPR_GUARDIAN_INFERENCE_THREADS', 3)
    return calls


def test_vehiculos_cargan_con_forma_multiplo_de_64_con_estado_y_los_hilos_de_inferencia(tmp_path, opened):
    weights = make_weights(tmp_path)
    assert _load_ultralytics_model(str(weights)) == 'handle'
    assert opened == [(str(weights), dict(multiple=64, stateful=True, threads=2))]


def test_presencia_carga_sin_estado_con_forma_multiplo_de_32(tmp_path, opened):
    weights = make_weights(tmp_path)
    detector = VehicleBoxDetector(model_ref=str(weights))
    assert detector.available
    assert opened == [(str(weights), dict(multiple=32, stateful=False, threads=2))]


def test_guardian_carga_con_sus_propios_hilos_y_estado(tmp_path, opened):
    weights = make_weights(tmp_path)
    assert gp.load_model(weights) == 'handle'
    assert opened == [(str(weights), dict(multiple=32, stateful=True, threads=3))]


def _stub_detector_deps(monkeypatch):
    for name, attrs in (('ultralytics', {'YOLO': object}), ('huggingface_hub', {'hf_hub_download': lambda **_: None})):
        try:
            importlib.import_module(name)
        except ImportError:
            module = types.ModuleType(name)
            for key, value in attrs.items():
                setattr(module, key, value)
            monkeypatch.setitem(sys.modules, name, module)
    return importlib.import_module('lpr.detector.yolo_detector')


def test_detector_de_patentes_carga_sin_estado_con_forma_multiplo_de_64(tmp_path, opened, monkeypatch):
    yd = _stub_detector_deps(monkeypatch)
    weights = make_weights(tmp_path, 'license-plate-finetune-v1n.pt')
    assert yd.load_detector(str(weights)) == 'handle'
    assert opened == [(str(weights), dict(multiple=64, threads=2))]


def test_un_nombre_sin_archivo_local_queda_en_manos_de_ultralytics(tmp_path, opened, monkeypatch):
    yd = _stub_detector_deps(monkeypatch)
    monkeypatch.setattr(yd, 'YOLO', lambda ref: ('yolo', ref))
    assert yd.load_detector('yolov8n.pt') == ('yolo', 'yolov8n.pt') and opened == []


def test_el_detector_de_patentes_resuelve_el_checkpoint_de_hugging_face(tmp_path, monkeypatch):
    yd = _stub_detector_deps(monkeypatch)
    asked = []

    def fake_download(repo_id, filename):
        asked.append(filename)
        if filename.endswith('v1n.pt'):
            raise OSError('no esta')
        return str(tmp_path / filename)

    monkeypatch.setattr(yd, 'hf_hub_download', fake_download)
    assert yd.resolve_detector_path('owner/repo') == str(tmp_path / 'license-plate-finetune-v1s.pt')
    assert asked == ['license-plate-finetune-v1n.pt', 'license-plate-finetune-v1s.pt']
    assert yd.resolve_detector_path('local.pt') == 'local.pt'


def test_el_detector_de_patentes_usado_como_antes_con_un_runtime_real(tmp_path, monkeypatch):
    """`detect()` llama `detector(frame, verbose=False, imgsz=..)` y lee `boxes`: el handle lo atiende."""
    yd = _stub_detector_deps(monkeypatch)
    runtime, doubles = make_runtime(tmp_path)
    doubles.boxes_by_kind['ncnn'] = [(1, (10, 20, 110, 60))]
    handle = runtime.open(make_weights(tmp_path), multiple=64)

    def predict(image, **kwargs):
        res = handle.predict(image, **kwargs)
        out = []
        for result in res:
            boxes = []
            for box in result.boxes:
                coords = np.array([box.xyxy[0].tolist()])
                boxes.append(SimpleNamespace(
                    conf=0.9, xyxy=SimpleNamespace(cpu=lambda coords=coords: SimpleNamespace(numpy=lambda: coords))))
            out.append(SimpleNamespace(boxes=boxes))
        return out

    found = yd.detect(predict, frame(1080, 1920), 0.3, imgsz=1920)
    assert [(d.x1, d.y1, d.x2, d.y2) for d in found] == [(10, 20, 110, 60)]
    assert doubles.ncnn_models[0].shape == (1088, 1920)


# ----------------------------------------------------------------------------
# Pipeline de patentes: un solo recorte para detector y tracker
# ----------------------------------------------------------------------------
def test_el_detector_y_el_tracker_reciben_el_MISMO_recorte(monkeypatch):
    seen = {}

    def detector(crop, _min_conf, imgsz=None):
        seen['detector'] = crop
        return []

    class Vehicles:
        available = True

        def sync_line(self, _line):
            pass

        def update(self, image, offset=(0, 0), now=None):
            seen['tracker'] = image
            seen['offset'] = offset
            return []

        def paths(self):
            return {}

    cfg = SimpleNamespace(
        camera_id='c', min_det_conf=0.3, detector_imgsz=1920, detection_blocked=False,
        zone=[[{'x': 0.25, 'y': 0.25}, {'x': 0.75, 'y': 0.25}, {'x': 0.75, 'y': 0.75}, {'x': 0.25, 'y': 0.75}]],
        confirm_reads=3, track_max_gap_seconds=1.5, direction='both', min_winner_share=0.0, direction_line=None,
        min_crop_w=1, max_crop_w=None, min_crop_h=1, min_crop_area=1, min_crop_ratio=0.1, max_crop_ratio=20.0)
    monkeypatch.setattr(settings, 'LPR_PLATE_REGEX', None)
    tracker = pipeline.make_tracker(cfg)
    pipeline.process_frame(frame(480, 640), detector, SimpleNamespace(recognize=lambda _a: None), cfg, tracker,
                           now=0.0, vehicle_tracker=Vehicles(), force_vehicle_tracking=True)
    assert seen['detector'] is seen['tracker'] and seen['detector'].flags['C_CONTIGUOUS']
    assert seen['offset'] == (144, 108)


# ----------------------------------------------------------------------------
# Guardian: dispositivo efectivo y compuerta MOG2 reducida
# ----------------------------------------------------------------------------
def test_effective_device_de_un_backend_ncnn_no_revienta(tmp_path):
    runtime, doubles = make_runtime(tmp_path)
    handle = runtime.open(make_weights(tmp_path), multiple=32, stateful=True)
    assert gp.effective_device(handle, 'cuda:0') == 'cuda:0'          # aun sin usar: lo pedido
    handle.track(frame(1080, 1920), imgsz=960)
    assert gp.effective_device(handle, None) == 'ncnn:cpu 544x960'
    # un AutoBackend sin `device` tampoco revienta (ni un predictor a medias)
    odd = SimpleNamespace(runtime='torch', predictor=SimpleNamespace(model=object()))
    assert gp.effective_device(odd, None) == 'auto'
    class Exploding:
        runtime = 'torch'

        @property
        def predictor(self):
            raise RuntimeError('boom')

    assert gp.effective_device(Exploding(), 'cpu') == 'cpu'


def test_effective_device_de_torch_sigue_leyendo_el_predictor():
    model = SimpleNamespace(runtime='torch', predictor=SimpleNamespace(model=SimpleNamespace(device='cuda:0')))
    assert gp.effective_device(model, None) == 'cuda:0'
    assert gp.effective_device(SimpleNamespace(predictor=None), 'cpu') == 'cpu'     # un YOLO a secas


class _RecordingSubtractor:
    def __init__(self, blob_fraction=0.0):
        self.shapes = []
        self.blob_fraction = blob_fraction

    def apply(self, image):
        self.shapes.append(image.shape[:2])
        mask = np.zeros(image.shape[:2], dtype=np.uint8)
        if self.blob_fraction:
            h, w = image.shape[:2]
            side = int(np.sqrt(self.blob_fraction * h * w))
            mask[h // 2:h // 2 + side, w // 2:w // 2 + side] = 255
        return mask


def test_la_compuerta_reduce_los_cuadros_de_mas_de_640_px_de_ancho():
    sub = _RecordingSubtractor()
    gate = gp.MotionGate(subtractor=sub)
    gate.check(frame(1080, 1920), 0.0, [])
    gate.check(frame(720, 1280), 1.0, [])
    assert sub.shapes == [(360, 640), (360, 640)]


def test_la_compuerta_no_toca_los_cuadros_de_640_px_o_menos():
    sub = _RecordingSubtractor()
    gate = gp.MotionGate(subtractor=sub)
    gate.check(frame(360, 640), 0.0, [])
    gate.check(frame(240, 320), 1.0, [])
    assert sub.shapes == [(360, 640), (240, 320)]


def test_el_umbral_de_pixeles_escala_con_el_area():
    # 1920x1080 -> 640x360 (area x1/9): el umbral de 150 px nativos pasa a ~17 px.
    frac_just_above = 25 / (640 * 360)       # ~25 px reducidos = ~225 nativos > 150
    frac_just_below = 12 / (640 * 360)       # ~12 px reducidos = ~108 nativos < 150
    big = frame(1080, 1920)
    assert gp.MotionGate(subtractor=_RecordingSubtractor(frac_just_above)).check(big, 0.0, []).motion is True
    assert gp.MotionGate(subtractor=_RecordingSubtractor(frac_just_below)).check(big, 0.0, []).motion is False
    # con un cuadro de <= 640 de ancho el umbral es el de siempre (150 px nativos)
    small = frame(360, 640)
    assert gp.MotionGate(subtractor=_RecordingSubtractor(200 / (640 * 360))).check(small, 0.0, []).motion is True
    assert gp.MotionGate(subtractor=_RecordingSubtractor(100 / (640 * 360))).check(small, 0.0, []).motion is False


def test_las_zonas_se_escalan_junto_con_el_cuadro_reducido():
    zone_in_center = [np.array([[900, 400], [1020, 400], [1020, 700], [900, 700]], dtype=np.int32)]
    zone_far_corner = [np.array([[10, 10], [200, 10], [200, 200], [10, 200]], dtype=np.int32)]
    big = frame(1080, 1920)
    # el "movimiento" del doble cae en el centro del cuadro reducido (320, 180)
    sub = _RecordingSubtractor(0.02)
    assert gp.MotionGate(subtractor=sub).check(big, 0.0, zone_in_center).motion is True
    assert gp.MotionGate(subtractor=_RecordingSubtractor(0.02)).check(big, 0.0, zone_far_corner).motion is False


def test_el_pipeline_del_guardian_instala_el_guardia_de_cambio_de_backend(tmp_path):
    from lpr.processor.guardian_rules import GuardianConfig, GuardianRules
    runtime, _doubles = make_runtime(tmp_path)
    handle = runtime.open(make_weights(tmp_path), multiple=32, stateful=True)
    rules = GuardianRules(GuardianConfig())
    gp.GuardianPipeline(handle, rules, gp.MotionGate(subtractor=_RecordingSubtractor()), imgsz=960)
    assert handle._guard() is True                      # sin personas seguidas
    rules.update(0.0, [(1, (10.0, 10.0, 50.0, 90.0), 0.9)], (1000, 1000))
    assert rules.active_tracks == 1 and handle._guard() is False


# ----------------------------------------------------------------------------
# Settings nuevos
# ----------------------------------------------------------------------------
def test_defaults_de_los_settings_nuevos():
    s = Settings()
    assert s.LPR_RUNTIME == 'auto' and s.LPR_MODEL_CACHE is None
    assert s.LPR_GUARDIAN_IMGSZ == 960              # = el comportamiento previo
    assert s.LPR_GUARDIAN_INFERENCE_THREADS == 1 and s.LPR_INFERENCE_THREADS == 1


@pytest.mark.parametrize('raw, expected', [('torch', 'torch'), ('NCNN', 'ncnn'), (' Auto ', 'auto')])
def test_lpr_runtime_acepta_los_tres_modos_sin_importar_mayusculas(raw, expected):
    assert Settings(LPR_RUNTIME=raw).LPR_RUNTIME == expected


def test_lpr_runtime_invalido_se_rechaza():
    with pytest.raises(ValueError):
        Settings(LPR_RUNTIME='onnx')


def test_cache_vacia_es_sin_configurar_y_los_limites_se_validan():
    assert Settings(LPR_MODEL_CACHE='   ').LPR_MODEL_CACHE is None
    assert Settings(LPR_MODEL_CACHE='/data/cache').LPR_MODEL_CACHE == '/data/cache'
    for bad in ({'LPR_GUARDIAN_IMGSZ': 16}, {'LPR_GUARDIAN_IMGSZ': 99999}, {'LPR_GUARDIAN_INFERENCE_THREADS': 0}):
        with pytest.raises(ValueError):
            Settings(**bad)


def test_los_settings_se_leen_del_entorno(monkeypatch):
    monkeypatch.setenv('LPR_RUNTIME', 'ncnn')
    monkeypatch.setenv('LPR_GUARDIAN_IMGSZ', '800')
    monkeypatch.setenv('LPR_GUARDIAN_INFERENCE_THREADS', '2')
    s = Settings()
    assert (s.LPR_RUNTIME, s.LPR_GUARDIAN_IMGSZ, s.LPR_GUARDIAN_INFERENCE_THREADS) == ('ncnn', 800, 2)


def test_el_guardian_usa_el_imgsz_configurado(monkeypatch):
    monkeypatch.setattr(settings, 'LPR_GUARDIAN_IMGSZ', 800)
    try:
        importlib.import_module('ultralytics')
    except ImportError:
        monkeypatch.setitem(sys.modules, 'ultralytics', types.SimpleNamespace(YOLO=object))
    gw = importlib.import_module('lpr.processor.guardian_worker')
    monkeypatch.setattr(gw, 'fetch_camera_json', lambda *a, **k: {'enableGuardian': True})
    cfg = SimpleNamespace(backend_url='http://b/api/v1/detections', camera_id='c_guardia', rtsp_url='rtsp://x',
                          poll_interval=1.0, dry_run=True, include_snapshot=False, device=None)
    worker = gw.GuardianWorker(cfg, model=SimpleNamespace(track=lambda *a, **k: []), start_zones_thread=False)
    assert worker.pipeline.imgsz == 800


def test_las_herramientas_eligen_el_runtime_y_reportan_el_usado(tmp_path, monkeypatch):
    import argparse
    monkeypatch.setattr(settings, 'LPR_RUNTIME', 'auto')
    rt.configure_runtime(None)
    try:
        parser = argparse.ArgumentParser()
        rt.add_runtime_argument(parser)
        args = parser.parse_args(['--runtime', 'torch'])
        rt.apply_runtime_argument(args.runtime)
        assert settings.LPR_RUNTIME == 'torch' and rt.get_runtime().mode == 'torch'
        assert 'runtime=torch' in rt.usage_summary() and 'sin llamadas' in rt.usage_summary()
        rt.apply_runtime_argument(None)                 # sin flag: manda LPR_RUNTIME
        assert rt.get_runtime().mode == 'torch'
    finally:
        rt.configure_runtime(None)
        monkeypatch.setattr(settings, 'LPR_RUNTIME', 'auto')


def test_una_ruta_local_con_barras_no_se_trata_como_repo_de_hugging_face(tmp_path, monkeypatch):
    """En Linux una ruta absoluta lleva `/`: no debe pasar por `hf_hub_download` (fallaba el
    CI, y en produccion eran tres intentos de descarga inutiles)."""
    from lpr.detector import yolo_detector as yd

    def no_download(**_kwargs):
        raise AssertionError('un archivo local no se descarga')

    monkeypatch.setattr(yd, 'hf_hub_download', no_download)
    weights = make_weights(tmp_path, 'license-plate-finetune-v1n.pt')
    posix_like = weights.as_posix()          # con `/` tambien en Windows
    assert '/' in posix_like
    assert yd.resolve_detector_path(posix_like) == posix_like
