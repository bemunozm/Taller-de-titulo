#!/usr/bin/env node
// Corre en `postbuild`: falla si el bundle contiene alguna nota interna para revisión legal. Esas notas son
// instrucciones para el equipo legal y no deben publicarse; el plugin `vigilia-strip-legal-notes` las quita de los
// `.md`, y esto lo vigila en el resultado (también contra variantes escapadas por el minificador).
//   node scripts/check-dist-legal.mjs [carpeta]   (por defecto: dist)
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, extname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// Una nota del Markdown empieza con `**Nota para revisión legal` (negrita sin escapar). El filtro de respaldo del
// parser también trae la frase, pero dentro de una expresión regular (sin dos asteriscos seguidos), así que no
// coincide: el chequeo busca el texto de una nota real, no el código que las quita.
const PATTERN = /\*\*\s*Nota para revisi(?:ó|\\xf3|\\u00f3|\\xF3|\\u00F3|ó)n legal/i
const EXTENSIONS = new Set(['.js', '.mjs', '.html', '.css', '.json', '.md'])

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
  console.error(`check-dist-legal: no existe ${distDir} (¿corrió el build?).`)
  process.exit(1)
}

let checked = 0
const hits = []
for (const file of walk(distDir)) {
  checked += 1
  if (PATTERN.test(readFileSync(file, 'utf8'))) hits.push(relative(root, file))
}

if (hits.length > 0) {
  console.error('check-dist-legal: el bundle contiene notas internas "Nota para revisión legal":')
  for (const hit of hits) console.error(`  - ${hit}`)
  process.exit(1)
}
console.log(`check-dist-legal: ${checked} archivos revisados, sin notas para revisión legal.`)
