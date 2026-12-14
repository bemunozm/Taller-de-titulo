"""Mide RAM, CPU y ms/cuadro de UN proceso compartido por modo con N camaras.

Corre en un solo proceso lo mismo que `lpr/mode_host.py` (el `CameraHost` real con la
fabrica de workers real y los limites de hilos reales), pero sin el canal HTTP, y
envuelve el procesamiento de cada cuadro para cronometrarlo. Las fuentes son URLs
(RTSP o archivos); la herramienta fuerza `LPR_DRY_RUN` para no enviar nada a ningun
backend (los GET de configuracion por camara fallan rapido y se ignoran).

Uso (dentro de la imagen, un proceso por configuracion para que el RSS sea limpio):

    python -m lpr.tools.bench_host --mode patente --cameras 4 \\
        --source rtsp://mediamtx:8554/cam --warmup 30 --seconds 120

Imprime un JSON con RSS (MB), nucleos de CPU usados (promedio), y por camara los
cuadros procesados, fps efectivos y ms/cuadro (media, p50, p95).
"""
from __future__ import annotations

import argparse
import json
import os
import statistics
import sys
import threading
import time
from typing import Dict, List

from lpr.detector.runtime import add_runtime_argument, apply_runtime_argument, usage_summary


def _install_timers(durations: Dict[str, List[float]], lock: threading.Lock) -> None:
    """Envuelve `_process_frame` de ambos workers para cronometrar cada cuadro."""
    from lpr.processor.guardian_worker import GuardianWorker
    from lpr.processor.worker import LprWorker

    def wrap(cls):
        original = cls._process_frame

        def timed(self, *args, **kwargs):
            start = time.perf_counter()
            try:
                return original(self, *args, **kwargs)
            finally:
                elapsed_ms = (time.perf_counter() - start) * 1000.0
                with lock:
                    durations.setdefault(self.cfg.camera_id, []).append(elapsed_ms)

        cls._process_frame = timed

    wrap(LprWorker)
    wrap(GuardianWorker)

    # Con dos etapas el worker de patentes no pasa por `_process_frame`: se mide la vida del cuadro
    # (entrada a V -> fin de P), que es lo que cierra `_on_stages_finished`.
    original_finished = LprWorker._on_stages_finished

    def finished(self, job, failed):
        try:
            return original_finished(self, job, failed)
        finally:
            if failed is None:
                elapsed_ms = (time.perf_counter() - job.submitted_at) * 1000.0
                with lock:
                    durations.setdefault(self.cfg.camera_id, []).append(elapsed_ms)

    LprWorker._on_stages_finished = finished


def _percentile(values: List[float], q: float) -> float:
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, int(round(q * (len(ordered) - 1))))]


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog='lpr.tools.bench_host')
    parser.add_argument('--mode', choices=('patente', 'guardia'), required=True)
    parser.add_argument('--cameras', type=int, default=1)
    parser.add_argument(
        '--source', required=True, action='append',
        help='URL RTSP (o archivo); repetible: las camaras toman las fuentes en orden ciclico '
             '(usar fuentes distintas con el relay, que limita lectores por path)')
    parser.add_argument('--warmup', type=float, default=30.0, help='segundos antes de medir')
    parser.add_argument('--seconds', type=float, default=120.0, help='ventana de medicion')
    parser.add_argument('--stages', type=int, choices=(1, 2), default=1,
                        help='LPR_PIPELINE_STAGES de las camaras de patentes (1 = secuencial; 2 = dos etapas, '
                             'las duraciones son de punta a punta)')
    add_runtime_argument(parser)
    args = parser.parse_args(argv)

    from lpr.mode_host import (
        CameraHost, CameraSpec, RestartPolicy, apply_thread_limits, default_session_factory,
        inference_threads_for, process_rss_mb,
    )
    from lpr.settings import settings

    settings.LPR_DRY_RUN = True  # lo lee `build_worker_config` al armar cada camara
    settings.LPR_PIPELINE_STAGES = args.stages  # type: ignore[assignment]
    apply_runtime_argument(args.runtime)
    apply_thread_limits(inference_threads_for(args.mode))
    durations: Dict[str, List[float]] = {}
    lock = threading.Lock()
    _install_timers(durations, lock)

    host = CameraHost(args.mode, default_session_factory, RestartPolicy.from_settings(), stop_timeout_seconds=8.0)
    suffix = '_guardia' if args.mode == 'guardia' else ''
    ids = [f'bench{i}{suffix}' for i in range(args.cameras)]
    rss_after_import = process_rss_mb()
    for index, camera_id in enumerate(ids):
        source = args.source[index % len(args.source)]
        host.add(CameraSpec(camera_id=camera_id, rtsp_url=source, mode=args.mode))

    deadline = time.monotonic() + 300
    while time.monotonic() < deadline and not all(
            host.snapshot().get(c, {}).get('status') == 'running' for c in ids):
        time.sleep(1.0)
    time.sleep(args.warmup)

    with lock:
        warm_counts = {c: len(durations.get(c, [])) for c in ids}
    cpu0, wall0 = time.process_time(), time.monotonic()
    rss_samples: List[float] = []
    while time.monotonic() - wall0 < args.seconds:
        time.sleep(5.0)
        rss = process_rss_mb()
        if rss is not None:
            rss_samples.append(rss)
    cpu1, wall1 = time.process_time(), time.monotonic()

    window = wall1 - wall0
    cameras = {}
    with lock:
        for camera_id in ids:
            samples = durations.get(camera_id, [])[warm_counts[camera_id]:]
            cameras[camera_id] = {
                'frames': len(samples),
                'fps': round(len(samples) / window, 2),
                'ms_mean': round(statistics.fmean(samples), 1) if samples else None,
                'ms_p50': round(_percentile(samples, 0.5), 1) if samples else None,
                'ms_p95': round(_percentile(samples, 0.95), 1) if samples else None,
            }
    snapshot = host.snapshot()
    result = {
        'mode': args.mode,
        'cameras': args.cameras,
        'threads_setting': inference_threads_for(args.mode),
        'pipeline_stages': args.stages,
        # Que backend sirvio de verdad cada llamada (con `auto`, los cuadros previos a un
        # export en cache van por torch): comparar torch vs NCNN con el mismo clip.
        'runtime': usage_summary(),
        'rss_mb_before_cameras': rss_after_import,
        'rss_mb_avg': round(statistics.fmean(rss_samples), 1) if rss_samples else None,
        'rss_mb_max': max(rss_samples) if rss_samples else None,
        'cpu_cores_avg': round((cpu1 - cpu0) / window, 2),
        'window_seconds': round(window, 1),
        'camera_restarts': {c: snapshot.get(c, {}).get('restarts') for c in ids},
        'per_camera': cameras,
    }
    print(json.dumps(result, indent=2))
    host.shutdown()
    return 0


if __name__ == '__main__':
    sys.exit(main())
