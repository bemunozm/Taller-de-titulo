"""Vectores numericos compartidos con el navegador (`contracts/face-pose-vectors.json`).

El frontend (`frontend/src/helpers/facePose.ts`) replica `signed_pose`, `face_scale_px` y `classify_pose`.
Este test recalcula cada caso con las funciones reales del worker y exige que el archivo diga lo mismo
(tolerancia 1e-9, clase exacta): si alguien cambia la formula de un lado sin regenerar los vectores, falla;
el test gemelo del frontend falla si solo cambia el lado del navegador.
"""
import json
from pathlib import Path

import numpy as np
import pytest

from lpr.face.enroll import classify_pose
from lpr.face.quality import face_scale_px, signed_pose

VECTORS = json.loads(
    (Path(__file__).resolve().parents[2] / 'contracts' / 'face-pose-vectors.json').read_text(encoding='utf-8'))
TOLERANCE = VECTORS['tolerance']
CASES = VECTORS['cases']


def test_hay_vectores_suficientes_y_cubren_todas_las_clases():
    assert TOLERANCE == 1e-9
    assert len(CASES) >= 40
    assert {case['class'] for case in CASES} == {'front', 'left', 'right', 'down', 'up', 'other'}
    assert len({case['name'] for case in CASES}) == len(CASES)


@pytest.mark.parametrize('case', CASES, ids=[case['name'] for case in CASES])
def test_el_worker_reproduce_el_vector(case):
    points = np.array(case['points'], dtype=np.float64)
    assert points.shape == (5, 2)
    pose = signed_pose(points)
    assert abs(pose['yaw'] - case['yaw']) <= TOLERANCE
    assert abs(pose['pitch'] - case['pitch']) <= TOLERANCE
    assert abs(face_scale_px(points) - case['scalePx']) <= TOLERANCE
    assert classify_pose(pose['yaw'], pose['pitch']) == case['class']
