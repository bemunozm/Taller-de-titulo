/**
 * Navegador y sistema deducidos del `User-Agent`, sin dependencias. El texto viene de
 * un cliente cualquiera: se recorta ANTES de analizarlo y solo se usan búsquedas
 * simples (nada de expresiones con repeticiones anidadas).
 */

const MAX_USER_AGENT_LENGTH = 300

export interface UserAgentSummary {
  browser: string | null
  system: string | null
  /** "Chrome en Windows", "Safari en iPhone"… o `null` si no se reconoce nada. */
  label: string | null
}

/** Marcas de navegador en orden: unas contienen el nombre de otras (Edge y Opera dicen "Chrome"). */
const BROWSERS: ReadonlyArray<readonly [needle: string, name: string]> = [
  ['edg/', 'Edge'],
  ['edga/', 'Edge'],
  ['edgios/', 'Edge'],
  ['opr/', 'Opera'],
  ['samsungbrowser/', 'Samsung Internet'],
  ['firefox/', 'Firefox'],
  ['fxios/', 'Firefox'],
  ['crios/', 'Chrome'],
  ['chrome/', 'Chrome'],
  ['safari/', 'Safari'],
]

/** Sistemas: iOS y Android antes que macOS y Linux (sus textos también los mencionan). */
const SYSTEMS: ReadonlyArray<readonly [needle: string, name: string]> = [
  ['iphone', 'iPhone'],
  ['ipad', 'iPad'],
  ['android', 'Android'],
  ['windows', 'Windows'],
  ['cros', 'ChromeOS'],
  ['mac os x', 'macOS'],
  ['macintosh', 'macOS'],
  ['linux', 'Linux'],
]

/** Programas que hablan con el servidor sin ser un navegador. */
const PROGRAMS: ReadonlyArray<readonly [needle: string, name: string]> = [
  ['okhttp', 'Aplicación'],
  ['dart', 'Aplicación'],
  ['curl/', 'Programa automático'],
  ['axios', 'Programa automático'],
  ['node', 'Programa automático'],
  ['python', 'Programa automático'],
  ['postman', 'Programa automático'],
]

function findName(text: string, table: ReadonlyArray<readonly [string, string]>): string | null {
  for (const [needle, name] of table) {
    if (text.includes(needle)) return name
  }
  return null
}

export function parseUserAgent(raw: string | null | undefined): UserAgentSummary {
  const text = (raw ?? '').slice(0, MAX_USER_AGENT_LENGTH).toLowerCase().trim()
  if (text === '') return { browser: null, system: null, label: null }

  const browser = findName(text, BROWSERS) ?? findName(text, PROGRAMS)
  const system = findName(text, SYSTEMS)
  const label = browser && system ? `${browser} en ${system}` : (browser ?? system)
  return { browser, system, label }
}
