/**
 * Detección de versión nueva: la app abierta compara el id de su build con el de `/version.json`
 * (lo emite el plugin de `vite.config.ts`). Todo es puro salvo `fetchDeployedVersion`.
 */

/** Cada cuánto se consulta mientras la pestaña está visible. */
export const VERSION_CHECK_INTERVAL_MS = 5 * 60_000

/** Tope: nunca más de una consulta por minuto, aunque lleguen varios eventos de foco seguidos. */
export const VERSION_CHECK_MIN_GAP_MS = 60_000

/** Id del build en ejecución; `null` en dev y en tests (no hay `version.json` que comparar). */
export function getBuildVersion(): string | null {
  return typeof __APP_VERSION__ === 'string' && __APP_VERSION__ !== '' ? __APP_VERSION__ : null
}

/** Saca el id de un `version.json`; cualquier otra forma es `null`. */
export function parseVersionPayload(payload: unknown): string | null {
  if (typeof payload !== 'object' || payload === null || !('version' in payload)) return null
  const { version } = payload
  return typeof version === 'string' && version !== '' ? version : null
}

/** Hay versión nueva solo si ambas son conocidas y distintas: ante la duda, no hay. */
export function isNewVersion(current: string | null, deployed: string | null): boolean {
  return current !== null && deployed !== null && current !== deployed
}

/** `true` si ya pasó el tiempo mínimo desde la última consulta (o no hubo ninguna). */
export function shouldCheckVersion(lastCheckAt: number | null, now: number, minGapMs: number = VERSION_CHECK_MIN_GAP_MS): boolean {
  return lastCheckAt === null || now - lastCheckAt >= minGapMs
}

/** Recargar al cambiar de ruta solo si hay versión nueva y cambió el `pathname` (no la query). */
export function shouldReloadOnNavigation(previousPathname: string, pathname: string, hasNewVersion: boolean): boolean {
  return hasNewVersion && previousPathname !== pathname
}

/**
 * Id del build desplegado, o `null` si no se pudo saber (sin red, 404, JSON inválido): un error
 * nunca debe parecer una versión nueva.
 */
export async function fetchDeployedVersion(): Promise<string | null> {
  try {
    const response = await fetch('/version.json', { cache: 'no-store' })
    if (!response.ok) return null
    return parseVersionPayload(await response.json())
  } catch {
    return null
  }
}
