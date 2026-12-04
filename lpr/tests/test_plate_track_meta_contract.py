"""Contrato compartido de `meta.track` (`contracts/plate-track-meta.json`).

El backend valida la ingesta con `forbidNonWhitelisted`: una clave de `meta.track` que
el worker emita y el DTO no conozca devuelve 400 y la patente se pierde (paso en
produccion con `settled`, `vehicle_uid` y `vehicle_ids`). El DTO del backend prueba
contra el mismo archivo.
"""
import json
from pathlib import Path

from lpr.processor.plate_tracker import MAX_VEHICLE_RAW_IDS_META, PlateEmission

CONTRACT = json.loads(
    (Path(__file__).resolve().parents[2] / 'contracts' / 'plate-track-meta.json').read_text(encoding='utf-8'))


def emission(**overrides) -> PlateEmission:
    base = dict(track_id=6, text='ABCD12', reads=3, votes=3, winner_share=1.0, direction='exit',
                box=(0.0, 0.0, 10.0, 10.0), frame_box=(0.0, 0.0, 10.0, 10.0), ocr_conf=0.9, det_conf=0.8)
    base.update(overrides)
    return PlateEmission(**base)


def test_meta_track_con_vehiculo_solo_emite_claves_del_contrato():
    meta = emission(vehicle_id=15, vehicle_raw_ids=[27], settled=True).track_meta()
    assert set(meta) == set(CONTRACT['keys'])


def test_meta_track_sin_vehiculo_solo_emite_claves_del_contrato():
    assert set(emission().track_meta()) <= set(CONTRACT['keys'])


def test_vehicle_ids_se_recorta_al_tope_del_contrato_conservando_los_mas_recientes():
    assert MAX_VEHICLE_RAW_IDS_META == CONTRACT['vehicleIdsMax']
    raw = list(range(MAX_VEHICLE_RAW_IDS_META + 10))
    meta = emission(vehicle_id=1, vehicle_raw_ids=raw).track_meta()
    assert meta['vehicle_ids'] == raw[-MAX_VEHICLE_RAW_IDS_META:]
