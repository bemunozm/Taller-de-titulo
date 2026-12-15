import type { PushDevice } from '@/types/notificationSettings'

const DAY_MS = 24 * 60 * 60 * 1000

/** Desde cuántos días sin actividad se avisa que el equipo puede haber dejado de recibir avisos. */
export const STALE_DEVICE_DAYS = 30

const PHONE_MARKERS = ['android', 'iphone', 'ipad', 'ios']

/** Si la etiqueta del servidor ("Chrome en Android", "Safari en iPhone") habla de un teléfono o tableta. */
export function isPhoneLabel(label: string): boolean {
  const lower = label.toLowerCase()
  return PHONE_MARKERS.some((marker) => lower.includes(marker))
}

function daysSince(iso: string | null, now: number): number | null {
  if (!iso) return null
  const time = Date.parse(iso)
  if (Number.isNaN(time)) return null
  return Math.max(0, Math.floor((now - time) / DAY_MS))
}

export function isStaleDevice(device: Pick<PushDevice, 'lastSeenAt'>, now: number = Date.now()): boolean {
  const days = daysSince(device.lastSeenAt, now)
  return days !== null && days >= STALE_DEVICE_DAYS
}

/** "activo hoy", "activo ayer", "activo hace 3 días" o, pasado el umbral, "sin actividad hace 40 días". */
export function describeLastActivity(device: Pick<PushDevice, 'lastSeenAt'>, now: number = Date.now()): string {
  const days = daysSince(device.lastSeenAt, now)
  if (days === null) return 'sin actividad registrada'
  if (days >= STALE_DEVICE_DAYS) return `sin actividad hace ${days} días`
  if (days === 0) return 'activo hoy'
  if (days === 1) return 'activo ayer'
  return `activo hace ${days} días`
}

/** El equipo de esta sesión primero; el resto, del más reciente al más antiguo. */
export function sortDevices(devices: readonly PushDevice[]): PushDevice[] {
  const time = (device: PushDevice) => (device.lastSeenAt ? Date.parse(device.lastSeenAt) : 0)
  return [...devices].sort((a, b) => Number(b.current) - Number(a.current) || time(b) - time(a))
}
