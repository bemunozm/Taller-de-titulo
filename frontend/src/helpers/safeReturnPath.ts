import { POLICY_UPDATE_PATH } from '@/helpers/homePath'

const BASE = 'http://internal.invalid'
const MAX_LENGTH = 2048
/** Rutas a las que no se vuelve: la propia pantalla de la política y las de autenticación. */
const EXCLUDED_PREFIXES: ReadonlyArray<string> = [POLICY_UPDATE_PATH, '/auth']

/**
 * Destino para volver tras aceptar la política: solo una ruta interna de la aplicación (empieza con una sola `/`,
 * sin esquema ni host), nunca una dirección externa ni la propia pantalla de la política. Devuelve `null` si no
 * sirve: quien llama usa entonces el inicio de la persona.
 */
export function safeReturnPath(candidate: unknown): string | null {
  if (typeof candidate !== 'string' || candidate.length === 0 || candidate.length > MAX_LENGTH) return null
  if (!candidate.startsWith('/') || candidate.startsWith('//') || candidate.includes('\\')) return null
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(candidate)) return null

  let parsed: URL
  try {
    parsed = new URL(candidate, BASE)
  } catch {
    return null
  }
  if (parsed.origin !== BASE) return null
  if (parsed.pathname === '/') return null
  if (EXCLUDED_PREFIXES.some((prefix) => parsed.pathname === prefix || parsed.pathname.startsWith(`${prefix}/`))) return null
  return `${parsed.pathname}${parsed.search}${parsed.hash}`
}
