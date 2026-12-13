#!/usr/bin/env node
// Corre en `postbuild`: falla si el bundle contiene endpoints de MediaPipe/ML que sacarían datos del sitio o
// cargarían código de un tercero. Es una lista NEGRA a propósito: los bundles traen URLs inocuas (docs, esquemas,
// SVG) y una lista blanca de todos los hosts fallaría siempre. El parche de telemetría
// (build/neutralizeMediapipeTelemetry.ts) debe haber quitado `odml.pa.googleapis.com`; esto lo vigila en el resultado.
//   node scripts/check-dist-hosts.mjs [carpeta]   (por defecto: dist)
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, extname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const FORBIDDEN = ['odml.pa.googleapis.com', 'googleapis.com/v1/log', 'storage.googleapis.com', 'cdn.jsdelivr.net', 'unpkg.com', 'tfhub.dev']
const EXTENSIONS = new Set(['.js', '.mjs', '.html', '.css'])

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const distDir = resolve(root, process.argv[2] ?? 'dist')

function* walk(directory) {
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry)
    if (statSync(path).isDirectory()) yield* walk(path)
    else if (EXTENSIONS.has(extname(entry))) yield path
  }
}

if (!existsSync(distDir)) {
  console.error(`check-dist-hosts: no existe ${distDir} (¿corrió el build?).`)
  process.exit(1)
}

const hits = []
let scanned = 0
for (const file of walk(distDir)) {
  scanned += 1
  const text = readFileSync(file, 'utf8')
  for (const host of FORBIDDEN) {
    if (text.includes(host)) hits.push(`${relative(distDir, file)}: ${host}`)
  }
}

if (scanned === 0) {
  console.error(`check-dist-hosts: ${distDir} no tiene archivos .js/.mjs/.html/.css que revisar.`)
  process.exit(1)
}
if (hits.length > 0) {
  console.error('check-dist-hosts: el build contiene endpoints prohibidos (telemetría o CDN de terceros):')
  for (const hit of hits) console.error(`  - ${hit}`)
  process.exit(1)
}
console.log(`check-dist-hosts: ${scanned} archivos revisados, sin endpoints prohibidos.`)
