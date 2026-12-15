#!/usr/bin/env node
// Prepara, SIN red, lo que necesita la guía de ángulo del registro del rostro (se ejecuta en `prebuild`):
//   - vision_wasm_internal.js / .wasm: se copian desde node_modules (@mediapipe/tasks-vision, versión exacta).
//   - face_landmarker.task: se copia desde vendor/mediapipe/ (versionado en el repo) verificando su SHA-256.
//   - un .gz de cada uno (zlib, nivel 9) para que nginx los sirva con `gzip_static` sin comprimir al vuelo el WASM.
// Todo queda en public/mediapipe/<versión>-<8 primeros hex del SHA-256 del modelo>/. La carpeta lleva el hash para que
// cambiar el modelo cambie la ruta y nadie quede atrapado con el archivo anterior en caché inmutable.
// Esa carpeta se escribe también en src/lib/mediapipeAssets.ts (versionado), que es lo que importa faceLandmarker.ts.
// public/mediapipe/ NO se versiona (está en .gitignore). Si algo no coincide, el script falla y el build se detiene.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

const MODEL_NAME = 'face_landmarker.task'
const MODEL_SHA256 = '64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff'
const MODEL_BYTES = 3_758_596
const WASM_FILES = ['vision_wasm_internal.js', 'vision_wasm_internal.wasm']

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const packageDir = join(root, 'node_modules', '@mediapipe', 'tasks-vision')
const modelSource = join(root, 'vendor', 'mediapipe', MODEL_NAME)
const publicDir = join(root, 'public', 'mediapipe')
const generatedModule = join(root, 'src', 'lib', 'mediapipeAssets.ts')

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

function fail(message) {
  console.error(`prepare-face-assets: ${message}`)
  process.exit(1)
}

// La versión que se aloja es la que fija package.json (exacta, sin ^ ni ~) y debe ser la instalada: el JS y el WASM del paquete van de la mano.
const pinned = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).dependencies?.['@mediapipe/tasks-vision']
if (typeof pinned !== 'string' || !/^\d+\.\d+\.\d+$/.test(pinned)) fail(`@mediapipe/tasks-vision debe fijarse en una versión exacta en package.json (hoy: ${pinned}).`)
let installed
try {
  installed = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')).version
} catch {
  fail('no está instalado @mediapipe/tasks-vision (corre `npm ci`).')
}
if (installed !== pinned) fail(`@mediapipe/tasks-vision ${installed} instalado, pero package.json fija ${pinned} (corre \`npm ci\`).`)
if (pinned !== '1.4.0') fail(`el modelo versionado en vendor/ se verificó con @mediapipe/tasks-vision 1.4.0; con ${pinned} hay que verificar el modelo y actualizar este script.`)

if (!existsSync(modelSource)) fail(`falta ${modelSource} (el modelo se versiona en el repo; ver vendor/mediapipe/LICENSE-NOTICE.md).`)
const model = readFileSync(modelSource)
const digest = sha256(model)
if (digest !== MODEL_SHA256) fail(`el SHA-256 de ${modelSource} no coincide (esperado ${MODEL_SHA256}, encontrado ${digest}).`)
if (model.length !== MODEL_BYTES) fail(`${modelSource} pesa ${model.length} bytes y se esperaban ${MODEL_BYTES}.`)

const folder = `${pinned}-${digest.slice(0, 8)}`
const outDir = join(publicDir, folder)

// Lo generado en cada build: se descarta cualquier carpeta de una versión o modelo anterior para que no se despliegue.
if (existsSync(publicDir)) {
  for (const entry of readdirSync(publicDir)) {
    if (entry !== folder) rmSync(join(publicDir, entry), { recursive: true, force: true })
  }
}
mkdirSync(outDir, { recursive: true })

const written = []
function emit(name, buffer) {
  writeFileSync(join(outDir, name), buffer)
  const compressed = gzipSync(buffer, { level: 9 })
  writeFileSync(join(outDir, `${name}.gz`), compressed)
  written.push([name, buffer.length, compressed.length])
}

for (const name of WASM_FILES) {
  const from = join(packageDir, 'wasm', name)
  if (!existsSync(from)) fail(`falta ${from}`)
  emit(name, readFileSync(from))
}
emit(MODEL_NAME, model)

const generated = `// Generado por scripts/prepare-face-assets.mjs en cada build (prebuild): no se edita a mano.
// La carpeta lleva el hash del modelo; un test (mediapipeAssets.test.ts) verifica que coincide con el modelo versionado.
export const MEDIAPIPE_VERSION = '${pinned}'
export const MEDIAPIPE_ASSETS_FOLDER = '${folder}'
`
if (!existsSync(generatedModule) || readFileSync(generatedModule, 'utf8') !== generated) writeFileSync(generatedModule, generated)

console.log(`prepare-face-assets: public/mediapipe/${folder}/`)
for (const [name, size, gzipSize] of written) {
  const onDisk = statSync(join(outDir, name)).size
  console.log(`prepare-face-assets:   ${name} ${onDisk} bytes (gzip ${gzipSize})`)
}
