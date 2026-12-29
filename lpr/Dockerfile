# syntax=docker/dockerfile:1
# =============================================================================
# lpr (LPR + Guardián) — imagen CPU para ARM64 (aarch64) y x86_64.
# =============================================================================
# Contexto de build = RAÍZ del repo:
#     docker build -f lpr/Dockerfile -t vigilia-lpr .
#
# - Solo CPU: torch/torchvision salen del índice CPU de PyTorch (en x86_64, PyPI
#   traería torch con CUDA: varios GB).
# - Autocontenida: yolo11n.pt (release oficial de ultralytics, con sha256), el
#   detector de patentes (Hugging Face) y el OCR se descargan AL CONSTRUIR; al
#   arrancar no se necesita internet para los modelos.
# - Runtime NCNN (LPR_RUNTIME=auto): en CPU ARM corre los YOLO 3-4x mas rapido que
#   torch. Una red NCNN es de forma fija, asi que las formas comunes (patentes
#   1088x1920, yolo11n 384x640 y 544x960) se PRE-EXPORTAN al construir en
#   /opt/vigilia/cache (escribible por `vigilia`: las formas nuevas se exportan en
#   runtime en segundo plano, mientras tanto se usa torch). Ver lpr/detector/runtime.py.
#   La cache de exports (/opt/vigilia/cache/vigilia-lpr/models) SI va en un volumen con
#   nombre (deploy/docker-compose.prod.yml): Docker lo siembra con lo pre-exportado y las
#   formas de cada zona sobreviven a los redeploy. No uses un bind mount vacio ahi (taparia
#   lo pre-exportado; funcionaria igual, exportando todo de nuevo en el primer arranque).
# - Usuario no-root (uid 10001). Los modelos viven en /opt/vigilia (no en
#   /root/.cache): un volumen montado sobre un cache no los tapa.
# - CMD = el manager en 0.0.0.0:8000. El manager lanza UN proceso por modo
#   (patente / guardia) que aloja todas las cámaras como hilos (lpr/mode_host.py).
# =============================================================================
FROM python:3.11-slim-bookworm

ARG TORCH_INDEX_URL=https://download.pytorch.org/whl/cpu
ARG YOLO11N_URL=https://github.com/ultralytics/assets/releases/download/v8.3.0/yolo11n.pt
ARG YOLO11N_SHA256=0ebbc80d4a7680d14987a577cd21342b65ecfd94632bd9a8da63ae6417644ee1

# OPENCV_FFMPEG_CAPTURE_OPTIONS: RTSP por TCP de forma determinista en las lecturas cv2 (el
# MediaMTX central solo sirve TCP). `lpr/utils/capture.py` lo fija tambien con setdefault.
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PYTHONPATH=/app \
    HOME=/home/vigilia \
    HF_HOME=/opt/vigilia/hf \
    XDG_CACHE_HOME=/opt/vigilia/cache \
    YOLO_AUTOINSTALL=False \
    WORKER_MANAGER_HOST=0.0.0.0 \
    WORKER_MANAGER_PORT=8000 \
    OPENCV_FFMPEG_CAPTURE_OPTIONS="rtsp_transport;tcp"

# libgomp1: OpenMP de torch/onnxruntime. libglib2.0-0: OpenCV. tini: PID 1 que
# reenvía SIGTERM al manager (apaga los procesos por modo y libera pendientes) y
# cosecha zombies. PyAV y OpenCV traen ffmpeg embebido en sus wheels: no hace
# falta el del sistema.
RUN apt-get update \
    && apt-get install -y --no-install-recommends libgomp1 libglib2.0-0 tini \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --uid 10001 --create-home --home-dir /home/vigilia --shell /usr/sbin/nologin vigilia \
    && mkdir -p /app/lpr/detecciones /app/lpr/logs /opt/vigilia/hf /opt/vigilia/cache \
    && chown -R vigilia:vigilia /app /opt/vigilia /home/vigilia

WORKDIR /app

# --- Dependencias (capa cacheada: solo cambia si cambia requirements.txt) ------
COPY lpr/requirements.txt /tmp/requirements.txt
# 1) torch CPU primero; 2) el resto (con torch ya instalado, "2.8.0+cpu" cumple
# ==2.8.0); 3) ultralytics arrastra `opencv-python` (con GUI) junto al headless:
# se deja SOLO el headless. El smoke de imports hace fallar el build, no el arranque.
RUN pip install --index-url "${TORCH_INDEX_URL}" torch==2.8.0 torchvision==0.23.0 \
    && pip install -r /tmp/requirements.txt \
    && pip uninstall -y opencv-python \
    && pip install --no-deps --force-reinstall opencv-python-headless==4.11.0.86 \
    && python -c "import cv2, torch, torchvision, ultralytics, av, onnxruntime, fast_plate_ocr, lap, ncnn, fastapi, uvicorn; print('cv2', cv2.__version__, '| torch', torch.__version__, '| ultralytics', ultralytics.__version__)" \
    && rm -f /tmp/requirements.txt

# `pnnx` (convierte TorchScript -> NCNN al exportar). ultralytics 8.3.0 lo busca en
# site-packages/ultralytics/pnnx y, si falta, lo baja de GitHub: el contenedor de prod
# puede no tener salida a internet y corre como `vigilia` (no puede escribir en
# site-packages). El wheel `pnnx` (requirements.txt) trae el binario: aqui, como root, se
# enlaza donde ultralytics lo busca; `vigilia` solo necesita ejecutarlo (todo es r-x para todos).
RUN python - <<'PY'
import importlib.util, os, pathlib, stat

pnnx_dir = pathlib.Path(importlib.util.find_spec('pnnx').submodule_search_locations[0])
binary = pnnx_dir / 'pnnx'
ultralytics_dir = pathlib.Path(importlib.util.find_spec('ultralytics').submodule_search_locations[0])
os.chmod(binary, os.stat(binary).st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
link = ultralytics_dir / 'pnnx'
if link.is_symlink() or link.exists():
    link.unlink()
link.symlink_to(binary)
assert os.access(link, os.X_OK), f'{link} no es ejecutable'
print('pnnx ->', link, '->', binary)
PY

USER vigilia

# --- Modelos (capa cacheada; no dependen del código) ---------------------------
# yolo11n.pt: el Guardián y el seguimiento de vehículos lo exigen en lpr/ (nunca
# se descarga en runtime). Se verifica el sha256 del release.
RUN python - <<'PY'
import hashlib, os, urllib.request

url, expected = os.environ['YOLO11N_URL'], os.environ['YOLO11N_SHA256']
dest = '/app/lpr/yolo11n.pt'
urllib.request.urlretrieve(url, dest)
digest = hashlib.sha256(open(dest, 'rb').read()).hexdigest()
if digest != expected:
    os.remove(dest)
    raise SystemExit(f'sha256 de yolo11n.pt no coincide: {digest} != {expected}')
print('yolo11n.pt OK', digest)
PY

# Detector de patentes (mismo orden de candidatos que lpr/detector/yolo_detector.py)
# y OCR (fast-plate-ocr descarga su modelo la primera vez que se instancia).
# Los valores por defecto son los de Settings (LPR_DETECTOR_MODEL / LPR_OCR_MODEL):
# si se cambian, hay que reconstruir la imagen.
ARG LPR_DETECTOR_MODEL=morsetechlab/yolov11-license-plate-detection
ARG LPR_OCR_MODEL=cct-s-v1-global-model
RUN python - <<'PY'
import os
from huggingface_hub import hf_hub_download

repo = os.environ['LPR_DETECTOR_MODEL']
for name in ('license-plate-finetune-v1n.pt', 'license-plate-finetune-v1s.pt', 'license-plate-finetune-v1m.pt'):
    try:
        print('detector:', hf_hub_download(repo_id=repo, filename=name))
        break
    except Exception as exc:  # igual que load_detector: prueba el siguiente
        print('sin', name, type(exc).__name__)
else:
    raise SystemExit('no se pudo descargar ningun checkpoint del detector de patentes')

from fast_plate_ocr import LicensePlateRecognizer
LicensePlateRecognizer(os.environ['LPR_OCR_MODEL'], device='cpu')
print('ocr OK')
PY

# --- Cache de exports NCNN (capa cacheada: solo cambia si cambia lpr/detector/) --------
# Pre-exporta las formas comunes con el MISMO codigo que usa el runtime (`warm_cache`),
# asi la clave (hash del .pt + forma) coincide con la que se busca al arrancar. Solo se
# copia `lpr/detector/` (+ el __init__ del paquete): el resto del codigo va despues y no
# invalida esta capa. Si LPR_DETECTOR_MODEL cambia, hay que reconstruir.
#   patentes 1088x1920 (cuadro completo 1920x1080 con detectorImgsz=1920)
#   patentes: lienzos de LPR_PLATE_SEARCH=vehicle/shadow (`PLATE_ROI_BUCKETS`)
#   yolo11n  384x640   (vehiculos sobre el sub-stream 640x360 y recortes de zona 16:9)
#   yolo11n  544x960   (Guardian, cuadro 1920x1080 a imgsz 960)
COPY --chown=vigilia:vigilia lpr/__init__.py /app/lpr/__init__.py
COPY --chown=vigilia:vigilia lpr/detector/ /app/lpr/detector/
RUN python - <<'PY'
import logging, os
from pathlib import Path

from lpr.detector.runtime import RUNTIME_NCNN, ModelRuntime, warm_cache
from lpr.detector.yolo_detector import resolve_detector_path

logging.basicConfig(level=logging.INFO, format='%(message)s')
runtime = ModelRuntime(RUNTIME_NCNN)  # cache: $XDG_CACHE_HOME/vigilia-lpr/models
from lpr.detector.plate_buckets import PLATE_ROI_BUCKETS
warm_cache(Path(resolve_detector_path(os.environ['LPR_DETECTOR_MODEL'])), [(1088, 1920), *PLATE_ROI_BUCKETS], runtime)
warm_cache(Path('/app/lpr/yolo11n.pt'), [(384, 640), (544, 960)], runtime)
print('cache NCNN:', sorted(p.name for p in runtime.cache.root.iterdir() if not p.name.startswith('.')))
PY

# --- Código ----------------------------------------------------------------------
COPY --chown=vigilia:vigilia lpr/ /app/lpr/

# Datos que escribe el servicio. OJO: los logs del código van a /app/lpr/logs (no a
# /app/logs). El worker ya NO escribe evidencia a disco (las fotos van al backend -> R2):
# /app/lpr/detecciones solo conserva lo que dejaron versiones anteriores, y el manager lo
# vacía (JPG/.json) al arrancar. Se mantiene el directorio (propiedad de `vigilia`) para ello.
VOLUME ["/app/lpr/detecciones", "/app/lpr/logs"]

EXPOSE 8000

# Unhealthy tambien si pasado el plazo de gracia (180 s) el manager nunca pudo reconciliar las
# camaras con el backend (`reconcileOverdue`). Una camara caida no cambia este resultado.
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
    CMD ["python", "-c", "import json, os, sys, urllib.request; r = urllib.request.urlopen('http://127.0.0.1:%s/health' % os.environ.get('WORKER_MANAGER_PORT', '8000'), timeout=4); sys.exit(1 if json.load(r).get('reconcileOverdue') else 0)"]

ENTRYPOINT ["tini", "--"]
CMD ["python", "-m", "lpr.manager"]
