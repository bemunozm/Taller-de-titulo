"""Effective-throughput telemetry of a worker (cheap counters, no per-frame logging).

The capture loop offers a frame every `1 / sample_fps` seconds; the worker drops
it when it is still busy with the previous one. Under GPU/CPU contention the
processed rate falls below the configured one and the vote loses reads silently,
so every `interval` seconds one INFO line reports offered / processed / dropped
and the effective fps (WARNING when it is under `warn_ratio` of the configured).
"""
import threading
import time
from dataclasses import dataclass
from typing import Callable, Optional

DEFAULT_INTERVAL_SECONDS = 60.0
WARN_RATIO = 0.8
# Rest mode: with less ACTIVE time than this in the window the rate is not
# meaningful (startup, a single short pass) and no WARNING is raised.
MIN_ACTIVE_SECONDS = 5.0


@dataclass(frozen=True)
class ThroughputReport:
    seconds: float
    offered: int
    processed: int
    dropped: int
    configured_fps: float
    effective_fps: float
    low: bool
    # Rest mode: seconds the camera was ACTIVE in the window. `effective_fps` is then
    # processed / active_seconds (frames are only offered while active).
    active_seconds: Optional[float] = None


class ThroughputMeter:
    """Thread-safe counters. `offered` = frames the capture handed to the worker,
    `dropped` = offered while busy, `processed` = frames whose processing finished."""

    def __init__(self, interval: float = DEFAULT_INTERVAL_SECONDS, warn_ratio: float = WARN_RATIO,
                 clock: Callable[[], float] = time.monotonic,
                 min_active_seconds: float = MIN_ACTIVE_SECONDS) -> None:
        self.interval = float(interval)
        self.warn_ratio = float(warn_ratio)
        self.min_active_seconds = float(min_active_seconds)
        self._active_mark = 0.0
        self._clock = clock
        self._lock = threading.Lock()
        self._offered = 0
        self._processed = 0
        self._dropped = 0
        self._since = clock()

    def offered(self) -> None:
        with self._lock:
            self._offered += 1

    def dropped(self) -> None:
        with self._lock:
            self._dropped += 1

    def processed(self) -> None:
        with self._lock:
            self._processed += 1

    def poll(self, configured_fps: float, active_total: Optional[float] = None) -> Optional[ThroughputReport]:
        """Returns the report of the window and starts a new one once `interval`
        elapsed; None before that (the common, near-free case).

        `active_total` (rest mode): CUMULATIVE seconds the camera has been active. The
        deficit is then measured over the active time of the window only: while at rest
        no frame is offered and that is not a shortfall. The WARNING still needs
        `min_active_seconds` of activity to mean anything."""
        now = self._clock()
        if now - self._since < self.interval:
            return None
        with self._lock:
            seconds = max(now - self._since, 1e-9)
            configured = float(configured_fps or 0.0)
            active: Optional[float] = None
            if active_total is not None:
                active = max(0.0, float(active_total) - self._active_mark)
                self._active_mark = float(active_total)
            if active is None:
                effective = self._processed / seconds
                measurable = True
            else:
                effective = self._processed / active if active > 0 else 0.0
                measurable = active >= self.min_active_seconds
            report = ThroughputReport(
                seconds=seconds, offered=self._offered, processed=self._processed,
                dropped=self._dropped, configured_fps=configured, effective_fps=effective,
                low=measurable and configured > 0 and effective < self.warn_ratio * configured,
                active_seconds=active,
            )
            self._offered = self._processed = self._dropped = 0
            self._since = now
        return report


def format_report(report: ThroughputReport) -> str:
    line = ('Throughput %.0fs: offered=%d processed=%d dropped(busy)=%d effective=%.2f fps '
            'configured=%.2f fps (%.0f%%)' % (
                report.seconds, report.offered, report.processed, report.dropped,
                report.effective_fps, report.configured_fps,
                100.0 * report.effective_fps / report.configured_fps if report.configured_fps else 0.0))
    if report.active_seconds is not None:
        line += ' sobre %.0fs activos' % report.active_seconds
    return line
