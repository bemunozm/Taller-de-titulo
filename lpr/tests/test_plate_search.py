"""Busqueda de patentes por vehiculo (`LPR_PLATE_SEARCH`, `processor/plate_search.py`).

Todo con dobles: el detector falso "ve" un marcador blanco que el test pinta en el cuadro en
pixeles conocidos, asi se comprueba que la caja vuelve en las MISMAS coordenadas del cuadro
sin importar en que lienzo se haya buscado.
"""
from types import SimpleNamespace

import threading

import numpy as np
import pytest
from pydantic import ValidationError

from lpr.detector.plate_buckets import PLATE_ROI_BUCKETS
from lpr.detector.runtime import shape_for
from lpr.ocr.fast_ocr_adapter import OCRResult
from lpr.processor import plate_search as ps
from lpr.processor.pipeline import process_frame, make_tracker, zone_view
from lpr.processor.plate_search import PlateSearch, make_plate_search
from lpr.processor.vehicle_tracker import VehicleTracker
from lpr.settings import Settings, settings
from runtime_doubles import frame as blank, make_runtime, make_weights, wait_for_exports

PLATE = 'BBCD12'
FULL_ZONE = [[{'x': 0.0, 'y': 0.0}, {'x': 1.0, 'y': 0.0}, {'x': 1.0, 'y': 1.0}, {'x': 0.0, 'y': 1.0}]]
MARK = (1000, 500, 1080, 540)  # marcador (x1, y1, x2, y2) en el cuadro: 80x40 px, ratio 2


@pytest.fixture(autouse=True)
def _settings(monkeypatch):
    monkeypatch.setattr(settings, 'LPR_PLATE_REGEX', None)
    monkeypatch.setattr(settings, 'LPR_DIRECTION_WAIT_SECONDS', 0.0)


def cfg(**over):
    base = dict(
        camera_id='cam-1', min_det_conf=0.1, min_crop_w=30, max_crop_w=None, min_crop_h=10,
        min_crop_area=300, min_crop_ratio=1.0, max_crop_ratio=12.0, zone=FULL_ZONE,
        detector_imgsz=1920, confirm_reads=3, track_max_gap_seconds=1.5, direction='both',
        min_winner_share=0.0, direction_line=None,
    )
    base.update(over)
    return SimpleNamespace(**base)


def make_frame(h=1080, w=1920, mark=MARK):
    frame = np.zeros((h, w, 3), dtype=np.uint8)
    if mark is not None:
        x1, y1, x2, y2 = mark
        frame[y1:y2, x1:x2] = 255
    return frame


def det(x1, y1, x2, y2, conf=0.9):
    return SimpleNamespace(x1=int(x1), y1=int(y1), x2=int(x2), y2=int(y2), confidence=conf)


class MarkerDetector:
    """Detector falso: devuelve la caja del marcador blanco que vea en la imagen (coordenadas
    de ESA imagen, como el real) y registra (forma de la imagen, imgsz) de cada llamada."""

    def __init__(self, only_in=None):
        self.calls = []
        self.only_in = only_in  # None = ve el marcador en cualquier imagen; callable(shape) -> bool

    def __call__(self, image, _min_conf, imgsz=None):
        self.calls.append((image.shape[:2], imgsz))
        if self.only_in is not None and not self.only_in(image.shape[:2]):
            return []
        ys, xs = np.where(image[..., 0] == 255)
        if not len(xs):
            return []
        return [det(xs.min(), ys.min(), xs.max() + 1, ys.max() + 1)]


class FakeVehicles:
    """Doble de `VehicleTracker`: `boxes` son los seguidos; `extra`, detecciones sin id (`last_boxes`)."""
    available = True

    def __init__(self, boxes=(), extra=(), drift=0.0):
        self.boxes = list(boxes)
        self.extra = list(extra)
        self.drift = drift          # px/cuadro a la derecha: un numero para todos o {id: px} (en movimiento)
        self.last_boxes = []
        self.count = 0

    def sync_line(self, _line):
        pass

    def update(self, _image, offset=(0, 0), now=None):
        step = self.count
        self.count += 1
        moved = []
        for vid, b in self.boxes:
            shift = (self.drift.get(vid, 0.0) if isinstance(self.drift, dict) else self.drift) * step
            moved.append((vid, (b[0] + shift, b[1], b[2] + shift, b[3])))
        self.last_boxes = [b for _vid, b in moved] + self.extra
        return moved

    def paths(self):
        return {vid: [(0.0, (b[0] + b[2]) / 2, b[3])] for vid, b in self.boxes}


OCR = SimpleNamespace(recognize=lambda _arr: OCRResult(PLATE, 0.99, [0.99] * len(PLATE)))


def run(frame, detector, search, vehicles, c=None, now=0.0, tracker=None):
    c = c or cfg()
    tracker = tracker or make_tracker(c)
    return process_frame(frame, detector, OCR, c, tracker, now, vehicle_tracker=vehicles, plate_search=search), tracker


CAR = (900.0, 400.0, 1200.0, 700.0)  # vehiculo que contiene el marcador


# ---------------------------------------------------------------------------
# Geometria pura
# ---------------------------------------------------------------------------
def test_los_lienzos_son_multiplos_de_64_y_la_forma_de_la_red_es_el_propio_lienzo():
    for bucket in PLATE_ROI_BUCKETS:
        assert bucket[0] % 64 == 0 and bucket[1] % 64 == 0
        # el runtime deriva la forma NCNN con `imgsz = lado mayor`: debe salir EXACTAMENTE el lienzo
        assert shape_for(bucket, max(bucket), 64) == bucket
    areas = [b[0] * b[1] for b in PLATE_ROI_BUCKETS]
    assert areas == sorted(areas)


def test_margen_proporcional_con_minimo_de_32_px_y_recorte_a_la_zona():
    bounds = (0, 0, 1920, 1080)
    # 300x200: 15 % = 45 / 30 -> el vertical sube al minimo de 32
    assert ps.expand_rect((500, 500, 800, 700), 0.15, bounds) == (455, 468, 845, 732)
    # una caja chica: 32 px por lado
    assert ps.expand_rect((500, 500, 520, 510), 0.15, bounds) == (468, 468, 552, 542)
    # recortada a los limites de la zona
    assert ps.expand_rect((10, 10, 100, 100), 0.15, (0, 0, 500, 500)) == (0, 0, 132, 132)
    # fuera de la zona: sin ROI
    assert ps.expand_rect((600, 600, 700, 700), 0.15, (0, 0, 500, 500)) is None


def test_fusion_de_rois_solapados_y_no_fusiona_si_la_union_no_cabe():
    fits = lambda r: r[3] - r[1] <= 640 and r[2] - r[0] <= 960  # noqa: E731
    a, b, far = (0, 0, 300, 300), (250, 100, 550, 400), (1500, 0, 1700, 200)
    assert ps.merge_rects([a, b, far], fits) == [(0, 0, 550, 400), far]
    # encadenado: a-b se fusionan y el resultado alcanza a c
    c = (500, 350, 800, 500)
    assert ps.merge_rects([a, b, c], fits) == [(0, 0, 800, 500)]
    # solapados pero la union (1100 px de ancho) no cabe: se quedan separados
    wide_a, wide_b = (0, 0, 600, 300), (500, 0, 1100, 300)
    assert ps.merge_rects([wide_a, wide_b], fits) == [wide_a, wide_b]
    # tocarse por el borde no es solaparse
    assert ps.merge_rects([(0, 0, 100, 100), (100, 0, 200, 100)], fits) == [(0, 0, 100, 100), (100, 0, 200, 100)]


@pytest.mark.parametrize('roi_hw, expected', [
    ((100, 200), (384, 640)), ((384, 640), (384, 640)), ((385, 640), (512, 768)),
    ((400, 700), (512, 768)), ((520, 650), (640, 960)), ((700, 1000), (768, 1152)),
    ((769, 800), None), ((700, 1153), None),
])
def test_eleccion_del_lienzo_mas_chico_donde_cabe(roi_hw, expected):
    assert ps.pick_bucket(*roi_hw, PLATE_ROI_BUCKETS) == expected


def test_la_ventana_contiene_el_roi_y_queda_dentro_del_cuadro():
    frame_hw = (1080, 1920)
    for roi in [(100, 100, 400, 300), (0, 0, 640, 384), (1500, 700, 1920, 1080), (900, 400, 1500, 900)]:
        bucket = ps.pick_bucket(roi[3] - roi[1], roi[2] - roi[0], PLATE_ROI_BUCKETS)
        x1, y1, x2, y2 = ps.canvas_window(roi, bucket, frame_hw)
        assert (x2 - x1, y2 - y1) == (bucket[1], bucket[0])            # escala 1:1, tamano del lienzo
        assert 0 <= x1 and 0 <= y1 and x2 <= 1920 and y2 <= 1080       # pixeles reales del cuadro
        assert x1 <= roi[0] and y1 <= roi[1] and x2 >= roi[2] and y2 >= roi[3]


def test_cuadro_mas_chico_que_el_lienzo_se_rellena_de_gris_sin_escalar():
    frame = np.full((300, 500, 3), 7, dtype=np.uint8)
    window = ps.canvas_window((100, 50, 300, 200), (384, 640), (300, 500))
    assert window == (0, 0, 500, 300)
    canvas = ps.build_canvas(frame, window, (384, 640))
    assert canvas.shape == (384, 640, 3)
    assert (canvas[:300, :500] == 7).all()
    assert (canvas[300:] == ps.PAD_VALUE).all() and (canvas[:, 500:] == ps.PAD_VALUE).all()


def test_dedupe_conserva_la_de_mayor_area_luego_la_de_mayor_confianza_y_los_conteos_de_emparejamiento():
    # una patente cortada (IoU 0.4 con la completa, pero contenida en ella) y la completa: gana la completa
    boxes = [det(100, 100, 132, 140, 0.99), det(100, 100, 180, 140, 0.6), det(500, 500, 580, 540, 0.5)]
    assert [(b.x2, b.confidence) for b in ps.dedupe_boxes(boxes)] == [(180, 0.6), (580, 0.5)]
    # misma area: la de mayor confianza
    tie = [det(100, 100, 180, 140, 0.6), det(100, 100, 180, 140, 0.9)]
    assert [b.confidence for b in ps.dedupe_boxes(tie)] == [0.9]
    # dos patentes distintas contiguas (poca interseccion) se conservan
    assert len(ps.dedupe_boxes([det(100, 100, 180, 140), det(170, 100, 250, 140)])) == 2
    zone = [det(100, 100, 180, 140), det(500, 500, 580, 540)]
    roi = [det(101, 100, 181, 140), det(900, 100, 980, 140)]
    assert ps.match_counts(zone, roi) == (1, 1, 1)


# ---------------------------------------------------------------------------
# process_frame: modos
# ---------------------------------------------------------------------------
def test_zone_es_el_comportamiento_de_siempre():
    class _Settings:
        LPR_PLATE_SEARCH = 'zone'
    assert make_plate_search(_Settings()) is None
    assert PlateSearch('zone').enabled is False
    frame, detector = make_frame(), MarkerDetector()
    (reads, _em), _tr = run(frame, detector, PlateSearch('zone'), FakeVehicles([(1, CAR)]))
    (shape, imgsz), = detector.calls                       # UNA llamada, sobre toda la zona
    assert shape == zone_view(cfg(), frame).crop.shape[:2] and imgsz == 1920
    assert reads[0].box == MARK
    detector2 = MarkerDetector()
    (reads2, _em2), _tr2 = run(frame, detector2, None, FakeVehicles([(1, CAR)]))
    assert detector2.calls == detector.calls and reads2[0].box == reads[0].box


def test_vehicle_busca_solo_en_el_lienzo_y_devuelve_las_coordenadas_del_cuadro():
    frame, detector = make_frame(), MarkerDetector()
    search = PlateSearch('vehicle')
    (reads, _em), _tr = run(frame, detector, search, FakeVehicles([(1, CAR)]))
    (shape, imgsz), = detector.calls
    assert shape in PLATE_ROI_BUCKETS and imgsz == max(shape)   # lienzo fijo, escala 1.0
    assert reads[0].box == MARK                                 # misma posicion en el cuadro
    assert reads[0].status == 'ok' and reads[0].plate == PLATE


def test_vehicle_la_ventana_usa_pixeles_reales_aun_en_el_borde_del_cuadro():
    mark = (1830, 1000, 1910, 1040)                              # pegado a la esquina inferior derecha
    frame, detector = make_frame(mark=mark), MarkerDetector()
    (reads, _em), _tr = run(frame, detector, PlateSearch('vehicle'), FakeVehicles([(1, (1700.0, 880.0, 1919.0, 1079.0))]))
    assert detector.calls[0][0] in PLATE_ROI_BUCKETS and reads[0].box == mark


def test_incluye_vehiculos_sin_id_de_seguimiento():
    vehicles = FakeVehicles(boxes=[], extra=[CAR])               # solo una deteccion sin id (`last_boxes`)
    frame, detector = make_frame(), MarkerDetector()
    (reads, _em), _tr = run(frame, detector, PlateSearch('vehicle'), vehicles)
    assert detector.calls[0][0] in PLATE_ROI_BUCKETS and reads[0].box == MARK


def test_dos_vehiculos_separados_son_dos_lienzos_y_uno_solapado_se_fusiona():
    frame = make_frame()
    detector = MarkerDetector()
    far = (100.0, 100.0, 400.0, 300.0)
    run(frame, detector, PlateSearch('vehicle'), FakeVehicles([(1, CAR), (2, far)]))
    assert len(detector.calls) == 2
    detector = MarkerDetector()
    near = (1100.0, 450.0, 1400.0, 750.0)                        # solapa con CAR tras el margen
    run(frame, detector, PlateSearch('vehicle'), FakeVehicles([(1, CAR), (2, near)]))
    assert len(detector.calls) == 1


def test_roi_que_no_cabe_en_el_lienzo_mayor_usa_la_zona_completa():
    frame, detector = make_frame(), MarkerDetector()
    search = PlateSearch('vehicle')
    huge = (200.0, 100.0, 1700.0, 1000.0)                        # 1500x900 + margen: no cabe en 768x1152
    run(frame, detector, search, FakeVehicles([(1, huge)]))
    assert detector.calls[0][0] == zone_view(cfg(), frame).crop.shape[:2]
    assert 'oversize=1' in search.summary()


def test_sin_vehiculos_o_sin_tracker_usa_la_zona_completa():
    frame = make_frame()
    for vehicles in (FakeVehicles([]), None):
        detector, search = MarkerDetector(), PlateSearch('vehicle')
        (reads, _em), _tr = run(frame, detector, search, vehicles)
        assert detector.calls[0][0] == zone_view(cfg(), frame).crop.shape[:2] and reads[0].box == MARK
        assert 'no_vehicle=1' in search.summary()


def test_si_los_lienzos_cubren_el_70_por_ciento_de_la_zona_no_hay_beneficio():
    zone = [[{'x': 0.4, 'y': 0.3}, {'x': 0.7, 'y': 0.3}, {'x': 0.7, 'y': 0.8}, {'x': 0.4, 'y': 0.8}]]
    frame, detector, search = make_frame(), MarkerDetector(), PlateSearch('vehicle')
    run(frame, detector, search, FakeVehicles([(1, CAR)]), c=cfg(zone=zone))
    assert detector.calls[0][0] == zone_view(cfg(zone=zone), frame).crop.shape[:2]
    assert 'coverage=1' in search.summary()


def test_sin_zona_o_con_escala_menor_que_la_nativa_se_usa_la_zona_completa():
    frame = make_frame()
    detector, search = MarkerDetector(), PlateSearch('vehicle')
    run(frame, detector, search, FakeVehicles([(1, CAR)]), c=cfg(zone=None))
    assert detector.calls[0][0] == frame.shape[:2] and 'no_zone=1' in search.summary()
    detector, search = MarkerDetector(), PlateSearch('vehicle')
    run(frame, detector, search, FakeVehicles([(1, CAR)]), c=cfg(detector_imgsz=640))  # busqueda de zona a 1/3
    assert detector.calls[0][0] == zone_view(cfg(), frame).crop.shape[:2] and 'scale=1' in search.summary()


def test_deteccion_bloqueada_no_busca_nada():
    detector = MarkerDetector()
    (reads, _em), _tr = run(make_frame(), detector, PlateSearch('vehicle'), FakeVehicles([(1, CAR)]),
                            c=cfg(detection_blocked=True))
    assert reads == [] and detector.calls == []


def test_tras_n_cuadros_vacios_con_vehiculos_hay_un_cuadro_de_zona_completa_y_se_vuelve_al_roi():
    frame = make_frame(mark=None)                                # nunca hay patente
    detector, search = MarkerDetector(), PlateSearch('vehicle', fallback_frames=3)
    zone_shape = zone_view(cfg(), frame).crop.shape[:2]
    tracker, vehicles = make_tracker(cfg()), FakeVehicles([(1, CAR)], drift=60.0)   # en movimiento
    for i in range(6):
        run(frame, detector, search, vehicles, now=0.1 * i, tracker=tracker)
    kinds = ['zone' if shape == zone_shape else 'roi' for shape, _ in detector.calls]
    # `zone` es el cuadro 4 (tras 3 vacios); un cuadro de zona y de vuelta a los ROI. Como la
    # zona tampoco encuentra nada, la racha vuelve a empezar: el cuadro 8 seria el siguiente.
    assert kinds == ['roi', 'roi', 'roi', 'zone', 'roi', 'roi']
    assert 'empty_retry=1' in search.summary()


def test_encontrar_una_patente_reinicia_la_racha_de_vacios():
    detector, search = MarkerDetector(), PlateSearch('vehicle', fallback_frames=3)
    empty, found = make_frame(mark=None), make_frame()
    zone_shape = zone_view(cfg(), found).crop.shape[:2]
    tracker, vehicles = make_tracker(cfg()), FakeVehicles([(1, CAR)])
    for i, frame in enumerate([empty, empty, found, empty, empty, found, empty]):
        run(frame, detector, search, vehicles, now=0.1 * i, tracker=tracker)
    assert all(shape != zone_shape for shape, _ in detector.calls)


def test_un_fallo_inesperado_del_roi_degrada_a_la_zona_en_ese_cuadro():
    frame = make_frame()
    calls = []

    def flaky(image, _min_conf, imgsz=None):
        calls.append(image.shape[:2])
        if image.shape[:2] in PLATE_ROI_BUCKETS:
            raise RuntimeError('boom')
        return MarkerDetector()(image, _min_conf, imgsz)

    search = PlateSearch('vehicle')
    (reads, _em), _tr = run(frame, flaky, search, FakeVehicles([(1, CAR)]))
    assert reads[0].box == MARK and calls[-1] == zone_view(cfg(), frame).crop.shape[:2]
    assert 'error=1' in search.summary()


def test_reporte_en_modo_vehicle_sin_patentes_en_el_texto():
    frame, detector, search = make_frame(), MarkerDetector(), PlateSearch('vehicle')
    run(frame, detector, search, FakeVehicles([(1, CAR)]))
    run(frame, detector, search, FakeVehicles([]), now=0.1)
    line = search.summary('cam-1')
    assert 'cam-1' in line and 'cuadros=2' in line and 'roi=50%' in line and 'zona_completa=50%' in line
    assert 'busqueda_ms mean=' in line and PLATE not in line
    assert search.summary('cam-1') is None                       # la ventana se reinicia


# ---------------------------------------------------------------------------
# shadow
# ---------------------------------------------------------------------------
def test_shadow_publica_lo_de_zona_y_cuenta_coincidencias():
    frame = make_frame()
    detector, search = MarkerDetector(), PlateSearch('shadow')
    zone_shape = zone_view(cfg(), frame).crop.shape[:2]
    (reads, _em), _tr = run(frame, detector, search, FakeVehicles([(1, CAR)]))
    # 1 llamada de zona + 1 de ROI; lo publicado es el resultado de la zona
    assert [s == zone_shape for s, _ in detector.calls] == [True, False]
    assert len(reads) == 1 and reads[0].box == MARK
    line = search.summary('cam-1')
    assert 'SHADOW cam-1' in line and 'comparados=1' in line
    assert 'solo_zona=0 solo_roi=0 ambas=1' in line and 'zona_ms mean=' in line and 'roi_ms mean=' in line


def test_shadow_distingue_solo_zona_y_solo_roi_y_el_voto_lo_alimenta_solo_la_zona():
    frame = make_frame()
    zone_shape = zone_view(cfg(), frame).crop.shape[:2]
    # la zona ve el marcador; el ROI no
    detector, search = MarkerDetector(only_in=lambda s: s == zone_shape), PlateSearch('shadow')
    (reads, _em), tracker = run(frame, detector, search, FakeVehicles([(1, CAR)]))
    assert len(reads) == 1
    assert 'solo_zona=1 solo_roi=0 ambas=0' in search.summary()
    # el ROI ve el marcador; la zona no: NO se publica nada
    detector, search = MarkerDetector(only_in=lambda s: s != zone_shape), PlateSearch('shadow')
    (reads, emissions), _tr = run(frame, detector, search, FakeVehicles([(1, CAR)]))
    assert reads == [] and emissions == []
    assert 'solo_zona=0 solo_roi=1 ambas=0' in search.summary()


def test_shadow_sin_cuadros_comparados_no_emite_linea_y_cuenta_los_fallbacks():
    frame, detector, search = make_frame(), MarkerDetector(), PlateSearch('shadow')
    run(frame, detector, search, FakeVehicles([]))               # sin vehiculos: el ROI cae a la zona
    assert search.summary() is None
    run(frame, detector, search, FakeVehicles([]))
    run(frame, detector, search, FakeVehicles([(1, CAR)]), now=0.2)
    line = search.summary()
    assert 'cuadros=2' in line and 'comparados=1' in line and 'fallback_roi=1 (no_vehicle=1)' in line


def test_shadow_nunca_rompe_lo_publicado_si_el_roi_falla():
    frame = make_frame()
    zone_shape = zone_view(cfg(), frame).crop.shape[:2]

    def flaky(image, min_conf, imgsz=None):
        if image.shape[:2] != zone_shape:
            raise RuntimeError('boom')
        return MarkerDetector()(image, min_conf, imgsz)

    search = PlateSearch('shadow')
    (reads, _em), _tr = run(frame, flaky, search, FakeVehicles([(1, CAR)]))
    assert len(reads) == 1 and reads[0].box == MARK


# ---------------------------------------------------------------------------
# settings
# ---------------------------------------------------------------------------
def _settings_with(monkeypatch, **env):
    for key in ('LPR_PLATE_SEARCH', 'LPR_PLATE_SEARCH_MARGIN', 'LPR_PLATE_SEARCH_FALLBACK_FRAMES'):
        monkeypatch.delenv(key, raising=False)
    for key, value in env.items():
        monkeypatch.setenv(key, value)
    return Settings(_env_file=None)


def test_setting_default_zone_y_validacion(monkeypatch):
    s = _settings_with(monkeypatch)
    assert (s.LPR_PLATE_SEARCH, s.LPR_PLATE_SEARCH_MARGIN, s.LPR_PLATE_SEARCH_FALLBACK_FRAMES) == ('zone', 0.15, 3)
    assert _settings_with(monkeypatch, LPR_PLATE_SEARCH=' Vehicle ').LPR_PLATE_SEARCH == 'vehicle'
    assert _settings_with(monkeypatch, LPR_PLATE_SEARCH='shadow').LPR_PLATE_SEARCH == 'shadow'
    assert _settings_with(monkeypatch, LPR_PLATE_SEARCH='').LPR_PLATE_SEARCH == 'zone'
    for bad in ({'LPR_PLATE_SEARCH': 'roi'}, {'LPR_PLATE_SEARCH_MARGIN': '-0.1'},
                {'LPR_PLATE_SEARCH_FALLBACK_FRAMES': '0'}):
        with pytest.raises(ValidationError):
            _settings_with(monkeypatch, **bad)
    with pytest.raises(ValueError):
        PlateSearch('roi')


def test_make_plate_search_lee_el_entorno(monkeypatch):
    s = _settings_with(monkeypatch, LPR_PLATE_SEARCH='shadow', LPR_PLATE_SEARCH_MARGIN='0.2',
                       LPR_PLATE_SEARCH_FALLBACK_FRAMES='5')
    search = make_plate_search(s)
    assert (search.mode, search.margin, search.fallback_frames) == ('shadow', 0.2, 5)


# ---------------------------------------------------------------------------
# VehicleTracker.last_boxes
# ---------------------------------------------------------------------------
class _Scalar:
    def __init__(self, value):
        self._value = value

    def item(self):
        return self._value


class _TrackBox:
    def __init__(self, track_id, xyxy):
        self.id = None if track_id is None else _Scalar(track_id)
        self.xyxy = [SimpleNamespace(tolist=lambda: list(xyxy))]


class _Model:
    def __init__(self):
        self.frames = []
        self.predictor = None

    def track(self, _image, **_kwargs):
        boxes = self.frames.pop(0) if self.frames else []
        return [SimpleNamespace(boxes=[_TrackBox(i, b) for i, b in boxes])]


def test_last_boxes_incluye_las_detecciones_sin_id_y_no_cambia_lo_seguido():
    model = _Model()
    tracker = VehicleTracker(model=model)
    model.frames = [[(7, (10, 20, 110, 120)), (None, (300, 40, 400, 140))]]
    found = tracker.update('img', offset=(5, 6), now=0.0)
    assert [box for _tid, box in found] == [(15.0, 26.0, 115.0, 126.0)]            # solo la seguida
    assert sorted(tracker.last_boxes) == [(15.0, 26.0, 115.0, 126.0), (305.0, 46.0, 405.0, 146.0)]
    model.frames = [[]]
    tracker.update('img', now=1.0)
    assert tracker.last_boxes == []                                                # no arrastra cuadros viejos


# ---------------------------------------------------------------------------
# Revision: not_ready, periodico, dedupe entre ventanas, escala, huecos de cobertura
# ---------------------------------------------------------------------------
def test_lienzo_sin_red_lista_usa_la_zona_y_nunca_carga_torch_y_luego_usa_el_roi(tmp_path):
    runtime, doubles = make_runtime(tmp_path, 'auto', background=True)
    model = runtime.open(make_weights(tmp_path), multiple=64, shape_cache=4)
    frame = make_frame()
    zone_shape = zone_view(cfg(), frame).crop.shape[:2]
    assert shape_for(zone_shape, 1920, 64) == (1088, 1920)
    runtime.export_blocking(model.pt_path, (1088, 1920))            # la forma de la zona ya esta lista
    doubles.export_gate = threading.Event()                          # los lienzos NO: su export espera
    seen = []

    def detector(image, _min_conf, imgsz=None):
        seen.append(image.shape[:2])
        model(image, imgsz=imgsz)
        return []

    detector.shape_ready = model.shape_ready
    search = PlateSearch('vehicle', full_every_seconds=0)
    for i in range(3):
        run(frame, detector, search, FakeVehicles([(1, CAR)]), now=0.1 * i)
    assert seen == [zone_shape] * 3                                   # nunca se llamo con un lienzo
    assert doubles.torch_models == [] and model.runtime == 'ncnn'     # ni torch ni alternancia de backend
    assert model.active_shape == (1088, 1920)
    assert 'not_ready=3' in search.summary()
    doubles.export_gate.set()                                         # el export termina
    wait_for_exports(runtime)
    run(frame, detector, search, FakeVehicles([(1, CAR)]), now=1.0)
    assert seen[-1] in PLATE_ROI_BUCKETS and doubles.torch_models == []
    assert 'roi=100%' in search.summary()


def test_sin_shape_ready_en_el_detector_se_comporta_como_antes():
    detector, search = MarkerDetector(), PlateSearch('vehicle')
    assert not hasattr(detector, 'shape_ready')
    run(make_frame(), detector, search, FakeVehicles([(1, CAR)]))
    assert detector.calls[0][0] in PLATE_ROI_BUCKETS


def test_shape_ready_con_runtime_torch_o_sin_ncnn_es_verdadero(tmp_path):
    runtime, _doubles = make_runtime(tmp_path, 'torch')
    assert runtime.open(make_weights(tmp_path), multiple=64).shape_ready((512, 768)) is True
    runtime, _doubles = make_runtime(tmp_path, 'auto', ncnn=False)
    assert runtime.open(make_weights(tmp_path, 'b.pt'), multiple=64).shape_ready((512, 768)) is True


def test_cuadro_de_zona_periodico_aunque_los_roi_funcionen():
    frame, detector = make_frame(), MarkerDetector()
    search = PlateSearch('vehicle', full_every_seconds=1.0)
    zone_shape = zone_view(cfg(), frame).crop.shape[:2]
    tracker, vehicles = make_tracker(cfg()), FakeVehicles([(1, CAR)])
    for i in range(14):                                               # 0.0 .. 1.3 s, el ROI SIEMPRE encuentra
        run(frame, detector, search, vehicles, now=0.1 * i, tracker=tracker)
    kinds = ['zone' if shape == zone_shape else 'roi' for shape, _ in detector.calls]
    assert kinds.count('zone') == 1 and kinds[11] == 'zone'           # t=1.1 > 1.0 desde el primer ROI (0.0)
    assert 'periodic=1' in search.summary()
    # cualquier cuadro de zona completa reinicia el reloj: sin vehiculos en t=5.0, el siguiente ROI en 5.5 no es periodico
    detector = MarkerDetector()
    search = PlateSearch('vehicle', full_every_seconds=1.0)
    run(frame, detector, search, vehicles, now=0.0)
    run(frame, detector, search, FakeVehicles([]), now=0.9)
    run(frame, detector, search, vehicles, now=1.5)
    assert [s == zone_shape for s, _ in detector.calls] == [False, True, False]


def test_periodico_en_cero_lo_desactiva_y_usa_la_hora_del_cuadro_no_la_del_reloj():
    frame, detector = make_frame(), MarkerDetector()
    search = PlateSearch('vehicle', full_every_seconds=0)
    for i in range(5):
        run(frame, detector, search, FakeVehicles([(1, CAR)]), now=100.0 * i)
    assert all(shape in PLATE_ROI_BUCKETS for shape, _ in detector.calls)
    # determinista: el mismo guion de tiempos da lo mismo sin importar el reloj de pared
    runs = []
    for _ in range(2):
        detector, search = MarkerDetector(), PlateSearch('vehicle', full_every_seconds=2.0)
        for i in range(6):
            run(frame, detector, search, FakeVehicles([(1, CAR)]), now=1.0 * i)
        runs.append([s in PLATE_ROI_BUCKETS for s, _ in detector.calls])
    assert runs[0] == runs[1] and runs[0] == [True, True, True, False, True, True]


def test_setting_full_every_seconds(monkeypatch):
    monkeypatch.delenv('LPR_PLATE_SEARCH_FULL_EVERY_SECONDS', raising=False)
    assert Settings(_env_file=None).LPR_PLATE_SEARCH_FULL_EVERY_SECONDS == 1.0
    for bad in ('0', '-1', '5.1', '60'):                      # no se puede desactivar ni alargar sin tope
        monkeypatch.setenv('LPR_PLATE_SEARCH_FULL_EVERY_SECONDS', bad)
        with pytest.raises(ValidationError):
            Settings(_env_file=None)
    monkeypatch.setenv('LPR_PLATE_SEARCH_FULL_EVERY_SECONDS', '5')
    assert Settings(_env_file=None).LPR_PLATE_SEARCH_FULL_EVERY_SECONDS == 5
    monkeypatch.setenv('LPR_PLATE_SEARCH_FULL_EVERY_SECONDS', '2.5')
    s = Settings(_env_file=None)
    s.LPR_PLATE_SEARCH = 'vehicle'
    assert make_plate_search(s).full_every_seconds == 2.5


def test_reloj_que_retrocede_dispara_el_cuadro_periodico_y_reinicia_el_reloj():
    frame, detector = make_frame(), MarkerDetector()
    search = PlateSearch('vehicle', full_every_seconds=1.0)
    zone_shape = zone_view(cfg(), frame).crop.shape[:2]
    vehicles = FakeVehicles([(1, CAR)])
    for now in (1000.0, 1000.2, 400.0, 400.2):                  # salto hacia atras (NTP) entre el 2o y el 3er cuadro
        run(frame, detector, search, vehicles, now=now)
    kinds = ['zone' if shape == zone_shape else 'roi' for shape, _ in detector.calls]
    assert kinds == ['roi', 'roi', 'zone', 'roi']               # el 3o es periodico y el reloj parte de 400.0
    assert search._last_full == 400.0 and 'periodic=1' in search.summary()


def test_demasiadas_cajas_o_poligonos_enormes_usan_la_zona_sin_planificar_roi(monkeypatch):
    frame = make_frame()
    zone_shape = zone_view(cfg(), frame).crop.shape[:2]
    calls = []
    monkeypatch.setattr(ps, 'box_intersects_polygon', lambda *a: calls.append(a) or True)
    many = [(i, (10.0 + 100 * (i % 15), 10.0 + 60 * (i // 15), 60.0 + 100 * (i % 15), 50.0 + 60 * (i // 15)))
            for i in range(17)]
    detector, search = MarkerDetector(), PlateSearch('vehicle')
    run(frame, detector, search, FakeVehicles(many))
    assert detector.calls == [(zone_shape, 1920)] and calls == []            # ni un test caja-poligono
    assert 'coverage=1' in search.summary()
    ring = [{'x': 0.5 + 0.4 * np.cos(t), 'y': 0.5 + 0.4 * np.sin(t)} for t in np.linspace(0, 6.28, 202)[:-1]]
    detector, search = MarkerDetector(), PlateSearch('vehicle')
    c = cfg(zone=[ring])
    run(frame, detector, search, FakeVehicles([(1, CAR)]), c=c)
    assert detector.calls[0][0] == zone_view(c, frame).crop.shape[:2] and calls == []
    assert 'coverage=1' in search.summary()
    detector, search = MarkerDetector(), PlateSearch('vehicle')              # 16 cajas todavia se planifican
    run(frame, detector, search, FakeVehicles(many[:16]))
    assert calls and 'coverage=1' not in (search.summary() or '')


def test_plate_cortada_en_un_lienzo_y_completa_en_otro_da_una_sola_lectura():
    mark = (900, 480, 980, 520)                                       # 80x40, en la interseccion de los dos ROI
    frame = make_frame(mark=mark)
    car_a, car_b = (300.0, 300.0, 900.0, 600.0), (800.0, 300.0, 1400.0, 600.0)
    calls = []

    def detector(image, min_conf, imgsz=None):
        calls.append(image.shape[:2])
        (found,) = MarkerDetector()(image, min_conf, imgsz) or [None]
        if found is None:
            return []
        if len(calls) == 1:                                           # 1er lienzo: la patente cortada (IoU 0.4)
            return [det(found.x1, found.y1, found.x1 + 32, found.y2, 0.99)]
        return [found]

    search = PlateSearch('vehicle', full_every_seconds=0)
    (reads, _em), _tr = run(frame, detector, search, FakeVehicles([(1, car_a), (2, car_b)]))
    assert len(calls) == 2                                             # dos lienzos (la union no cabe en uno)
    assert len(reads) == 1 and reads[0].box == mark


def test_escala_de_la_zona_que_ampliaria_usa_la_zona_completa():
    frame = make_frame(720, 1280, mark=(600, 300, 680, 340))
    detector, search = MarkerDetector(), PlateSearch('vehicle')
    (reads, _em), _tr = run(frame, detector, search, FakeVehicles([(1, (500.0, 200.0, 800.0, 500.0))]),
                            c=cfg(detector_imgsz=1920))               # la zona se ampliaria 1.5x
    assert detector.calls[0][0] == zone_view(cfg(), frame).crop.shape[:2]
    assert reads[0].box == (600, 300, 680, 340) and 'scale=1' in search.summary()
    # en el limite (a lo sumo +64 px de redondeo) sigue siendo ROI
    detector, search = MarkerDetector(), PlateSearch('vehicle')
    run(make_frame(), detector, search, FakeVehicles([(1, CAR)]))
    assert detector.calls[0][0] in PLATE_ROI_BUCKETS


class _Spy:
    """Registra las llamadas a un VehicleTracker doble, en orden."""

    def __init__(self, inner):
        self.inner, self.log = inner, []
        self.available = inner.available

    def sync_line(self, line):
        self.log.append(('sync_line', line))
        self.inner.sync_line(line)

    def update(self, image, offset=(0, 0), now=None):
        self.log.append(('update', image.shape, offset, now))
        return self.inner.update(image, offset, now)

    def paths(self):
        self.log.append(('paths',))
        return self.inner.paths()

    @property
    def last_boxes(self):
        return self.inner.last_boxes


def _two_cars_script():
    frame = make_frame()
    return [(frame, 0.0), (frame, 0.5), (frame, 1.0), (make_frame(mark=None), 1.5)]


def test_zone_con_y_sin_plate_search_hacen_las_mismas_llamadas_al_tracker_de_vehiculos_y_emiten_igual():
    outcomes = []
    for search in (None, PlateSearch('zone')):
        spy, detector = _Spy(FakeVehicles([(1, CAR)])), MarkerDetector()
        tracker = make_tracker(cfg(direction_line=None))
        emitted = []
        for frame, t in _two_cars_script():
            (reads, emissions), _ = run(frame, detector, search, spy, tracker=tracker, now=t)
            emitted.append(([r.box for r in reads], [(e.text, e.vehicle_id) for e in emissions]))
        outcomes.append((spy.log, emitted, detector.calls))
    assert outcomes[0] == outcomes[1]
    assert [entry[0] for entry in outcomes[0][0][:4]] == ['sync_line', 'update', 'paths', 'sync_line']
    assert any(e[1] for e in outcomes[0][1])                           # y de verdad emitio algo


def test_shadow_no_toca_el_estado_del_voto_con_cajas_solo_del_roi():
    frame = make_frame()
    zone_shape = zone_view(cfg(), frame).crop.shape[:2]
    tracker = make_tracker(cfg())
    first_id = tracker.next_track_id
    detector, search = MarkerDetector(only_in=lambda s: s != zone_shape), PlateSearch('shadow', full_every_seconds=0)
    for i in range(4):
        (reads, emissions), _ = run(frame, detector, search, FakeVehicles([(1, CAR)]), tracker=tracker, now=0.5 * i)
        assert reads == [] and emissions == []
    assert tracker._tracks == [] and tracker.next_track_id == first_id  # ni una pista, ni una lectura votada
    assert 'solo_roi=4' in search.summary()


def test_dos_patentes_de_dos_vehiculos_en_un_cuadro_se_devuelven_ambas():
    other = (200, 200, 280, 240)
    frame = make_frame(mark=MARK)
    frame[other[1]:other[3], other[0]:other[2]] = 255
    far = (100.0, 100.0, 400.0, 300.0)
    detector, search = MarkerDetector(), PlateSearch('vehicle')
    (reads, _em), _tr = run(frame, detector, search, FakeVehicles([(1, CAR), (2, far)]))
    assert len(detector.calls) == 2 and all(s in PLATE_ROI_BUCKETS for s, _ in detector.calls)
    assert sorted(r.box for r in reads) == sorted([MARK, other])


# ---------------------------------------------------------------------------
# Vehiculos fuera del poligono y vehiculos detenidos
# ---------------------------------------------------------------------------
TRIANGLE = [[{'x': 0.1, 'y': 0.1}, {'x': 0.9, 'y': 0.1}, {'x': 0.1, 'y': 0.9}]]   # el rectangulo de la zona incluye la calle
STREET_CAR = (1500.0, 820.0, 1700.0, 950.0)     # dentro del rectangulo, fuera del poligono
INSIDE_CAR = (300.0, 250.0, 600.0, 450.0)


def test_caja_vs_poligono_exacto_con_poligono_concavo_y_cruces_sin_vertices_dentro():
    tri = np.array([[0, 0], [100, 0], [0, 100]])
    inter = ps.box_intersects_polygon
    assert inter((10, 10, 20, 20), tri)                        # caja dentro
    assert inter((40, 40, 80, 80), tri)                        # solo una esquina entra en el poligono
    assert not inter((60, 60, 90, 90), tri)                    # en el rectangulo envolvente, fuera del poligono
    assert inter((-50, -50, 200, 200), tri)                    # la caja contiene al poligono
    cross = np.array([[40, 0], [60, 0], [60, 100], [40, 100]])  # franja vertical; caja ancha y baja que la cruza
    assert inter((0, 40, 100, 50), cross)                      # ningun vertice ni esquina dentro: solo cruce de bordes
    concave = np.array([[0, 0], [100, 0], [100, 100], [60, 100], [60, 40], [40, 40], [40, 100], [0, 100]])  # U
    assert not inter((45, 60, 55, 90), concave)                # dentro de la muesca de la U
    assert inter((30, 60, 70, 90), concave)                    # monta ambos brazos
    assert inter((100, 20, 150, 30), concave)                  # toca el borde


def test_solo_el_vehiculo_dentro_del_poligono_genera_roi():
    mark = (400, 330, 480, 370)
    frame, detector = make_frame(mark=mark), MarkerDetector()
    search = PlateSearch('vehicle', full_every_seconds=0)
    (reads, _em), _tr = run(frame, detector, search, FakeVehicles([(1, INSIDE_CAR), (2, STREET_CAR)]),
                            c=cfg(zone=TRIANGLE))
    assert len(detector.calls) == 1 and detector.calls[0][0] in PLATE_ROI_BUCKETS   # un solo lienzo
    assert reads[0].box == mark
    assert 'roi=100%' in search.summary()


def test_solo_vehiculos_fuera_del_poligono_es_no_vehicle_y_usa_la_zona_completa():
    frame, detector, search = make_frame(), MarkerDetector(), PlateSearch('vehicle')
    c = cfg(zone=TRIANGLE)
    run(frame, detector, search, FakeVehicles([(1, STREET_CAR)]), c=c)
    assert detector.calls[0][0] == zone_view(c, frame).crop.shape[:2]
    assert 'no_vehicle=1' in search.summary()


def test_vehiculo_detenido_sin_patente_se_estaciona_y_luego_el_cuadro_es_de_zona_completa():
    frame, detector = make_frame(mark=None), MarkerDetector()
    search = PlateSearch('vehicle', fallback_frames=3, full_every_seconds=1.0)
    zone_shape = zone_view(cfg(), frame).crop.shape[:2]
    tracker, vehicles = make_tracker(cfg()), FakeVehicles([(1, CAR)])           # no se mueve
    for i in range(12):                                                         # t = 0.0 .. 1.1 s
        run(frame, detector, search, vehicles, now=0.1 * i, tracker=tracker)
    kinds = ['zone' if shape == zone_shape else 'roi' for shape, _ in detector.calls]
    # cuadro 0 nuevo; 1..5 detenido sin patente (5); 6..11 solo hay un estacionado = zona completa, como `no_vehicle`
    assert kinds == ['roi'] * 6 + ['zone'] * 6
    line = search.summary()
    assert 'empty_retry' not in line and 'periodic' not in line and 'parked_only=6' in line   # cada zona reinicia el reloj
    assert 'zona_completa=50%' in line and 'roi_estaticos=5' in line and 'estacionados=6' in line


class Scripted:
    """Doble de `VehicleTracker` con un guion: `frames[i]` = [(id, caja)] del cuadro i."""
    available = True

    def __init__(self, frames):
        self.frames, self.i, self.last_boxes = list(frames), 0, []

    def sync_line(self, _line):
        pass

    def update(self, _image, offset=(0, 0), now=None):
        found = self.frames[min(self.i, len(self.frames) - 1)]
        self.i += 1
        self.last_boxes = [b for _v, b in found]
        return list(found)

    def paths(self):
        return {}


PARKED = (150.0, 150.0, 350.0, 300.0)
MOVER = (450.0, 250.0, 650.0, 400.0)
SMALL_ZONE = [[{'x': 0.1, 'y': 0.1}, {'x': 0.5, 'y': 0.1}, {'x': 0.5, 'y': 0.5}, {'x': 0.1, 'y': 0.5}]]


def _shift(box, dx):
    return (box[0] + dx, box[1], box[2] + dx, box[3])


def test_estacionado_deja_de_buscarse_se_excluye_de_la_cobertura_y_al_moverse_vuelve_en_ese_cuadro():
    frame, detector = make_frame(mark=None), MarkerDetector()
    c = cfg(zone=SMALL_ZONE)
    zone_shape = zone_view(c, frame).crop.shape[:2]
    search = PlateSearch('vehicle', fallback_frames=100, full_every_seconds=5.0)
    # 0..5: el estacionado + uno que se mueve (dos lienzos > 70 % de esta zona chica: cae a zona completa);
    # 6..8: el estacionado ya no cuenta -> UN lienzo; 9: el estacionado se mueve -> vuelve de inmediato
    script = [[(1, PARKED), (2, _shift(MOVER, 20 * i))] for i in range(9)]
    script.append([(1, _shift(PARKED, 40)), (2, _shift(MOVER, 200))])
    vehicles, tracker, per_frame = Scripted(script), make_tracker(c), []
    for i in range(10):
        before = len(detector.calls)
        run(frame, detector, search, vehicles, c=c, now=0.1 * i, tracker=tracker)
        per_frame.append([s_ for s_, _ in detector.calls[before:]])
    assert all(calls == [zone_shape] for calls in per_frame[:6])               # coverage: zona completa
    assert [len(calls) for calls in per_frame[6:9]] == [1, 1, 1]               # sin el estacionado: un lienzo
    assert all(calls[0] in PLATE_ROI_BUCKETS for calls in per_frame[6:9])
    assert per_frame[9] == [zone_shape]                                        # se movio: otra vez dos ROI -> coverage
    line = search.summary()
    assert 'coverage=7' in line and 'estacionados=3' in line


def test_estacionado_que_se_mueve_es_candidato_en_el_mismo_cuadro_sin_cobertura_de_por_medio():
    frame, detector = make_frame(mark=None), MarkerDetector()
    search = PlateSearch('vehicle', fallback_frames=100, full_every_seconds=5.0)
    far = (1500.0, 700.0, 1700.0, 850.0)
    script = [[(1, CAR), (2, far)]] * 8 + [[(1, _shift(CAR, 120)), (2, far)]]
    vehicles = Scripted(script)
    zone_shape = zone_view(cfg(), frame).crop.shape[:2]
    per_frame = []
    for i in range(9):
        before = len(detector.calls)
        run(frame, detector, search, vehicles, now=0.1 * i)
        per_frame.append([s_ for s_, _ in detector.calls[before:]])
    # ambos estacionan tras 5 cuadros detenidos (0 nuevo, 1..5 sin patente): 2 lienzos en 0..5; luego `parked_only`
    assert [len(c) for c in per_frame[:6]] == [2] * 6 and per_frame[6:8] == [[zone_shape]] * 2   # zona completa
    assert len(per_frame[8]) == 1 and per_frame[8][0] in PLATE_ROI_BUCKETS      # CAR se movio: solo ese, por ROI


def test_auto_detenido_con_patente_sigue_buscandose_y_si_deja_de_darla_la_cuenta_parte_de_ahi():
    frame, detector = make_frame(), MarkerDetector()                           # patente visible en MARK (dentro de CAR)
    search = PlateSearch('vehicle', fallback_frames=100, full_every_seconds=5.0)
    vehicles = Scripted([[(1, CAR)]])                                          # siempre la misma caja
    for i in range(12):
        (reads, _em), _tr = run(frame, detector, search, vehicles, now=0.1 * i)
        assert reads and reads[0].box == MARK                                  # nunca se estaciona
    assert len(detector.calls) == 12
    blank_frame = make_frame(mark=None)
    for i in range(12, 18):                                                    # la patente desaparece
        run(blank_frame, detector, search, vehicles, now=0.1 * i)
    # la cuenta parte de 0 al dejar de dar patente: 5 cuadros sin patente y recien despues se estaciona
    assert len(detector.calls) == 12 + 5 + 1                                   # 5 por ROI y el 6o: solo estacionado = zona
    assert detector.calls[-1][0] == zone_view(cfg(), frame).crop.shape[:2]
    assert search.summary().count('parked_only') == 1


def test_atribucion_de_patente_con_rois_fusionados_va_a_cada_caja_cuyo_roi_contiene_el_centro():
    # dos vehiculos solapados (un solo lienzo fusionado); la patente cae solo en el ROI del B
    car_a, car_b = (300.0, 300.0, 600.0, 600.0), (650.0, 300.0, 950.0, 600.0)   # ROI A ..645, ROI B 605.. : se fusionan
    mark = (760, 480, 840, 520)                          # centro x=800: dentro del ROI de B, fuera del de A
    frame, detector = make_frame(mark=mark), MarkerDetector()
    search = PlateSearch('vehicle', fallback_frames=100, full_every_seconds=5.0)
    vehicles = Scripted([[(1, car_a), (2, car_b)]])
    for i in range(7):
        run(frame, detector, search, vehicles, now=0.1 * i)
    assert len(detector.calls) == 7                      # 6 cuadros con UN lienzo fusionado + 1 solo para B
    # el lienzo fusionado vio la patente: cuenta para B (su ROI la contiene) pero no para A
    assert [(e.parked, e.barren) for e in search._entries] == [(True, 5), (False, 0)]


def test_solo_estacionados_o_cero_cajas_usan_la_zona_completa_en_cada_cuadro():
    frame, detector = make_frame(mark=None), MarkerDetector()
    zone_shape = zone_view(cfg(), frame).crop.shape[:2]
    search = PlateSearch('vehicle', fallback_frames=100, full_every_seconds=1.0)
    vehicles = Scripted([[(1, CAR)]] * 20)
    kinds = []
    for i in range(13):
        before = len(detector.calls)
        run(frame, detector, search, vehicles, now=0.1 * i)
        kinds.append([('zone' if s_ == zone_shape else 'roi') for s_, _ in detector.calls[before:]])
    assert kinds[:6] == [['roi']] * 6 and kinds[6:] == [['zone']] * 7             # estacionado solo: zona en CADA cuadro
    assert 'parked_only=7' in search.summary()
    # cero cajas (ni estacionadas): zona completa en CADA cuadro, como siempre
    detector, search = MarkerDetector(), PlateSearch('vehicle', full_every_seconds=1.0)
    for i in range(4):
        run(frame, detector, search, Scripted([[]]), now=0.1 * i)
    assert [s_ for s_, _ in detector.calls] == [zone_shape] * 4
    assert 'no_vehicle=4' in search.summary()


def test_shadow_con_estacionados_publica_la_zona_y_cuenta_las_patentes_que_vehicle_no_veria():
    frame = make_frame()                                                       # patente en MARK, dentro de CAR
    zone_shape = zone_view(cfg(), frame).crop.shape[:2]
    # el ROI nunca ve el marcador (p. ej. patente fuera de la caja): la zona si; el vehiculo se estaciona
    detector, search = MarkerDetector(only_in=lambda s: s == zone_shape), PlateSearch('shadow', full_every_seconds=5.0)
    vehicles, tracker = Scripted([[(1, CAR)]]), make_tracker(cfg())
    published = []
    for i in range(9):
        (reads, _em), _t = run(frame, detector, search, vehicles, now=0.1 * i, tracker=tracker)
        published.append(len(reads))
    assert published == [1] * 9                                                # siempre lo de la zona
    line = search.summary()
    assert 'comparados=6' in line and 'fallback_roi=3 (parked_only=3)' in line and 'estacionados=3' in line
    assert 'solo_zona=6' in line and 'solo_roi=0' in line


def test_un_vehiculo_en_movimiento_si_escala_aunque_haya_uno_detenido_junto_a_el():
    frame = make_frame(mark=None)
    detector, search = MarkerDetector(), PlateSearch('vehicle', fallback_frames=3, full_every_seconds=0)
    zone_shape = zone_view(cfg(), frame).crop.shape[:2]
    vehicles = FakeVehicles([(1, CAR), (2, (100.0, 700.0, 300.0, 900.0))], drift={1: 60.0})   # solo el 1 se mueve
    for i in range(5):
        run(frame, detector, search, vehicles, now=0.1 * i)
    kinds = ['zone' if shape == zone_shape else 'roi' for shape, _ in detector.calls]
    assert kinds.count('zone') == 1 and kinds[6] == 'zone'     # 3 cuadros x 2 lienzos vacios, luego la zona completa
    assert 'empty_retry=1' in search.summary()
