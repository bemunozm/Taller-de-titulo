# MediaPipe Face Landmarker: modelo versionado

Archivo: `face_landmarker.task` (modelo de la guía de ángulo del registro del rostro, ejecutado en el navegador).

| Dato | Valor |
| --- | --- |
| Origen exacto | https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task |
| Variante | `float16`, versión `1` del almacén oficial de modelos de MediaPipe |
| Paquete que lo carga | `@mediapipe/tasks-vision` 1.4.0 (exacta, ver `package.json`) |
| Descargado | 2026-12-13 |
| Tamaño | 3.758.596 bytes |
| SHA-256 | `64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff` |
| Licencia | Apache License 2.0, https://www.apache.org/licenses/LICENSE-2.0 |
| Documentación | https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker |

El texto de la licencia Apache-2.0 y el aviso (`NOTICE`) del paquete que carga el modelo vienen en
`node_modules/@mediapipe/tasks-vision/LICENSE` y `NOTICE`.

## Cómo se usa

- `npm run prepare:face-assets` (se ejecuta en `prebuild`) NO usa la red: verifica el SHA-256 de este archivo y lo copia a
  `public/mediapipe/<versión>-<8 primeros hex del SHA-256>/`, junto con el WASM de `node_modules`. Si el hash no coincide, el build falla.
- Cambiar el modelo implica cambiar el SHA-256 esperado en `scripts/prepare-face-assets.mjs`; la carpeta de salida cambia
  de nombre y los navegadores no quedan atrapados con el archivo anterior en caché inmutable.

## Privacidad

El modelo y el WASM se sirven desde este mismo sitio y la detección corre en el navegador: el cuadro de video no sale del
equipo. El paquete trae telemetría hacia Google que el build neutraliza (`build/neutralizeMediapipeTelemetry.ts`) y vigila
(`scripts/check-dist-hosts.mjs`); ver `docs/modulos/biometria.md`.
