/** Ancla de la sección "Reconocimiento en el acceso" de Mi perfil: `/my-profile#reconocimiento` la abre directo. */
export const PROFILE_FACE_HASH = '#reconocimiento'
export const FACE_PROFILE_ROUTE = `/my-profile${PROFILE_FACE_HASH}`

const MONTHS_FORMAT = new Intl.DateTimeFormat('es-CL', { day: 'numeric', month: 'long', timeZone: 'America/Santiago' })
const FULL_FORMAT = new Intl.DateTimeFormat('es-CL', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'America/Santiago' })
const DAY_KEY = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'America/Santiago' })

function parse(iso: string | null | undefined): Date | null {
  if (!iso) return null
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? null : date
}

/** "10 de diciembre de 2026", o `null` si la fecha no se puede leer. */
export function formatFullDate(iso: string | null | undefined): string | null {
  const date = parse(iso)
  return date ? FULL_FORMAT.format(date) : null
}

const SHORT_FORMAT = new Intl.DateTimeFormat('es-CL', { day: 'numeric', month: 'short', timeZone: 'America/Santiago' })

/** "hoy" o "el 10 dic" (hora de Chile): cabe en una línea en filas angostas. `null` si la fecha no se puede leer. */
export function formatSavedShort(iso: string | null | undefined, now: Date = new Date()): string | null {
  const date = parse(iso)
  if (!date) return null
  return DAY_KEY.format(date) === DAY_KEY.format(now) ? 'hoy' : `el ${SHORT_FORMAT.format(date).replace(/\./g, '')}`
}

/** "hoy" o "el 10 de diciembre" (hora de Chile), o `null` si la fecha no se puede leer. */
export function formatSavedOn(iso: string | null | undefined, now: Date = new Date()): string | null {
  const date = parse(iso)
  if (!date) return null
  return DAY_KEY.format(date) === DAY_KEY.format(now) ? 'hoy' : `el ${MONTHS_FORMAT.format(date)}`
}
