/**
 * Reloj del servidor. El servidor manda su hora (`serverNow`) en la lista, el resumen, el detalle y
 * los eventos en vivo de los avisos. Se guarda cuánto se aleja el reloj de este equipo del suyo y se
 * usa en toda cuenta regresiva y en la decisión de "vencido": un celular adelantado o atrasado no
 * debe dar por vencido un aviso vigente ni dejar vivo uno que el servidor ya cerró.
 */

let offsetMs = 0
const listeners = new Set<() => void>()

/** Cambios menores a esto (la latencia de una respuesta) no valen una actualización de pantalla. */
const NOTIFY_THRESHOLD_MS = 1000

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Guarda el desfase con una hora del servidor (ISO). Un valor ausente o inválido se ignora. */
export function syncServerClock(serverNow: unknown, receivedAtMs: number = Date.now()): void {
  if (typeof serverNow !== 'string') return
  const parsed = Date.parse(serverNow)
  if (Number.isNaN(parsed)) return
  const next = parsed - receivedAtMs
  const moved = Math.abs(next - offsetMs) >= NOTIFY_THRESHOLD_MS
  offsetMs = next
  if (moved) listeners.forEach((listener) => listener())
}

/** Lee `serverNow` de una respuesta o evento (cualquier forma) y lo guarda. */
export function syncServerClockFrom(raw: unknown): void {
  if (isRecord(raw)) syncServerClock(raw.serverNow)
}

/** Cuánto se adelanta (+) o atrasa (-) la hora del servidor respecto de este equipo. */
export function getServerOffsetMs(): number {
  return offsetMs
}

/** Ahora, según el servidor (ms). */
export function serverNowMs(): number {
  return Date.now() + offsetMs
}

export function serverNowIso(): string {
  return new Date(serverNowMs()).toISOString()
}

export function subscribeServerClock(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Para pruebas. */
export function resetServerClock(): void {
  offsetMs = 0
  listeners.forEach((listener) => listener())
}
