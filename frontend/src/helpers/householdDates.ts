const LONG_DATE = new Intl.DateTimeFormat('es-CL', { day: 'numeric', month: 'long', year: 'numeric' })
const SHORT_DATE = new Intl.DateTimeFormat('es-CL', { day: 'numeric', month: 'short', year: 'numeric' })
const MONTH_YEAR = new Intl.DateTimeFormat('es-CL', { month: 'long', year: 'numeric' })
const DAY_MONTH = new Intl.DateTimeFormat('es-CL', { day: 'numeric', month: 'long' })

function parse(value: string): Date | null {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** "12 de marzo de 2024"; `null` si la fecha no es válida. */
export function formatLongDate(value: string | null | undefined): string | null {
  const date = value ? parse(value) : null
  return date ? LONG_DATE.format(date) : null
}

/** "3 mar 2024": para espacios angostos. */
export function formatShortDate(value: string | null | undefined): string | null {
  const date = value ? parse(value) : null
  return date ? SHORT_DATE.format(date).replace(/\./g, '') : null
}

/** "3 de noviembre": para una fecha reciente (el año se sobreentiende). */
export function formatDayMonth(value: string | null | undefined): string | null {
  const date = value ? parse(value) : null
  return date ? DAY_MONTH.format(date) : null
}

/**
 * Lo que vivió una familia en una unidad: "Desde el 12 de marzo de 2024" si sigue ahí, o
 * "Enero de 2022 a febrero de 2024" si ya se fue.
 */
export function describePeriod(startedAt: string, endedAt: string | null): string {
  const start = parse(startedAt)
  if (!start) return ''
  if (endedAt === null) return `Desde el ${LONG_DATE.format(start)}`
  const end = parse(endedAt)
  if (!end) return capitalize(MONTH_YEAR.format(start))
  return `${capitalize(MONTH_YEAR.format(start))} a ${MONTH_YEAR.format(end)}`
}
