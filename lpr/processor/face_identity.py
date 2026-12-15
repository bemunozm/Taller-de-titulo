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
"""
import concurrent.futures
import logging
import math
import time
from typing import Any, Callable, Dict, Optional, Sequence

import numpy as np

from lpr.face.gallery import GalleryService, GallerySnapshot
from lpr.face.matcher import (
    DEFAULT_MIN_MARGIN,
    DEFAULT_THRESHOLD,
    REASON_NO_FRAMES,
    FaceMatcher,
    MatchResult,
)
from lpr.face.shared_models import SharedFaceModels

# Un aviso por tipo de fallo a lo sumo cada tanto (hay un paso por persona que cruza).
WARN_INTERVAL_S = 60.0


class ShadowIdentifier:
    """Vectoriza + compara los recortes de UN paso. Uno por camara (su hilo de comparacion es propio)."""

    def __init__(self, models: Callable[[], SharedFaceModels], gallery: Callable[[], GalleryService],
                 threshold: float = DEFAULT_THRESHOLD, min_margin: float = DEFAULT_MIN_MARGIN,
                 budget_seconds: float = 3.0, name: str = 'cam',
                 clock: Callable[[], float] = time.monotonic) -> None:
        self._models = models
        self._gallery = gallery
        self.threshold = float(threshold)
        self.min_margin = float(min_margin)
        self.budget_seconds = float(budget_seconds)
        self._name = name
        self._clock = clock
        self._executor = concurrent.futures.ThreadPoolExecutor(max_workers=1, thread_name_prefix=f'face-match-{name}')
        self._last_warn: Dict[str, float] = {}
        self._inflight: Optional[concurrent.futures.Future] = None    # un trabajo abandonado que aun corre

    def shutdown(self) -> None:
        self._executor.shutdown(wait=False)

    # ------------------------------------------------------------------
    def identify(self, aligned: Sequence[np.ndarray]) -> Optional[Dict[str, Any]]:
        """El `identity` del paso, o `None` si no hay con que (sin modelos / galeria / fallo / presupuesto).
        Bloquea a lo sumo `budget_seconds`; nunca lanza."""
        previous = self._inflight
        if previous is not None and not previous.done():
            # Un paso anterior excedio su presupuesto y su trabajo sigue corriendo (modelo lento o cargandose):
            # no se encola otro detras (cada paso esperaria su presupuesto entero); este tambien va sin identidad.
            self._warn('busy', 'la comparacion de rostro anterior sigue en curso: el paso se envia sin identidad')
            return None
        try:
            deadline = self._clock() + self.budget_seconds
            future = self._inflight = self._executor.submit(self._compute, list(aligned), deadline)
        except Exception:                              # executor cerrado (apagado) u otro
            self._warn('submit', 'no se pudo lanzar la comparacion de rostro del paso')
            return None
        try:
            return future.result(timeout=self.budget_seconds)
        except concurrent.futures.TimeoutError:
            self._warn('budget', 'la comparacion de rostro del paso excedio el presupuesto de %.1f s: se envia sin '
                       'identidad' % self.budget_seconds)
            return None
        except Exception:
            self._warn('error', 'fallo la comparacion de rostro del paso: se envia sin identidad', exc_info=True)
            return None

    # ------------------------------------------------------------------ (hilo propio)
    def _compute(self, aligned: Sequence[np.ndarray], deadline: float) -> Optional[Dict[str, Any]]:
        if self._clock() > deadline:
            return None                                # nadie espera ya este resultado
        snapshot = self._gallery().current()
        if snapshot is None:
            self._warn('gallery', 'sin galeria de rostros vigente: el paso se envia sin identidad')
            return None
        if not self._usable(snapshot):
            return None                                # galeria sin personas o sin version: nada que comparar
        if len(aligned) == 0:                          # persona sin rostro utilizable: no hay nada que vectorizar
            return self._identity(MatchResult(None, 0.0, 0.0, 0, 0, None, REASON_NO_FRAMES), snapshot)
        embedder = self._models().get_embedder()
        if embedder is None:
            self._warn('models', 'embedder de rostro no disponible: el paso se envia sin identidad')
            return None
        vectors = embedder.embed(list(aligned))
        if self._clock() > deadline:
            return None
        if vectors.ndim != 2 or vectors.shape[0] == 0 or not np.all(np.isfinite(vectors)):
            self._warn('vectors', 'la vectorizacion del rostro dio un resultado invalido: el paso se envia sin identidad')
            return None
        # La galeria se relee tras vectorizar: puede haberse refrescado (o caducado) mientras esperabamos.
        snapshot = self._gallery().current()
        if snapshot is None:
            self._warn('gallery', 'sin galeria de rostros vigente: el paso se envia sin identidad')
            return None
        if not self._usable(snapshot):
            return None
        result = FaceMatcher(snapshot.gallery, self.threshold, self.min_margin).match(vectors)
        return self._identity(result, snapshot)

    @staticmethod
    def _usable(snapshot: GallerySnapshot) -> bool:
        """Una galeria sin personas (funcion apagada en el backend, modelo distinto) o sin version no se compara:
        el rostro de nadie se vectoriza contra nada y `galleryVersion` vacio no viaja."""
        return len(snapshot.gallery) > 0 and bool(snapshot.version)

    def _identity(self, result: MatchResult, snapshot: GallerySnapshot) -> Dict[str, Any]:
        """El objeto `identity` del contrato (`contracts/pedestrian-passage.json`). MINIMIZACION: solo si hubo
        identificacion viaja un identificador de persona (`userId` == `candidateUserId`); con cualquier otro motivo
        ambos van en `null` (nunca se envia el candidato mas cercano). `score`/`margin`/`votes`/`frames` son solo
        numeros y siempre viajan (`score`/`margin` en `null` si no hubo con que calcularlos: sin cuadros o
        galeria vacia)."""
        has_candidate = result.candidate_id is not None
        identified = result.identity_id is not None
        return {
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

    def _warn(self, key: str, message: str, exc_info: bool = False) -> None:
        now = time.monotonic()
        if now - self._last_warn.get(key, float('-inf')) >= WARN_INTERVAL_S:
            self._last_warn[key] = now
            logging.warning('[FACE] %s: %s', self._name, message, exc_info=exc_info)


def _round(value: float) -> Optional[float]:
    number = float(value)
    return round(number, 4) if math.isfinite(number) else None
