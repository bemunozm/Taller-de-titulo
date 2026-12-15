/** "Ahora no" guardado en este navegador: hasta cuándo no se vuelve a mostrar algo. */

const DAY_MS = 24 * 60 * 60 * 1000

export function isSnoozed(key: string, now: number = Date.now()): boolean {
  try {
    const raw = window.localStorage.getItem(key)
    const until = raw === null ? 0 : Number(raw)
    return Number.isFinite(until) && now < until
  } catch {
    return false
  }
}

export function snoozeForDays(key: string, days: number, now: number = Date.now()): void {
  try {
    window.localStorage.setItem(key, String(now + days * DAY_MS))
  } catch {
    // Sin almacenamiento (modo privado): se muestra de nuevo la próxima vez.
  }
}
