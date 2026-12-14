"""`VehicleTracker` con dos hilos (pipeline de dos etapas): V actualiza, P llama `mark_consumed`."""
import threading
import time
from types import SimpleNamespace

from lpr.processor.vehicle_tracker import VehicleTracker
from test_vehicle_tracker import FakeModel

WAIT = 5.0


class BlockingModel(FakeModel):
    """`track` se queda esperando mientras el test lo decide (la inferencia, lo lento)."""

    def __init__(self):
        super().__init__()
        self.inside = threading.Event()
        self.release = threading.Event()

    def track(self, image, **kwargs):
        self.inside.set()
        assert self.release.wait(WAIT)
        return super().track(image, **kwargs)


def test_mark_consumed_no_espera_a_la_inferencia_en_curso():
    model = BlockingModel()
    model.frames = [[(1, (100, 100, 200, 300))]]
    tracker = VehicleTracker(model=model)
    # Un vehiculo ya seguido, para que `mark_consumed` tenga algo que marcar
    seed = FakeModel()
    seed.frames = [[(5, (100, 100, 200, 300))]]
    tracker._model = seed
    canonical, _box = tracker.update('f', now=0.0)[0]
    tracker._model = model
    thread = threading.Thread(target=lambda: tracker.update('f', now=0.5))
    thread.start()
    assert model.inside.wait(WAIT)                    # V esta dentro de `model.track`
    start = time.monotonic()
    tracker.mark_consumed(canonical)                  # P: no debe esperar a la red
    tracker.paths_snapshot()
    assert time.monotonic() - start < 1.0
    assert canonical in tracker._consumed
    model.release.set()
    thread.join(WAIT)
    assert not thread.is_alive()


def test_paths_snapshot_devuelve_copias_independientes_de_las_listas_vivas():
    model = FakeModel()
    model.frames = [[(1, (100, 100, 200, 300))], [(1, (110, 100, 210, 300))]]
    tracker = VehicleTracker(model=model)
    tracker.update('f', now=0.0)
    snap = tracker.paths_snapshot()
    live = tracker.paths()
    assert snap == live and snap[1] is not live[1]
    tracker.update('f', now=0.5)                       # V sigue escribiendo
    assert len(snap[1]) == 1 and len(tracker.path(1)) == 2


def test_hilos_actualizando_y_marcando_a_la_vez_no_corrompen_el_estado():
    model = FakeModel()
    model.frames = [[(1, (100 + i, 100, 200 + i, 300)), (2, (400, 100, 500, 300))] for i in range(300)]
    tracker = VehicleTracker(model=model, ttl_seconds=0.2)
    errors = []
    stop = threading.Event()

    def p_thread():
        try:
            while not stop.is_set():
                for vid in (1, 2, 3, 4):
                    tracker.mark_consumed(vid)
                tracker.paths_snapshot()
                tracker.raw_ids()
                tracker.current(0.0)
        except Exception as exc:  # pragma: no cover - lo que se busca es que NO pase
            errors.append(exc)

    thread = threading.Thread(target=p_thread)
    thread.start()
    for i in range(300):
        tracker.update('f', now=i * 0.1)
    stop.set()
    thread.join(WAIT)
    assert errors == []
    # ningun id expirado queda marcado como consumido (el check + add es atomico frente a `_expire`)
    assert tracker._consumed <= set(tracker._tracks)


def test_mark_consumed_y_sync_line_toman_el_lock_de_estado():
    """Con el lock tomado por otro hilo (V en su seccion critica) las llamadas de P esperan, no se intercalan."""
    model = FakeModel()
    model.frames = [[(1, (100, 100, 200, 300))]]
    tracker = VehicleTracker(model=model)
    canonical, _box = tracker.update('f', now=0.0)[0]
    for call in (lambda: tracker.mark_consumed(canonical), lambda: tracker.sync_line(None), tracker.paths_snapshot,
                 tracker.raw_ids):
        tracker._state_lock.acquire()
        done = threading.Event()
        thread = threading.Thread(target=lambda: (call(), done.set()))
        try:
            thread.start()
            assert not done.wait(0.2)
        finally:
            tracker._state_lock.release()
        assert done.wait(WAIT)
        thread.join(WAIT)


def _relink_scenario(barrier_marks):
    """Auto 1 visto y luego perdido; en el cuadro siguiente nace un id crudo nuevo EN LA MISMA POSICION (otro
    auto). La etapa P emite por el auto 1 'a destiempo': `mark_consumed` solo ocurre mientras V espera."""
    model = FakeModel()
    box = (100, 100, 200, 300)
    model.frames = [[(1, box)], [], [(2, box)]]
    tracker = VehicleTracker(model=model, relink_seconds=2.0)
    canonical, _b = tracker.update('f', now=0.0)[0]
    tracker.update('f', now=0.1)                              # el auto 1 se pierde (V ya va un cuadro adelante)
    calls = []

    def barrier():
        calls.append(1)
        if barrier_marks:                                     # P termina su cuadro: mark_consumed desde OTRO hilo
            thread = threading.Thread(target=lambda: tracker.mark_consumed(canonical))
            thread.start()
            thread.join(WAIT)                                 # prueba que V solto el lock mientras espera
            assert not thread.is_alive()

    tracker.relink_barrier = barrier
    (new_id, _b2), = tracker.update('f', now=0.2)
    return canonical, new_id, calls


def test_el_reenlace_espera_a_p_y_otro_auto_en_la_misma_posicion_no_hereda_el_id_emitido():
    canonical, new_id, calls = _relink_scenario(barrier_marks=True)
    assert calls == [1] and new_id != canonical


def test_sin_la_marca_a_tiempo_el_reenlace_hereda_como_antes_control_del_escenario():
    canonical, new_id, calls = _relink_scenario(barrier_marks=False)
    assert calls == [1] and new_id == canonical               # confirma que el escenario SI reproduce el hueco


def test_sin_candidatos_o_sin_ids_nuevos_la_barrera_no_se_llama():
    model = FakeModel()
    model.frames = [[(1, (100, 100, 200, 300))], [(1, (105, 100, 205, 300))]]
    tracker = VehicleTracker(model=model)
    calls = []
    tracker.relink_barrier = lambda: calls.append(1)
    tracker.update('f', now=0.0)                              # id nuevo pero ningun perdido
    tracker.update('f', now=0.1)                              # ningun id nuevo
    assert calls == []
