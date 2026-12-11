"""`AdmissionGate`: bounded concurrency + bounded queue, no leaks."""
import threading

import pytest

from lpr.face.enroll_admission import AdmissionGate


def test_admits_up_to_capacity_plus_queue_then_refuses():
    gate = AdmissionGate(capacity=1, max_queue=2)
    assert [gate.try_admit() for _ in range(4)] == [True, True, True, False]
    gate.leave()
    assert gate.try_admit() and gate.admitted == 3


def test_only_capacity_turns_at_once_and_the_wait_is_bounded():
    gate = AdmissionGate(capacity=2, max_queue=1)
    assert gate.acquire_turn(0) and gate.acquire_turn(0)
    assert not gate.acquire_turn(0) and not gate.acquire_turn(0.05)
    gate.release_turn()
    assert gate.acquire_turn(0.05)


def test_a_waiter_gets_the_turn_when_it_is_released():
    gate = AdmissionGate(1, 1)
    assert gate.acquire_turn(None)
    got = []
    waiter = threading.Thread(target=lambda: got.append(gate.acquire_turn(5)))
    waiter.start()
    gate.release_turn()
    waiter.join(timeout=5)
    assert got == [True]


def test_leave_never_goes_negative_and_bad_config_is_refused():
    gate = AdmissionGate(1, 0)
    gate.leave()
    assert gate.admitted == 0
    with pytest.raises(ValueError):
        AdmissionGate(0, 1)
