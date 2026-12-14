"""Pipeline de DOS etapas por camara (`LPR_PIPELINE_STAGES=2`).

Un cuadro pasa por dos etapas, cada una en SU hilo:

    captura --admit/start--> [hilo V] --cola(1)--> [hilo P]
                              vehiculos            patentes + OCR + voto + emision

V del cuadro N+1 corre mientras P procesa el N. Garantias:

- Orden estricto: un hilo por etapa y una cola FIFO de capacidad 1 entre ambas; los cuadros salen de P
  en el mismo orden en que entraron a V.
- Descarte: un cuadro ofrecido se acepta solo si la etapa V esta libre Y la cola esta vacia (y no hay
  una pausa activa). Si no, el que llama lo descarta como "ocupado" (o, en el catch-up, espera). Con esa
  regla el `append` de V a la cola nunca encuentra la cola llena; aun asi esta protegido (espera con
  tope y respeta la parada).
- Un error en una etapa se registra y el cuadro se pierde; el hilo sigue vivo y la otra etapa nunca
  queda esperando (todas las esperas tienen tope y revisan la parada). Si un hilo muriera por algo
  inesperado, `start` lo vuelve a levantar.
- Cada admision recibe un TICKET y vive en `_outstanding` hasta que termina (`_finish`) o se cancela
  (`cancel`). `drain` toma la foto de los tickets pendientes y espera a que ninguno siga: una admision
  posterior que se cancela no puede dar por vaciado un cuadro anterior que sigue en vuelo.
  `quiesce`: ademas pausa las admisiones mientras dura (para reconstruir el tracker en caliente).
  `close`: vacia y detiene.
- Toda salida de una etapa (incluida una `BaseException`) cierra su cuadro (`_finish`) y libera la cola o
  la reserva de V; si el hilo muere, `admit`/`start` lo relanzan. Las esperas de los hilos son por
  notificacion (sin sondeo); solo las que miran un plazo (`admit`, `drain`, `wait_predecessors`) usan tiempo.

El modulo no sabe nada de patentes: recibe dos funciones. Ver `LprWorker` para el significado de cada etapa.
"""
import collections
import contextlib
import logging
import threading
import time
from typing import Any, Callable, Deque, Iterator, Optional, Set, Tuple

# Tope de la espera de `close` por cada hilo.
JOIN_SECONDS = 2.0


class TwoStagePipeline:
    def __init__(self, name: str, stage_v: Callable[[Any], Any], stage_p: Callable[[Any, Any], None],
                 on_finished: Optional[Callable[[Any, Optional[str]], None]] = None) -> None:
        """`stage_v(job) -> carry`; `stage_p(job, carry)`. `on_finished(job, failed_stage)` corre UNA vez por
        cada cuadro admitido (exito: `None`; si fallo: `'V'` o `'P'`; si se perdio al parar: `'stop'`) y
        siempre ANTES de que `drain` lo cuente como terminado."""
        self.name = name
        self._stage_v = stage_v
        self._stage_p = stage_p
        self._on_finished = on_finished
        self._cond = threading.Condition()
        self._v_in: Optional[Tuple[int, Any]] = None             # (ticket, cuadro) entregado a V, aun no tomado
        self._v_busy = False                                     # reservado por `admit` hasta que V lo deja en la cola
        self._mid: Deque[Tuple[int, Any, Any]] = collections.deque()   # capacidad 1: (ticket, cuadro, carry)
        self._tickets = 0
        self._reserved: Optional[int] = None                     # ticket de la reserva abierta (admit sin start/cancel)
        self._outstanding: Set[int] = set()                      # tickets admitidos que aun no terminan ni se cancelan
        self._pauses = 0
        self._stop = False
        self._threads: dict = {}
        self._tls = threading.local()                            # ticket del cuadro que corre en el hilo V

    # -- admision (hilo de captura) -------------------------------------------------
    def admit(self, block: bool = False, max_wait: float = 0.0) -> bool:
        """Reserva la etapa V para un cuadro. True = el que llama DEBE llamar a `start(job)` o a `cancel()`.
        Sin `block`, False de inmediato si V esta ocupada, la cola llena, hay pausa o se esta cerrando; con
        `block`, espera hasta `max_wait` segundos a que se libere."""
        deadline = time.monotonic() + max(0.0, float(max_wait))
        with self._cond:
            while True:
                if self._stop:
                    return False
                if self._threads:
                    self._ensure_threads()   # un hilo de etapa que murio se relanza aqui: la camara no queda ciega
                if not (self._v_busy or self._mid or self._pauses):
                    self._tickets += 1
                    self._reserved = self._tickets
                    self._outstanding.add(self._tickets)
                    self._v_busy = True
                    return True
                if not block:
                    return False
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return False
                self._cond.wait(remaining)

    def start(self, job: Any) -> None:
        """Entrega a V un cuadro ya reservado con `admit`."""
        with self._cond:
            self._v_in = (self._reserved, job)
            self._reserved = None
            self._ensure_threads()
            self._cond.notify_all()

    def cancel(self) -> None:
        """Libera una reserva de `admit` sin procesar nada (la conversion del cuadro se cancelo): el cuadro no
        cuenta como admitido ni como terminado, y no afecta a un `drain` por cuadros anteriores."""
        with self._cond:
            self._outstanding.discard(self._reserved)
            self._reserved = None
            self._v_busy = False
            self._cond.notify_all()

    # -- vaciado / parada ------------------------------------------------------------
    def drain(self, timeout: float) -> bool:
        """Espera a que terminen todos los cuadros admitidos hasta ahora. False si vence el tiempo."""
        deadline = time.monotonic() + max(0.0, float(timeout))
        with self._cond:
            pending = set(self._outstanding)
            while pending & self._outstanding:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return False
                self._cond.wait(remaining)
            return True

    def wait_predecessors(self, timeout: float) -> bool:
        """Solo desde el hilo V, dentro de `stage_v`: espera a que terminen (P incluida) TODOS los cuadros
        admitidos antes del que V esta procesando. False si vence el plazo (el que llama sigue igual)."""
        ticket = getattr(self._tls, 'ticket', None)
        if ticket is None:
            return True
        deadline = time.monotonic() + max(0.0, float(timeout))
        with self._cond:
            while any(t < ticket for t in self._outstanding):
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return False
                self._cond.wait(remaining)
            return True

    @contextlib.contextmanager
    def quiesce(self, timeout: float) -> Iterator[bool]:
        """Pausa las admisiones, espera el vaciado (`True` si se vacio a tiempo) y las reanuda al salir.
        Dentro del bloque no hay ningun cuadro en V ni en la cola, ni entra otro (salvo `drained=False`)."""
        with self._cond:
            self._pauses += 1
        try:
            yield self.drain(timeout)
        finally:
            with self._cond:
                self._pauses -= 1
                self._cond.notify_all()

    def close(self, timeout: float = 10.0) -> bool:
        """Vacia lo admitido, detiene los hilos y rechaza nuevas admisiones. Idempotente."""
        drained = self.drain(timeout)
        with self._cond:
            self._stop = True
            self._cond.notify_all()
            threads = list(self._threads.values())
        for thread in threads:
            if thread is not threading.current_thread():
                thread.join(timeout=JOIN_SECONDS)
        return drained

    @property
    def in_flight(self) -> int:
        with self._cond:
            return len(self._outstanding)

    # -- hilos -------------------------------------------------------------------------
    def _ensure_threads(self) -> None:
        """Llamar con `_cond` tomado."""
        for stage, target in (('v', self._run_v), ('p', self._run_p)):
            thread = self._threads.get(stage)
            if thread is None or not thread.is_alive():
                if thread is not None:
                    logging.error('El hilo de la etapa %s del pipeline (%s) murio: se vuelve a levantar',
                                  stage.upper(), self.name)
                thread = threading.Thread(target=self._guard(target, stage), name=f'{self.name}-{stage}',
                                          daemon=True)
                self._threads[stage] = thread
                thread.start()

    def _guard(self, target: Callable[[], None], stage: str) -> Callable[[], None]:
        def run() -> None:
            try:
                target()
            except BaseException:
                # No se re-lanza: el hilo termina y `admit`/`start` lo vuelven a levantar.
                logging.exception('La etapa %s del pipeline (%s) termino inesperadamente', stage.upper(), self.name)
        return run

    def _finish(self, ticket: int, job: Any, failed: Optional[str]) -> None:
        try:
            if self._on_finished is not None:
                try:
                    self._on_finished(job, failed)
                except Exception:
                    logging.exception('Fallo el cierre de un cuadro del pipeline (%s)', self.name)
        finally:
            with self._cond:
                self._outstanding.discard(ticket)
                self._cond.notify_all()

    def _run_v(self) -> None:
        while True:
            with self._cond:
                while self._v_in is None and not self._stop:
                    self._cond.wait()          # `start` y `close` notifican
                if self._v_in is None:
                    return  # parada y nada pendiente
                (ticket, job), self._v_in = self._v_in, None
            self._tls.ticket = ticket
            carry: Any = None
            error: Optional[BaseException] = None
            try:
                carry = self._stage_v(job)
            except BaseException as exc:      # noqa: BLE001 - toda salida debe cerrar el cuadro
                error = exc
                if isinstance(exc, Exception):
                    logging.exception('Error en la etapa V (vehiculos) del pipeline (%s); se pierde el cuadro',
                                      self.name)
            finally:
                self._tls.ticket = None
            lost = error is not None
            try:
                if not lost:
                    with self._cond:
                        while self._mid and not self._stop:   # no ocurre con la regla de `admit`; proteccion
                            self._cond.wait()                 # P y `close` notifican
                        if self._stop and self._mid:
                            lost = True
                        else:
                            self._mid.append((ticket, job, carry))
            finally:
                if lost:
                    self._finish(ticket, job, 'V' if error is not None else 'stop')
                with self._cond:
                    self._v_busy = False
                    self._cond.notify_all()
            if error is not None and not isinstance(error, Exception):
                raise error   # el hilo muere; `_guard` lo registra y `admit` lo relanza

    def _run_p(self) -> None:
        while True:
            with self._cond:
                while not self._mid and not self._stop:
                    self._cond.wait()          # V y `close` notifican
                if not self._mid:
                    return
                ticket, job, carry = self._mid.popleft()
                self._cond.notify_all()   # la cola quedo libre: una admision en espera puede seguir
            failed: Optional[str] = 'P'
            fatal: Optional[BaseException] = None
            try:
                self._stage_p(job, carry)
                failed = None
            except Exception:
                logging.exception('Error en la etapa P (patentes) del pipeline (%s); se pierde el cuadro', self.name)
            except BaseException as exc:   # noqa: BLE001
                fatal = exc
            finally:
                self._finish(ticket, job, failed)
            if fatal is not None:
                raise fatal
