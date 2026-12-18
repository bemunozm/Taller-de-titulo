"""Herramienta de auditoria manual del conteo de vehiculos (`lpr/tools/audit_crossings.py`)."""
import json
from datetime import date, datetime, timezone

import pytest

from lpr.tools import audit_crossings as audit

T0 = datetime(2026, 12, 18, 13, 0, 0, tzinfo=timezone.utc).timestamp()   # 10:00 Chile (UTC-3)


def ev(offset, direction=None, read=None):
    return audit.Event(T0 + offset, direction, read)


def test_emparejamiento_1_a_1_por_cercania_y_sin_depender_del_orden():
    manual = [ev(0), ev(10), ev(20)]
    recorded = [ev(11), ev(1), ev(60)]
    pairs = audit.pair_events(manual, recorded, tolerance=8)
    assert pairs == [(0, 1), (1, 0)]            # el de +60 s no empareja con nadie
    assert audit.pair_events(list(reversed(manual)), list(reversed(recorded)), 8) == [(1, 2), (2, 1)]


def test_un_cruce_cercano_a_dos_vehiculos_solo_empareja_con_el_mas_cercano():
    pairs = audit.pair_events([ev(0), ev(6)], [ev(5)], tolerance=8)
    assert pairs == [(1, 0)]


def test_conteo_exacto_sin_error():
    manual = [ev(0, 'entry', True), ev(30, 'exit', False)]
    recorded = [ev(2, 'entry', True), ev(31, 'exit', False)]
    result = audit.compare(manual, recorded)
    assert (result.manual_total, result.recorded_total, result.count_error) == (2, 2, 0)
    assert (result.matched, result.missed, result.extra) == (2, 0, 0)
    assert (result.manual_read_rate, result.recorded_read_rate) == (50.0, 50.0)
    assert (result.direction_checked, result.direction_wrong) == (2, 0)
    assert (result.read_checked, result.read_agree) == (2, 2)


def test_faltantes_sobrantes_sentido_y_lectura_distintos():
    manual = [ev(0, 'entry', True), ev(30, 'exit', True), ev(60, 'entry', False), ev(90, 'entry', True)]
    recorded = [ev(1, 'exit', True), ev(31, 'exit', False), ev(61, 'entry', False), ev(500, 'entry', True)]
    result = audit.compare(manual, recorded)
    assert result.count_error == 0
    assert (result.matched, result.missed, result.extra) == (3, 1, 1)
    assert (result.direction_checked, result.direction_wrong) == (3, 1)
    assert (result.read_checked, result.read_agree) == (3, 2)
    assert result.manual_read_rate == 75.0 and result.recorded_read_rate == 50.0
    assert result.to_dict()['meetsTargetManual'] is False


def test_error_del_conteo_en_porcentaje_del_manual():
    result = audit.compare([ev(i * 20) for i in range(10)], [ev(i * 20) for i in range(8)])
    assert result.count_error == -2 and result.count_error_pct == -20.0
    assert audit.compare([], []).count_error_pct is None


def test_la_ventana_recorta_ambos_lados():
    manual = [ev(0), ev(100), ev(5000)]
    recorded = [ev(1), ev(101), ev(6000)]
    result = audit.compare(manual, recorded, window=(T0 - 10, T0 + 600))
    assert (result.manual_total, result.recorded_total, result.matched) == (2, 2, 2)


def test_sin_patente_leida_anotada_no_hay_porcentaje_real_y_se_avisa():
    result = audit.compare([ev(0), ev(30, read=True)], [ev(1, read=True), ev(31, read=False)])
    assert result.manual_read is None and result.manual_read_rate is None
    assert result.recorded_read_rate == 50.0
    assert any('patente_leida' in note for note in result.notes)


def test_solo_totales():
    recorded = [ev(i, read=(i % 5 != 0)) for i in range(10)]
    result = audit.compare_totals(12, 9, recorded)
    assert (result.manual_total, result.recorded_total, result.count_error) == (12, 10, -2)
    assert result.manual_read_rate == 75.0 and result.recorded_read_rate == 80.0
    assert not result.paired and result.to_dict()['meetsTargetRecorded'] is True


def test_parse_instant_iso_reloj_de_chile_y_segundos_de_video():
    assert audit.parse_instant('2026-12-18T10:00:00-03:00') == T0
    assert audit.parse_instant('2026-12-18T13:00:00Z') == T0
    assert audit.parse_instant('10:00:00', day=date(2026, 12, 18)) == T0
    assert audit.parse_instant('10:00', day=date(2026, 12, 18)) == T0
    start = datetime.fromtimestamp(T0, timezone.utc)
    assert audit.parse_instant('90.5', clip_start=start) == T0 + 90.5
    for bad, kwargs in (('2026-12-18T10:00:00', {}), ('10:00:00', {}), ('90', {}), ('manana', {}), ('', {})):
        with pytest.raises(ValueError):
            audit.parse_instant(bad, **kwargs)


def test_normalizadores():
    assert [audit.norm_direction(v) for v in ('entra', 'ENTRY', 'sale', 'exit', '', 'x')] == [
        'entry', 'entry', 'exit', 'exit', None, None]
    assert [audit.norm_bool(v) for v in ('si', 'SÍ', 'no', '1', '0', '', 'tal vez', None)] == [
        True, True, False, True, False, None, None, None]


def test_cli_con_csv_manual_y_export_json(tmp_path, capsys):
    export = tmp_path / 'export.json'
    export.write_text(json.dumps({'rows': [
        {'crossedAt': '2026-12-18T13:00:02.000Z', 'direction': 'entry', 'readBy': 'self'},
        {'crossedAt': '2026-12-18T13:01:00.000Z', 'direction': 'exit', 'readBy': 'none'},
        {'crossedAt': '2026-12-18T15:00:00.000Z', 'direction': 'exit', 'readBy': 'self'},   # fuera de la ventana
    ]}), encoding='utf-8')
    manual = tmp_path / 'manual.csv'
    manual.write_text('hora,sentido,patente_leida\n10:00:00,entra,si\n10:01:03,sale,no\n10:02:00,entra,si\n',
                      encoding='utf-8')
    code = audit.main(['--crossings', str(export), '--manual', str(manual), '--date', '2026-12-18',
                       '--from', '2026-12-18T10:00:00-03:00', '--to', '2026-12-18T11:00:00-03:00', '--json'])
    assert code == 0
    out = json.loads(capsys.readouterr().out)
    assert (out['manualTotal'], out['recordedTotal'], out['matched'], out['missed'], out['extra']) == (3, 2, 2, 1, 0)
    assert out['countError'] == -1 and out['manualReadRate'] == 66.7 and out['recordedReadRate'] == 50.0


def test_cli_texto_y_csv_de_cruces(tmp_path, capsys):
    export = tmp_path / 'cruces.csv'
    export.write_text('crossedAt,direction,readBy\n2026-12-18T13:00:00Z,entry,self\n', encoding='utf-8')
    assert audit.main(['--crossings', str(export), '--manual-total', '2', '--manual-read', '1']) == 0
    text = capsys.readouterr().out
    assert 'Vehiculos contados a mano:       2' in text and 'Meta de tesis' in text


@pytest.mark.parametrize('argv', [
    ['--crossings', 'x.json'],                                               # ni --manual ni --manual-total
    ['--crossings', 'x.json', '--manual', 'm.csv', '--manual-total', '3'],   # ambos
    ['--crossings', 'x.json', '--manual-total', '3', '--manual-read', '5'],  # leidas > total
    ['--crossings', 'x.json', '--manual-total', '3', '--tolerance', '0'],
])
def test_cli_rechaza_argumentos_incoherentes(argv):
    with pytest.raises(SystemExit):
        audit.main(argv)
