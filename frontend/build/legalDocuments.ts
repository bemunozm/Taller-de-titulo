import { readFileSync } from 'node:fs'
import type { Plugin } from 'vite'
import { stripLawyerNotesFromSource } from '../src/legal/markdown/stripNotes'

const DOCUMENT = /\/src\/legal\/documents\/[^/?]+\.md\?raw$/

/**
 * Los textos legales se importan con `?raw` y viajarían tal cual al navegador, notas internas incluidas. Este
 * plugin responde esos imports con el Markdown ya sin las notas para revisión legal (la misma función que usa el
 * parser), en build, en dev y bajo vitest. `scripts/check-dist-legal.mjs` verifica el resultado en `dist`.
 */
export function stripLegalNotesPlugin(): Plugin {
  return {
    name: 'vigilia-strip-legal-notes',
    enforce: 'pre',
    load(id) {
      const path = id.replaceAll('\\', '/')
      if (!DOCUMENT.test(path)) return null
      const file = path.slice(0, path.indexOf('?'))
      this.addWatchFile(file)
      return `export default ${JSON.stringify(stripLawyerNotesFromSource(readFileSync(file, 'utf8')))}`
    },
  }
}

/** Datos que la página pública de la política necesita para no mostrar "Por completar" (ver `legalConfig.ts`). */
const REQUIRED: ReadonlyArray<{ key: string; fallbackEnv?: string }> = [
  { key: 'COMUNIDAD_NOMBRE', fallbackEnv: 'VITE_PRIVACY_CONTROLLER_NAME' },
  { key: 'COMUNIDAD_RUT' },
  { key: 'CORREO_PRIVACIDAD', fallbackEnv: 'VITE_PRIVACY_CONTACT_EMAIL' },
  { key: 'OPERADOR_RAZON_SOCIAL' },
  { key: 'OPERADOR_RUT' },
]

function parseParties(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string' || raw.trim() === '') return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function hasText(value: unknown): boolean {
  return typeof value === 'string' && value.trim() !== ''
}

/** Claves obligatorias que el build no trae ni en `VITE_LEGAL_PARTIES` ni en sus variables de respaldo. */
export function missingLegalParties(env: Record<string, unknown>): string[] {
  const parties = parseParties(env.VITE_LEGAL_PARTIES)
  return REQUIRED.filter(({ key, fallbackEnv }) => !hasText(parties[key]) && !(fallbackEnv && hasText(env[fallbackEnv]))).map(({ key }) => key)
}

/** Aviso de release (no falla el build): las páginas legales públicas saldrían con "Por completar". */
export function legalPartiesWarningPlugin(): Plugin {
  return {
    name: 'vigilia-legal-parties-warning',
    apply: 'build',
    configResolved(config) {
      const missing = missingLegalParties(config.env)
      if (missing.length > 0) {
        console.warn(
          `\n[legal] AVISO: VITE_LEGAL_PARTIES no trae ${missing.join(', ')}. ` +
            "Las páginas legales públicas mostrarán 'Por completar' en esos datos. No detiene el build.\n",
        )
      }
    },
  }
}
