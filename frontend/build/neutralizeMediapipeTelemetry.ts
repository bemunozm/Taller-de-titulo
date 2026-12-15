import type { Plugin } from 'vite'

/**
 * `@mediapipe/tasks-vision` (1.4.0) envía métricas de uso a Google por `fetch` POST a esta URL (al cargar, cada
 * 60 s y al cerrar la página) y no hay opción para desactivarlo. Aunque el cuadro de video nunca sale del equipo,
 * la IP y el user-agent de cada persona que registra su rostro irían a un tercero: el build lo neutraliza.
 */
export const MEDIAPIPE_TELEMETRY_URL = 'https://odml.pa.googleapis.com/v1/log'

/**
 * Destino que no existe: el `fetch` falla (esquema no soportado), el registrador de métricas descarta el envío y la
 * detección no se ve afectada.
 */
export const MEDIAPIPE_TELEMETRY_SINK = 'about:blank'

const PACKAGE_MARKER = '@mediapipe/tasks-vision'
const BUNDLE_MARKER = 'vision_bundle'

/**
 * Reemplaza la URL de la telemetría en el código de `@mediapipe/tasks-vision`. Devuelve `null` si el módulo no es
 * del paquete o no trae la URL. LANZA si el bundle principal (`vision_bundle`) ya no la contiene: una actualización
 * cambió el código y el parche dejó de aplicar, así que el build se detiene en vez de enviar métricas en silencio.
 */
export function neutralizeMediapipeTelemetry(code: string, id: string): string | null {
  const path = id.replaceAll('\\', '/')
  if (!path.includes(PACKAGE_MARKER)) return null
  if (code.includes(MEDIAPIPE_TELEMETRY_URL)) return code.replaceAll(MEDIAPIPE_TELEMETRY_URL, MEDIAPIPE_TELEMETRY_SINK)
  if (path.includes(BUNDLE_MARKER)) {
    throw new Error(
      `neutralize-mediapipe-telemetry: no se encontró ${MEDIAPIPE_TELEMETRY_URL} en ${path}. ` +
        '@mediapipe/tasks-vision cambió: revisa dónde envía la telemetría y actualiza el parche (frontend/build/neutralizeMediapipeTelemetry.ts).',
    )
  }
  return null
}

export function neutralizeMediapipeTelemetryPlugin(): Plugin {
  return {
    name: 'vigilia-neutralize-mediapipe-telemetry',
    apply: 'build',
    enforce: 'pre',
    transform(code, id) {
      const result = neutralizeMediapipeTelemetry(code, id)
      return result === null ? null : { code: result, map: null }
    },
  }
}
