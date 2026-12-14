"""`TwoStagePipeline` (`processor/stage_pipeline.py`): admision, orden, descarte, errores, vaciado y parada.

Solo hilos y eventos, sin modelos: las dos etapas son funciones del test que se bloquean con `Event`
para fijar el escenario (nada de `sleep` para ordenar cosas; los tiempos solo acotan esperas).
"""
import logging
import threading
import time

import pytest

from lpr.processor.stage_pipeline import TwoStagePipeline

WAIT = 5.0


class Rig:
    """Etapas de prueba: registran lo que ven y pueden bloquearse por cuadro."""

    def __init__(self, v_block=(), p_block=(), v_fail=(), p_fail=()):
        self.v_seen, self.p_seen, self.finished = [], [], []
        self.v_gate = {i: threading.Event() for i in v_block}
        self.p_gate = {i: threading.Event() for i in p_block}
        self.v_entered = {i: threading.Event() for i in v_block}
        self.p_entered = {i: threading.Event() for i in p_block}
        self.v_fail, self.p_fail = set(v_fail), set(p_fail)
        self.lock = threading.Lock()

    def stage_v(self, job):
        with self.lock:
            self.v_seen.append(job)
        if job in self.v_entered:
            self.v_entered[job].set()
            assert self.v_gate[job].wait(WAIT)
        if job in self.v_fail:
            raise RuntimeError(f'V falla en {job}')
        return {'job': job, 'carry': f'c{job}'}

    def stage_p(self, job, carry):
        with self.lock:
            self.p_seen.append((job, carry))
        if job in self.p_entered:
            self.p_entered[job].set()
            assert self.p_gate[job].wait(WAIT)
        if job in self.p_fail:
            raise RuntimeError(f'P falla en {job}')

    def on_finished(self, job, failed):
        with self.lock:
            self.finished.append((job, failed))

    def pipeline(self, name='t'):
        return TwoStagePipeline(name, self.stage_v, self.stage_p, self.on_finished)


def submit(pipe, job, block=True, max_wait=WAIT):
    assert pipe.admit(block=block, max_wait=max_wait), f'no se admitio el cuadro {job}'
    pipe.start(job)


def test_orden_fifo_y_p_recibe_lo_que_v_produjo():
    rig = Rig()
    pipe = rig.pipeline()
    for job in range(20):
        submit(pipe, job)
    assert pipe.drain(WAIT)
    assert rig.v_seen == list(range(20))
    assert rig.p_seen == [(j, {'job': j, 'carry': f'c{j}'}) for j in range(20)]
    assert rig.finished == [(j, None) for j in range(20)]
    assert pipe.close(WAIT)


def test_v_del_cuadro_siguiente_corre_mientras_p_procesa_el_anterior():
    rig = Rig(p_block=[0])
    pipe = rig.pipeline()
    submit(pipe, 0)
    assert rig.p_entered[0].wait(WAIT)           # P esta ocupada con el 0
    submit(pipe, 1, block=False)                 # V esta libre y la cola vacia: se admite SIN esperar a P
    deadline = time.monotonic() + WAIT
    while 1 not in rig.v_seen and time.monotonic() < deadline:
        time.sleep(0.005)
    assert rig.v_seen == [0, 1] and [j for j, _ in rig.p_seen] == [0]   # V avanzo; P sigue en el 0
    rig.p_gate[0].set()
    assert pipe.drain(WAIT) and [j for j, _ in rig.p_seen] == [0, 1]
    assert pipe.close(WAIT)


def test_se_descarta_si_v_esta_ocupada():
    rig = Rig(v_block=[0])
    pipe = rig.pipeline()
    submit(pipe, 0)
    assert rig.v_entered[0].wait(WAIT)
    assert pipe.admit(block=False) is False
    assert pipe.admit(block=True, max_wait=0.05) is False       # el catch-up vence su espera
    rig.v_gate[0].set()
    assert pipe.drain(WAIT)
    assert pipe.admit(block=False) is True                      # libre otra vez
    pipe.cancel()
    assert pipe.close(WAIT)


def test_se_descarta_si_la_cola_esta_llena():
    rig = Rig(p_block=[0, 1])
    pipe = rig.pipeline()
    submit(pipe, 0)
    assert rig.p_entered[0].wait(WAIT)           # P ocupada con el 0
    submit(pipe, 1, block=False)                 # V termina y deja el 1 en la cola (P no lo toma)
    deadline = time.monotonic() + WAIT
    while len(pipe._mid) < 1 and time.monotonic() < deadline:
        time.sleep(0.002)
    assert rig.v_seen == [0, 1] and len(pipe._mid) == 1
    assert pipe.admit(block=False) is False       # V libre pero la cola tiene el 1: descarte
    rig.p_gate[0].set()                           # P toma el 1: cola libre
    assert rig.p_entered[1].wait(WAIT)
    assert pipe.admit(block=True, max_wait=WAIT) is True       # el bloqueante espero y entra
    pipe.cancel()
    rig.p_gate[1].set()
    assert pipe.close(WAIT)


def test_error_en_v_se_registra_no_mata_el_hilo_y_no_cuelga_a_p(caplog):
    rig = Rig(v_fail=[1])
    pipe = rig.pipeline()
    with caplog.at_level(logging.ERROR):
        for job in range(4):
            submit(pipe, job)
        assert pipe.drain(WAIT)
    assert [j for j, _ in rig.p_seen] == [0, 2, 3]                       # el 1 se perdio, los demas pasaron
    assert (1, 'V') in rig.finished and rig.finished.count((1, 'V')) == 1
    assert any('etapa V' in r.getMessage() for r in caplog.records)
    assert pipe.close(WAIT)


def test_error_en_p_se_registra_no_mata_el_hilo_y_v_sigue(caplog):
    rig = Rig(p_fail=[1, 2])
    pipe = rig.pipeline()
    with caplog.at_level(logging.ERROR):
        for job in range(5):
            submit(pipe, job)
        assert pipe.drain(WAIT)
    assert rig.v_seen == [0, 1, 2, 3, 4] and [j for j, _ in rig.p_seen] == [0, 1, 2, 3, 4]
    assert [f for _j, f in rig.finished] == [None, 'P', 'P', None, None]
    assert any('etapa P' in r.getMessage() for r in caplog.records)
    assert pipe.close(WAIT)


def test_on_finished_que_falla_no_rompe_el_conteo(caplog):
    calls = []

    def bad_finished(job, failed):
        calls.append(job)
        raise RuntimeError('boom')

    pipe = TwoStagePipeline('t', lambda j: j, lambda j, c: None, bad_finished)
    with caplog.at_level(logging.ERROR):
        for job in range(3):
            submit(pipe, job)
        assert pipe.drain(WAIT)
    assert calls == [0, 1, 2]
    assert pipe.close(WAIT)


def test_drain_espera_solo_lo_admitido_hasta_ese_momento_y_vence_con_tope():
    rig = Rig(p_block=[0])
    pipe = rig.pipeline()
    assert pipe.drain(0.05) is True               # nada admitido: vacio
    submit(pipe, 0)
    assert rig.p_entered[0].wait(WAIT)
    t0 = time.monotonic()
    assert pipe.drain(0.1) is False               # P esta atascada: vence, no cuelga
    assert time.monotonic() - t0 < 2.0 and pipe.in_flight == 1
    rig.p_gate[0].set()
    assert pipe.drain(WAIT) is True and pipe.in_flight == 0
    assert pipe.close(WAIT)


def test_cancel_libera_la_reserva_y_no_deja_a_drain_esperando():
    rig = Rig()
    pipe = rig.pipeline()
    assert pipe.admit()
    pipe.cancel()
    assert pipe.drain(0.5) is True
    submit(pipe, 7)                                # se puede admitir de nuevo
    assert pipe.drain(WAIT) and rig.v_seen == [7]
    assert pipe.close(WAIT)


def test_quiesce_pausa_las_admisiones_vacia_y_las_reanuda():
    rig = Rig(p_block=[0])
    pipe = rig.pipeline()
    submit(pipe, 0)
    assert rig.p_entered[0].wait(WAIT)
    result = {}

    def quiesce():
        with pipe.quiesce(WAIT) as drained:
            result['drained'] = drained
            result['finished_inside'] = list(rig.finished)
            result['admit_inside'] = pipe.admit(block=False)

    thread = threading.Thread(target=quiesce)
    thread.start()
    deadline = time.monotonic() + WAIT
    while pipe.admit(block=False) and time.monotonic() < deadline:   # hasta que la pausa este activa
        pipe.cancel()
        time.sleep(0.002)
    assert pipe.admit(block=False) is False        # pausa: hay un cuadro en P y ademas no se admite otro
    rig.p_gate[0].set()
    thread.join(WAIT)
    assert result == {'drained': True, 'finished_inside': [(0, None)], 'admit_inside': False}
    assert pipe.admit(block=False) is True          # al salir se reanuda
    pipe.cancel()
    assert pipe.close(WAIT)


def test_quiesce_con_tiempo_vencido_informa_false_y_reanuda_igual():
    rig = Rig(p_block=[0])
    pipe = rig.pipeline()
    submit(pipe, 0)
    assert rig.p_entered[0].wait(WAIT)
    with pipe.quiesce(0.05) as drained:
        assert drained is False
    rig.p_gate[0].set()
    assert pipe.drain(WAIT)
    assert pipe.admit(block=False) is True
    pipe.cancel()
    assert pipe.close(WAIT)


def test_close_vacia_lo_admitido_detiene_los_hilos_y_rechaza_nuevas_admisiones():
    rig = Rig()
    pipe = rig.pipeline('cierre')
    for job in range(5):
        submit(pipe, job)
    assert pipe.close(WAIT) is True
    assert [j for j, _ in rig.p_seen] == [0, 1, 2, 3, 4]
    alive = [t for t in threading.enumerate() if t.name in ('cierre-v', 'cierre-p')]
    assert alive == []
    assert pipe.admit(block=False) is False and pipe.admit(block=True, max_wait=0.05) is False
    assert pipe.close(WAIT) is True                # idempotente


def test_close_con_p_atascada_no_cuelga_y_los_hilos_son_demonio():
    rig = Rig(p_block=[0])
    pipe = rig.pipeline('atasco')
    submit(pipe, 0)
    assert rig.p_entered[0].wait(WAIT)
    t0 = time.monotonic()
    assert pipe.close(0.1) is False
    assert time.monotonic() - t0 < 6.0
    assert all(t.daemon for t in threading.enumerate() if t.name in ('atasco-v', 'atasco-p'))
    rig.p_gate[0].set()


def test_una_base_exception_en_v_cierra_el_cuadro_libera_la_etapa_y_la_camara_se_recupera_sola(caplog):
    rig = Rig()
    pipe = rig.pipeline('muerte-v')
    submit(pipe, 0)
    assert pipe.drain(WAIT)
    original = rig.stage_v
    pipe._stage_v = lambda job: (_ for _ in ()).throw(SystemExit(1)) if job == 1 else original(job)
    with caplog.at_level(logging.ERROR):
        submit(pipe, 1)                                          # la etapa V muere con este cuadro
        assert pipe.drain(WAIT)                                  # el cuadro se cerro (no queda colgado)
        thread = pipe._threads['v']
        thread.join(WAIT)
        assert not thread.is_alive()
        submit(pipe, 2)                                          # SIN rescate manual: `admit` relanza el hilo
        assert pipe.drain(WAIT)
    assert (1, 'V') in rig.finished and 2 in rig.v_seen and [j for j, _ in rig.p_seen] == [0, 2]
    assert any('murio' in r.getMessage() for r in caplog.records)
    assert pipe.in_flight == 0
    assert pipe.close(WAIT)


def test_una_base_exception_en_p_cierra_el_cuadro_y_p_se_relanza_sola(caplog):
    rig = Rig()
    pipe = rig.pipeline('muerte-p')
    submit(pipe, 0)
    assert pipe.drain(WAIT)
    original = rig.stage_p
    pipe._stage_p = lambda job, carry: (_ for _ in ()).throw(SystemExit(1)) if job == 1 else original(job, carry)
    submit(pipe, 1)
    assert pipe.drain(WAIT)
    pipe._threads['p'].join(WAIT)
    assert (1, 'P') in rig.finished
    submit(pipe, 2)
    assert pipe.drain(WAIT) and 2 in [j for j, _ in rig.p_seen]
    assert pipe.close(WAIT)


def test_cancelar_otra_admision_no_da_por_vaciado_un_cuadro_anterior_en_vuelo():
    rig = Rig(p_block=[0])
    pipe = rig.pipeline('cancel')
    submit(pipe, 0)
    assert rig.p_entered[0].wait(WAIT)                           # A en vuelo (en P)
    drained = threading.Event()
    result = {}

    def drainer():
        result['ok'] = pipe.drain(WAIT)
        drained.set()

    thread = threading.Thread(target=drainer)
    thread.start()
    time.sleep(0.05)                                             # drain ya tomo su foto (solo A)
    assert pipe.admit(block=False)                               # B: admitido y cancelado (convert() -> None)
    pipe.cancel()
    assert not drained.wait(0.3)                                 # drain NO retorna: A sigue sin procesar
    assert pipe.in_flight == 1
    rig.p_gate[0].set()
    assert drained.wait(WAIT) and result['ok'] is True
    thread.join(WAIT)
    assert pipe.close(WAIT)


def test_cancelar_una_reserva_que_drain_ya_conto_no_lo_deja_esperando():
    rig = Rig()
    pipe = rig.pipeline('cancel2')
    assert pipe.admit()
    done = threading.Event()
    thread = threading.Thread(target=lambda: (pipe.drain(WAIT), done.set()))
    thread.start()
    time.sleep(0.05)
    pipe.cancel()
    assert done.wait(WAIT)
    thread.join(WAIT)
    assert pipe.close(WAIT)


def test_wait_predecessors_desde_v_espera_a_que_p_termine_los_cuadros_anteriores():
    order = []
    gate = threading.Event()
    box = {}

    def stage_v(job):
        if job == 1:
            box['ok'] = pipe.wait_predecessors(WAIT)
            order.append('v1-despues-de-esperar')
        return job

    def stage_p(job, _carry):
        if job == 0:
            assert gate.wait(WAIT)
        order.append(f'p{job}')

    pipe = TwoStagePipeline('pred', stage_v, stage_p)
    submit(pipe, 0)
    deadline = time.monotonic() + WAIT
    while pipe._mid and time.monotonic() < deadline:             # P toma el 0 y se queda en su compuerta
        time.sleep(0.002)
    submit(pipe, 1, block=True)
    time.sleep(0.15)
    assert order == []                                           # V del 1 sigue esperando a P del 0
    gate.set()
    assert pipe.drain(WAIT)
    assert box['ok'] is True and order[:2] == ['p0', 'v1-despues-de-esperar']
    assert pipe.wait_predecessors(0.01) is True                  # fuera de V: no espera
    assert pipe.close(WAIT)


def test_drain_desde_otro_hilo_mientras_se_admite():
    rig = Rig()
    pipe = rig.pipeline()
    stop = threading.Event()
    drains = []

    def drainer():
        while not stop.is_set():
            drains.append(pipe.drain(WAIT))

    thread = threading.Thread(target=drainer)
    thread.start()
    for job in range(50):
        submit(pipe, job)
    stop.set()
    thread.join(WAIT)
    assert pipe.drain(WAIT) and all(drains)
    assert [j for j, _ in rig.p_seen] == list(range(50))
    assert pipe.close(WAIT)
