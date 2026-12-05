"""Formas fijas `(alto, ancho)` de los lienzos del detector de patentes en modo `vehicle`.

Una red NCNN tiene FORMA FIJA (ver `runtime.py`): la busqueda de la patente dentro de las
cajas de los vehiculos NO puede alimentar el detector con recortes de tamano arbitrario (cada
tamano seria un export de ~10 s y una instancia de red). Cada ROI se coloca, a escala nativa,
en el mas chico de estos lienzos. Todos son multiplos de 64 (`PLATE_SHAPE_MULTIPLE`) y se piden
con `imgsz = lado mayor`, asi `shape_for(lienzo, max(lado), 64)` devuelve EXACTAMENTE el lienzo
(escala 1.0): la forma de la red nunca depende del contenido.

Modulo sin dependencias (lo importan el worker, el runtime y el Dockerfile, que solo copia
`lpr/detector/`).
"""
from typing import Tuple

Shape = Tuple[int, int]

# Escalera de ~x1.5 en area para cuadros 1080p: 0.25 / 0.39 / 0.61 / 0.88 MP (la zona entera
# mide 1.0-1.8 MP). Un ROI que no entra en el mayor se busca con la zona completa.
PLATE_ROI_BUCKETS: Tuple[Shape, ...] = ((384, 640), (512, 768), (640, 960), (768, 1152))
