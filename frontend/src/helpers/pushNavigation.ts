import { isKioskRoute } from '@/helpers/kiosk'

/** Ruta de la bandeja de avisos (la construye otra pantalla; aquí solo se enlaza). */
export const NOTIFICATIONS_ROUTE = '/notifications'

/**
 * Ruta interna segura para abrir al tocar un aviso: solo del mismo origen, nunca el kiosko.
 * Devuelve `null` si no lo es (la app ignora el pedido en vez de navegar a cualquier parte).
 */
export function normalizeAppPath(value: unknown, origin: string = window.location.origin): string | null {
  if (typeof value !== 'string') return null
  const path = value.trim()
  if (path === '' || path.length > 512 || path.charAt(0) !== '/' || path.charAt(1) === '/' || path.charAt(1) === '\\') {
    return null
  }
  try {
    const resolved = new URL(path, origin)
    if (resolved.origin !== origin || isKioskRoute(resolved.pathname)) return null
    return `${resolved.pathname}${resolved.search}${resolved.hash}`
  } catch {
    return null
  }
}
