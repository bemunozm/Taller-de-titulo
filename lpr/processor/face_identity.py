"""Identificacion "en sombra" de quien cruza el acceso peatonal (modulo de rostro, nivel `shadow`).

    recortes alineados de los K mejores cuadros del track (`FaceCollector.take_shots`)
        -> AdaFace compartido (`lpr/face/shared_models.py`) -> vectores (K, 512)
        -> `FaceMatcher` contra la galeria en memoria (`lpr/face/gallery.py`)
        -> dict `identity` que `GuardianWorker._send_passage` adjunta al paso

No muestra ni decide nada: el resultado solo viaja al backend para medir (umbral y margen son
ESTIMACIONES SIN CALIBRAR). Garantias, cubiertas por tests:

* Corre en el hilo de envio del paso de la camara (nunca en el bucle de cuadros ni en el reporte del seguro
  de la puerta) y, ademas, en un hilo propio con presupuesto: `identify` espera a lo sumo
  `budget_seconds` (`LPR_FACE_MATCH_BUDGET_SECONDS`, 3). Si se excede (embedder lento, pesos cargandose,
  candado del modelo tomado) devuelve `None` y el paso se envia SIN `identity`; el trabajo abandonado se
  descarta solo (lleva su plazo) y no se acumula.
* Sin modelos, sin galeria cargada todavia (o caducada) o con una vectorizacion que falla, devuelve `None`
  con UN aviso acotado en el log: un fallo aqui nunca impide enviar el paso.
* GALERIA VACIA = NO SE VECTORIZA A NADIE: con la funcion apagada en el backend (galeria sin personas) o con
  una galeria sin version, devuelve `None` SIN llamar al embedder (no hay tratamiento biometrico) y no viaja
  `identity`. Tampoco viaja un `galleryVersion` vacio (el backend lo rechaza con 400).
* Ni los vectores del paso ni el `userId` se guardan o registran: el log solo dice el motivo.

MEJOR TOMA POR LA NORMA DEL VECTOR. El colector entrega hasta `norm_candidates` recortes ya filtrados y
ordenados por la calidad barata (tamano, pose, nitidez direccional, reja). Aqui se vectorizan TODOS en un solo
lote (la vectorizacion se necesitaba de todos modos para comparar: no se calcula dos veces) y se reordenan por
una calidad compuesta `norm_weight * norma / norma_maxima_del_paso + (1 - norm_weight) * calidad_barata`
(la norma de AdaFace baja con los rostros tapados o borrosos; normalizada por la del propio paso, asi no depende
de una calibracion absoluta). Quedan los K mejores, dentro de la ventana del cruce primero. Costo: lote de N
vectores en el hilo de comparacion (~77 ms por recorte con 2 hilos, medido por el equipo en produccion) en
lugar de K; si el modelo no expone una norma informativa (primera salida ya unitaria) se vectorizan solo K y el
orden es el de la calidad barata. Con la galeria vacia nada se vectoriza (como antes).
"""
import concurrent.futures
import logging
import math
import time
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple, Union

import numpy as np

from lpr.face.gallery import GalleryService, GallerySnapshot
from lpr.face.matcher import (
    AGGREGATION_TOPK,
    AGGREGATIONS,
    DEFAULT_TOPK,
    DEFAULT_MIN_MARGIN,
    DEFAULT_THRESHOLD,
    REASON_NO_FRAMES,
    FaceMatcher,
    MatchResult,
)
from lpr.face.shared_models import SharedFaceModels
from lpr.processor.face_collector import DEFAULT_SHOTS, FaceShots, ShotInfo

# Un aviso por tipo de fallo a lo sumo cada tanto (hay un paso por persona que cruza).
WARN_INTERVAL_S = 60.0
DEFAULT_NORM_WEIGHT = 0.7
DEFAULT_NORM_CANDIDATES = 10


@dataclass
class _Computed:
    """Resultado de `_compute` (hilo propio): el `identity` y, para quien lo pidio, el orden final."""
    identity: Optional[Dict[str, Any]]
    order: List[int] = field(default_factory=list)          # indices de los recortes elegidos, mejor primero
    norms: Dict[int, Optional[float]] = field(default_factory=dict)
    vectors: Dict[int, np.ndarray] = field(default_factory=dict)
    finals: Dict[int, float] = field(default_factory=dict)


def _is_shots(value: Any) -> bool:
    # Duck-typed (not isinstance): the module can be imported twice under different names (test fixtures
    # reload the worker), and then two `FaceShots` classes coexist.
    return hasattr(value, 'items') and hasattr(value, 'aligned') and not isinstance(value, (list, tuple))


class ShadowIdentifier:
    """Vectoriza + compara los recortes de UN paso. Uno por camara (su hilo de comparacion es propio)."""

    def __init__(self, models: Callable[[], SharedFaceModels], gallery: Callable[[], GalleryService],
                 threshold: float = DEFAULT_THRESHOLD, min_margin: float = DEFAULT_MIN_MARGIN,
                 budget_seconds: float = 3.0, name: str = 'cam',
                 clock: Callable[[], float] = time.monotonic, aggregation: str = AGGREGATION_TOPK, topk: int = DEFAULT_TOPK,
                 norm_weight: float = DEFAULT_NORM_WEIGHT, norm_candidates: int = DEFAULT_NORM_CANDIDATES,
                 send_detail: bool = True, crop_user_ids: bool = True, crop_margin: float = 0.10) -> None:
        self._models = models
        self._gallery = gallery
        self.threshold = float(threshold)
        self.min_margin = float(min_margin)
        self.budget_seconds = float(budget_seconds)
        self.aggregation = aggregation if aggregation in AGGREGATIONS else AGGREGATION_TOPK
        self.topk = max(1, int(topk))
        self.norm_weight = min(1.0, max(0.0, float(norm_weight)))
        self.norm_candidates = max(0, int(norm_candidates))
        self.send_detail = bool(send_detail)
        self.crop_user_ids = bool(crop_user_ids)
        self.crop_margin = max(0.0, float(crop_margin))
        self._norm_unavailable = False       # el modelo no expone una norma informativa: no se vectoriza de mas
        self._name = name
        self._clock = clock
        self._executor = concurrent.futures.ThreadPoolExecutor(max_workers=1, thread_name_prefix=f'face-match-{name}')
        self._last_warn: Dict[str, float] = {}
        self._inflight: Optional[concurrent.futures.Future] = None    # un trabajo abandonado que aun corre

    def shutdown(self) -> None:
        self._executor.shutdown(wait=False)

    # ------------------------------------------------------------------
    def identify(self, shots: Union[FaceShots, Sequence[np.ndarray]]) -> Optional[Dict[str, Any]]:
        """El `identity` del paso, o `None` si no hay con que (sin modelos / galeria / fallo / presupuesto).
        Bloquea a lo sumo `budget_seconds`; nunca lanza.

        `shots` = los `FaceShots` del paso (con `items`: se reordenan IN SITU por la norma del vector y se les
        anotan `norm`/`vector`/`quality` cuando la comparacion termina a tiempo) o, por compatibilidad, una
        lista de recortes alineados (todos se vectorizan y cuentan igual)."""
        previous = self._inflight
        if previous is not None and not previous.done():
            # Un paso anterior excedio su presupuesto y su trabajo sigue corriendo (modelo lento o cargandose):
            # no se encola otro detras (cada paso esperaria su presupuesto entero); este tambien va sin identidad.
            self._warn('busy', 'la comparacion de rostro anterior sigue en curso: el paso se envia sin identidad')
            return None
        if _is_shots(shots) and shots.items:
            work: List[Tuple[np.ndarray, float, float, bool]] = [
                (i.aligned, float(i.cheap_quality), float(i.quality), bool(i.in_window)) for i in shots.items]
            k = int(shots.k)
        else:
            crops = list(shots.aligned) if _is_shots(shots) else list(shots)
            work = [(c, 1.0, 1.0, True) for c in crops]
            k = max(1, len(work))
        try:
            deadline = self._clock() + self.budget_seconds
            future = self._inflight = self._executor.submit(self._compute, work, k, deadline)
        except Exception:                              # executor cerrado (apagado) u otro
            self._warn('submit', 'no se pudo lanzar la comparacion de rostro del paso')
            return None
        try:
            computed = future.result(timeout=self.budget_seconds)
        except concurrent.futures.TimeoutError:
            self._warn('budget', 'la comparacion de rostro del paso excedio el presupuesto de %.1f s: se envia sin '
                       'identidad' % self.budget_seconds)
            return None
        except Exception:
            self._warn('error', 'fallo la comparacion de rostro del paso: se envia sin identidad', exc_info=True)
            return None
        if computed is None:
            return None
        if _is_shots(shots) and shots.items and computed.order:
            self._apply_ranking(shots, computed)
        return computed.identity

    @staticmethod
    def _apply_ranking(shots: FaceShots, computed: _Computed) -> None:
        """Reordena `shots.items` (los K elegidos primero, mejor primero) y les anota norma, vector y calidad final."""
        original = list(shots.items)
        for index in computed.order:
            item = original[index]
            item.norm = computed.norms.get(index)
            item.vector = computed.vectors.get(index)
            item.quality = float(computed.finals.get(index, item.quality))
        chosen = [original[i] for i in computed.order]
        shots.items[:] = chosen
        shots.aligned[:] = [item.aligned.copy() for item in chosen[: shots.k]]

    # ------------------------------------------------------------------ (hilo propio)
    def _compute(self, work: Sequence[Tuple[np.ndarray, float, float, bool]], k: int,
                 deadline: float) -> Optional[_Computed]:
        if self._clock() > deadline:
            return None                                # nadie espera ya este resultado
        snapshot = self._gallery().current()
        if snapshot is None:
            self._warn('gallery', 'sin galeria de rostros vigente: el paso se envia sin identidad')
            return None
        if not self._usable(snapshot):
            return None                                # galeria sin personas o sin version: nada que comparar
        if len(work) == 0:                             # persona sin rostro utilizable: no hay nada que vectorizar
            return _Computed(self._identity(MatchResult(None, 0.0, 0.0, 0, 0, None, REASON_NO_FRAMES), snapshot, []))
        embedder = self._models().get_embedder()
        if embedder is None:
            self._warn('models', 'embedder de rostro no disponible: el paso se envia sin identidad')
            return None
        if self._norm_unavailable or self.norm_candidates <= 0:
            wanted = min(len(work), k)                 # sin norma informativa no se vectoriza de mas
        else:
            wanted = min(len(work), max(k, self.norm_candidates))
        crops = [item[0] for item in work[:wanted]]
        vectors, norms = embed_crops(embedder, crops)
        if self._clock() > deadline:
            return None
        if vectors.ndim != 2 or vectors.shape[0] != len(crops) or not np.all(np.isfinite(vectors)):
            self._warn('vectors', 'la vectorizacion del rostro dio un resultado invalido: el paso se envia sin identidad')
            return None
        if norms is None:
            self._norm_unavailable = True
        elif len(norms) != len(crops) or not np.all(np.isfinite(norms)):
            norms = None
        order, finals = self._rank(work[:wanted], norms, k)
        # La galeria se relee tras vectorizar: puede haberse refrescado (o caducado) mientras esperabamos.
        snapshot = self._gallery().current()
        if snapshot is None:
            self._warn('gallery', 'sin galeria de rostros vigente: el paso se envia sin identidad')
            return None
        if not self._usable(snapshot):
            return None
        chosen = vectors[order]
        weights = [finals[i] for i in order]
        matcher = FaceMatcher(snapshot.gallery, self.threshold, self.min_margin)
        result = matcher.match(chosen, weights=weights, aggregation=self.aggregation, topk=self.topk)
        crop_results = matcher.per_crop(chosen)
        return _Computed(
            identity=self._identity(result, snapshot, crop_results), order=list(order),
            norms={i: (None if norms is None else float(norms[i])) for i in order},
            vectors={i: vectors[i].copy() for i in order}, finals={i: finals[i] for i in order})

    def _rank(self, work: Sequence[Tuple[np.ndarray, float, float, bool]], norms: Optional[np.ndarray],
              k: int) -> Tuple[List[int], Dict[int, float]]:
        """Los indices de los K mejores (los de la ventana primero) y la calidad final de cada uno."""
        return rank_by_norm([item[1] for item in work], [item[3] for item in work], norms, k, self.norm_weight)

    @staticmethod
    def _usable(snapshot: GallerySnapshot) -> bool:
        """Una galeria sin personas (funcion apagada en el backend, modelo distinto) o sin version no se compara:
        el rostro de nadie se vectoriza contra nada y `galleryVersion` vacio no viaja."""
        return len(snapshot.gallery) > 0 and bool(snapshot.version)

    def _identity(self, result: MatchResult, snapshot: GallerySnapshot, crops: Sequence[Any] = ()) -> Dict[str, Any]:
        """El objeto `identity` del contrato (`contracts/pedestrian-passage.json`). MINIMIZACION: solo si hubo
        identificacion viaja un identificador de persona (`userId` == `candidateUserId`); con cualquier otro motivo
        ambos van en `null` (nunca se envia el candidato mas cercano). `score`/`margin`/`votes`/`frames` son solo
        numeros y siempre viajan (`score`/`margin` en `null` si no hubo con que calcularlos: sin cuadros o
        galeria vacia)."""
        has_candidate = result.candidate_id is not None
        identified = result.identity_id is not None
        identity = {
            'userId': result.identity_id,
            'candidateUserId': result.identity_id if identified else None,
            'score': _round(result.score) if has_candidate else None,
            'margin': _round(result.margin) if has_candidate else None,
            'votes': int(result.votes),
            'frames': int(result.frames),
            'reason': result.reason,
            'model': snapshot.model,
            'galleryVersion': snapshot.version,
            'threshold': _round(self.threshold),
            'minMargin': _round(self.min_margin),
        }
        if self.send_detail:
            # Detalle de auditoria (campos opcionales del contrato): como se agrego y que dijo CADA recorte.
            # `crops` va alineado con `face_shots` del paso; ninguno lleva vectores.
            identity['aggregation'] = self.aggregation
            # `top1_user_id` solo viaja si ESE recorte tiene top1 >= umbral - margen (un vecino claramente
            # cercano, util para calibrar); por debajo va en null y solo viajan los numeros. `crop_user_ids`
            # apagado = siempre null.
            floor = self.threshold - self.crop_margin
            identity['crops'] = [{'top1_user_id': c.top1_id if self.crop_user_ids and c.top1 >= floor else None,
                                  'top1': _round(c.top1), 'top2': _round(c.top2)} for c in crops]
        return identity

    def _warn(self, key: str, message: str, exc_info: bool = False) -> None:
        now = time.monotonic()
        if now - self._last_warn.get(key, float('-inf')) >= WARN_INTERVAL_S:
            self._last_warn[key] = now
            logging.warning('[FACE] %s: %s', self._name, message, exc_info=exc_info)


def rank_by_norm(cheap: Sequence[float], in_window: Sequence[bool], norms: Optional[np.ndarray], k: int,
                 norm_weight: float = DEFAULT_NORM_WEIGHT) -> Tuple[List[int], Dict[int, float]]:
    """Los indices de los `k` mejores recortes (los de la ventana del cruce primero) y la calidad final de cada uno:
    `norm_weight * norma / norma_maxima + (1 - norm_weight) * calidad_barata`, o la calidad barata sola si no hay
    normas informativas. Pura: la usan `ShadowIdentifier` y la herramienta de replay (`lpr/tools/face_replay.py`)."""
    weight = min(1.0, max(0.0, float(norm_weight)))
    count = len(cheap)
    if norms is not None and len(norms) and float(np.max(norms)) > 0.0:
        top = float(np.max(norms))
        finals = {i: weight * float(norms[i]) / top + (1.0 - weight) * float(cheap[i]) for i in range(count)}
    else:
        finals = {i: float(cheap[i]) for i in range(count)}
    ranked = sorted(range(count), key=lambda i: (not in_window[i], -finals[i], i))
    return ranked[:k], finals


def _round(value: float) -> Optional[float]:
    number = float(value)
    return round(number, 4) if math.isfinite(number) else None


def embed_crops(embedder: Any, crops: Sequence[np.ndarray]) -> Tuple[np.ndarray, Optional[np.ndarray]]:
    """`(vectores (N, 512) unitarios, normas (N,) | None)`. Un embedder sin `embed_with_norm` (doble de pruebas)
    no da normas."""
    with_norm = getattr(embedder, 'embed_with_norm', None)
    if with_norm is not None:
        vectors, norms = with_norm(list(crops))
        return np.asarray(vectors), None if norms is None else np.asarray(norms, dtype=np.float32)
    return np.asarray(embedder.embed(list(crops))), None
