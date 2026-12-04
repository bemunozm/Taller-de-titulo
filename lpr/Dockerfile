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
# - Usuario no-root (uid 10001). Los modelos viven en /opt/vigilia (no en
#   /root/.cache): un volumen montado sobre un cache no los tapa.
# - CMD = el manager en 0.0.0.0:8000. El manager lanza UN proceso por modo
#   (patente / guardia) que aloja todas las cámaras como hilos (lpr/mode_host.py).
# =============================================================================
FROM python:3.11-slim-bookworm

ARG TORCH_INDEX_URL=https://download.pytorch.org/whl/cpu
ARG YOLO11N_URL=https://github.com/ultralytics/assets/releases/download/v8.3.0/yolo11n.pt
ARG YOLO11N_SHA256=0ebbc80d4a7680d14987a577cd21342b65ecfd94632bd9a8da63ae6417644ee1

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
    WORKER_MANAGER_PORT=8000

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
    && python -c "import cv2, torch, torchvision, ultralytics, av, onnxruntime, fast_plate_ocr, lap, fastapi, uvicorn; print('cv2', cv2.__version__, '| torch', torch.__version__, '| ultralytics', ultralytics.__version__)" \
    && rm -f /tmp/requirements.txt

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

# --- Código ----------------------------------------------------------------------
COPY --chown=vigilia:vigilia lpr/ /app/lpr/

# Datos que escribe el servicio. OJO: los logs del código van a /app/lpr/logs (no a
# /app/logs), y las detecciones a /app/lpr/detecciones. Monta los volúmenes ahí.
VOLUME ["/app/lpr/detecciones", "/app/lpr/logs"]

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
    CMD ["python", "-c", "import os, urllib.request; urllib.request.urlopen('http://127.0.0.1:%s/health' % os.environ.get('WORKER_MANAGER_PORT', '8000'), timeout=4)"]

ENTRYPOINT ["tini", "--"]
CMD ["python", "-m", "lpr.manager"]
