"""Umbrales de pose del contrato compartido (`contracts/biometrics.json`, `constants.poseThresholds`).

El navegador replica `signed_pose` + `classify_pose` para guiar el giro y capturar solo; los
umbrales viven en el contrato y este test los ata a las constantes del worker.
"""
import json
from pathlib import Path

from lpr.face import enroll, quality

CONTRACT = json.loads(
    (Path(__file__).resolve().parents[2] / 'contracts' / 'biometrics.json').read_text(encoding='utf-8'))
THRESHOLDS = CONTRACT['constants']['poseThresholds']

WORKER_VALUES = {
    'frontMaxYaw': enroll.FRONT_MAX_YAW,
    'frontMaxPitch': enroll.FRONT_MAX_PITCH,
    'sideMinYaw': enroll.SIDE_MIN_YAW,
    'sideMaxYaw': enroll.SIDE_MAX_YAW,
    'sideMaxPitch': enroll.SIDE_MAX_PITCH,
    'verticalMinPitch': enroll.VERTICAL_MIN_PITCH,
    'verticalMaxPitch': enroll.VERTICAL_MAX_PITCH,
    'verticalMaxYaw': enroll.VERTICAL_MAX_YAW,
    'pitchReferenceRatio': quality.PITCH_REFERENCE_RATIO,
}


def test_pose_thresholds_del_contrato_coinciden_con_el_worker():
    assert set(THRESHOLDS) == set(WORKER_VALUES)
    for key, value in WORKER_VALUES.items():
        assert THRESHOLDS[key] == value, key


def test_pose_formula_documentada():
    assert isinstance(CONTRACT['constants']['poseFormula'], str)
    assert CONTRACT['constants']['poseFormula']
