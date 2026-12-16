"""Asociacion rostro <-> persona (nivel `bestshot` / `shadow` del Guardian).

El problema que resuelve: SCRFD corre sobre la caja de la persona CON MARGEN y devuelve todos los rostros que
ve, incluidos los de otra gente (la persona de atras, la del otro lado de la reja). El criterio anterior
("el centro cae dentro de la caja de la persona, gana el mayor puntaje del detector") adjudicaba esos rostros
ajenos y dos personas podian quedarse con el mismo rostro. Aqui, por cuadro:

1. Region de cabeza: solo cuenta un rostro cuyo centro cae en la franja SUPERIOR de la caja de la persona
   (`head_fraction`, 0,4 por defecto) con una tolerancia lateral pequena.
2. Tamano plausible: el ancho del rostro debe ser una fraccion razonable del ancho de la persona
   (`min_width_ratio` .. `max_width_ratio`): un rostro diminuto o enorme respecto de su cuerpo es de otro.
3. Ajuste: `fit = score_del_detector * exp(-0,5 * d^2)`, con `d` la distancia (normalizada por el semiancho de
   la persona y la semialtura de la region de cabeza) al centro esperado de la cabeza. Elegir por cercania
   ponderada con el puntaje evita que un rostro mejor puntuado pero lejos de donde va la cabeza gane.
4. Exclusividad por cuadro: los rostros de todas las personas del cuadro se juntan (los duplicados, por
   solapamiento de cajas, se funden), y la asignacion es codiciosa por mejor ajuste: UN rostro = UNA persona.
   Si un rostro encaja casi igual de bien con otra persona libre (`ambiguity_ratio`, 0,85: el competidor tiene
   al menos 85 % de su ajuste) es AMBIGUO y se descarta en ese cuadro: mejor perder un cuadro que adjudicar el
   rostro de otro.

Todo es puro (sin I/O ni estado) y duck-typed: un "rostro" es cualquier objeto con `box`, `score`, `center`.
"""
import math
from typing import Dict, Hashable, List, Optional, Sequence, Tuple

DEFAULT_HEAD_FRACTION = 0.4
DEFAULT_MIN_WIDTH_RATIO = 0.10
DEFAULT_MAX_WIDTH_RATIO = 0.70
DEFAULT_AMBIGUITY_RATIO = 0.85
# Donde se espera el centro del rostro, como fraccion de la altura de la persona medida desde su borde
# superior (nunca mas abajo que la mitad de la region de cabeza).
HEAD_CENTER_FRACTION = 0.12
# Tolerancia lateral (fraccion del ancho de la persona) y vertical (fraccion de su alto) fuera de la caja.
LATERAL_TOLERANCE = 0.10
TOP_TOLERANCE = 0.05
# Dos detecciones con IoU mayor a esto (de recortes de personas vecinas) son el MISMO rostro.
DUPLICATE_IOU = 0.4
# Ancho de la campana del ajuste (en unidades de distancia normalizada).
FIT_SIGMA = 1.0


def head_region(person_box: Sequence[float], head_fraction: float) -> Tuple[float, float, float, float]:
    """La franja superior de la caja de la persona donde se busca el rostro."""
    x1, y1, x2, y2 = (float(v) for v in person_box)
    return (x1, y1, x2, y1 + max(0.0, y2 - y1) * float(head_fraction))


def face_fit(face, person_box: Sequence[float], head_fraction: float = DEFAULT_HEAD_FRACTION,
             min_width_ratio: float = DEFAULT_MIN_WIDTH_RATIO,
             max_width_ratio: float = DEFAULT_MAX_WIDTH_RATIO) -> float:
    """Ajuste (0 = no es de esta persona) del rostro con la persona. Ver el docstring del modulo."""
    x1, y1, x2, y2 = (float(v) for v in person_box)
    width, height = x2 - x1, y2 - y1
    if width <= 0.0 or height <= 0.0:
        return 0.0
    cx, cy = (float(face.center[0]), float(face.center[1]))
    region_h = height * float(head_fraction)
    if region_h <= 0.0:
        return 0.0
    # Region de cabeza: franja superior, con tolerancia lateral y un poco por encima de la caja.
    if not (x1 - LATERAL_TOLERANCE * width <= cx <= x2 + LATERAL_TOLERANCE * width):
        return 0.0
    if not (y1 - TOP_TOLERANCE * height <= cy <= y1 + region_h):
        return 0.0
    face_w = float(face.box[2]) - float(face.box[0])
    ratio = face_w / width
    if not (float(min_width_ratio) <= ratio <= float(max_width_ratio)):
        return 0.0
    expected_x = (x1 + x2) / 2.0
    expected_y = y1 + min(HEAD_CENTER_FRACTION * height, region_h / 2.0)
    dx = (cx - expected_x) / (width / 2.0)
    dy = (cy - expected_y) / (region_h / 2.0)
    fit = max(0.0, float(face.score)) * math.exp(-0.5 * (dx * dx + dy * dy) / (FIT_SIGMA * FIT_SIGMA))
    return fit if math.isfinite(fit) else 0.0


def best_face(faces: Sequence, person_box: Sequence[float], head_fraction: float = DEFAULT_HEAD_FRACTION,
              min_width_ratio: float = DEFAULT_MIN_WIDTH_RATIO, max_width_ratio: float = DEFAULT_MAX_WIDTH_RATIO):
    """El rostro que mejor encaja con UNA persona (sin considerar a las demas), o None."""
    scored = [(face_fit(f, person_box, head_fraction, min_width_ratio, max_width_ratio), f) for f in faces]
    scored = [(fit, f) for fit, f in scored if fit > 0.0]
    return max(scored, key=lambda pair: pair[0])[1] if scored else None


def _iou(a: Sequence[float], b: Sequence[float]) -> float:
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0.0 else 0.0


def dedupe_faces(faces: Sequence) -> List:
    """Funde las detecciones del mismo rostro vistas desde recortes de personas vecinas (se queda con la de
    mayor puntaje)."""
    kept: List = []
    for face in sorted(faces, key=lambda f: -float(f.score)):
        if all(_iou(face.box, other.box) <= DUPLICATE_IOU for other in kept):
            kept.append(face)
    return kept


def assign_faces(people: Sequence[Tuple[Hashable, Sequence[float]]], faces: Sequence,
                 head_fraction: float = DEFAULT_HEAD_FRACTION, min_width_ratio: float = DEFAULT_MIN_WIDTH_RATIO,
                 max_width_ratio: float = DEFAULT_MAX_WIDTH_RATIO,
                 ambiguity_ratio: float = DEFAULT_AMBIGUITY_RATIO) -> Dict[Hashable, object]:
    """`{clave_de_persona: rostro}` con asignacion exclusiva y codiciosa por mejor ajuste.

    `people` = [(clave, caja)]. Una persona puede quedarse sin rostro; un rostro ambiguo (otra persona AUN
    LIBRE lo reclama con >= `ambiguity_ratio` de su ajuste) no se asigna a nadie."""
    unique = dedupe_faces(faces)
    fits: List[Tuple[float, int, int]] = []        # (ajuste, indice de rostro, indice de persona)
    by_face: Dict[int, Dict[int, float]] = {}
    for fi, face in enumerate(unique):
        for pi, (_key, box) in enumerate(people):
            fit = face_fit(face, box, head_fraction, min_width_ratio, max_width_ratio)
            if fit > 0.0:
                fits.append((fit, fi, pi))
                by_face.setdefault(fi, {})[pi] = fit
    fits.sort(key=lambda item: -item[0])
    taken_people, done_faces = set(), set()
    result: Dict[Hashable, object] = {}
    for fit, fi, pi in fits:
        if fi in done_faces or pi in taken_people:
            continue
        rivals = [other for pj, other in by_face[fi].items()
                  if pj != pi and pj not in taken_people and other >= float(ambiguity_ratio) * fit]
        done_faces.add(fi)
        if rivals:
            continue                                # ambiguo: el rostro no es de nadie en este cuadro
        taken_people.add(pi)
        result[people[pi][0]] = unique[fi]
    return result


def pick_in_region(faces: Sequence, person_box: Sequence[float]) -> Optional[object]:
    """El criterio ANTERIOR (centro dentro de la caja, mayor puntaje). Solo para la herramienta de replay y
    las pruebas de regresion; el colector usa `assign_faces`."""
    x1, y1, x2, y2 = person_box
    mine = [f for f in faces if x1 <= f.center[0] <= x2 and y1 <= f.center[1] <= y2]
    return max(mine, key=lambda f: f.score) if mine else None
