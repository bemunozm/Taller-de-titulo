"""Admission control for `POST /face/analyze`: bounded concurrency and a bounded queue.

The manager shares its container (and a 5 GB memory limit) with the plate workers, and the analysis
holds a decoded image plus ONNX activations, so only `capacity` analyses run at once and at most
`max_queue` more wait for a turn. Anything beyond that is refused at once (the endpoint answers 429)
instead of piling up request threads and image buffers.

`try_admit()` is the cheap, non-blocking door; `acquire_turn(timeout)` waits (bounded) for a free
slot; `release_turn()` + `leave()` give both back. No lock is held while waiting for a turn.
"""
import threading
from typing import Optional


class AdmissionGate:
    def __init__(self, capacity: int = 1, max_queue: int = 2):
        if capacity < 1 or max_queue < 0:
            raise ValueError('capacity must be >= 1 and max_queue >= 0')
        self.capacity = int(capacity)
        self.max_queue = int(max_queue)
        self._admitted = 0
        self._guard = threading.Lock()
        self._turns = threading.Semaphore(self.capacity)

    @property
    def admitted(self) -> int:
        """Requests currently admitted (running + waiting)."""
        with self._guard:
            return self._admitted

    def try_admit(self) -> bool:
        with self._guard:
            if self._admitted >= self.capacity + self.max_queue:
                return False
            self._admitted += 1
            return True

    def leave(self) -> None:
        with self._guard:
            if self._admitted > 0:
                self._admitted -= 1

    def acquire_turn(self, timeout: Optional[float]) -> bool:
        if timeout is not None and timeout <= 0:
            return self._turns.acquire(blocking=False)
        return self._turns.acquire(timeout=timeout)

    def release_turn(self) -> None:
        self._turns.release()
