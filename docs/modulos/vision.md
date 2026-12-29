# Fase 3 — Modelos de visión: research y plan (D3/D5)

> Estado: 🟡 research hecho (2026-07-12), decisión **pendiente de benchmark propio**. Deep-research con verificación adversarial (23/25 claims confirmados, 2 refutados). Fuentes 2025–2026.
>
> **Actualización (2026-10-20):** primera evaluación propia sobre la cámara real del portón. Ver [Evaluación LPR sobre cámara real (porton-hd)](#evaluación-lpr-sobre-cámara-real-porton-hd) y la decisión [D7](../05-decisiones-tecnicas.md#d7--lpr-robusto-por-cámara--implementado-2026-10-20-falta-gate-completo-y-pr). La configuración por cámara está en [Configuración LPR por cámara](#configuración-lpr-por-cámara-lprsettings).

## Stack actual (del código, verificado — no de memoria)
| Componente | Modelo | Ubicación |
|---|---|---|
| Detección de patentes | YOLOv11 fine-tuned (`morsetechlab/yolov11-license-plate-detection`, n/s/m), Ultralytics ≥8.1, CPU, conf 0.3 | `lpr/detector/yolo_detector.py` |
| OCR de patentes | `fast-plate-ocr` (`cct-s-v1-global-model`), ONNX, **CPU siempre** | `lpr/ocr/fast_ocr_adapter.py` |
| Personas/merodeo (edge) | YOLOv11-**nano** (`yolo11n.pt`, COCO person) + ByteTrack, imgsz 960, ~5 FPS, motion-gating MOG2 | `lpr/processor/guardian_worker.py` |
| Anomalías (nube) | **GPT-4o** Vision (detail low, 150 tok) | `backend/src/anomalies/services/vision-analysis.service.ts` |

Todo corre en **CPU** (GPU opcional/manual). Los YOLO corren sobre **NCNN** cuando está disponible y sobre torch si no (ver [Runtime de inferencia](#runtime-de-inferencia-ncnn--torch)); sin ONNX ni TensorRT propios. Edge target = **Raspberry Pi 5, sin presupuesto para Jetson** ([D5](../05-decisiones-tecnicas.md#d5)).

## 1. Detectores — en RPi5 CPU
Novedad: **YOLO26** (Ultralytics, 14-ene-2026) **supersede a YOLO11**. NMS-free (sin supresión post-proceso) y sin DFL → export más simple.

| Modelo | Params | mAP COCO | RPi5 (ONNX) | ¿Viable RPi5? |
|---|---|---|---|---|
| YOLO11n (actual) | 2.6M | 39.5 | 6.79 FPS | ✅ |
| **YOLO26n** (candidato) | 2.4M | 40.1 | **7.79 FPS (+15%)** | ✅ mejor |
| YOLOv12n | ~2.5M | 40.6 | *solo GPU publicado* | ⚠️ sin dato CPU |
| RF-DETR (transformer) | 30.5M–127M | >60 AP | *solo GPU* | ❌ ~12× tu modelo |

⚠️ El "+43% CPU" de Ultralytics es en Xeon x86 datacenter, **no** RPi5. En RPi5 la mejora real es ~15%, y los nano quedan en **1 dígito de FPS a 640px** → confirma el diseño **por-evento (motion-trigger)**, no streaming.

## 2. Runtime = la palanca más grande (más que el modelo)
| Runtime (YOLO26n, RPi5) | Latencia | vs ONNX |
|---|---|---|
| PyTorch | 302 ms | 0.4× |
| ONNX (actual) | 130 ms | 1× |
| OpenVINO | 70.7 ms | ~2× |
| **NCNN** | 67.7 ms (~14.8 FPS) | **~2×** ← más rápido |

**INT8:** para *detección* YOLO en RPi5 es ~**1.4–2×** (no el 4× citado, que es de *clasificación*).

## 3. OCR de patentes
- `fast-plate-ocr` tiene **v2** (`cct-s-v2`/`cct-xs-v2`): mejora **precisión, no velocidad** (`cct-s-v2` es *más lento* que v1).
- **FastALPR** (MIT, mismo autor): framework integrado (detector `open-image-models` YOLOv9-tiny + `fast-plate-ocr`), ONNX y swappable → upgrade mantenible sin reescribir el pipeline casero.
- 💡 **Chile:** las patentes usan solo **18 letras** (sin vocales ni M,N,Ñ,Q). Restringir el charset del OCR a ese alfabeto sube la precisión gratis.

## 4. VLM de anomalías (hoy GPT-4o, nube)
| Modelo | Costo in/out (1M) | Visión (MMMU) | Nota |
|---|---|---|---|
| GPT-4o (actual) | alto | — | overkill para clasificar |
| GPT-4o mini | $0.15 / $0.60 | 59.4% | ~3.2× más barato |
| Gemini 2.5 Flash | $0.30 / $2.50 | 79.7% (90% LPR) | más preciso, más caro |

Para clasificación semántica simple, ambos superan lo necesario → costo (gpt-4o-mini) vs. precisión (Gemini Flash). VLM open (Qwen2-VL, Llama-Vision) **NO** corren en RPi5 CPU y requieren fine-tuning GPU → **mantener el VLM en la nube**.

## Recomendación priorizada (beneficio/esfuerzo)
1. **🥇 Runtime → NCNN u OpenVINO** (de ONNX): ~2×, esfuerzo bajo, sin cambiar de modelo. La palanca más grande y barata.
2. **🥈 Detectores YOLO11n → YOLO26n** (placas + personas): drop-in en Ultralytics, +15% FPS + algo de mAP.
3. **🥉 OCR:** `cct-xs-v2` + charset chileno de 18 letras; considerar FastALPR por mantenibilidad.
4. **VLM:** bajar de GPT-4o a gpt-4o-mini (ahorro) — decisión costo vs. precisión.
5. **RF-DETR / transformers:** ❌ descartar mientras el edge sea RPi5-sin-GPU.

## ⚠️ Condición transversal (bloquea comprometer la decisión)
**Ninguna fuente mide precisión sobre patentes chilenas reales** (BBBB99/AA9999); los benchmarks de YOLO26 son de Ultralytics sin réplica independiente en RPi5; los precios de VLM son volátiles (Gemini duplicó el 2-jul-2026). → El entregable de Fase 3 es un **harness de benchmark propio** sobre datos del **piloto San Lorenzo** (patentes chilenas, iluminación/cámara reales) en la RPi5 objetivo con NCNN/INT8, comparando stack actual vs. propuesto, antes de comprometer.

## Preguntas abiertas (a resolver con el benchmark)
- Precisión de reconocimiento (no solo detección) de `cct-s-v1` vs `cct-xs-v2` y de YOLO26n/YOLOv9-tiny sobre patentes chilenas reales.
- FPS reales del pipeline completo (detección placa + OCR) en YOLO26n→NCNN/INT8 en la RPi5, y si el motion-trigger evita saturar CPU con el detector de personas simultáneo.
- Costo real por imagen del VLM a volumen del piloto (gpt-4o-mini vs Gemini) y acierto en las anomalías concretas (no benchmarks genéricos).

## Evaluación LPR sobre cámara real (porton-hd)

> Fecha: 2026-10-20. Cámara `porton-hd` del condominio San Lorenzo: 1920x1080 HEVC, tomada del NVR por el relay de borde (D6). Mira el portón **desde adentro**. Sirve como evidencia para el capítulo de evaluación de la tesis.
> **Privacidad:** las patentes reales no aparecen en este documento. Las pasadas se anonimizan como P1…P8 y los clips no se identifican por nombre (ver [privacidad-ley-21719.md §7.2](privacidad-ley-21719.md#72-datos-de-evaluación-del-lpr-2026-10-20)).

### Metodología
1. **Grabación por eventos.** Se grabaron 9 clips desde el preview en vivo de `porton-hd`, todos de una misma tarde y de día: ~870 s de video y 6 960 cuadros muestreados a 8 fps. Tres clips solo tienen vehículos sin patente detectable.
2. **Verdad terreno visual.** Se armaron mosaicos con los recortes de cada pasada y la patente de cada una se verificó a ojo. Salieron 15 pasadas candidatas:
   - **8 con patente legible**, que son las que se puntúan: 6 entradas y 2 salidas;
   - 6 falsos positivos del detector: luces traseras, ventanas con reflejo de la reja y el frente de un auto;
   - 1 ilegible, con la patente a ≤ 33 px.

   El CSV de verdad terreno marca para cada pasada la ventana de tiempo, la patente, la certeza y si entra o sale.
3. **Harness reproducible.** `lpr/tools/replay_eval.py` corre cada clip por **el mismo código del worker** (`pipeline.process_frame`: zona → filtro de forma → OCR → formato chileno → seguimiento + voto), sin POST, y lo puntúa contra el CSV:
   - **correcta:** la pasada recibió una emisión con su patente real;
   - **incorrecta:** la pasada recibió al menos una emisión con otra patente. Es la métrica grave, porque una patente equivocada puede abrir el portón o registrar a otra persona;
   - **sin lectura:** la pasada no recibió ninguna emisión;
   - **latencia:** segundos desde que el vehículo aparece (inicio de la ventana) hasta la primera emisión correcta.

   El harness devuelve código 2 si hubo alguna incorrecta. Comando de la configuración recomendada:
   ```bash
   python -m lpr.tools.replay_eval --clips lpr/eval-data/clips --gt lpr/eval-data/gt.csv \
       --imgsz 1920 --fps 8 --confirm 3 --crop 60,250,0.8,6 --device cuda:0
   # con zona: --zone "x,y;x,y;x,y;x,y"  (normalizada 0-1)  o  --zone-file zona.json
   ```
4. **Datos fuera del repo.** Los clips, el CSV y las emisiones contienen patentes y personas. Viven en `lpr/eval-data/`, que está en `.gitignore` junto con todo video bajo `lpr/`. El reporte del harness enmascara las patentes (`AB**12`).
5. **Exploración previa.** Antes del harness se barrieron 3 600 configuraciones (imgsz × fps × filtro × validación × decisión × N) sobre detecciones precalculadas. Cada una se evaluó en el peor caso de la fase de muestreo, y se ordenaron por: (1) 0 incorrectas, (2) máximo de correctas, (3) menor costo. Las cifras finales de abajo **no** salen de esa simulación: se re-midieron con el harness y el código final.

Equipo: RTX 5060 Ti 16 GB (Blackwell, sm_120), torch 2.11.0+cu128 y ultralytics 8.3.0, con el detector y el OCR del repo.

### Resultados por pasada (configuración recomendada, sin zona)

| Pasada | Sentido real | Ancho máx. de la patente (px) | ¿Leída? | Latencia (s) | Dirección inferida |
|---|---|---|---|---|---|
| P1 | entra | 83 | sí | 4.0 | entrada ✓ |
| P2 | entra | 86 | sí | 6.2 | entrada ✓ |
| P3 | sale | 94 | sí | 1.1 | salida ✓ |
| P4 | entra | 86 | sí | 4.9 | desconocida |
| P5 | entra | 81 | sí | 4.4 | entrada ✓ |
| P6 | entra | 91 | sí | 5.2 | entrada ✓ |
| P7 | sale | 64 | sí | 0.3 | desconocida |
| P8 | entra | 90 | sí | 3.2 | desconocida |

- **Ancho máximo:** el de la caja de la patente en el cuadro nativo, con el detector a 1920 y confianza ≥ 0.3. Durante una misma pasada la patente se ve desde ~25–40 px (lejos) hasta ese máximo.
- **Dirección:** 5/8 correctas y 3/8 `unknown`, **ninguna equivocada**. El tracker prefiere no adivinar cuando la tendencia del ancho es plana.
- **Casos notables:**
  - P1 y P2 son autos distintos con patentes casi iguales, que difieren en dos caracteres. Con la patente chica, el OCR las confunde.
  - P3 y P6 son el mismo vehículo, que sale y vuelve a entrar.
  - En P4 el OCR repite la **misma lectura equivocada** en cuadros consecutivos mientras la patente mide < 50 px. Ese error está correlacionado, no es azar, y por eso el recorte mínimo es 60 px y no 50.
  - P7 es la más difícil: su patente nunca supera 64 px.

### Configuraciones comparadas (8 pasadas)

| Configuración | imgsz | fps | Recorte (ancho px / ratio) | Decisión | Correctas | Incorrectas | Latencia mediana | ms/cuadro (GPU) |
|---|---|---|---|---|---|---|---|---|
| **PROD previo** | 640 | 1 | ≥ 30 / 2–12 | conteo por texto (3 lecturas o 5 s) + gate de confianza, `[A-Z0-9]{3,8}` | **0/8** | 0 | — | — |
| **Recomendada** | 1920 | 8 | 60–250 / 0.8–6 | formato chileno + corrección posicional, seguimiento + voto, **N=3**, `winner_share` ≥ 0.6 | **8/8** | **0** | 4.2–4.3 s (máx. 6.2 s) | 13–15 |
| Recomendada + zona | 1920 | 8 | 60–250 / 0.8–6 | igual | 8/8 | 0 | ~4.2 s | ~12–13 |
| N=2 | 1920 | 8 | 60–250 / 0.8–6 | igual, N=2 | 7/8 | **1** | — | — |
| N=1 | 1920 | 8 | 60–250 / 0.8–6 | igual, N=1 | 5/8 | **4** | — | — |

- PROD previo no emitió nada en ninguna pasada (ni aciertos ni errores), igual que en vivo. El resultado es el mismo con imgsz 640, 960, 1280 o 1920 si se mantiene el resto de PROD.
- **Causa raíz del 0/8:**
  - la patente se ve inclinada ~20–25°, así que su caja alineada a los ejes es casi cuadrada (ratio mediana ~1.33, **ninguna ≥ 2.0**) y el filtro de forma la botaba;
  - el detector a 640 no ve las patentes lejanas;
  - a 1 fps, casi nada junta 3 lecturas iguales.
- **La zona** no cambia el resultado. Elimina el falso positivo fijo del cuadro (una caja de ~500x580 px) y los autos de la calle, y abarata la inferencia.
- Se rechazaron los N bajos: los errores del OCR se repiten en cuadros casi idénticos. En modo acceso, el sistema exige N ≥ 3.

**Ablación** (simulación exploratoria: 1920, 4 fps, recorte ≥ 50 px, N=3, una fase de muestreo; correctas / incorrectas / sin lectura / emisiones falsas):

| Validación del texto | Decisión PROD | Voto por texto | Voto por carácter |
|---|---|---|---|
| `[A-Z0-9]{3,8}` (PROD) | 6/4/0/1 | 6/2/0/1 | 3/5/0/1 |
| chileno estricto | 6/0/2/0 | 6/0/2/0 | 6/0/2/1 |
| **chileno + corrección posicional** | 8/1/0/0 | **8/0/0/0** | 7/1/0/1 |

Lecturas de la ablación:
- El formato estricto elimina las incorrectas, pero pierde lecturas por las confusiones 2/Z, 8/B y 0/D. La corrección posicional las recupera.
- El voto por texto completo es más seguro que el voto carácter a carácter, que puede componer una patente que ninguna lectura tuvo.

### CPU vs GPU (solo el detector, por cuadro)

Benchmark previo con capturas del mismo portón. Los valores son medianas y no incluyen el decode HEVC ni el OCR, que toma ~9 ms por recorte en CPU.

| Configuración | CPU Ryzen 5 7600X (8 hilos) | GPU RTX 5060 Ti |
|---|---|---|
| cuadro completo @640 | 21.7 ms | 7.7 ms |
| cuadro completo @1920 | **152.9 ms** | **11.5 ms** |
| ROI del portón x1.66 @1280 | 73.1 ms | 12.0 ms |
| ROI del portón x2 @1536 | 101.8 ms | 14.6 ms |

- **A 8 fps hay 125 ms por cuadro.** En CPU, el cuadro completo a 1920 **no alcanza ese ritmo** y satura los 8 hilos. En GPU sobra margen para varias cámaras: el costo marginal a 8 fps es de ~0–2 W.
- **ONNX en CPU no acelera** (1.0–1.6x más lento con el modelo nano). Lo que gana es peso de dependencias. En ARM64 lo que sí acelera es **NCNN**: 2.5–4x sobre torch con las mismas cajas y confianzas (mediciones en [Runtime de inferencia](#runtime-de-inferencia-ncnn--torch)).
- **Para un edge sin GPU**, lo viable es la zona (ROI) a resolución nativa, que es lo que implementa `lprSettings.zone`. Hay que medirlo en el equipo candidato en la Fase 5 (D5).
- Receta de GPU validada: comentario en `lpr/requirements.txt`.

### Runtime de inferencia (NCNN / torch)

En el VPS de producción (ARM64 Neoverse-N1, 4 vCPU, sin GPU, torch 2.8 CPU + ultralytics 8.3.0) los YOLO en torch eran el cuello de botella. Medido en ese VPS con la misma imagen y la misma detección (caja y confianza idénticas):

| Modelo / entrada (forma de la red) | torch 1 hilo | NCNN 1 hilo | NCNN 2 hilos | NCNN 4 hilos |
|---|---|---|---|---|
| Detector de patentes, zona del portón (1024×1920) | 1440 ms | 512 ms | 284 ms | 223 ms |
| Detector de patentes, zona de estacionamiento (704×1408) | — | 237 ms | 135 ms | — |
| yolo11n vehículos sobre el recorte (384×640) | 190 ms | 60 ms | 38 ms | — |
| yolo11n Guardián, sub-stream 640×360 a 960 (544×960) | 378 ms | 126 ms | — | — |

Medición del 2026-12-04 con el runtime real (`ModelRuntime`, hilos fijados al cargar la red), mínimo de 8 corridas, una imagen real. En torch, `torch.set_num_threads(2)` no bajó el tiempo del detector (1443 ms).

En vivo sobre las dos cámaras LPR del piloto (1920 px, 8 fps configurados, modo reposo, dry-run, `LPR_INFERENCE_THREADS=2`): de 0,2–0,45 cuadros/s efectivos con torch a 1,7–2,1 con NCNN, y de 1 patente emitida en ~2 h a 3 en 8 min. Esa corrida es anterior al arreglo de los hilos (las convoluciones corrían a 4 hilos por red, sobre-suscritas): con los hilos bien fijados falta repetirla con tráfico. Guardián con 10 cámaras reales a la vez (NCNN 544×960, 1 hilo): 0,97 cuadros/s por cámara (objetivo 1), ~160 ms por cuadro cuando corre el YOLO, 2,0 núcleos y 1,5 GB en total; el grueso de esos núcleos es el decode continuo de los 10 streams, no la inferencia.

**Lo que NO alcanza todavía:** 8 cuadros/s reales por cámara LPR. Con la zona del portón (casi todo el cuadro) el detector solo ya son 284 ms. Las palancas que quedan, en orden: ajustar la zona al tramo donde se lee la patente (el recorte conserva la resolución nativa), buscar la patente solo dentro de la caja del vehículo, e INT8. Las dos últimas cambian la precisión y exigen verdad terreno antes.

**Cómo funciona** (`lpr/detector/runtime.py`, `lpr/detector/ncnn_cache.py`):

- **Un solo punto de carga.** `load_detector`, el tracker de vehículos, la presencia (modo reposo) y el Guardián piden su modelo al runtime y reciben un `RuntimeModel` que se usa como un `YOLO` de ultralytics (`predict`, `track`, `predictor`). `LPR_RUNTIME` elige: `auto` (NCNN si el paquete `ncnn` importa y no hay GPU; si no, torch), `torch` (el comportamiento de antes) o `ncnn` (falla ruidosamente si no se puede).
- **Forma fija.** Una red NCNN se exporta para una forma `(h, w)` y **llamarla con otra aborta el proceso** (core dump, caen todas las cámaras del host). Por eso el `RuntimeModel` le impone SIEMPRE su forma (`imgsz=[h, w]`) sin importar lo que pida el llamador, y cada forma nueva abre una red nueva; hay tests que lo verifican con un doble que aborta ante cualquier forma ajena.
- **Misma escala que torch, nunca menor.** Los llamadores siguen pidiendo `imgsz` = lado mayor. La forma NCNN sale del cuadro (o del recorte de la zona) a la escala `imgsz / lado_mayor`, con cada lado redondeado **hacia arriba** (múltiplo de 32; de 64 en patentes y vehículos). El letterbox exacto de NCNN deja entonces una escala por píxel ≥ a la de torch: la precisión a distancia no baja. Con torch el `imgsz` pasa tal cual.
- **Por qué 64 en patentes y vehículos.** La zona de detección la mueve el usuario y cada forma distinta es un export de 8–14 s: con 64 hay la mitad de formas posibles por eje, a cambio de ≤ 63 px de relleno por lado (~4 % de cómputo en un recorte de 1280×736). El Guardián y la presencia tienen siempre la misma forma por cámara y usan 32.
- **Caché de exports** (`LPR_MODEL_CACHE`, por defecto `$XDG_CACHE_HOME/vigilia-lpr/models`; en la imagen, `/opt/vigilia/cache/...`, escribible por el usuario `vigilia`). Clave = hash del contenido del `.pt` + `HxW`: cambiar los pesos nunca sirve un export viejo. El export es atómico (directorio temporal + `rename`) y con lock de hilo y de archivo, porque el proceso de patentes y el del Guardián pueden pedir el mismo export a la vez. Exporta con `pnnx`, que la imagen trae enlazado donde ultralytics lo busca (sin internet en runtime).
- **Formas nuevas en caliente.** Si la zona cambia y no hay export de la forma nueva, **no se bloquea la inferencia**: se sigue con torch (acepta cualquier forma) mientras un hilo de fondo exporta, y se pasa a NCNN cuando está listo. Si el export falla, queda torch y se avisa un WARNING por forma (sin reintentos en bucle). Con `LPR_RUNTIME=ncnn` el export es síncrono y un fallo lanza.
- **Seguimiento (`track(persist=True)`).** Cambiar de backend o de forma crea otra instancia de ultralytics, o sea un ByteTrack nuevo con ids crudos desde 1. `VehicleTracker` lo detecta (`RuntimeModel.generation`) y descarta sus ids de forma explícita, igual que `reset()`. La mejora torch → NCNN solo se aplica **sin vehículos (o personas) seguidos vivos**; un cambio de forma, que no se puede evitar, reinicia el seguimiento.
- **Hilos.** `LPR_INFERENCE_THREADS` (patentes, vehículos, presencia) y `LPR_GUARDIAN_INFERENCE_THREADS` (Guardián) se aplican a la red NCNN **al cargarla**: NCNN fija los hilos de sus convoluciones en la carga, y cambiar `net.opt.num_threads` después solo afecta al resto de las capas y hace que NCNN escriba un aviso en stderr en cada inferencia. Como ultralytics crea la red sin dar opción de configurarla antes, `ncnn_load_threads` envuelve `ncnn.Net` durante la primera inferencia (que es cuando se carga). El manager exporta también `OMP_WAIT_POLICY=passive` para que los hilos OpenMP de NCNN duerman entre inferencias en vez de girar en vacío.
- **Imagen Docker.** Pre-exporta al construir patentes 1088×1920, yolo11n 384×640 y yolo11n 544×960. El directorio del export debe terminar en `_ncnn_model`: ultralytics reconoce el formato solo por ese nombre. En producción la caché va en el volumen con nombre `lpr-model-cache` (Docker lo siembra con lo pre-exportado), así las formas propias de cada zona sobreviven a los redeploy; sin él, el primer vehículo tras cada despliegue se leería con torch mientras se exporta (~15 s).
- **Si NCNN falla.** ultralytics carga la red en la primera inferencia, no al construir el modelo. Si esa primera inferencia falla, el cuadro se procesa con torch, la forma queda marcada y no se reintenta (un WARNING); una red que ya funcionó propaga sus errores como siempre.
- **Pesos inválidos y reintentos.** Con NCNN utilizable los pesos se validan **al armar la cámara** sin cargar torch (existen, son legibles y son un zip de torch íntegro con `data.pkl`; atrapa los truncados). Sin NCNN utilizable (`LPR_RUNTIME=torch`, sin el paquete o con GPU) el modelo se carga al abrir, con el mismo error de antes. Si luego ni torch carga, el runtime registra **un** error y los llamadores degradan sin trazas por cuadro (`available=False`, sin detecciones). Un fallo de NCNN (export, carga o primera inferencia) deja esa forma en torch y se reintenta tras 10 min, hasta 3 fallos en total (un WARNING por intento); con tracks vivos el reintento respeta el `switch_guard`.
- **Exports en serie.** Todos los exports de un proceso (y entre procesos) pasan por un único lock, así que solo hay uno a la vez: el pico de RAM es el de un export, no el de varias cámaras exportando formas distintas.
- **Rollback.** Volver al comportamiento anterior exige **`LPR_RUNTIME=torch` Y `LPR_INFERENCE_THREADS=1`** (el compose de prod trae 3 para cada proceso de patentes). Solo lo primero deja torch con 2 hilos, que con varias cámaras rinde menos.
- **Medir.** `lpr.tools.replay_eval`, `lpr.tools.guardian_replay` y `lpr.tools.bench_host` aceptan `--runtime auto|torch|ncnn` e imprimen qué backend sirvió de verdad cada llamada (`runtime=...: yolo11n ncnn 384x640 x120, ...`). Para comparar con el mismo clip usa `--runtime torch` y `--runtime ncnn` (con `auto`, los primeros cuadros de una forma sin export van por torch).

### Varios procesos de patentes (`LPR_PLATE_HOST_GROUPS`)

Un solo proceso `patente` serializa a todas sus cámaras (GIL y detector compartidos): medido en producción (VPS de 8 núcleos, 4,5 libres) usaba ~2,5 núcleos y cada una de las 4 cámaras descartaba 70-80 % de los cuadros (`dropped(busy)`). La variable levanta procesos `patente` **adicionales**, cada uno con su grupo de cámaras.

- **Formato.** Grupos separados por `;`, cámaras de un grupo por `,`. Cada cámara se identifica por su `id` (UUID) o por su `mountPath`. Ejemplo: `LPR_PLATE_HOST_GROUPS=67dd3d62-...,3a8112db-...` crea **un** proceso extra con esas dos cámaras; `a,b;c` crea dos (`b` y `c` aparte del de por defecto). Las cámaras no listadas siguen en el proceso `patente` por defecto. Vacía o ausente: un solo proceso, igual que antes.
- **Reglas.** Se ignoran espacios y grupos vacíos. Un id repetido conserva su **primera** aparición (el resto se ignora y se avisa en el log al arrancar; no se aborta para que un typo no tumbe el servicio). Un id sin cámara LPR en el backend se ignora y se avisa tras la reconciliación inicial. Si el `id` y el `mountPath` de una cámara caen en grupos distintos, manda el `id`. El Guardián nunca se reparte.
- **Procesos.** Se llaman `patente` (defecto), `patente-1`, `patente-2`… (un shard por grupo, en orden). Cada uno es un `python -m lpr.mode_host --mode patente --shard N` con su puerto de control en loopback (`LPR_HOST_CONTROL_PORT_BASE` + 2 + N − 1: 8102, 8103…; 8100 y 8101 son patente y guardia) y su log `logs/worker_host_patente-N.log` (+ `.bootstrap.log`). Los supervisa el mismo supervisor (backoff, tope de reinicios y reconciliación por proceso) y `GET /health` los lista en `hosts` con su clave. Un proceso extra sin cámaras se detiene solo.
- **Reparto estable.** Cada cámara cae en un único proceso: depende solo de su id/mountPath y de la variable. Cambiar la variable exige reiniciar el contenedor `lpr` (el estado deseado vive en memoria; al arrancar se reconcilia con el backend).
- **Hilos y memoria.** `LPR_INFERENCE_THREADS` aplica **por proceso** (default de prod: 3; 2 procesos × 3 hilos llenan los ~6 núcleos útiles). Cada proceso extra carga sus modelos: ~1 GB más de RAM (`LPR_MEM_LIMIT` de prod: 6g). Los exports NCNN de formas nuevas comparten un lock de archivo entre procesos, así que dos procesos de patentes arrancando a la vez no se pisan (el segundo reutiliza lo que publicó el primero).
- **Cómo medir.** Antes y después, en `logs/worker_host_patente*.log` busca las líneas `Throughput 60s: offered=… processed=… dropped(busy)=… effective=… fps configured=… fps (…%)` de cada cámara (el nombre del hilo `cam-<id>` la identifica). El objetivo es que baje `dropped(busy)` y suba `effective`/`configured` por cámara; en el VPS, `docker stats` / `top` deben mostrar más núcleos usados por el contenedor `lpr`.

### Pipeline de dos etapas y búsqueda con estacionados (`LPR_PIPELINE_STAGES`, `LPR_PLATE_SEARCH_PARKED`)

Spike del 2026-12-14 (Exterior Sur 1080p, 6 CPUs, 4 hilos, tiempo real a 8 fps ofrecidos, 11 pasadas reales + 3 controles): la base rindió 5,38 fps (132 ms por cuadro); con **A** (no buscar patentes cuando solo hay estacionados) 6,77 fps (46 ms); con **B** (dos etapas) 7,83 fps. A y B detectaron 8 de 10 entradas (la base 7 de 10) y 0 falsas. En producción hoy las exteriores rinden ~3,3 fps (4 cámaras + Guardián comparten 8 núcleos).

**A: `LPR_PLATE_SEARCH_PARKED=skip`.** Con `LPR_PLATE_SEARCH=vehicle`/`shadow`, si todos los vehículos que tocan la zona están estacionados (5 cuadros detenidos sin patente en su ROI), ese cuadro no busca patentes. Se conserva: la revisión periódica de zona completa cada `LPR_PLATE_SEARCH_FULL_EVERY_SECONDS` (red de seguridad: ahí aparece una patente que el ROI no veía) y todas las demás reglas. Un auto que llega en movimiento se busca desde el primer cuadro y, si se detiene CON patente leída, sigue buscándose: solo se estaciona tras 5 cuadros detenido y sin patente. Telemetría: la línea «Busqueda de patentes por vehiculo» trae `omitidos_estacionados=N` (cuadros omitidos de la ventana de 60 s); `zona_completa=` ya no los cuenta. `zone` restaura lo anterior.

**B: `LPR_PIPELINE_STAGES=2`.** Por cámara hay dos hilos y una cola de capacidad 1:

```
captura --admit--> [V: zone_view + VehicleTracker + cajas] --cola(1)--> [P: busqueda + OCR + voto + emision]
                    hilo "lpr-<cam>-v"                                   hilo "lpr-<cam>-p"  (_pipeline_lock)
```

V del cuadro N+1 corre mientras P procesa el N. Orden estricto (un hilo por etapa, FIFO). Un cuadro ofrecido se descarta (`dropped(busy)`) si V sigue con el anterior, si la cola está llena o si hay una pausa (reconstrucción del tracker); la línea `Throughput 60s` conserva `offered = processed + dropped` y `effective = processed / s`. Reglas de datos compartidos:

- P recibe **copias** de las trayectorias (`paths`) y de `raw_ids` del cuadro, las cajas de vehículos y la foto de `(cfg, tracker)` que tomó V: las dos etapas ven la misma config aunque un refetch cambie `cfg` entre ambas.
- Solo el hilo V toca el estado del `VehicleTracker`; P únicamente llama `mark_consumed`, protegido por `_state_lock` (la inferencia corre fuera del lock). Para que la marca de «emitido» de un vehículo llegue antes de un reenlace, cuando V tiene un id nuevo Y un vehículo perdido reenlazable espera (hasta 2 s, sin el lock) a que P termine los cuadros anteriores (`VehicleTracker.relink_barrier`); ocurre rara vez. Ventana residual: si P no termina en 2 s, el reenlace sigue como antes (un cuadro de retraso).
- `PlateSearch` (`_entries`, rachas, contadores), `PlateTracker` y `emitted_cache` los toca solo P (y `flush_pending` bajo `_pipeline_lock`); `summary()` cuenta bajo su propio lock.
- `flush_pending` (modo reposo, apagado) espera a que terminen todos los cuadros admitidos hasta ese instante (V, cola y P) antes de liberar pendientes. La reconstrucción en caliente del `PlateTracker` (`confirm_reads`, `direction`, `track_max_gap_seconds`, `emit_on`) pausa las admisiones, vacía ambas etapas (los cuadros en vuelo terminan y emiten con el tracker viejo) y recién entonces cambia; si no se vacía en 10 s se avisa y se sigue (cada cuadro lleva su tracker).
- Un error en una etapa se registra («Error en la etapa V/P…»), el cuadro se pierde y el hilo sigue; las esperas tienen tope y revisan la parada. El catch-up del modo reposo (`submit_frame(block=True)`) espera a que V y la cola se liberen.
- **Latencia (`LatencyEstimator`).** Con 2 etapas mide de **punta a punta**: desde que el cuadro entra a V hasta que P termina (sin la espera por `_pipeline_lock` durante un vaciado). Es mayor que el intervalo entre cuadros terminados (que ahora es ~max(V, P)), así que el piso de la ventana idle del modo reposo (2 × (latencia + intervalo)) y el presupuesto del catch-up (`catchup_frame_count`) quedan del lado seguro (ventana idle algo más larga, algo menos de cuadros del anillo): nunca duermen la cámara antes de tiempo. La evidencia del HD (`touch`/`hold`) la emite P al terminar cada cuadro, con las cajas que V vio en ese cuadro.

**Hilos (`LPR_INFERENCE_THREADS`).** Con 2 etapas una cámara puede tener dos inferencias a la vez (vehículos en V; detector de patentes y OCR en P), cada una con `LPR_INFERENCE_THREADS` hilos. Recomendación (sin cambiar el valor de prod, 3–4 hoy): con el pipeline de dos etapas la concurrencia ya la da el solape, y el paralelismo intra-operación de redes chicas es sublineal, así que conviene **bajar a 2 por proceso de patentes** y medir (con 4 cámaras × 2 etapas × 2 hilos = hasta 16 hilos de cálculo, pero con modo reposo solo infieren las cámaras con movimiento). Con 1 proceso de patentes y pocas cámaras activas se puede mantener 3–4; con `LPR_PLATE_HOST_GROUPS` (2 procesos) usar 2. Un valor por etapa no se justifica hoy: NCNN fija los hilos al **cargar** cada red (la de vehículos y la de patentes ya son redes distintas), pero no hay medición que muestre cuál de las dos etapas es la limitante; si el spike de producción muestra V >> P (o al revés), el siguiente paso sería una variable `LPR_VEHICLE_INFERENCE_THREADS`. Cómo decidir: compara `effective` y `dropped(busy)` de `Throughput 60s` con 2 y 3–4 hilos bajo el mismo tráfico, y la carga total del VPS (`top`): si el CPU está saturado, menos hilos por inferencia dan más fps totales.

**Volver atrás sin código:** `LPR_PIPELINE_STAGES=1` y/o `LPR_PLATE_SEARCH_PARKED=zone` (reiniciar el contenedor `lpr`). `lpr/tools/bench_host.py` mide por defecto la ruta secuencial (`--stages 1`); `--stages 2` mide la vida de cada cuadro de punta a punta.

### Límite físico y recomendación de cámara
- **El límite es la cámara, no el software.** El OCR es confiable desde ~55–60 px de ancho de patente, con caracteres de ~15 px de alto. `porton-hd` entrega entre ~40 y ~94 px según la distancia, así que el sistema solo lee en el tramo final de la pasada, cuando el vehículo está cerca.
- **El preprocesado no rescata patentes de ~40 px.** Se probaron upscale, CLAHE, sharpening y rotación con 3 modelos de OCR, y ninguna combinación dio lecturas consistentes: no se puede recuperar información que el sensor y el códec no capturaron.
- **Para abrir el portón** (modo `access`) hace falta una **cámara dedicada a LPR** que encuadre solo el carril del portón desde afuera. La propuesta es la **Hikvision DS-2CD2643G2-IZS** (4 MP, varifocal motorizado, IR; ~CLP 200–235 mil con IVA, más instalación), configurada para:
  - una patente de **≥ 100–130 px de ancho**, la referencia habitual de LPR, que deja margen para la noche, la lluvia y el movimiento;
  - shutter rápido (≤ 1/500 s) e IR para la noche;
  - ángulo lo más frontal posible, para reducir la inclinación;
  - bitrate alto en el stream principal.
- **Limitaciones de esta evaluación:**
  - Son solo 8 pasadas, de día, con el mismo ángulo y de una sola tarde. Por la **regla del 3**, 0 incorrectas en 8 es compatible con una tasa real de error de hasta ~37 % (IC 95 %). La diferencia entre 7/8 y 8/8 no es estadísticamente significativa.
  - **Antes del piloto** falta muestra de noche, con lluvia, con motos (sin formato soportado todavía) y con vehículos detenidos frente a la cámara.

## Operación: qué pasa tras un reinicio del servidor

Cuando el host se reinicia, Docker revive todos los contenedores a la vez y **no** aplica `depends_on: service_healthy`: el manager puede arrancar antes de que `backend` resuelva. Las cámaras registradas viven en memoria, así que el manager las vuelve a pedir:

- **Arranque.** En segundo plano (no frena uvicorn) reintenta `GET /workers/cameras` hasta lograrlo: ante DNS/red/timeout/429/5xx espera 2, 4, 8, 16 y luego 30 s; ante 401/403 (u otra respuesta que no se arregla sola) cada 300 s, con error en el log.
- **Periódica.** Tras el primer éxito repite cada `LPR_RECONCILE_INTERVAL_SECONDS` (300; `0` la desactiva). Solo registra lo que falta o cambió de URL: no reinicia workers iguales ni revive los `failed`.
- **No detiene cámaras.** Una cámara que el backend deja de listar se da de baja solo por el push `unregister-camera`; si ese push se perdió, se resuelve reiniciando `lpr`.
- **Salud.** `GET /health` informa `reconciled`, `lastReconciledAt` y `reconcileOverdue` (más de 180 s desde el arranque sin ningún éxito). El HEALTHCHECK del contenedor pasa a `unhealthy` solo por `reconcileOverdue`; Docker no reinicia por eso. Una cámara caída no lo cambia.
- **Backend.** El monitor `monitor.vision-fleet` (cada minuto) avisa con un WARN, una vez por caída, si el manager responde con `reconciled: false` o sin ningún worker habiendo cámaras con análisis durante dos pasadas, y le empuja las cámaras que no tiene.

Para revisarlo: `docker compose ps lpr` y en el log del manager, `Cámaras reconciliadas con el backend`.

## Dirección por trayectoria (ByteTrack + línea)

> Fecha: 2026-10-21. Decisión [D8](../05-decisiones-tecnicas.md#d8--dirección-por-trayectoria-del-vehículo-y-pasadas-multicámara--implementado-2026-10-21-falta-gate-completo-y-pr). Mismos clips, verdad terreno y anonimización (P1…P8) que la evaluación de arriba.

**Problema.** La dirección de D7 salía de la tendencia del ancho de la patente: crece si el auto se acerca y decrece si se aleja. En el portón acertó 5/8, con 3 `unknown` (P4, P7 y P8). Falla cuando la patente se lee pocas veces, el auto pasa de lado o se detiene.

**Cómo funciona ahora:**
1. **Seguimiento del vehículo.** El worker corre siempre un segundo modelo (desde D9; antes solo con `directionLine`), `yolo11n.pt` (COCO: auto, moto, bus y camión), con **ByteTrack** (`model.track(persist=True)`), a imgsz 640 sobre el mismo recorte de la zona que el detector de patentes. El vehículo es un objeto grande y estable: su trayectoria existe aunque la patente no se lea en todos los cuadros. Se sigue el **borde inferior central** de su caja, que es donde toca el piso y lo menos sensible a la altura del vehículo.
2. **Asociación.** Cada lectura de patente se liga al vehículo cuya caja contiene el centro de la patente. El voto por texto (N=3) no cambia.
3. **Cruce de la línea** (`lpr/utils/direction.py`, puro). Cruzar el **segmento** hacia `exitSide` es `exit` y hacia el otro lado, `entry`. Hay dos defensas contra el ruido: solo cuentan los puntos a ≥ 2 % de la diagonal del cuadro, para que un auto detenido sobre la línea no "cruce" por el jitter de su caja, y rodear un extremo del segmento no es cruzar.
4. **Respaldos** si no hubo cruce: `motion` (desplazamiento neto hacia un lado de la línea, ≥ 15 % del ancho del cuadro), luego la dirección fija de la cámara (`camera`), después `width` (lo de D7, solo con `direction=both`) y por último `none`. La línea manda aunque la cámara tenga dirección fija: esa dirección es solo el respaldo cuando no hubo ni cruce ni movimiento.
5. **Espera.** Confirmada la patente, la emisión espera hasta que el vehículo cruce, o hasta `LPR_DIRECTION_WAIT_SECONDS` (4 s), y luego emite con el mejor respaldo. La fuente viaja en `meta.direction_source`, y el backend la valida contra la configuración de la cámara.

**Voto por vehículo y seguimiento robusto (D9, 2026-10-21).** El seguimiento de vehículos corre siempre que el modelo esté disponible, con o sin línea; la línea solo decide la dirección. La unidad de voto es el **vehículo** (id canónico): sus lecturas van a una sola pista, que sigue abierta mientras el vehículo esté vivo, emite una vez y deja al vehículo **consumido** (un cambio posterior de ganador solo deja un WARNING *posible lectura corregida*). Si ByteTrack abre un id nuevo cerca de uno perdido hace ≤ 2 s, hereda el id canónico. Si la participación del ganador al confirmar es < 0,8, la emisión espera hasta 1 s por más lecturas; el texto se decide sin las de la espera de dirección (`LPR_VOTE_FREEZE_AFTER_SETTLE`, por qué en [D9](../05-decisiones-tecnicas.md#d9--voto-de-patente-por-vehículo-y-seguimiento-robusto--implementado-2026-10-21)). Variables (solo env): `LPR_VEHICLE_LOST_SECONDS` (3), `LPR_VEHICLE_RELINK_SECONDS` (2), `LPR_VOTE_SETTLE_SECONDS` (1) y `LPR_VOTE_FREEZE_AFTER_SETTLE` (`true`). Costo: ~13–18 ms por cuadro extra de GPU en toda cámara LPR. Pendiente validar con clips nocturnos y de Estacionamiento 03.

**Metodología.** El mismo harness (`replay_eval`, mismo código del worker) con el tracker de vehículos activo, una instancia nueva por clip. Al final de cada clip se emiten las patentes confirmadas que seguían esperando, como hace el worker al detenerse. El reporte separa la dirección por fuente (`line`, `motion`, `width`, `none`) y distingue **equivocada** (sentido opuesto, la métrica grave) de `unknown`.

```bash
python -m lpr.tools.replay_eval --clips lpr/eval-data/clips --gt lpr/eval-data/gt.csv \
    --imgsz 1920 --fps 8 --confirm 3 --crop 60,250,0.8,6 --device cuda:0 \
    --zone-file zona-porton.json --direction-line "0.45,0.62;0.92,0.62;left"
```

Línea de la evaluación: horizontal, a través del carril del portón (de x=0.45 a x=0.92, a y=0.62), con `exitSide=left`, es decir, salida = el vehículo cruza hacia **arriba** en la imagen, alejándose de la cámara hacia el portón. Equipo: RTX 5060 Ti con 1920 / 8 fps / N=3 y la zona del portón.

**Resultados (8 pasadas):**

| | Antes (D7: ancho de la patente) | Ahora (D8: trayectoria + línea) |
|---|---|---|
| Patentes correctas / incorrectas | 8/8 / 0 | 8/8 / 0 |
| Dirección correcta | 5/8 | **8/8** |
| Dirección equivocada | 0 | **0** |
| Dirección `unknown` | 3 (P4, P7, P8) | **0** |
| Fuente de la dirección | `width` | `line` 6 · `motion` 2 |
| Latencia mediana (máx.) | 4.2–4.3 s (6.2 s) | ~4.6 s (6.5 s) |
| ms por cuadro (GPU) | ~13–21 | ~33–48 |

- **Los respaldos importan.** En 2 de las 8 pasadas el vehículo no alcanzó a cruzar la línea dentro de lo que se vio, y la dirección salió de `motion`, sin errores. La línea debe atravesar un tramo que el auto recorra completo dentro de la zona.
- **Costo.** El tracker de vehículos duplica o triplica el costo por cuadro en GPU. En CPU o en una RPi es un segundo modelo por cuadro, así que hay que medirlo en el benchmark de la Fase 5 (D5). Sin línea configurada no corre.
- **Latencia.** La espera de dirección suma ~0.3 s a la mediana.
- **Misma limitación que arriba:** 8 pasadas, de día, un ángulo (regla del 3).

**Cómo configurar la línea:**
1. En el panel de cámaras, menú de la cámara → **"Configurar LPR"** → sección **"Línea de dirección"** → **"Dibujar línea de dirección"** (o "Editar línea de dirección"). Se abre el lienzo sobre el video en vivo con la herramienta "Línea de dirección".
2. Marca **dos puntos** atravesando el carril, de lado a lado; el clic derecho cancela el primero. La línea debe tener cierto largo (≥ 0.05 normalizado) y quedar dentro del cuadro.
3. Revisa la **flecha "Salida →"**: debe apuntar hacia donde va el auto cuando **sale**. Si apunta al revés, usa **"Invertir sentido"**. Los extremos se pueden arrastrar.
4. Guarda. El worker toma la línea por pull en ≤ 60 s, sin reiniciar.

Sin línea, la dirección vuelve a inferirse por el tamaño de la patente.

**Convención** (contrato [`contracts/direction-line.cases.json`](../../contracts/direction-line.cases.json), probado en el worker y en el frontend):
- Coordenadas de imagen normalizadas 0–1, con x hacia la derecha e y hacia **abajo**.
- Con `d = to − from` y `v = p − from`, `cross = d.x·v.y − d.y·v.x`: `cross < 0` es el lado `left` y `cross > 0` el lado `right`. Son los lados de quien avanza de `from` a `to`.
- Ejemplos en pantalla: con una línea horizontal dibujada de izquierda a derecha, `left` es **arriba**; con una vertical dibujada hacia abajo, `left` es la **derecha** de la pantalla.
- Cruzar hacia `exitSide` es `exit`, y hacia el lado opuesto, `entry`. La UI calcula la flecha con la misma fórmula, así que basta con mirarla.

## Pasadas multicámara

Una **pasada** (`vehicle_passages`, D8) agrupa todas las lecturas de **una patente** en **un condominio**, vistas por **cualquier cámara**, dentro de una ventana deslizante de `LPR_PASSAGE_WINDOW_SECONDS`.
- **Una pasada tiene un solo intento de acceso.** Lo garantiza un índice único en la BD. Solo el líder de la pasada notifica, abre o escala al conserje. Las demás lecturas quedan como evidencia (`plate_detections.passageId`).
- **Serialización.** El reclamo de la pasada corre bajo `pg_advisory_xact_lock` por (condominio, patente). Dos cámaras que leen la misma patente a la vez producen **una** apertura.
- **Cámaras de registro y de acceso.** Si una cámara de acceso lee una pasada abierta por una de solo registro, la **promueve** y decide una sola vez, sobre el mismo intento.
- **Dirección de la pasada.** Una lectura con mejor fuente la corrige (`line` > `motion` > `camera` > `width`). Solo una lectura por **línea**, con el sentido opuesto al de la pasada (también por línea) y pasados `LPR_PASSAGE_REVERSE_MIN_SECONDS`, abre una pasada nueva dentro de la ventana: es el auto que entra y sale enseguida.
- **Trazabilidad.** El detalle del intento muestra la dirección, su fuente y **"Cámaras que vieron este paso"** (las últimas 10 lecturas, con imagen).

**Variables de entorno:**

| Variable | Dónde | Default | Qué hace |
|---|---|---|---|
| `LPR_PASSAGE_WINDOW_SECONDS` | backend | 60 (1–600) | Ventana deslizante en que las lecturas de una patente son la misma pasada |
| `LPR_CROSSING_MATCH_BEFORE_SECONDS` / `LPR_CROSSING_MATCH_AFTER_SECONDS` | backend | 180 (1–900) / 30 (1–300) | Ventana asimétrica para vincular un cruce de vehículo a una pasada ([métricas LPR](metricas-lpr.md)) |
| `LPR_EMIT_VEHICLE_CROSSINGS` | worker | true | Cada vehículo que cruza la línea de una cámara LPR se envía una vez a `POST /detections/vehicle-crossings` (total de vehículos, con o sin patente leída) |
| `LPR_PASSAGE_REVERSE_MIN_SECONDS` | backend | 15 (1–600) | Edad mínima de la pasada para que una dirección opuesta por línea abra otra |
| `LPR_PASSAGE_ORPHAN_SECONDS` | backend | 30 (1–600) | Una pasada sin intento cede el liderazgo tras este tiempo (el líder cayó o se colgó) |
| `LPR_DIRECTION_WAIT_SECONDS` | worker | 4 (0–30) | Cuánto espera una patente confirmada a que el vehículo cruce la línea; 0 = no esperar |
| `LPR_VEHICLE_MODEL` | worker | vacío = `lpr/yolo11n.pt` | Ruta **local** del modelo COCO para seguir vehículos. Nunca se descarga: si no existe, la dirección cae a los respaldos |
| `LPR_VEHICLE_LOST_SECONDS` | worker | 3 (>0–30) | Segundos que ByteTrack conserva un vehículo perdido (`track_buffer = ceil(s × sample_fps)`) |
| `LPR_VEHICLE_RELINK_SECONDS` | worker | 2 (0–10) | Un id nuevo cercano a uno perdido hace ≤ s hereda su id canónico; 0 = sin reenganche |
| `LPR_VOTE_SETTLE_SECONDS` | worker | 1 (0–10) | Espera máxima por más lecturas si la participación del ganador al confirmar es < 0,8; 0 = no esperar |
| `LPR_VOTE_FREEZE_AFTER_SETTLE` | worker | `true` | El texto se decide sin las lecturas de la espera de dirección |
| `LPR_PLATE_SEARCH` | worker | `zone` | Dónde busca el detector la patente: `zone` (todo el rectángulo de la zona), `vehicle` (solo dentro de las cajas de los vehículos + margen, misma escala; vuelve a la zona si no hay vehículos, el ROI no cabe, cubre ≥ 70 % o hay N cuadros sin patente) o `shadow` (publica `zone` y compara `vehicle`; una línea INFO por cámara cada 60 s) |
| (`vehicle`: estacionados) | worker | 5 cuadros | Un vehículo detenido (IoU ≥ 0,9 con su caja anterior) 5 cuadros seguidos sin patente en su ROI se excluye de los ROI y de la cobertura hasta que se mueva; mientras haya otro vehículo en movimiento solo se busca en ese. Con solo estacionados el cuadro **no busca patentes** (`LPR_PLATE_SEARCH_PARKED=skip`, ver la fila siguiente y «Pipeline de dos etapas»); sin cajas (`no_vehicle`) usa la zona completa, como siempre |
| `LPR_PLATE_SEARCH_PARKED` | worker | `skip` (`skip`/`zone`) | Solo con `LPR_PLATE_SEARCH=vehicle`/`shadow`. Cuando **todos** los vehículos que tocan la zona están estacionados: `skip` = ese cuadro no busca patentes (lista vacía, el resumen cuenta `omitidos_estacionados=N`); la revisión periódica de zona completa (`LPR_PLATE_SEARCH_FULL_EVERY_SECONDS`) y las demás reglas (`no_vehicle`, `empty_retry`, `coverage`, `oversize`, `not_ready`, `scale`) no cambian. `zone` = zona completa en cada cuadro (motivo `parked_only`, el comportamiento anterior): vuelve atrás sin tocar código |
| `LPR_PIPELINE_STAGES` | worker | `2` (`1`/`2`) | Etapas del pipeline por cámara de patentes: `2` = etapa V (zona + seguimiento de vehículos) y etapa P (búsqueda de patentes + OCR + voto + emisión) en dos hilos que se solapan; `1` = un cuadro a la vez (el comportamiento anterior, ruta intacta). Ver «Pipeline de dos etapas» |
| `LPR_PLATE_SEARCH_MARGIN` / `LPR_PLATE_SEARCH_FALLBACK_FRAMES` | worker | 0,15 (mín. 32 px) / 3 | Margen por lado de la caja del vehículo y cuadros vacíos seguidos tras los cuales un cuadro usa la zona completa |
| `LPR_PLATE_SEARCH_FULL_EVERY_SECONDS` | worker | 1,0 (0 < s ≤ 5; no se desactiva) | En `vehicle`, un cuadro de zona completa cada N s (hora del cuadro) aunque los ROI encuentren patentes: red de seguridad para lo que el modelo de vehículos no ve. Un lienzo sin red NCNN lista también cae a la zona (nunca se carga torch por un lienzo) |
| `LPR_RUNTIME` | worker | `auto` | Runtime de los YOLO: `auto` (NCNN si el paquete está y no hay GPU; si no, torch), `torch` o `ncnn` (falla ruidosamente) |
| `LPR_MODEL_CACHE` | worker | vacío = `$XDG_CACHE_HOME/vigilia-lpr/models` | Directorio **escribible** de los exports NCNN (clave: hash del `.pt` + forma) |
| `LPR_INFERENCE_THREADS` | worker | 1 (compose de prod: 3) | Hilos de cálculo por inferencia en **cada** proceso de patentes (NCNN, torch, OpenCV, OCR) |
| `LPR_PLATE_HOST_GROUPS` | manager | vacío | Reparte las cámaras de patentes en procesos adicionales (ver «Varios procesos de patentes»). Vacío = un solo proceso |
| `LPR_GUARDIAN_INFERENCE_THREADS` | worker | 1 (1–64) | Ídem para el proceso del Guardián (aloja hasta ~10 cámaras: 1 escala mejor) |
| `LPR_GUARDIAN_IMGSZ` | worker | 960 (32–4096) | Lado mayor de entrada del YOLO del Guardián; bajarlo acelera pero pierde personas lejanas |
| `LPR_GUARDIAN_PASSAGE_FPS` | worker | 5 (1–15) | fps de muestreo del Guardián en una cámara con línea de paso (bitácora peatonal); sin línea no cambia nada, y una cámara que ya muestrea más rápido no baja |
| `LPR_REST_MODE` | worker | `false` | Modo reposo (D12): el HD se demuxa sin decodificar y solo se decodifica/analiza mientras pasa un vehículo en movimiento por la zona. Requiere PyAV y una URL terminada en `-hd`; si falta algo, bucle normal |
| `LPR_REST_IDLE_SECONDS` | worker | 4 (>0–120) | Segundos sin vehículo en movimiento en la zona para volver a reposo (se liberan las patentes pendientes) |
| `LPR_REST_RING_SECONDS` | worker | 5 (3–30; compose de prod: 8) | Cobertura mínima del anillo de paquetes HD (≥ 2 GOPs con GOP de 2 s). El catch-up al activar se presupuesta contra él (nunca se queda atrás del vivo): más anillo = más cuadros previos a la activación |
| `LPR_REST_MAX_ACTIVE_SECONDS` | worker | 90 (>0–3600) | Un vehículo detenido en la zona (o una patente con lecturas pendientes) mantiene la cámara activa hasta este tope, contado desde el último movimiento; después vuelve a reposo y solo se reactiva con movimiento nuevo |
| `LPR_REST_HD_DECODE_THREADS` | worker | 2 (1–16) | Hilos de decode del HD por cámara activa (sin tope competían con la inferencia) |
| `LPR_REST_SUB_FPS` | worker | 2 (>0–10) | Chequeos de presencia por segundo sobre el sub-stream 640×360 |

## Configuración LPR por cámara (`lprSettings`)

Cada cámara guarda su configuración de visión en `Camera.lprSettings` (D7). Si queda en `null`, se usan los defaults del env del worker. Hay dos formas de editarla:

- **UI:** en el panel de cámaras, abrir el menú de la cámara y elegir **"Configurar LPR"**. Requiere `cameras.enable-ia`; sin ese permiso aparece "Ver configuración LPR", solo de lectura. El diálogo tiene las secciones Política (modo y dirección), Detección (resolución y FPS), Recorte de la patente, Confirmación (lecturas), **"Dibujar zona de detección"**, que abre el lienzo sobre el video en vivo, y **"Línea de dirección"** (ver [Dirección por trayectoria](#dirección-por-trayectoria-bytetrack--línea)). "Restablecer valores por defecto" deja la config en `null`.
- **API:** `PATCH /api/v1/cameras/:id/lpr-settings`, con sesión y `cameras.enable-ia`. El body **reemplaza** la config completa, y `{}` la resetea. Las reglas de validación están en [`contracts/lpr-settings.cases.json`](../../contracts/lpr-settings.cases.json).

El worker recoge los cambios por pull, **sin reiniciar**, en ≤ `LPR_ZONES_REFETCH_SECONDS` (60 s).

**Configuración recomendada para `porton-hd`** (solo registra: no abre ni escala, porque mira desde adentro):

```json
{
  "action": "register",
  "direction": "both",
  "zone": [[{ "x": 0.36, "y": 0.33 }, { "x": 0.90, "y": 0.33 }, { "x": 0.90, "y": 0.98 }, { "x": 0.36, "y": 0.98 }]],
  "detectorImgsz": 1920,
  "sampleFps": 8,
  "crop": { "minWidth": 60, "maxWidth": 250, "minRatio": 0.8, "maxRatio": 6 },
  "confirmReads": 3,
  "directionLine": { "from": { "x": 0.45, "y": 0.62 }, "to": { "x": 0.92, "y": 0.62 }, "exitSide": "left" }
}
```

- `plateRotationDeg` (opcional, -45 a 45, ausente o 0 = sin giro) gira el recorte de la patente antes del OCR, en grados antihorarios, para enderezar placas inclinadas (D10). En `porton-hd` se recomienda `15`; en Estacionamiento 03 se deja sin definir. Se prueba con `python -m lpr.tools.replay_eval --plate-rotation DEG`. El worker lo muestra en el resumen de configuración (`plate_rotation_deg`) cuando cambia.
- `zone` es un ejemplo: la zona real se **dibuja en el lienzo** y debe cubrir el portón y la entrada, no la calle.
- `directionLine` es la línea de la evaluación de D8 (salida = cruce hacia arriba en la imagen). También se dibuja en el lienzo, atravesando el carril que cubre la zona.
- `emitOn` (opcional, `read` | `lineCrossing`; ausente = `read`, el comportamiento de siempre) decide **cuándo emite** el worker una patente confirmada. Para cámaras exteriores que miran la calle, donde leer una patente `confirmReads` veces no prueba que el auto pase por el portón (los autos que circulan o están estacionados también se leen y llegaban a la trazabilidad), usa `"emitOn": "lineCrossing"`:
  - Exige `directionLine`: el backend rechaza guardarlo sin línea (400). Si igual llegara así al worker, es *fail-closed*: aplica el modo, no emite nada y avisa con un warning (uno por cambio de configuración).
  - Una patente confirmada solo se emite cuando su vehículo **cruzó la línea** (fuente `line`; `motion`, `camera`, `width` y `none` no cuentan) en el sentido de `direction` (`both` o ausente aceptan cualquiera). El cruce puede ocurrir antes o después de confirmar la lectura.
  - Sin el plazo de `LPR_DIRECTION_WAIT_SECONDS`: espera mientras la pista del vehículo siga viva. Si la pista se cierra sin cruce válido, la patente se **descarta** (log `debug` con el motivo y contador `discarded_no_crossing` del tracker): no se emite, no actualiza el dedupe ni sube imagen. Una patente sin vehículo asociado nunca se emite.
  - Defensa en el backend: una cámara de acceso con `lineCrossing` solo decide acceso si la fuente efectiva de la lectura es `line` y el sentido coincide; si no, queda en solo registro con el motivo visible en la trazabilidad (cubre a un worker desactualizado).
  - Cambiar `emitOn` en caliente rehace el tracker del worker (se pierden las pistas en curso).
  - **Cómo dibujar la línea en una cámara que mira la calle.** Ponla en la boca del portón, paralela a la vereda, de modo que solo la cruce quien gira hacia el portón (el auto que pasa por la calle sigue por delante de la línea y no la cruza; uno estacionado tampoco). Elige `exitSide` y `direction` según hacia dónde va quien entra (`entry` normalmente).
  - **La zona debe cubrir la línea con holgura.** El cruce solo cuenta si el vehículo se ve a ≥ 2 % de la diagonal del cuadro a cada lado de la línea, y la zona de detección limita dónde se leen patentes. Dibuja la zona de modo que incluya la línea y al menos ese margen **del lado de adentro** (el del portón); si la zona termina en la línea, el vehículo nunca se verá "del otro lado" y la cámara no emitirá.
  - **Diagnóstico con el contador.** Con `lineCrossing` el worker agrega a la línea periódica de throughput (cada 60 s) `Emision por cruce de linea: descartadas en la ventana=N {motivo: n} | acumuladas=M {...}`. Motivos: `sin cruce de linea` (auto estacionado o que pasa por la calle: lo normal), `cruce en sentido contrario`, `sin vehiculo` (la patente no se asoció a un vehículo seguido) y `sin linea valida` (config rota). Una cámara que no emite y cuyo contador crece en `sin cruce de linea` para autos que sí entraron tiene la línea o la zona mal puestas; `sin vehiculo` frecuente apunta al seguimiento de vehículos. Los descartes por sentido contrario, sin vehículo y sin línea también salen en `INFO` con la patente enmascarada (el de `sin cruce` solo en `debug`). Si el modelo de vehículos no carga, el worker avisa con un `WARNING` (como máximo cada 10 minutos) porque sin él esta cámara no puede emitir nunca.
- **Host del worker:** `LPR_DEVICE=cuda:0`, porque 1920 a 8 fps necesita GPU. `LPR_OCR_DEVICE` queda en `cpu`.
- **Fail-closed:**
  - una zona inválida conserva la última válida, o, si nunca hubo una, deja la cámara sin detectar;
  - un `action` desconocido se trata como "solo registrar";
  - en modo `access`, `confirmReads` no puede bajar de 3.

## Guardián visual (personas: intrusión y merodeo)

Worker `guardia` (`lpr/processor/guardian_worker.py`) sobre el camino de decisión compartido `guardian_pipeline.py` y el motor de reglas **puro** `guardian_rules.py`. El worker solo captura, refresca zonas y envía; el replay corre el mismo `GuardianPipeline.process`, así que lo que se mide es lo que corre en producción.

```
frame -> motion gating (MOG2 + retención) -> YOLO yolo11n clase persona + ByteTrack -> GuardianRules -> POST /anomalies
                                                                                      \-> (línea de paso) POST /pedestrian-passages
```

### Zonas (`Camera.guardianZones`)
- **Formato actual:** `[{ "points": [{x,y}, ...], "type": "intrusion" | "loitering", "loiterSeconds": 5..600 }]`. Coordenadas normalizadas 0..1, 3 a 100 puntos por zona, hasta 20 zonas.
- **Formato legacy:** `[[{x,y}, ...]]` (lista de polígonos). El backend lo acepta en `PATCH /cameras/:id/zones` y lo **guarda siempre en el formato nuevo** (cada zona legacy pasa a `intrusion`); al leer filas viejas también las normaliza. El worker acepta ambos.
- `loiterSeconds` solo aplica a `loitering`; si falta, el worker usa 20 s.

### Reglas
- **Intrusión:** basta que la **cabeza, el centro o los pies** de la caja caigan en una zona `intrusion`, con un track estable (≥ 3 aciertos). Se mantiene cualquier punto (y no solo los pies) por decisión de Benjamin: hay cámaras de **muro**, donde los pies quedan fuera de cuadro.
- **Merodeo:** tiempo **acumulado dentro** de una zona `loitering` (umbral `loiterSeconds`). **Sin ninguna zona configurada** se conserva el comportamiento histórico: más de 20 s visible en el cuadro. **Con zonas pero ninguna de merodeo, no hay merodeo.**
- **Cooldowns:** por track (10 s intrusión, 60 s merodeo) y por (zona, tipo) (**20 s intrusión**, 60 s merodeo; `intrusion_zone_cooldown` y `loitering_zone_cooldown` en `GuardianConfig`).
- **Supresión espacial:** si en esa (zona, tipo) se alertó hace poco y la nueva persona está a menos de ~1 alto de caja de la última alertada, se suprime aunque ByteTrack le haya dado un id nuevo. **Trade-off:** dos personas que entran juntas a la misma zona producen **una sola alerta durante 20 s** (intrusión) o 60 s (merodeo). Los 20 s salen de medir con 71 clips de Acceso: con 60 s se suprimía la entrada real de visitas que antes esperaron pegadas a la reja (33/54 intrusiones); con 20 s son 44/54 con 41 falsas alarmas, frente a 48/54 y 65 de las reglas anteriores. Se aceptó para no multiplicar avisos por una misma escena; si hace falta contar personas, es una limitación a revisar.
- **Re-enlace:** un track nuevo que aparece a ≤ ~1 alto de caja de donde se perdió otro hace ≤ 5 s hereda su `first_seen`, su tiempo acumulado en zona, sus aciertos y sus cooldowns (el merodeo no vuelve a cero por un cambio de id). No es ReID: una persona que desaparece más de 5 s o reaparece lejos cuenta como nueva.
- **Memoria acotada:** tracks y cooldowns se purgan juntos por TTL (30 s) y con tope duro de 256 tracks.

### Bitácora peatonal (línea de paso)
Una cámara con Guardián puede tener una **línea de paso** (`Camera.guardianPassageLine`, misma forma y reglas que `lprSettings.directionLine`: `{from, to, exitSide}`, coordenadas 0–1, largo ≥ 0,05; `exitSide` = lado que queda **afuera** del condominio). Cuando el recorrido de una persona seguida cruza la línea, el worker registra un **paso** con dirección (`entry` = entró, `exit` = salió) y una foto, y lo envía a `POST /pedestrian-passages` (contrato compartido: `contracts/pedestrian-passage.json`). **No es una anomalía**: no pasa por `POST /anomalies`, no se analiza con IA, no notifica y no identifica a nadie (cuenta recorridos, no personas).

- **Configuración:** el worker lee `passageLine` de `GET /anomalies/cameras/:id/zones` (objeto o `null`; un backend viejo no lo manda = sin bitácora). Se valida con `DirectionLine.from_settings`: una línea inválida se ignora con **un** warning (por valor) y la cámara sigue sin bitácora. Cambia en caliente con el refetch de zonas.
- **Regla de cruce** (`GuardianRules._update_passage`, incremental, un punto por cuadro): el punto es el **centro del borde inferior de la caja** (pies). Solo es *confiable* si la caja tiene confianza ≥ 0,30 y el punto queda a ≥ 2 % de la diagonal de la recta (la banda de ruido de `direction.py`). Cada punto confiable reemplaza al ancla del track; hay paso cuando el tramo ancla → punto nuevo cruza el **segmento** (lado opuesto, dentro de los extremos ± 5 %) y además: el ancla tiene ≤ 6 s (continuidad), el salto es plausible (≤ alto de caja × (1 + 3·Δt): una caja que teletransporta no cruzó), el track tiene ≥ 2 aciertos y pasó el cooldown del track (**10 s**, `pass_cooldown` en `GuardianConfig`).
- **Mínimo de evidencia:** 2 cuadros (no los 3 de las anomalías), porque un cruce necesita por definición un punto confiable a cada lado y a paso normal una persona puede verse en muy pocos cuadros. El resto del filtro de falsos pasos es el margen, la confianza mínima y el límite de salto.
- **Deduplicación:** una persona parada sobre la línea o que oscila dentro de la banda de ruido no cruza nunca; una que oscila fuera de ella cruza muchas veces pero emite **uno por cooldown**. Quien cruza, da la vuelta y vuelve a cruzar después del cooldown genera un segundo paso con la dirección contraria (es lo correcto para una bitácora); si vuelve dentro del cooldown, no. El ancla se actualiza también durante el cooldown. Quien aparece ya del otro lado, o dentro de la banda de ruido, no tiene lado de origen: **no hay paso**.
- **Re-enlace:** el recorrido (ancla y cooldown) se hereda igual que el resto del estado del track (≤ 1 alto de caja, ≤ 5 s), así que una oclusión breve sobre el umbral no pierde el cruce.
- **Independiente de las zonas:** funciona con línea y sin zonas. Con línea y **ninguna zona**, el merodeo histórico "más de 20 s en el cuadro" se **desactiva** (una cámara de puerta lo dispararía con cualquiera); con zonas todo sigue como antes.
- **Muestreo:** con línea la cámara muestrea a `LPR_GUARDIAN_PASSAGE_FPS` (5) en vez del 1 fps de base, en caliente al aparecer o desaparecer la línea. Las anomalías conservan su **semántica en segundos**: cooldowns, merodeo, re-enlace, TTL y el hueco máximo de acumulación ya estaban en segundos y no cambian; `min_hits` (3 aciertos ≈ 2 s a 1 fps) se escala a `(min_hits-1)·factor+1` aciertos (11 a 5 fps = los mismos 2 s). La compuerta de movimiento MOG2 sigue decidiendo cuándo corre el YOLO.
- **Foto: mejor cuadro de una ventana corta.** Al detectar el cruce el paso NO se envía: queda pendiente `pass_photo_window_seconds` (1,5 s, `GuardianConfig`) en la que se sigue a esa misma persona (el re-enlace de ids la sigue) y se conserva el cuadro en que mejor se ve; al cerrar la ventana se envía **una vez**. El cuadro del cruce es el primer candidato, así que si no aparece uno mejor se usa ese y el paso nunca se pierde por esperar. Criterio (`photo_quality`, solo cajas y confianza): primero un **nivel** (2 = caja completa, que no toca el borde del cuadro, y no tapada por otra persona con más del 30 % de su área; 1 = falla una; 0 = fallan ambas) y, dentro del mismo nivel, **alto de caja × confianza**: más alto = más cerca de la cámara (más píxeles de la persona) y confianza alta = el detector la ve entera (la reja o la puerta que la tapa la bajan). El nivel gana siempre (una caja enorme pero cortada o tapada no supera a una completa y libre) y un candidato reemplaza al mejor solo si lo supera por más de 5 % (no se copian cuadros por ruido). La caja dibujada es la del cuadro elegido. `crossedAt` sigue siendo el instante del cruce, y el cooldown y la deduplicación cuentan desde el cruce. Si el track se pierde, la ventana igual cierra a su hora y envía con lo mejor visto; al apagar la cámara o deshabilitar el Guardián se envían los pendientes de inmediato. Memoria acotada: una copia de cuadro por paso pendiente y como máximo `pass_max_pending` (4) pasos a la vez (si se supera, el más antiguo se envía ya). La codificación y el POST van en un hilo propio: no retrasan cuadros ni anomalías.
- **Envío:** `cameraId` sin el sufijo `_guardia`, `direction`, `crossedAt` (ms epoch del cruce), `trackId`, `confidence` y la foto (cuadro completo con la caja, JPEG HD calidad 90, base64; sin `include_snapshot` no hay foto). La foto va a **resolución nativa** y calidad `LPR_EVIDENCE_JPEG_QUALITY`; el resguardo de tamaño es el compartido de [Evidencia fotográfica](#evidencia-fotográfica-hd-en-r2) (tope 3.000.000 caracteres: primero baja la calidad, luego reduce, y solo si aun así no cabe el paso se envía **sin foto**). Si un backend sin actualizar rechaza la foto con 400/413, el paso se reenvía **una vez sin ella** (avisa una vez en WARNING) en vez de perderse. Respeta `LPR_DRY_RUN`. Si el POST no llegó y puede resolverse solo (sin respuesta, 5xx, 408) se devuelven el cooldown y el ancla previa, **pero no hay reenvío**: el envío ocurre ~1,5 s después del cruce, así que el reintento es una **re-detección**, un cuadro posterior vuelve a detectar el cruce mientras la persona siga a la vista (≤ 6 s desde el ancla), con el instante de esa re-detección y su propia ventana de foto. Si la persona ya no está, **el paso se pierde tras un fallo de red** (la capa HTTP ya reintenta 3 veces los fallos de conexión). Un 4xx definitivo y un 429 no se reintentan. Un **404** (backend sin el endpoint) avisa una vez y sigue.
- **Límites conocidos:** es por **recorrido, no por identidad**: dos personas muy juntas que el detector funde en una sola caja cuentan como una, y un id duplicado por el tracker puede contar dos; no hay ReID (quien desaparece más de 5 s y reaparece lejos es otro track). Una persona que aparece dentro de la banda de ruido de la línea (p. ej. sale de la puerta justo sobre ella) y sigue de largo no deja origen y **no se cuenta**. Pies cortados por el borde del cuadro desplazan el punto. Muestrear a 5 fps cuesta CPU solo en las cámaras con línea (la retención del gating son ~50 inferencias por visita en vez de ~10). Medir: `guardian_replay --passage-line linea.json --fps 5` cuenta entradas y salidas por clip para compararlas con un conteo manual (el CSV de verdad terreno aún no tiene pasos).

### Rostro del paso (niveles `bestshot` y `shadow`, `lpr/processor/face_collector.py`)
Opcional y apagado por defecto: `LPR_FACE_MODE` es el techo global y `Camera.guardianFaceMode` el nivel de cada cámara. Adjunta al paso el mejor recorte del rostro; no identifica a nadie ni calcula vectores. Los pesos SCRFD se montan desde `LPR_FACE_MODELS_DIR` (nunca se descargan); `LPR_FACE_DETECTOR_SHA256` / `LPR_FACE_EMBEDDER_SHA256` los verifican si se definen (distinto = el rostro queda apagado; vacío = un aviso único de que no se verificó). Un valor desconocido de `LPR_FACE_MODE` cae a `off` con un warning, no impide el arranque.

- **Límite conocido: 4 personas por cuadro.** Solo se procesan las 4 personas de caja más grande de cada cuadro (`MAX_PEOPLE_PER_FRAME`); las demás se ven en un cuadro posterior, y una persona pequeña o lejana en una escena muy concurrida puede quedar sin recorte.
- **Pesos montados tarde: se reintenta solo.** Un detector/embedder compartido por proceso (`lpr/face/shared_models.py`) se carga en el primer uso. Un fallo de carga (pesos sin montar, sha256 distinto, onnxruntime roto) se recuerda **30 s** y luego se reintenta: no hace falta reiniciar el worker. La inferencia de cada modelo se serializa con un candado (una sesión compartida por todas las cámaras; así `LPR_FACE_THREADS` sigue siendo el tope real de CPU).

### Identificación en sombra (nivel `shadow`)
Niveles: `off` < `bestshot` < `shadow` (cada uno incluye al anterior; el efectivo de una cámara es el mínimo entre `LPR_FACE_MODE` y su `faceMode`). `shadow` compara el rostro de quien cruza con la galería de enrolados y adjunta el resultado al paso como `identity`. **No muestra ni decide nada** (no abre, no notifica, no cambia el paso): solo sirve para medir y calibrar.
- **Flujo.** Al cerrar el paso, en el hilo de envío de la cámara (nunca en el bucle de cuadros ni en el reporte del seguro de la puerta), se vectorizan con AdaFace los recortes alineados de los K mejores cuadros y `FaceMatcher` decide por voto mayoritario + umbral + margen (`LPR_FACE_MATCH_THRESHOLD` 0,35 y `LPR_FACE_MATCH_MIN_MARGIN` 0,05, **estimaciones sin calibrar**: el único dato real son seis recortes de una misma persona en esa cámara con similitudes entre 0,19 y 0,64). El trabajo tiene un presupuesto (`LPR_FACE_MATCH_BUDGET_SECONDS`, 3 s); si se excede, o faltan los modelos, la galería aún no se cargó o la vectorización falla, **el paso se envía igual, sin `identity`**. Los vectores del paso no se guardan ni se envían.
- **`identity`.** `userId` e `candidateUserId` solo van con `reason: "identified"` (y son iguales); con `low_score`, `low_margin`, `no_majority`, `empty_gallery` o `no_frames` ambos van en `null` (minimización: no se envía el candidato más cercano). `score`, `margin`, `votes`, `frames`, `model`, `galleryVersion`, `threshold` y `minMargin` viajan siempre (`score`/`margin` en `null` sin cuadros o con galería vacía). Si el backend rechaza el cuerpo (400/413) se reintenta sin `identity`, luego sin rostro y luego sin foto. El log del cliente solo registra el `reason`.
- **Precisión del rostro (asociación, calidad, ventana del cruce, agregación).** Diagnóstico en la cámara de Acceso (2 MP gran angular, ojos a 15-24 px, reja delante de la puerta) y qué se cambió:
  - **Asociación rostro-persona** (`lpr/face/association.py`). Antes SCRFD buscaba en el cuerpo entero (`LPR_FACE_HEAD_FRACTION=1`) y se adjudicaba el rostro de mayor puntaje cuyo centro cayera en la caja: rostros ajenos (la persona detrás de la reja) y un mismo rostro para dos personas. Ahora: región de **cabeza** (`LPR_FACE_HEAD_FRACTION`, **0,4**), ancho del rostro entre `LPR_FACE_MIN_WIDTH_RATIO` (0,10) y `LPR_FACE_MAX_WIDTH_RATIO` (0,70) del ancho de la persona, y elección por `puntaje x cercanía` al centro esperado de la cabeza. **Exclusividad por cuadro**: los rostros de todas las personas se juntan, se funden duplicados y se asigna codiciosamente por mejor ajuste (un rostro, una persona); si otra persona libre lo reclama con >= `LPR_FACE_AMBIGUITY_RATIO` (0,85) de su ajuste, se descarta ese rostro en ese cuadro (mejor perder un cuadro que adjudicar el de otro).
  - **Identidad canónica.** El colector guarda por la identidad que da el motor de reglas (`GuardianRules.person_ids`: id del primer track, heredada en cada re-enlace), no por el `track_id` crudo de ByteTrack; el paso (`PassageDecision.person_id`) toma exactamente ese pool. Un cambio de id a mitad del recorrido ya no pierde ni mezcla recortes.
  - **Calidad robusta a la reja** (`lpr/face/quality.py`). La varianza del Laplaciano premiaba los barrotes (sobre el mismo rostro sintético: 23,5 sin barrotes vs 166-435 con ellos; el recorte "mejor" era el de entre barrotes). Ahora la nitidez es direccional (`4 * min(var Dxx, var Dyy)`, ciega a bordes de una sola dirección; 26,8 limpio vs 18-29 con barrotes) y hay una penalización por oclusión: razón de energía de gradiente horizontal/vertical (un rostro 0,2-0,7; barrotes 13-99, también inclinados 8 grados o tenues), con compuerta por contraste y multiplicador `1 - 0,8 x bars`. Puntaje final 0,436 limpio vs 0,083-0,088 con barrotes. Costo: 0,69 ms por recorte (antes 0,14 ms de nitidez). Las constantes salen de recortes sintéticos: **calibrar con recortes reales**.
  - **Ventana del cruce como preferencia** (`lpr/face/selection.py`). El colector guarda un pool por persona (`LPR_FACE_POOL_SIZE`, 16: aún no se sabe cuándo cruzará; los 6 cuadros más recientes no se expulsan por calidad) y al enviar el paso (evento `ready`, 1,5 s después del cruce) elige primero los recortes a +-`LPR_FACE_CROSSING_WINDOW_S` (1,5 s) del cruce y **completa siempre** con los mejores del resto del track (marcados `in_window=false`, se ven en su `dt`), separados >= `LPR_FACE_SHOT_MIN_SEPARATION_S` (**0,2 s** = un cuadro a 5 fps). Las separaciones se comparan con una tolerancia de 1 ms (`best_shot.too_close`): en coma flotante 18,4 − 18,2 = 0,19999… < 0,2 y el pool se quedaba con uno de cada dos cuadros.
  - **Mejor toma por la norma AdaFace** (`processor/face_identity.py`). En `shadow` se vectorizan en un solo lote hasta `LPR_FACE_NORM_CANDIDATES` (**10**) recortes y se reordenan por `LPR_FACE_NORM_WEIGHT` (0,7) x norma/norma máxima del paso + 0,3 x calidad barata, **los de la ventana primero** (los del resto del track solo completan); `topk` promedia los 3 primeros de ese orden. Los vectores se reutilizan para comparar y quedan con su recorte. Costo medido en producción: 77-93 ms por recorte con el worker y 140-250 ms con la máquina cargada (10 recortes ≈ 0,9-2,5 s, dentro del presupuesto de 3 s; si se excede el paso sale sin `identity`). La norma sale de la segunda salida del modelo o de la norma de la primera antes de normalizar; si la primera salida ya es unitaria no hay norma (`null`) y se vectorizan solo K. Con la galería vacía no se vectoriza nada.
  - **Medición sobre grabaciones reales (2026-12-16, cámara Acceso HD, 8 clips y 12 pasos con la galería real).** Con la regla anterior (ventana como límite, separación 0,25 s, 8 candidatos) un residente identificado quedaba en 0,479 de puntaje y margen 0,429; con lo de arriba sube a **0,547 / 0,476**, y el puntaje más alto de quien no fue identificado queda en 0,268 (umbral 0,35). La mayor parte de la mejora viene de la separación (0,25 s salta un cuadro de cada dos a 5 fps: 0,547 → 0,464 con 0,25). Se midieron y **descartaron**: peso de la norma 0,8 o 1,0 (baja a otro residente identificado de 0,434 a 0,400), descartar recortes con norma < 0,8 x máxima (sin efecto), ordenar por la norma sin preferir la ventana (trae recortes de 3-17 s antes del cruce, posiblemente de otra persona), bajar `LPR_FACE_MIN_QUALITY` de 0,25 a 0,10-0,20 (más candidatos sin cambiar ningún resultado: el pool chico venía de la separación) y agrandar la entrada de SCRFD de 640 a 960 (la región de cabeza ya se escala x1,2-2,9 al letterbox de 640; a 960 detectó MENOS rostros, 19-72 vs 23-82, y costó 2,2 veces más, 510-580 ms por llamada).
  - **Agregación** `LPR_FACE_AGGREGATION`: `topk` (**por defecto**: por persona, promedio de la similitud de los `LPR_FACE_TOPK` (3) mejores recortes por calidad; score = ese promedio, margen contra la segunda persona, `votes` = cuántos de esos K tienen ese top-1, sin regla de mayoría), `vote` (mayoría estricta + medias, lo anterior) y `mean` (promedio de vectores ponderado por calidad, renormalizado, comparado una vez). Motivo del cambio: con verdad conocida, la media de 5 recortes + mayoría dio 0,07 y 0,36 y el mejor recorte solo 0,41 y 0,48.
  - **Detalle de auditoría al backend.** El paso lleva `face_shots` (<= 5 recortes alineados 112x112 JPEG q90 con `quality`, `det_score`, `norm`|null y `dt` respecto del cruce, mejor primero) e `identity.aggregation` / `identity.crops` (`{top1_user_id, top1, top2}` por recorte, alineado con `face_shots`, sin vectores). `LPR_FACE_SEND_AUDIT_DETAIL=false` lo apaga; `LPR_FACE_AUDIT_CROP_USER_IDS=false` manda `top1_user_id: null` (por defecto viaja el vecino más cercano aunque la persona no se identifique, para calibrar). Un backend anterior que responda 400 recibe el paso de nuevo sin ese detalle, luego sin `identity`, etc.
- **Galería.** `GET /workers/face-gallery?model=<model_id>&version=<conocida>` con la API key de servicio; responde `unchanged` o las personas con sus vectores (base64 de 512 float32). Cada vector se valida (2048 bytes, finitos, norma ≈ 1; el inválido se descarta y la persona sin vectores también) y el `model` debe coincidir con el local (si no, galería vacía y un aviso). Vive **solo en memoria** (`FaceGallery`, identidad = `userId`); nunca se escribe a disco ni se registra un vector o un `userId` (los logs dicen cuántas personas y la versión). **Un único hilo por proceso** la refresca cada `LPR_FACE_GALLERY_REFETCH_SECONDS` (60, mínimo 15) y solo mientras alguna cámara esté en `shadow`; sin cámaras en `shadow` se detiene y la suelta. El mismo hilo precarga el embedder para que el primer paso no gaste su presupuesto leyendo pesos. Si un pedido falla se conserva la galería anterior hasta `LPR_FACE_GALLERY_MAX_AGE_SECONDS` (900; nunca menos de 2 intervalos + el timeout): pasado ese tiempo sin refrescar **se vacía** (falla cerrado: no se sigue comparando contra personas que pudieron revocar) y los pasos salen sin `identity` hasta tener una galería vigente.
- **Medir con `face_replay`.** `python -m lpr.tools.face_replay --clips ... --out ... --gallery-vectors people.json --truth truth.json` (con `--pipeline new --zone-file ... --passage-line ...` corre el camino en vivo de `shadow`: asociación por cabeza, identidad canónica, pool, selección al enviar el paso, orden por norma y `topk`; una línea por paso): `people.json` tiene la forma de `people` del endpoint (vectores reales de enrolamiento, mismo modelo) y `--gallery` de carpetas sigue disponible (se pueden combinar); `truth.json` es `{"<clip>#<track_id>": "<userId>" | "unknown"}`. `summary.txt` agrega, por cada persona etiquetada, acierto / confusión / no identificada (o rechazo correcto / falso aceptado para extraños), los totales y una tabla de barrido umbral (0,15–0,60) × margen (0–0,15) con correctos, falsos aceptados y rechazados, calculada de los valores crudos del 1:N. `tracks.jsonl` no lleva vectores (salvo `--dump-vectors`) ni el candidato de quien no se identificó (salvo `--dump-candidates`). Todo se escribe bajo `--out`; los datos son biométricos: fuera del control de versiones y se borran al terminar.

### Interlock del portón (zona `gate-safety`)
La hoja del portón vehicular corre hacia la puerta peatonal. Un tercer tipo de zona (`type: 'gate-safety'`, polígono normalizado como los demás) marca esa puerta en la cámara que la ve. El interlock queda configurado por la sola existencia de la zona: apagar el Guardián de esa cámara (o desactivarla) NO lo apaga, solo deja la señal vencida (`GATE_SAFETY_ON_NO_SIGNAL`); hay que borrar la zona. Contrato completo: `contracts/gate-safety.json`.

- **Nunca emite anomalías:** la zona no cuenta como "zona configurada" para el merodeo histórico ni se evalúa en `_evaluate`; una cámara con solo esta zona se comporta (anomalías y máscara de movimiento) como una sin zonas.
- **Presencia en vivo** (`lpr/processor/gate_safety.py`): por cuadro con inferencia, "ocupada" si cualquier persona toca la zona (pies o centro dentro, o ≥ `LPR_GATE_SAFETY_MIN_OVERLAP` = 15 % de la caja dentro), contando desde la primera detección (cajas sin id de track incluidas). Pasar a ocupada es inmediato; pasar a libre exige `LPR_GATE_SAFETY_CLEAR_SECONDS` (2 s) sostenidos con inferencia corriendo y sin personas.
- **Sin ceguera por quietud:** mientras la puerta no esté confirmada libre (ocupada, confirmando o recién arrancada) YOLO corre aunque MOG2 no vea movimiento. El movimiento dentro de la puerta también despierta al detector cuando hay zonas de anomalías que restringen la máscara. La cámara muestrea a ≥ `LPR_GATE_SAFETY_FPS` (2).
- **Reporte** (`POST /gate-safety/presence`): hilo de fondo (un casillero, nada se encola, timeouts de 1,5/2 s, sin reintentos), inmediato en cada cambio y latido de ~1 s. Sin cuadros procesados no hay latido: el backend ve la señal vencida. Tras una reconexión o un hueco > 5 s sin cuadros (o un cuadro idéntico > 4 s) la puerta vuelve a "sin confirmar" y se re-confirma con inferencia real durante todo el intervalo.
- **Backend** (`backend/src/gate-safety/`): estado en memoria por condominio y cámara; `GateSafetyService.openWhenClear` retiene SOLO la apertura automática por patente (`DetectionsService`) hasta `GATE_SAFETY_MAX_HOLD_MS` (30 s), sin bloquear la respuesta al worker. Sin zona en el condominio, el portón abre como siempre. Sin señal (`GATE_SAFETY_STALE_MS`, 5 s) manda `GATE_SAFETY_ON_NO_SIGNAL` (`block` por defecto). Cada retención deja auditoría (`DoorOpenHold`) y el `reason` del intento. **Las aperturas de una persona nunca esperan:** aprobar un paso pendiente (`lpr-approval`) y el botón manual abren de inmediato; la interfaz consulta `GET /api/v1/gate-safety/status` (`{status}` crudo, permisos `detections.approve` o `access.manual-open`) para avisar antes, y el backend anota el estado (`gate.gateSafety` / `gateSafety` en la respuesta, `gateSafetyStatus` en la auditoría y, al aprobar con persona o sin señal, el sufijo "Apertura con aviso: …" en el `reason`).

### Captura y rendimiento
- **Gating con retención:** si hubo personas en los últimos ~10 s, YOLO corre aunque MOG2 no vea movimiento; una persona quieta se funde con el fondo y antes dejaba ciego al merodeo.
- **Zonas en un hilo de fondo** (daemon que refresca cada `LPR_ZONES_REFETCH_SECONDS`, mínimo 5 s, y reemplaza la lista de forma atómica): la captura nunca espera al backend.
- **Modelo local** `lpr/yolo11n.pt` (sin descarga en runtime; si falta, el worker termina para que el supervisor reintente) y `device` desde `LPR_DEVICE`. Corre sobre el runtime NCNN/torch de arriba, con `LPR_GUARDIAN_IMGSZ` (960) y sus propios hilos (`LPR_GUARDIAN_INFERENCE_THREADS`, 1).
- **MOG2 sobre un cuadro reducido:** la compuerta de movimiento trabaja con el cuadro escalado a ≤ 640 px de ancho (`MOTION_MAX_WIDTH`); el umbral de píxeles (`DEFAULT_MOTION_PIXELS`, 150 a resolución nativa) y las zonas se escalan con el área. Con un cuadro de ≤ 640 px de ancho no cambia nada.
- **Sin evidencia en disco ni subida desde el worker:** el frame viaja en base64 en el POST y el backend lo guarda en R2 (ver [Evidencia fotográfica](#evidencia-fotográfica-hd-en-r2)).
- **Heartbeat** cada 30 s en el log: fps de captura, inferencias por segundo, ms promedio por inferencia, device real, tracks activos, zonas y si está habilitado.

### Backend: ingesta, IA y revisión
- `POST /anomalies` (API key de servicio): `anomalyType` solo `intrusion` o `loitering`. Guarda con `aiStatus='pending'` (o `skipped` sin foto, sin `OPENAI_API_KEY`, con 3 análisis ya en vuelo o con el presupuesto del condominio agotado), emite `security:anomaly_highlight` y responde 201 **sin esperar a la IA**.
- El análisis corre en segundo plano (timeout de 20 s), actualiza `suspicionLevel`, `aiReasoning`, `aiFalsePositive` y `aiStatus` (`done`/`failed`) y emite `security:anomaly_updated`. Un barrido marca `failed` los `pending` de más de 5 min (el proceso murió a medias).
- **Presupuesto de IA por condominio** (en memoria del proceso): `AI_VISION_RATE_PER_MINUTE` (default 10) y `AI_VISION_DAILY_CAP` (default 300, día UTC).
- `GET /anomalies` devuelve `{items,total}` sin foto, con filtros `status`, `type`, `cameraId` y paginación (`limit` ≤ 100, `offset`). `GET /anomalies/:id` trae la foto y `resolvedByName`.
- `PATCH /anomalies/:id/status` (permiso `anomalies.resolve`: Administrador y Conserje) cambia `status` a `reviewed`, `dismissed`, `false_alarm` o `open`, con una nota opcional de hasta 500 caracteres. La auditoría guarda `{status, previousStatus}`, sin la nota.

### Replay y verdad terreno
```
python -m lpr.tools.guardian_replay --clips lpr/eval-data/guardian --gt lpr/eval-data/guardian-gt.csv \
    --fps 1 --imgsz 960 --device cuda:0 --zone-file zonas.json --label despues
python -m lpr.tools.guardian_replay ... --rules legacy --label antes   # línea base: reglas de main
```
- Verdad terreno: CSV UTF-8 con encabezado `clip,t_inicio_s,t_fin_s,evento,zona,personas`. `evento` es `intrusion`, `loitering` o `ninguno` (ventana en que **no** debe haber alerta); `personas` es cuántas protagonizan el evento (una alerta por persona es lo ideal, las demás cuentan como duplicadas).
- Reporta aciertos, falsas alarmas, omitidos, alertas duplicadas por persona, latencia de detección y ms por inferencia con el device. `--rules legacy` reproduce las reglas anteriores para la comparación antes/después; `--margin` da tolerancia en segundos alrededor de cada ventana.
- Los clips muestran personas: viven fuera del repo (`lpr/eval-data/` está en `.gitignore`) y el replay no guarda imágenes ([privacidad §7.2](privacidad-ley-21719.md)).
- **Estado de la medición:** aún no hay verdad terreno etiquetada, así que **no hay cifras de precisión del Guardián**. La Fase 0 del plan (grabar Acceso y Exterior, etiquetar, correr antes/después) es lo que las producirá.

### Orden de despliegue (importante)
1. **Desplegar el worker nuevo antes, o junto con, el backend.** El backend nuevo guarda y entrega las zonas en el formato `{points,type,loiterSeconds}`; un **worker viejo no lo entiende** (espera una lista de polígonos) y dejaría de ver las zonas.
2. Aplicar la migración `1791610000000-AnomalyReviewAndAiStatus` (columnas de revisión e IA; las filas existentes quedan `open` y con `aiStatus` NULL) y reiniciar el backend: el permiso `anomalies.resolve` se sincroniza al arrancar.
3. **Las cámaras con zonas legacy pierden el merodeo** hasta que alguien marque una zona como **Merodeo** en el editor: al normalizarse todas pasan a `intrusion`, y con zonas configuradas pero ninguna de merodeo no hay merodeo. Las cámaras **sin zonas** conservan el merodeo de cuadro completo.
4. **Fotos en R2 (cambio posterior): el orden es el INVERSO, backend primero.** El worker nuevo manda `meta.full_frame_jpeg_b64` y fotos HD de hasta 3.000.000 caracteres; un backend sin actualizar las rechaza con 400 (el cliente degrada y reenvía sin foto, pero se pierde la evidencia). Ver [Evidencia fotográfica](#evidencia-fotográfica-hd-en-r2).

## Enrolamiento facial: `POST /face/analyze` (manager del LPR)
Analiza **una** foto de enrolamiento (selfie) para una pose pedida y devuelve, si la acepta, el vector AdaFace de 512 floats y el recorte alineado. No guarda nada en disco ni registra la imagen, el vector o el recorte (solo una línea por petición: pose pedida, resultado, motivo, pose medida y duración). Código: `lpr/face/enroll.py` (análisis puro), `enroll_service.py` (modelos), `enroll_request.py` (validación) y el endpoint en `lpr/api/manager.py`.

- **Auth:** mismo secreto que el resto del manager (`WORKER_MANAGER_SECRET`): 401 sin él, 403 si es incorrecto.
- **Cuerpo:** `{ "image_b64": "<JPEG en base64 estándar>", "expected_pose": "front|left|right|down|up" }`. Se valida antes de decodificar: tamaño (`LPR_FACE_ENROLL_MAX_IMAGE_BYTES`, default 2.200.000 bytes decodificados, por encima de los 2 MiB = 2.097.152 que acepta el backend; el tope del cuerpo HTTP se deriva de él con holgura para el base64 y el JSON), alfabeto base64 y firma JPEG; las dimensiones se leen del marcador SOF del JPEG (lado mayor ≤ 4096 px y ≤ 8 Mpx; una foto de 12 Mpx se rechaza con 413 y el cliente debe reducirla) antes de decodificar un solo píxel. **La imagen se decodifica con Pillow, no con `cv2.imdecode`:** el OpenCV fijado (4.11.0) tiene CVE-2025-53644 (escritura en el heap al leer un JPEG manipulado) y 4.12 exige numpy 2, incompatible con ultralytics; OpenCV solo ve arreglos ya decodificados o codifica el recorte de salida. Pillow reduce al decodificar (`draft`) hasta un lado mayor de 1600 px y aplica la orientación EXIF (la imagen llega derecha y **sin espejar**). Errores: 400 (cuerpo inválido, no es JPEG, no decodifica), 413 (demasiado grande o de dimensiones excesivas), 429 `{"detail":"face analysis busy"}` (sin cupo), 503 `{"detail":"face analysis timed out"}` (esperó demasiado o agotó su plazo) y 503 `{"detail":"face models unavailable"}` (sin pesos).
- **Admisión y plazos:** `LPR_FACE_ENROLL_MAX_CONCURRENT` (default 1) análisis a la vez y `LPR_FACE_ENROLL_MAX_QUEUE` (default 2) peticiones esperando turno; la siguiente recibe 429 de inmediato (sin decodificar nada; el cliente reintenta más tarde). La decodificación ocurre dentro del turno. La espera por el turno y por el candado del servicio se acota con `LPR_FACE_ENROLL_WAIT_SECONDS` (15 s, 503 al vencer) y toda la petición tiene un plazo propio de `LPR_FACE_ENROLL_REQUEST_BUDGET_SECONDS` (25 s desde que llega; no hay cabecera de plazo): si vence antes de analizar, se descarta sin analizar (503). El timeout HTTP del backend debe ser mayor que 25 s. Pocas peticiones simultáneas nunca impiden que `/status` y `register-camera` respondan.
- **Respuesta 200:** `accepted`, `reason`, `expected_pose`, `detected_pose` (`front|left|right|down|up|other|null`), `yaw`, `pitch`, `face_px` (distancia entre ojos en px), `quality` (0..1), `embedding_b64` (512 float32 little-endian = 2048 bytes, norma 1; solo si se aceptó), `aligned_jpeg_b64` (112×112, calidad 92; solo si se aceptó) y `model` (p. ej. `scrfd_10g+adaface_ir101_webface12m`, derivado de los nombres de los pesos; máx. 64 caracteres: si se pasa, se trunca y termina en `~` + 8 hex de un hash). Una foto rechazada es un 200 con `accepted:false`.
- **Convención izquierda/derecha:** la imagen llega **sin espejar**, tal como la ve la cámara. `left`/`right` son la izquierda/derecha **de la persona**: si gira la cabeza hacia su izquierda, la nariz se desplaza hacia la derecha de la imagen (`yaw > 0`). `down` = mirar hacia abajo (la punta de la nariz baja y se acerca a la boca: `pitch > 0`); `up` = mirar hacia arriba (`pitch < 0`). Un frontend con vista previa en espejo debe enviar el cuadro sin espejar.
- **Motivos de rechazo** (se evalúan en este orden): `no_face`, `multiple_faces` (un segundo rostro con ≥ 40 % del área del mayor), `face_too_small` (escala del rostro < 60 px), `blurry` (varianza del Laplaciano del recorte < 40), `wrong_pose` (la pose medida no es la pedida; incluye la zona muerta y el perfil total como `other`), `low_quality` (score del detector < 0.70).
- **Umbrales sin calibrar:** son estimaciones (constantes con nombre al inicio de `enroll.py`), no se midieron con fotos reales de enrolamiento. Cada medida se devuelve aunque se rechace, para poder calibrarlos.
- **`POST /face/embed-aligned`** (mismo secreto, misma admisión/cola/plazos y mismo candado de modelos que `/face/analyze`): recibe `{"crops_b64": [<JPEG 112x112 en base64>, ...] (1..10, <= 64 KB c/u), "degrade"?: bool, "degrade_options"?: {"interocular_px": [15..22], "jpeg_quality": [30..45]}}` y devuelve `{"model": str, "results": [{"embedding_b64": <512 float32 LE>, "norm": float|null, "model": str, "derived"?: [{"kind": "ds15", "embedding_b64": ..., "norm": ...}]}]}`. No detecta ni alinea; cada recorte se decodifica con Pillow y debe medir exactamente 112x112 (400). Con `degrade` agrega hasta 3 variantes por recorte (por defecto `ds15`, `ds18`, `jpeg40`: reducción a interocular 15/18/22 px y vuelta a 112, JPEG 30-45). Errores: 400, 413 (más de 10 o demasiado grande), 429 `face analysis busy`, 503 `face analysis timed out` / `face models unavailable`.
- **Modelos:** se cargan en la primera petición (mismos pesos e hilos que el módulo de rostro: `LPR_FACE_MODELS_DIR`, `LPR_FACE_THREADS`), se comparten y se liberan tras `LPR_FACE_ENROLL_IDLE_SECONDS` (default 300) sin uso. Un fallo de carga no se cachea para siempre: se reintenta en la petición siguiente pasados 30 s, así que montar los pesos después **no** exige reiniciar el manager. Los análisis se serializan con un candado propio y no bloquean `register-camera` ni `status`. **Primera foto tras el reposo:** la carga de los modelos tarda (la duración queda en el log: `face models loaded in N ms`), así que esa petición puede tardar más o responder 503 `face analysis timed out`/429 `face analysis busy` si otras esperan detrás; la carga **no se aborta ni se repite**: termina en segundo plano y queda disponible para la siguiente, por lo que el cliente debe reintentar.

## Evidencia fotográfica (HD, en R2)

Regla del proyecto: **ninguna imagen o archivo que genere el sistema queda en disco, en la base de datos ni en Cloudinary**; todo va a un bucket **privado** de Cloudflare R2 y toda foto de evidencia se guarda en **HD**. Contrato compartido con el backend y el frontend: `contracts/media-storage.json`.

**El worker no escribe evidencia a disco y no sube nada a ningún almacenamiento ni tiene credenciales.** Envía las fotos en base64 dentro del POST de ingesta (como siempre) y **el backend es el único que habla con R2** (las credenciales viven solo allí).

| Evento | POST | Imágenes que lleva el worker |
|---|---|---|
| Patente (LPR) | `POST /detections/plates` | `meta.snapshot_jpeg_b64` = recorte de la patente, tal cual sale del cuadro (sin reescalar); `meta.full_frame_jpeg_b64` = **cuadro completo anotado** (caja + etiqueta de la mejor lectura). Ya **no** se envía `full_frame_path`. |
| Anomalía (intrusión / merodeo) | `POST /anomalies` | `meta.snapshot_jpeg_b64` = cuadro completo con la caja |
| Paso peatonal | `POST /pedestrian-passages` | `snapshot_jpeg_b64` = cuadro completo con la caja |

- **Calidad y resolución:** JPEG calidad **90** (`LPR_EVIDENCE_JPEG_QUALITY`, 50–100) y **resolución nativa del cuadro** en los cuatro casos; no se reduce ni recomprime para ahorrar espacio (antes: q70 en anomalías y pasos, q80 en el recorte).
- **Resguardo de tamaño compartido** (`encode_evidence_b64` en `lpr/utils/images.py`, el mismo código para los cuatro tipos de imagen): el backend rechaza con 400 una imagen de más de 3.000.000 caracteres de base64 (el worker usa 2.900.000, `MAX_IMAGE_B64_CHARS`) y un 400 no se reintenta. Si no cabe: 1) baja la calidad (85, 80, 75, 70) **sin tocar la resolución**; 2) solo si aun así no cabe, reduce la resolución; 3) si tampoco, el registro sale **sin foto**. Nunca se pierde el registro por la foto.
- **Una codificación por emisión:** el cuadro completo de una patente se copia una vez (para dibujar la caja) y se codifica en JPEG una vez; la emisión sigue corriendo en el hilo de inferencia, como antes. `LPR_INCLUDE_SNAPSHOT=false` sigue significando **sin imágenes** (ni el recorte ni el cuadro).
- **Compatibilidad con un backend sin actualizar:** valida `meta` con `forbidNonWhitelisted`, así que **rechaza con 400 la clave nueva `meta.full_frame_jpeg_b64`** (y las fotos sobre sus topes viejos). El cliente (`lpr/api/client.py`) degrada solo: ante un 400/413 con imágenes reintenta **una vez sin el cuadro completo** y, si aún se rechaza, sin el recorte; avisa **una vez** en WARNING. Lo mismo, sin su foto, para anomalías y pasos. Aun así el orden correcto es desplegar el **backend primero**.
- **Archivos viejos del volumen `lpr-detections`:** versiones anteriores dejaron ahí el JPG de cada detección, un `.json` con la patente **en claro** y crops. Nadie los lee. El manager **los borra una vez al arrancar** (`lpr/utils/legacy_evidence.py`, en un hilo de fondo: `.jpg`, `.jpeg`, `.png` y `.json` bajo `LPR_DETECTIONS_DIR`, recursivo; los directorios y otros archivos no se tocan) y deja una línea en el log con el conteo. Ya no hay retención por antigüedad/tamaño porque el worker no escribe nada.
- **Settings:** nuevo `LPR_EVIDENCE_JPEG_QUALITY`. `LPR_DETECTIONS_DIR` solo sirve para esa limpieza. Quedan **obsoletos y sin efecto** `CLOUDINARY_*`, `LPR_SAVE_CROPS_DIR`, `LPR_SAVE_FRAMES_DIR` y `LPR_RETENTION_*` (siguen declarados porque `Settings` rechaza variables extra de un `.env` existente; se quitan de los `.env` y luego del código). Se retiró `lpr/storage/` (Cloudinary y escritura a disco).
- **Herramientas manuales:** `lpr/tools/replay_eval.py --save-evidence <carpeta>` y similares siguen escribiendo donde el operador indique (uso de desarrollo; no son el worker).
- **Costo:** el body del POST pasa de decenas de KB a ~0,5–1 MB por patente (1080p, q90), y a varios MB en 4K; el POST sigue siendo síncrono en el hilo de la emisión, así que un enlace de subida lento alarga cada emisión.

## Fuentes clave (2025–2026)
- YOLO26: arXiv 2509.25164, docs.ultralytics.com/models/yolo26, anuncio 14-ene-2026.
- RPi5 runtimes: docs.ultralytics.com/guides/raspberry-pi.
- INT8: arXiv 2506.09300 (YOLOv4-Tiny), arXiv 2303.05016.
- RF-DETR: arXiv 2511.09554, rfdetr.roboflow.com.
- OCR/ALPR: github.com/ankandrew/fast-plate-ocr, github.com/ankandrew/fast-alpr.
- VLM: roboflow playground (Gemini 2.5 Flash vs GPT-4o mini), MDPI J.Imaging 11(11):400.
- Patentes chilenas: Wikipedia "Vehicle registration plates of Chile".
