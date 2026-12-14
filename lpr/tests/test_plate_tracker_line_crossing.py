"""`PlateTracker` con `emit_on='lineCrossing'`: solo emite si el vehiculo CRUZO la linea.

Marco: cuadro de 1000x1000, linea horizontal (0.2, 0.5)->(0.8, 0.5) con
`exitSide='right'` (bajar cruzando la linea es SALIR, subir es ENTRAR). Todo con
`now=` explicito (reloj inyectado). Cada caso del problema original (autos de la
calle o estacionados que se guardaban en la trazabilidad) tiene su test.
"""
import logging

from lpr.processor.pipeline import make_tracker
from lpr.processor.plate_tracker import PlateTracker, TrackObservation
from lpr.settings import WorkerConfig
from lpr.utils.direction import DirectionLine

FRAME = (1000, 1000)
LINE = DirectionLine(0.2, 0.5, 0.8, 0.5, 'right')
WAIT = 4.0  # LPR_DIRECTION_WAIT_SECONDS: en este modo NO debe cortar la espera
VID = 5


def box(cx, cy, w=60, h=30):
    return (cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2)


def obs(cx=500, cy=400, vehicle_id=VID, text='BBCD12'):
    return TrackObservation(box=box(cx, cy), text=text, ocr_conf=0.9, det_conf=0.8, vehicle_id=vehicle_id)


def path(*xy):
    return [(i * 0.1, float(x), float(y)) for i, (x, y) in enumerate(xy)]


BEFORE = path((500, 300), (500, 350), (500, 400))                              # aun no cruza
CROSSED_DOWN = path((500, 300), (500, 350), (500, 400), (500, 550), (500, 600))  # cruzo bajando = exit
CROSSED_UP = path((500, 700), (500, 650), (500, 600), (500, 450), (500, 400))    # cruzo subiendo = entry
PARKED = path(*[(500, 400)] * 6)                                               # estacionado, sin movimiento
PASSING_STREET = path((500, 100), (500, 200), (500, 300), (500, 400), (500, 450))  # avanza (motion) pero NO llega a la linea
PARALLEL = path((100, 700), (300, 700), (500, 700), (700, 700), (900, 700))      # pasa en paralelo, lejos de la linea


def tracker(direction='both', emit_on='lineCrossing', line=LINE, **kw):
    return PlateTracker(confirm_reads=3, direction=direction, direction_wait_seconds=WAIT,
                        direction_line=line, emit_on=emit_on, **kw)


def feed(tr, frames, vehicle_id=VID, paths=None, start=0.0, step=0.1):
    """`frames` lecturas seguidas del vehiculo; devuelve TODAS las emisiones."""
    out = []
    for i in range(frames):
        out += tr.update([obs(500 + i, 400, vehicle_id)], now=start + i * step,
                         paths={vehicle_id: paths} if paths is not None else None, frame_size=FRAME)
    return out


# --------------------------------------------------------------------------
# Emite: el cruce en el sentido correcto
# --------------------------------------------------------------------------
def test_emite_al_cruzar_en_el_sentido_configurado():
    tr = tracker(direction='exit')
    (em,) = feed(tr, 3, paths=CROSSED_DOWN)
    assert em.text == 'BBCD12' and em.vehicle_id == VID
    assert (em.direction, em.direction_source) == ('exit', 'line')


def test_emite_al_cruzar_hacia_entrada_con_camara_de_entrada():
    (em,) = feed(tracker(direction='entry'), 3, paths=CROSSED_UP)
    assert (em.direction, em.direction_source) == ('entry', 'line')


def test_cruce_despues_de_confirmar_emite_en_cuanto_cruza():
    tr = tracker(direction='exit')
    assert feed(tr, 3, paths=BEFORE) == []                 # confirmada, aun sin cruce
    # pasan 60 s con el vehiculo vivo y sin cruzar: sin timeout, sigue esperando
    assert tr.update([obs()], now=60.0, paths={VID: BEFORE}, frame_size=FRAME) == []
    (em,) = tr.update([], now=61.0, paths={VID: CROSSED_DOWN}, frame_size=FRAME)
    assert em.direction_source == 'line' and em.direction == 'exit'


def test_cruce_antes_de_confirmar_emite_al_confirmar():
    tr = tracker(direction='exit')
    assert tr.update([obs()], now=0.0, paths={VID: CROSSED_DOWN}, frame_size=FRAME) == []
    assert tr.update([obs()], now=0.1, paths={VID: CROSSED_DOWN}, frame_size=FRAME) == []
    (em,) = tr.update([obs()], now=0.2, paths={VID: CROSSED_DOWN}, frame_size=FRAME)
    assert em.direction_source == 'line'


def test_both_acepta_cualquier_sentido():
    (down,) = feed(tracker(direction='both'), 3, paths=CROSSED_DOWN)
    (up,) = feed(tracker(direction='both'), 3, paths=CROSSED_UP)
    assert (down.direction, up.direction) == ('exit', 'entry')


def test_direccion_unknown_acepta_cualquier_cruce():
    (em,) = feed(tracker(direction='unknown'), 3, paths=CROSSED_DOWN)
    assert em.direction_source == 'line'


# --------------------------------------------------------------------------
# NO emite: el problema original
# --------------------------------------------------------------------------
def test_estacionado_sin_movimiento_no_emite_ni_al_irse():
    tr = tracker(direction='exit')
    assert feed(tr, 8, paths=PARKED) == []
    # el auto sigue estacionado mucho mas alla de la espera historica de 4 s
    assert tr.update([obs()], now=120.0, paths={VID: PARKED}, frame_size=FRAME) == []
    # y al desaparecer su track se descarta, sin emitir
    assert tr.update([], now=121.0, paths={}, frame_size=FRAME) == []
    assert tr.discarded_no_crossing == 1 and tr.active_tracks == 0


def test_pasando_por_la_calle_sin_cruzar_no_emite_aunque_haya_movimiento():
    """`motion` (desplazamiento neto) y la direccion fija de la camara NO cuentan."""
    tr = tracker(direction='exit')
    assert feed(tr, 3, paths=PASSING_STREET) == []
    assert tr.update([obs()], now=30.0, paths={VID: PASSING_STREET}, frame_size=FRAME) == []
    assert tr.update([], now=31.0, paths={}, frame_size=FRAME) == []
    assert tr.discarded_no_crossing == 1


def test_pasando_en_paralelo_sin_cruzar_no_emite():
    tr = tracker(direction='both')
    assert feed(tr, 3, paths=PARALLEL) == []
    assert tr.update([], now=10.0, paths={}, frame_size=FRAME) == []
    assert tr.discarded_no_crossing == 1


def test_cruce_en_sentido_contrario_al_configurado_se_descarta():
    tr = tracker(direction='entry')                       # espera entrar y el auto BAJA (sale)
    assert feed(tr, 3, paths=CROSSED_DOWN) == []
    assert tr.update([], now=5.0, paths={}, frame_size=FRAME) == []
    assert tr.discarded_no_crossing == 1


def test_sin_vehicle_id_nunca_emite():
    tr = tracker(direction='both')
    out = []
    for i in range(6):
        out += tr.update([obs(500 + i, 400, vehicle_id=None)], now=i * 0.1, paths={}, frame_size=FRAME)
    out += tr.update([], now=30.0, paths={}, frame_size=FRAME)
    assert out == [] and tr.flush() == []


def test_track_cerrado_sin_cruce_no_emite_con_lo_que_tenga():
    """La clausula 'track cerrado emite con lo que tenga' no aplica en este modo."""
    tr = tracker(direction='exit')
    feed(tr, 3, paths=BEFORE)
    assert tr.update([], now=1.0, paths={}, frame_size=FRAME) == []     # el vehiculo se fue
    assert tr.active_tracks == 0 and tr.discarded_no_crossing == 1


def test_sin_linea_valida_es_fail_closed():
    tr = tracker(direction='both', line=None)
    assert feed(tr, 5, paths=CROSSED_DOWN) == []
    assert tr.update([], now=9.0, paths={}, frame_size=FRAME) == []
    assert tr.discarded_no_crossing == 1


def test_flush_solo_libera_los_que_cruzaron():
    tr = tracker(direction='exit', vote_settle_seconds=0.0)
    feed(tr, 3, paths=BEFORE)
    assert tr.flush() == []                                # sin cruce: no se libera
    assert tr.unresolved_tracks == 1                       # sigue abierto (se descarta al cerrar)


def test_descartada_no_deja_el_vehiculo_consumido_para_otra_patente():
    """Un descarte no es una emision: el mismo auto, con otro id de seguimiento, puede emitir."""
    tr = tracker(direction='exit')
    feed(tr, 3, paths=BEFORE)
    tr.update([], now=2.0, paths={}, frame_size=FRAME)     # descartado
    (em,) = feed(tr, 3, vehicle_id=9, paths=CROSSED_DOWN, start=10.0)
    assert em.vehicle_id == 9


def test_en_modo_lineCrossing_el_descarte_registra_log_de_depuracion(caplog):
    tr = tracker(direction='exit')
    feed(tr, 3, paths=BEFORE)
    with caplog.at_level(logging.DEBUG):
        tr.update([], now=2.0, paths={}, frame_size=FRAME)
    messages = [r.getMessage() for r in caplog.records]
    assert any('descartada' in m and 'sin cruce de linea' in m for m in messages)
    assert not any('BBCD12' in m for m in messages)       # la patente va enmascarada


# --------------------------------------------------------------------------
# Modo read: sin cambios
# --------------------------------------------------------------------------
def test_modo_read_conserva_el_comportamiento_historico():
    """Mismo auto que no cruza: en `read` emite igual al vencer la espera de direccion."""
    tr = tracker(direction='exit', emit_on='read')
    assert feed(tr, 3, paths=PASSING_STREET) == []         # confirmada, espera la direccion
    (em,) = tr.update([obs()], now=WAIT + 1.0, paths={VID: PASSING_STREET}, frame_size=FRAME)
    assert em.direction_source == 'motion'                 # emite con el respaldo, como siempre
    assert tr.discarded_no_crossing == 0


def test_modo_read_es_el_default_del_tracker():
    tr = PlateTracker(confirm_reads=3, direction='both')
    assert tr.emit_on == 'read' and tr.require_line_crossing is False
    (em,) = feed(tr, 3, paths=PARKED)
    assert em.text == 'BBCD12'


def test_modo_read_sin_vehiculo_sigue_emitiendo():
    tr = PlateTracker(confirm_reads=3, direction='both', emit_on='read')
    out = []
    for i in range(3):
        out += tr.update([obs(500 + i, 400, vehicle_id=None)], now=i * 0.1, frame_size=FRAME)
    assert len(out) == 1


# --------------------------------------------------------------------------
# Cableado: config -> make_tracker
# --------------------------------------------------------------------------
LINE_SETTINGS = {'from': {'x': 0.2, 'y': 0.5}, 'to': {'x': 0.8, 'y': 0.5}, 'exitSide': 'right'}


def test_make_tracker_lee_emit_on_de_la_config():
    cfg = WorkerConfig(camera_id='cam-1', backend_url='http://backend.test', direction='exit',
                       direction_line=LINE_SETTINGS, emit_on='lineCrossing')
    tr = make_tracker(cfg)
    assert tr.require_line_crossing is True and tr.direction == 'exit'
    assert make_tracker(WorkerConfig(camera_id='cam-1', backend_url='http://backend.test')).require_line_crossing is False


# --------------------------------------------------------------------------
# flush con cruce valido, estacionados, linea en caliente, vehiculo tardio
# --------------------------------------------------------------------------
def _pending_crossed_tracker():
    """Cruce valido pero la emision espera el asentamiento del voto (participacion < 0,8)."""
    tr = tracker(direction='exit', vote_settle_seconds=5.0)
    paths = {VID: CROSSED_DOWN}
    tr.update([obs(text='BBCD11')], now=0.0, paths=paths, frame_size=FRAME)
    out = []
    for i in range(1, 4):
        out += tr.update([obs(500 + i, 400, text='BBCD12')], now=0.1 * i, paths=paths, frame_size=FRAME)
    assert out == []                                       # confirmada y cruzada, esperando el asentamiento
    return tr


def test_flush_libera_el_track_con_cruce_valido():
    tr = _pending_crossed_tracker()
    (em,) = tr.flush()
    assert em.text == 'BBCD12' and em.direction_source == 'line' and em.direction == 'exit'
    assert tr.flush() == []                                # una sola emision


def test_flush_con_before_id_respeta_el_corte():
    tr = _pending_crossed_tracker()
    assert tr.flush(before_id=1) == []                     # el track (id 1) nacio en/despues del corte
    assert len(tr.flush(before_id=tr.next_track_id)) == 1


def test_estacionado_que_sale_cruzando_al_reves_se_descarta():
    tr = tracker(direction='exit')
    parked_below = path(*[(500, 600)] * 6)
    feed(tr, 3, paths=parked_below)
    leaving_up = parked_below + path((500, 500), (500, 450), (500, 400))   # sube cruzando = entry
    assert tr.update([obs()], now=60.0, paths={VID: leaving_up}, frame_size=FRAME) == []
    assert tr.update([], now=61.0, paths={}, frame_size=FRAME) == []
    assert tr.discarded_by_reason == {'cruce en sentido contrario': 1}


def test_estacionado_mucho_tiempo_que_luego_cruza_bien_emite_una_sola_vez():
    tr = tracker(direction='exit')
    assert feed(tr, 3, paths=PARKED) == []
    assert tr.update([obs()], now=900.0, paths={VID: PARKED}, frame_size=FRAME) == []
    leaving = PARKED + path((500, 520), (500, 560), (500, 620))
    (em,) = tr.update([obs()], now=901.0, paths={VID: leaving}, frame_size=FRAME)
    assert em.direction_source == 'line' and em.direction == 'exit'
    again = tr.update([obs()], now=902.0, paths={VID: leaving + path((500, 700))}, frame_size=FRAME)
    assert again == [] and tr.discarded_no_crossing == 0


NEW_LINE = DirectionLine(0.2, 0.35, 0.8, 0.35, 'right')


def test_cambio_de_linea_en_caliente_no_usa_la_trayectoria_vieja():
    tr = tracker(direction='exit')
    assert feed(tr, 3, paths=BEFORE) == []                 # pendiente: no cruza la linea vieja (y=500)
    tr.set_direction_line(NEW_LINE)                        # el VehicleTracker tambien borra sus puntos
    assert tr.update([obs()], now=1.0, paths={VID: []}, frame_size=FRAME) == []
    # con la trayectoria medida contra la linea NUEVA (y=350) si cruza
    (em,) = tr.update([obs()], now=1.1, paths={VID: BEFORE}, frame_size=FRAME)
    assert em.direction_source == 'line' and em.direction == 'exit'


def test_cambio_de_linea_descarta_el_cruce_cacheado_de_la_linea_vieja():
    """Un track confirmado que espera (asentamiento) con un cruce de la linea vieja no emite
    con el: tras el cambio se recalcula con la trayectoria nueva."""
    tr = _pending_crossed_tracker()                        # cruzo la linea vieja, aun no emitio
    tr.set_direction_line(NEW_LINE)
    assert tr.flush() == []                                # last_path vacio: ya no cuenta como cruce


def test_lectura_sin_vehiculo_que_luego_se_liga_a_uno_emite_al_cruzar():
    """`_absorb_vehicleless`: las lecturas previas sin vehiculo cuentan para el voto del vehiculo."""
    tr = tracker(direction='exit')
    tr.update([obs(500, 400, vehicle_id=None)], now=0.0, paths={}, frame_size=FRAME)
    tr.update([obs(501, 400, vehicle_id=None)], now=0.1, paths={}, frame_size=FRAME)
    (em,) = tr.update([obs(502, 400, vehicle_id=VID)], now=0.2, paths={VID: CROSSED_DOWN}, frame_size=FRAME)
    assert em.vehicle_id == VID and em.reads == 3 and em.direction_source == 'line'


def test_track_sin_vehiculo_que_se_une_a_uno_ya_emitido_no_vuelve_a_emitir():
    tr = tracker(direction='exit')
    (first,) = feed(tr, 3, paths=CROSSED_DOWN)
    assert first.vehicle_id == VID
    out = tr.update([obs(505, 400, vehicle_id=None)], now=1.0, paths={VID: CROSSED_DOWN}, frame_size=FRAME)
    out += tr.update([obs(506, 400, vehicle_id=VID)], now=1.1, paths={VID: CROSSED_DOWN}, frame_size=FRAME)
    assert out == [] and tr.discarded_no_crossing == 0


# --------------------------------------------------------------------------
# process_frame con un VehicleTracker doble: contrato de `paths()`
# --------------------------------------------------------------------------
class _FakeVehicles:
    """Doble minimo de `VehicleTracker`: cajas guionadas y trayectorias (t, x, borde inferior)."""

    def __init__(self, scripted, available=True):
        self.scripted, self.available, self._paths = list(scripted), available, {}

    def sync_line(self, _line):
        pass

    def update(self, _image, offset=(0, 0), now=None):
        found = self.scripted.pop(0) if self.scripted else []
        for vid, (x1, _y1, x2, y2) in found:
            self._paths.setdefault(vid, []).append((now, (x1 + x2) / 2.0, y2))
        return found

    def paths(self):
        return self._paths


def _pf_cfg(**over):
    import types
    base = dict(
        camera_id='cam-1', min_det_conf=0.1, min_crop_w=1, max_crop_w=None, min_crop_h=1, min_crop_area=1,
        min_crop_ratio=0.1, max_crop_ratio=20.0, zone=None, detector_imgsz=640, confirm_reads=3,
        track_max_gap_seconds=1.5, direction='exit', min_winner_share=0.0, emit_on='lineCrossing',
        direction_line={'from': {'x': 0.2, 'y': 0.5}, 'to': {'x': 0.8, 'y': 0.5}, 'exitSide': 'right'},
    )
    base.update(over)
    return types.SimpleNamespace(**base)


def _run_process_frame(bottoms, available=True):
    import types

    import numpy as np

    from lpr.ocr.fast_ocr_adapter import OCRResult
    from lpr.processor.pipeline import process_frame

    cfg = _pf_cfg()
    ocr = types.SimpleNamespace(recognize=lambda _a: OCRResult('BBCD12', 0.99, [0.99] * 6))

    def detector(_frame, _conf, imgsz=None):
        return [types.SimpleNamespace(x1=480, y1=380, x2=540, y2=410, confidence=0.95)]

    vehicles = _FakeVehicles([[(7, (400, 300, 620, y2))] for y2 in bottoms], available=available)
    tr = make_tracker(cfg)
    frame = np.zeros((1000, 1000, 3), dtype=np.uint8)
    emitted = []
    for i in range(len(bottoms)):
        _reads, ems = process_frame(frame, detector, ocr, cfg, tr, now=0.1 * i, vehicle_tracker=vehicles)
        emitted.append(ems)
    return tr, emitted


def test_process_frame_emite_cuando_el_vehiculo_cruza_la_linea():
    tr, emitted = _run_process_frame([420, 430, 560, 620])
    assert emitted[0] == [] and emitted[1] == []
    (em,) = emitted[2]
    assert (em.direction, em.direction_source, em.vehicle_id) == ('exit', 'line', 7)
    assert emitted[3] == [] and tr.discarded_no_crossing == 0


def test_process_frame_vehiculo_quieto_no_emite():
    tr, emitted = _run_process_frame([420] * 6)
    assert all(e == [] for e in emitted) and tr.unresolved_tracks == 1


def test_process_frame_sin_seguimiento_de_vehiculos_no_emite_nunca():
    tr, emitted = _run_process_frame([420, 430, 560, 620], available=False)
    assert all(e == [] for e in emitted)


def test_descarte_por_sentido_contrario_se_loguea_en_info_y_sin_cruce_en_debug(caplog):
    tr = tracker(direction='entry')
    feed(tr, 3, paths=CROSSED_DOWN)
    with caplog.at_level(logging.INFO):
        tr.update([], now=5.0, paths={}, frame_size=FRAME)
    assert any(r.levelno == logging.INFO and 'cruce en sentido contrario' in r.getMessage() for r in caplog.records)
    caplog.clear()
    quiet = tracker(direction='exit')
    feed(quiet, 3, paths=PARKED)
    with caplog.at_level(logging.INFO):
        quiet.update([], now=5.0, paths={}, frame_size=FRAME)
    assert not [r for r in caplog.records if 'descartada' in r.getMessage()]     # solo DEBUG
    assert quiet.discarded_by_reason == {'sin cruce de linea': 1}
