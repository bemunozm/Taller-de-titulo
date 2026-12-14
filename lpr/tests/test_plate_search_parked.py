"""`LPR_PLATE_SEARCH_PARKED`: con SOLO vehiculos estacionados el cuadro no busca patentes (`skip`) o usa la
zona completa (`zone`, el comportamiento anterior). Reutiliza los dobles de `test_plate_search.py`.
"""
import pytest
from pydantic import ValidationError

from lpr.processor.pipeline import make_tracker, zone_view
from lpr.processor.plate_search import PARKED_SKIP, PARKED_ZONE, PlateSearch, make_plate_search
from lpr.settings import Settings, settings
from test_plate_search import (
    CAR, MARK, FakeVehicles, MarkerDetector, Scripted, SMALL_ZONE, _shift, cfg, make_frame, run,
)

MOVER = (450.0, 250.0, 650.0, 400.0)


@pytest.fixture(autouse=True)
def _env(monkeypatch):
    monkeypatch.setattr(settings, 'LPR_PLATE_REGEX', None)
    monkeypatch.setattr(settings, 'LPR_DIRECTION_WAIT_SECONDS', 0.0)


def search(policy, **kw):
    kw.setdefault('fallback_frames', 3)
    kw.setdefault('full_every_seconds', 1.0)
    return PlateSearch('vehicle', parked_policy=policy, **kw)


def kinds(detector, zone_shape, before=0):
    return ['zone' if s == zone_shape else 'roi' for s, _ in detector.calls[before:]]


# --------------------------------------------------------------------------
# skip: nada que buscar, salvo la revision periodica
# --------------------------------------------------------------------------
def test_skip_no_busca_con_solo_estacionados_y_la_revision_periodica_mira_la_zona():
    frame, detector = make_frame(mark=None), MarkerDetector()
    zone_shape = zone_view(cfg(), frame).crop.shape[:2]
    ps = search(PARKED_SKIP)
    tracker, vehicles = make_tracker(cfg()), FakeVehicles([(1, CAR)])           # detenido, sin patente
    per_frame = []
    for i in range(12):                                                         # t = 0.0 .. 1.1 s
        before = len(detector.calls)
        run(frame, detector, ps, vehicles, now=0.1 * i, tracker=tracker)
        per_frame.append(kinds(detector, zone_shape, before))
    # 0..5: ROI (nuevo + 5 detenido sin patente); 6..10: estacionado = nada; 11: pasaron > 1,0 s = zona completa
    assert per_frame == [['roi']] * 6 + [[]] * 5 + [['zone']]
    line = ps.summary()
    assert 'omitidos_estacionados=5' in line and 'periodic=1' in line and 'parked_only' not in line
    assert 'cuadros=12' in line and 'roi=50%' in line and 'zona_completa=8%' in line   # 6 roi, 5 omitidos, 1 zona


def test_zone_restaura_el_comportamiento_anterior_zona_completa_en_cada_cuadro():
    frame, detector = make_frame(mark=None), MarkerDetector()
    zone_shape = zone_view(cfg(), frame).crop.shape[:2]
    ps = search(PARKED_ZONE)
    tracker, vehicles = make_tracker(cfg()), FakeVehicles([(1, CAR)])
    for i in range(12):
        run(frame, detector, ps, vehicles, now=0.1 * i, tracker=tracker)
    assert kinds(detector, zone_shape) == ['roi'] * 6 + ['zone'] * 6
    line = ps.summary()
    assert 'omitidos_estacionados=0' in line and 'parked_only=6' in line


def test_el_default_del_constructor_es_el_comportamiento_anterior_y_una_politica_invalida_falla():
    assert PlateSearch('vehicle').parked_policy == PARKED_ZONE
    with pytest.raises(ValueError):
        PlateSearch('vehicle', parked_policy='ignore')


def test_los_cuadros_omitidos_no_cuentan_como_vacios_ni_escalan_a_la_zona():
    frame, detector = make_frame(mark=None), MarkerDetector()
    ps = search(PARKED_SKIP, fallback_frames=2, full_every_seconds=5.0)
    vehicles = Scripted([[(1, CAR)]] * 40)
    tracker = make_tracker(cfg())
    for i in range(30):
        run(frame, detector, ps, vehicles, now=0.1 * i, tracker=tracker)
    line = ps.summary()
    assert 'omitidos_estacionados=' in line and 'empty_retry' not in line
    skipped = int(line.split('omitidos_estacionados=')[1].split()[0])
    assert skipped >= 20 and len(detector.calls) <= 10                          # solo los primeros cuadros buscaron


# --------------------------------------------------------------------------
# Lo que NO debe cambiar
# --------------------------------------------------------------------------
def test_un_auto_que_llega_en_movimiento_y_se_detiene_con_patente_conserva_sus_lecturas():
    frame, detector = make_frame(), MarkerDetector()                           # la patente se ve en MARK, dentro de CAR
    ps = search(PARKED_SKIP, full_every_seconds=5.0)
    # 0..3 avanza (en movimiento), 4..19 detenido: la patente se sigue leyendo => nunca se estaciona
    script = [[(1, _shift(CAR, 10 * min(i, 3)))] for i in range(20)]
    vehicles, tracker = Scripted(script), make_tracker(cfg())
    for i in range(20):
        (reads, _em), _t = run(frame, detector, ps, vehicles, now=0.1 * i, tracker=tracker)
        assert reads and reads[0].box == MARK, i                                # lectura en TODOS los cuadros
    assert len(detector.calls) == 20                                            # un lienzo por cuadro
    assert 'omitidos_estacionados=0' in ps.summary()


def test_si_deja_de_dar_patente_se_estaciona_tras_5_cuadros_y_recien_ahi_se_omite():
    frame, detector = make_frame(), MarkerDetector()
    ps = search(PARKED_SKIP, fallback_frames=100, full_every_seconds=5.0)
    vehicles = Scripted([[(1, CAR)]])
    for i in range(12):
        run(frame, detector, ps, vehicles, now=0.1 * i)
    blank = make_frame(mark=None)
    for i in range(12, 20):                                                     # la patente desaparece
        run(blank, detector, ps, vehicles, now=0.1 * i)
    assert len(detector.calls) == 12 + 5                                        # 5 cuadros por ROI y el resto omitido
    assert 'omitidos_estacionados=3' in ps.summary()


def test_un_vehiculo_en_movimiento_junto_a_un_estacionado_se_busca_solo_a_el():
    frame, detector = make_frame(mark=None), MarkerDetector()
    ps = search(PARKED_SKIP, fallback_frames=100, full_every_seconds=5.0)
    far = (1500.0, 700.0, 1700.0, 850.0)
    script = [[(1, CAR), (2, far)]] * 8 + [[(1, CAR), (2, _shift(far, 60 * k))] for k in range(1, 4)]
    vehicles, tracker = Scripted(script), make_tracker(cfg())
    per_frame = []
    for i in range(11):
        before = len(detector.calls)
        run(frame, detector, ps, vehicles, now=0.1 * i, tracker=tracker)
        per_frame.append(len(detector.calls) - before)
    # 0..5: dos lienzos; 6..7: ambos estacionados = omitido; 8..10: el segundo se mueve = UN lienzo (solo ese)
    assert per_frame == [2] * 6 + [0, 0] + [1, 1, 1]


def test_la_revision_periodica_encuentra_la_patente_que_el_roi_no_veia():
    zone_shape = zone_view(cfg(), make_frame()).crop.shape[:2]
    detector, ps = MarkerDetector(), search(PARKED_SKIP, full_every_seconds=1.0)
    vehicles, tracker = Scripted([[(1, CAR)]]), make_tracker(cfg())
    blank, plate = make_frame(mark=None), make_frame()
    reads_per_frame = []
    for i in range(13):                                                         # el cuadro 11 (1,1 s) es el periodico
        (reads, _em), _t = run(plate if i == 11 else blank, detector, ps, vehicles, now=0.1 * i, tracker=tracker)
        reads_per_frame.append(len(reads))
    assert reads_per_frame[6:11] == [0] * 5 and reads_per_frame[11] == 1       # omitidos sin lectura; la zona la vio
    assert zone_shape in [s for s, _ in detector.calls]


def test_sin_vehiculos_o_sin_cajas_sigue_usando_la_zona_completa():
    frame, detector = make_frame(mark=None), MarkerDetector()
    zone_shape = zone_view(cfg(), frame).crop.shape[:2]
    ps = search(PARKED_SKIP)
    for i in range(4):
        run(frame, detector, ps, Scripted([[]]), now=0.1 * i)
    assert [s for s, _ in detector.calls] == [zone_shape] * 4
    line = ps.summary()
    assert 'no_vehicle=4' in line and 'omitidos_estacionados=0' in line


def test_estacionado_fuera_de_la_zona_no_cuenta_y_el_cuadro_usa_la_zona():
    frame, detector = make_frame(mark=None), MarkerDetector()
    c = cfg(zone=SMALL_ZONE)
    ps = search(PARKED_SKIP)
    outside = (1500.0, 700.0, 1700.0, 850.0)                                    # fuera del poligono
    for i in range(4):
        run(frame, detector, ps, Scripted([[(1, outside)]]), c=c, now=0.1 * i)
    assert 'no_vehicle=4' in ps.summary()


# --------------------------------------------------------------------------
# shadow y configuracion
# --------------------------------------------------------------------------
def test_shadow_publica_la_zona_y_cuenta_los_cuadros_que_skip_omitiria():
    frame = make_frame()                                                        # patente en MARK, dentro de CAR
    zone_shape = zone_view(cfg(), frame).crop.shape[:2]
    detector = MarkerDetector(only_in=lambda s: s == zone_shape)               # el ROI nunca ve el marcador
    ps = PlateSearch('shadow', full_every_seconds=5.0, parked_policy=PARKED_SKIP)
    vehicles, tracker = Scripted([[(1, CAR)]]), make_tracker(cfg())
    published = []
    for i in range(9):
        (reads, _em), _t = run(frame, detector, ps, vehicles, now=0.1 * i, tracker=tracker)
        published.append(len(reads))
    assert published == [1] * 9                                                 # siempre lo de la zona
    line = ps.summary()
    # con `skip` los 3 cuadros de solo estacionados SI se comparan (el ROI "encuentra" 0): la zona veria 3 patentes mas
    assert 'comparados=9' in line and 'omitidos_estacionados=3' in line
    assert 'solo_zona=9' in line and 'solo_roi=0' in line


def _settings_with(monkeypatch, **env):
    for key in ('LPR_PLATE_SEARCH', 'LPR_PLATE_SEARCH_PARKED'):
        monkeypatch.delenv(key, raising=False)
    for key, value in env.items():
        monkeypatch.setenv(key, value)
    return Settings(_env_file=None)


def test_setting_default_skip_validacion_y_make_plate_search(monkeypatch):
    assert _settings_with(monkeypatch).LPR_PLATE_SEARCH_PARKED == 'skip'
    assert _settings_with(monkeypatch, LPR_PLATE_SEARCH_PARKED=' Zone ').LPR_PLATE_SEARCH_PARKED == 'zone'
    assert _settings_with(monkeypatch, LPR_PLATE_SEARCH_PARKED='').LPR_PLATE_SEARCH_PARKED == 'skip'
    with pytest.raises(ValidationError):
        _settings_with(monkeypatch, LPR_PLATE_SEARCH_PARKED='ignore')
    made = make_plate_search(_settings_with(monkeypatch, LPR_PLATE_SEARCH='vehicle'))
    assert made.parked_policy == 'skip'
    made = make_plate_search(_settings_with(monkeypatch, LPR_PLATE_SEARCH='vehicle', LPR_PLATE_SEARCH_PARKED='zone'))
    assert made.parked_policy == 'zone'


def test_el_compose_de_produccion_declara_las_dos_variables_con_su_default():
    from pathlib import Path
    compose = (Path(__file__).resolve().parents[2] / 'deploy' / 'docker-compose.prod.yml').read_text(encoding='utf-8')
    assert 'LPR_PLATE_SEARCH_PARKED: ${LPR_PLATE_SEARCH_PARKED:-skip}' in compose
    assert 'LPR_PIPELINE_STAGES: ${LPR_PIPELINE_STAGES:-2}' in compose
