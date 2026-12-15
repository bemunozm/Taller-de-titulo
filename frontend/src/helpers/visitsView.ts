import type { VisitType } from '@/types/index'
import { canCheckInVisit, getEffectiveVisitStatus, getVisitPlate, getVisitScanState } from '@/helpers/visitStatus'

/**
 * Helpers puros de la vista de visitas: textos del pase, fechas locales,
 * clasificación y búsqueda. Todos reciben `now` para poder probarse sin reloj.
 */

type DateLike = Date | string

/** Lo mínimo que necesitan los helpers de una visita; `Visit` lo cumple. */
export interface VisitLike {
  status: string
  type: VisitType
  visitorName: string
  visitorRut?: string | null
  validFrom: DateLike
  validUntil: DateLike
  maxUses?: number | null
  usedCount: number
  entryTime?: DateLike | null
  vehicle?: { plate: string } | null
  requestedPlate?: string | null
}

const WEEKDAYS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'] as const
const WEEKDAYS_SHORT = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'] as const
const MONTHS_SHORT = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'] as const
const DAY_MS = 24 * 60 * 60 * 1000

function toDate(value: DateLike): Date {
  return value instanceof Date ? value : new Date(value)
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate())
}

/** Días de calendario entre dos fechas locales (positivo si `date` es posterior a `reference`). */
function dayDiff(date: Date, reference: Date): number {
  return Math.round((startOfDay(date).getTime() - startOfDay(reference).getTime()) / DAY_MS)
}

/** `HH:mm` en hora local. */
export function formatClock(value: DateLike): string {
  const date = toDate(value)
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function formatDayAndMonth(date: Date, reference: Date): string {
  const base = `${WEEKDAYS_SHORT[date.getDay()]} ${date.getDate()}`
  return date.getMonth() === reference.getMonth() && date.getFullYear() === reference.getFullYear()
    ? base
    : `${base} ${MONTHS_SHORT[date.getMonth()]}`
}

/** "Hoy", "Mañana", "Ayer" o "vie 11" para el día de `target` visto desde `now`. */
function describeDay(target: Date, now: Date): string {
  switch (dayDiff(target, now)) {
    case 0:
      return 'Hoy'
    case 1:
      return 'Mañana'
    case -1:
      return 'Ayer'
    default:
      return formatDayAndMonth(target, now)
  }
}

/** "el viernes 11" para fechas cercanas; "el 11 dic" si quedan a más de una semana. */
function describeUntilDay(target: Date, now: Date): string {
  const diff = dayDiff(target, now)
  if (diff >= 0 && diff < 7) {
    return `el ${WEEKDAYS[target.getDay()]} ${target.getDate()}`
  }
  return `el ${target.getDate()} ${MONTHS_SHORT[target.getMonth()]}`
}

/**
 * Cuándo vale la visita, en una línea: "Hoy, 18:00 a 23:00", "Mañana, 10:00 a
 * 12:00", "Hasta el viernes 11" o "Entró a las 15:12" si ya está adentro.
 */
export function formatVisitWindow(
  visit: Pick<VisitLike, 'status' | 'validFrom' | 'validUntil' | 'entryTime'>,
  now: Date = new Date(),
): string {
  const start = toDate(visit.validFrom)
  const end = toDate(visit.validUntil)

  if (visit.status === 'active' && visit.entryTime) {
    const entry = toDate(visit.entryTime)
    const day = dayDiff(entry, now)
    if (day === 0) return `Entró a las ${formatClock(entry)}`
    return `Entró ${describeDay(entry, now).toLowerCase()} a las ${formatClock(entry)}`
  }

  if (dayDiff(end, start) === 0) {
    return `${describeDay(start, now)}, ${formatClock(start)} a ${formatClock(end)}`
  }

  if (now >= start) {
    const endDiff = dayDiff(end, now)
    if (endDiff === 0) return `Hasta hoy, ${formatClock(end)}`
    if (endDiff === 1) return `Hasta mañana, ${formatClock(end)}`
    return `Hasta ${describeUntilDay(end, now)}`
  }

  return `Del ${formatDayAndMonth(start, now)} al ${formatDayAndMonth(end, now)}`
}

/** "Hasta las 21:00" si termina hoy; "Hasta el viernes 11" si no. */
export function formatUntil(value: DateLike, now: Date): string {
  const end = toDate(value)
  return dayDiff(end, now) === 0 ? `Hasta las ${formatClock(end)}` : `Hasta ${describeUntilDay(end, now)}`
}

const TERMINAL_UNUSED_STATUSES: ReadonlySet<string> = new Set(['expired', 'cancelled', 'denied', 'completed'])

/** Ingresos: "1 disponible", "2 de 3", "Sin límite", "Usado" o "No se usó". */
export function formatVisitUses(
  visit: Pick<VisitLike, 'maxUses' | 'usedCount'>,
  status: string = 'pending',
): string {
  const used = visit.usedCount || 0
  if (used === 0 && TERMINAL_UNUSED_STATUSES.has(status)) return 'No se usó'
  if (visit.maxUses === null || visit.maxUses === undefined) return 'Sin límite'
  if (visit.maxUses === 1) return used >= 1 ? 'Usado' : '1 disponible'
  return `${used} de ${visit.maxUses}`
}

/** Patente solo con letras y números, en mayúsculas. */
export function normalizePlate(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, '')
}

/** Patente de seis caracteres como `KJ·TR·42`; otras longitudes van sin separadores. */
export function formatChileanPlate(value: string): string {
  const plate = normalizePlate(value)
  if (plate.length !== 6) return plate
  return `${plate.slice(0, 2)}·${plate.slice(2, 4)}·${plate.slice(4, 6)}`
}

/** Patente de auto chilena: 4 letras y 2 números (actual) o 2 letras y 4 números (antigua). */
export function isChileanCarPlate(value: string): boolean {
  return /^(?:[A-Z]{4}\d{2}|[A-Z]{2}\d{4})$/.test(normalizePlate(value))
}

/** Hasta dos iniciales del nombre; vacío si no hay letras. */
export function getInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean)
  return words
    .slice(0, 2)
    .map((word) => word.charAt(0).toUpperCase())
    .join('')
}

export interface VisitPassFacts {
  /** Estado efectivo (una visita con la ventana vencida se ve "expired"). */
  status: string
  when: string
  how: string
  uses: string
  usesLabel: 'INGRESOS' | 'HASTA'
}

/** Los tres datos del pase (CUÁNDO / LLEGA / INGRESOS) de una visita. */
export function getVisitPassFacts(visit: VisitLike, now: Date = new Date()): VisitPassFacts {
  const status = getEffectiveVisitStatus(visit, now)
  const plate = getVisitPlate(visit)
  const how = visit.type === 'vehicular' ? (plate ? formatChileanPlate(plate) : 'En vehículo') : 'A pie'

  // Quien está adentro ya gastó su ingreso: lo útil es hasta cuándo puede quedarse.
  if (status === 'active') {
    return { status, when: formatVisitWindow(visit, now), how, uses: formatUntil(visit.validUntil, now), usesLabel: 'HASTA' }
  }

  return {
    status,
    when: formatVisitWindow(visit, now),
    how,
    uses: formatVisitUses(visit, status),
    usesLabel: 'INGRESOS',
  }
}

// ---------------------------------------------------------------------------
// Fechas locales <-> ISO
// ---------------------------------------------------------------------------

/** `YYYY-MM-DD` en hora local (valor de `<input type="date">`). */
export function toDateInputValue(value: DateLike): string {
  const date = toDate(value)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** `HH:mm` en hora local (valor de `<input type="time">`). */
export function toTimeInputValue(value: DateLike): string {
  return formatClock(value)
}

/** `YYYY-MM-DDTHH:mm` en hora local (valor de `<input type="datetime-local">`). */
export function toDateTimeInputValue(value: DateLike): string {
  return `${toDateInputValue(value)}T${toTimeInputValue(value)}`
}

const DATE_INPUT = /^(\d{4})-(\d{2})-(\d{2})$/
const TIME_INPUT = /^(\d{2}):(\d{2})$/
const DATE_TIME_INPUT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/

function buildLocalDate(year: number, month: number, day: number, hours: number, minutes: number): Date | null {
  const date = new Date(year, month - 1, day, hours, minutes)
  const isSame =
    date.getFullYear() === year &&
    date.getMonth() === month - 1 &&
    date.getDate() === day &&
    date.getHours() === hours &&
    date.getMinutes() === minutes
  return isSame ? date : null
}

/**
 * Convierte fecha y hora locales de los inputs a ISO 8601 (UTC). Acepta
 * `('YYYY-MM-DD', 'HH:mm')` o un `datetime-local` completo como único argumento.
 * Devuelve `null` si el texto no es una fecha real.
 */
export function localInputToIso(dateOrDateTime: string, time?: string): string | null {
  if (time === undefined) {
    const match = DATE_TIME_INPUT.exec(dateOrDateTime)
    if (!match) return null
    const [, y, mo, d, h, mi] = match
    return buildLocalDate(Number(y), Number(mo), Number(d), Number(h), Number(mi))?.toISOString() ?? null
  }

  const dateMatch = DATE_INPUT.exec(dateOrDateTime)
  const timeMatch = TIME_INPUT.exec(time)
  if (!dateMatch || !timeMatch) return null
  const [, y, mo, d] = dateMatch
  const [, h, mi] = timeMatch
  return buildLocalDate(Number(y), Number(mo), Number(d), Number(h), Number(mi))?.toISOString() ?? null
}

/** Fecha y hora locales (para los inputs) de un instante ISO o `Date`. */
export function isoToLocalParts(value: DateLike): { date: string; time: string } {
  return { date: toDateInputValue(value), time: toTimeInputValue(value) }
}

// ---------------------------------------------------------------------------
// Presets de fecha del formulario
// ---------------------------------------------------------------------------

export type DatePreset = 'today' | 'tomorrow' | 'weekend' | 'custom'

export interface LocalDateRange {
  startDate: string
  endDate: string
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days)
}

/** Fechas (locales) de cada preset. "Fin de semana" es el sábado y domingo más próximos. */
export function getPresetDates(preset: DatePreset, now: Date = new Date()): LocalDateRange {
  const today = startOfDay(now)

  switch (preset) {
    case 'tomorrow': {
      const day = toDateInputValue(addDays(today, 1))
      return { startDate: day, endDate: day }
    }
    case 'weekend': {
      const weekday = today.getDay()
      // Sábado: hoy y mañana. Domingo: solo hoy. Entre semana: el sábado y domingo que vienen.
      const saturday = weekday === 0 ? today : addDays(today, weekday === 6 ? 0 : 6 - weekday)
      const sunday = weekday === 0 ? today : addDays(saturday, 1)
      return { startDate: toDateInputValue(saturday), endDate: toDateInputValue(sunday) }
    }
    case 'today':
    case 'custom': {
      const day = toDateInputValue(today)
      return { startDate: day, endDate: day }
    }
  }
}

/** El preset que describe un rango ya guardado; "custom" si ninguno calza. */
export function inferDatePreset(range: LocalDateRange, now: Date = new Date()): DatePreset {
  const candidates: ReadonlyArray<Exclude<DatePreset, 'custom'>> = ['today', 'tomorrow', 'weekend']
  const match = candidates.find((preset) => {
    const dates = getPresetDates(preset, now)
    return dates.startDate === range.startDate && dates.endDate === range.endDate
  })
  return match ?? 'custom'
}

const LAST_MINUTE_OF_DAY = 23 * 60 + 59
const LAST_HALF_HOUR_OF_DAY = 23 * 60 + 30

function minutesToTime(totalMinutes: number): string {
  return `${pad(Math.floor(totalMinutes / 60))}:${pad(totalMinutes % 60)}`
}

/**
 * Horas por defecto: hoy, desde la próxima media hora y por cuatro horas;
 * otros días, de 09:00 a 20:00.
 */
export function getDefaultTimes(
  preset: DatePreset,
  now: Date = new Date(),
): { startTime: string; endTime: string } {
  if (preset !== 'today' && preset !== 'custom') {
    return { startTime: '09:00', endTime: '20:00' }
  }

  const minutes = now.getHours() * 60 + now.getMinutes()
  const start = Math.min(Math.ceil(minutes / 30) * 30, LAST_HALF_HOUR_OF_DAY)
  const end = Math.min(start + 4 * 60, LAST_MINUTE_OF_DAY)
  return { startTime: minutesToTime(start), endTime: minutesToTime(end) }
}

// ---------------------------------------------------------------------------
// Clasificación y búsqueda
// ---------------------------------------------------------------------------

const CURRENT_STATUSES: ReadonlySet<string> = new Set(['awaiting_approval', 'pending', 'active', 'ready'])

/** Una visita sigue vigente mientras su estado efectivo no sea terminal. */
export function isCurrentVisit(visit: Pick<VisitLike, 'status' | 'validUntil'>, now: Date = new Date()): boolean {
  return CURRENT_STATUSES.has(getEffectiveVisitStatus(visit, now))
}

const CURRENT_ORDER: Readonly<Record<string, number>> = { awaiting_approval: 0, active: 1, ready: 2, pending: 3 }

/**
 * Separa las visitas del residente en vigentes (por aprobar, adentro, con
 * reingreso, esperadas) e historial. Vigentes: primero lo que pide atención y
 * luego por inicio; historial: lo más reciente primero.
 */
export function classifyResidentVisits<T extends VisitLike>(
  visits: ReadonlyArray<T>,
  now: Date = new Date(),
): { current: T[]; history: T[] } {
  const current: T[] = []
  const history: T[] = []

  for (const visit of visits) {
    if (isCurrentVisit(visit, now)) {
      current.push(visit)
    } else {
      history.push(visit)
    }
  }

  current.sort((a, b) => {
    const byStatus = (CURRENT_ORDER[a.status] ?? 4) - (CURRENT_ORDER[b.status] ?? 4)
    return byStatus !== 0 ? byStatus : toDate(a.validFrom).getTime() - toDate(b.validFrom).getTime()
  })
  history.sort((a, b) => toDate(b.validUntil).getTime() - toDate(a.validUntil).getTime())

  return { current, history }
}

function stripAccents(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '')
}

function normalizeText(value: string): string {
  return stripAccents(value).toLowerCase().trim()
}

function compact(value: string): string {
  return normalizeText(value).replace(/[^a-z0-9]/g, '')
}

/** Búsqueda sin tildes ni mayúsculas por nombre, RUT (con o sin puntos) o patente (con o sin separadores). */
export function matchesVisitSearch(visit: VisitLike, query: string): boolean {
  const text = normalizeText(query)
  if (text === '') return true

  if (normalizeText(visit.visitorName).includes(text)) return true

  const compactQuery = compact(query)
  if (compactQuery === '') return false

  const plate = getVisitPlate(visit)
  if (plate && compact(plate).includes(compactQuery)) return true
  return visit.visitorRut ? compact(visit.visitorRut).includes(compactQuery) : false
}

// ---------------------------------------------------------------------------
// Cabecera
// ---------------------------------------------------------------------------

interface UnitLike {
  identifier: string
  number: string
  type?: string | null
}

/** "Casa 12", "Depto. A-101" o el identificador tal cual si no se reconoce el tipo. */
export function formatUnitLabel(unit: UnitLike | null | undefined): string | null {
  if (!unit) return null
  const type = unit.type ?? ''
  if (/casa/i.test(type)) return `Casa ${unit.number}`
  if (/depart|depto/i.test(type)) return `Depto. ${unit.identifier}`
  return unit.identifier || null
}

/** "Sin pases vigentes", "1 pase vigente" o "N pases vigentes". */
export function formatCurrentPassCount(count: number): string {
  if (count === 0) return 'Sin pases vigentes'
  return count === 1 ? '1 pase vigente' : `${count} pases vigentes`
}

// ---------------------------------------------------------------------------
// Agenda del personal
// ---------------------------------------------------------------------------

const MONTHS_LONG = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
] as const

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1)
}

/** "Sábado 5 de diciembre". */
export function formatLongDate(value: DateLike): string {
  const date = toDate(value)
  return `${capitalize(WEEKDAYS[date.getDay()])} ${date.getDate()} de ${MONTHS_LONG[date.getMonth()]}`
}

/** Encabezado de un grupo por día: "Hoy", "Mañana", "Ayer" o "Viernes 11 de diciembre". */
export function formatDayHeading(value: DateLike, now: Date = new Date()): string {
  const date = toDate(value)
  const diff = dayDiff(date, now)
  if (diff === 0) return 'Hoy'
  if (diff === 1) return 'Mañana'
  if (diff === -1) return 'Ayer'
  return formatLongDate(date)
}

/** "Ayer a las 21:14", "Hoy a las 09:00", "vie 11 a las 10:00". */
export function formatDayAndClock(value: DateLike, now: Date = new Date()): string {
  const date = toDate(value)
  const day = dayDiff(date, now) === 0 || Math.abs(dayDiff(date, now)) === 1 ? describeDay(date, now) : formatDayAndMonth(date, now)
  return `${day} a las ${formatClock(date)}`
}

export interface StaffAgenda<T extends VisitLike> {
  /** Solicitudes del citófono sin respuesta del residente. */
  awaiting: T[]
  /** Dentro del condominio. */
  inside: T[]
  /** Llegan hoy: su ventana toca el día de hoy. */
  arriving: T[]
  /** Su ventana empieza después de hoy. */
  upcoming: T[]
  /** Terminadas (o con estado desconocido). */
  history: T[]
}

function byStart(a: VisitLike, b: VisitLike): number {
  return toDate(a.validFrom).getTime() - toDate(b.validFrom).getTime()
}

/**
 * Reparte las visitas del condominio entre las secciones de la agenda del
 * personal. Usa el estado efectivo: una visita con la ventana vencida es
 * historial aunque el servidor aún no la marque.
 */
export function classifyStaffAgenda<T extends VisitLike>(
  visits: ReadonlyArray<T>,
  now: Date = new Date(),
): StaffAgenda<T> {
  const agenda: StaffAgenda<T> = { awaiting: [], inside: [], arriving: [], upcoming: [], history: [] }
  const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime()

  for (const visit of visits) {
    const status = getEffectiveVisitStatus(visit, now)
    if (status === 'awaiting_approval') {
      agenda.awaiting.push(visit)
    } else if (status === 'active') {
      agenda.inside.push(visit)
    } else if (status === 'pending' || status === 'ready') {
      if (toDate(visit.validFrom).getTime() < endOfToday) {
        agenda.arriving.push(visit)
      } else {
        agenda.upcoming.push(visit)
      }
    } else {
      agenda.history.push(visit)
    }
  }

  agenda.awaiting.sort((a, b) => toDate(a.validUntil).getTime() - toDate(b.validUntil).getTime())
  agenda.inside.sort(
    (a, b) => toDate(a.entryTime ?? a.validFrom).getTime() - toDate(b.entryTime ?? b.validFrom).getTime(),
  )
  agenda.arriving.sort(byStart)
  agenda.upcoming.sort(byStart)
  agenda.history.sort((a, b) => toDate(b.validUntil).getTime() - toDate(a.validUntil).getTime())
  return agenda
}

/** Cuántas visitas cuenta la pestaña "Hoy". */
export function countTodayVisits(agenda: StaffAgenda<VisitLike>): number {
  return agenda.awaiting.length + agenda.inside.length + agenda.arriving.length
}

export type AgendaSection = 'awaiting' | 'inside' | 'arriving' | 'upcoming' | 'history'

/** Columna de hora de una fila: la hora grande y la línea chica. */
export function getAgendaTime(
  visit: Pick<VisitLike, 'validFrom' | 'validUntil' | 'entryTime'>,
  section: AgendaSection,
  now: Date = new Date(),
): { primary: string; secondary: string } {
  const start = toDate(visit.validFrom)
  const end = toDate(visit.validUntil)

  switch (section) {
    case 'awaiting': {
      const minutes = Math.max(0, Math.ceil((end.getTime() - now.getTime()) / 60_000))
      return { primary: `${minutes} min`, secondary: 'para responder' }
    }
    case 'inside':
      return { primary: formatClock(visit.entryTime ?? start), secondary: 'entró' }
    case 'arriving':
      // Sin hora fija hoy (empezó otro día): "Libre" hasta que termina.
      if (dayDiff(start, now) < 0) {
        return { primary: 'Libre', secondary: `hasta ${formatAgendaEnd(end, now)}` }
      }
      return { primary: formatClock(start), secondary: `hasta ${formatAgendaEnd(end, now, start)}` }
    default:
      return { primary: formatClock(start), secondary: `hasta ${formatAgendaEnd(end, now, start)}` }
  }
}

/** "23:00" si termina el mismo día que empieza (o hoy); "el vie 11" si no. */
function formatAgendaEnd(end: Date, now: Date, start?: Date): string {
  const sameDay = start ? dayDiff(end, start) === 0 : dayDiff(end, now) === 0
  return sameDay ? formatClock(end) : `el ${formatDayAndMonth(end, now)}`
}

export type StaffRowAction =
  | { kind: 'check-in' }
  | { kind: 'check-out' }
  | { kind: 'not-yet'; from: Date }
  | { kind: 'none' }

/**
 * Qué puede hacer el personal con la visita: registrar entrada, salida, esperar
 * a que empiece su ventana o nada. Mismas reglas que el escáner
 * (`getVisitScanState`): estado, ventana y usos.
 */
export function getStaffRowAction(
  visit: Pick<VisitLike, 'status' | 'validFrom' | 'validUntil' | 'maxUses' | 'usedCount'>,
  now: Date = new Date(),
): StaffRowAction {
  const state = getVisitScanState(visit, now)
  if (state.canCheckOut) return { kind: 'check-out' }
  if (state.canCheckIn) return { kind: 'check-in' }

  const start = toDate(visit.validFrom)
  const exhausted = visit.maxUses !== null && visit.maxUses !== undefined && visit.usedCount >= visit.maxUses
  if (canCheckInVisit(visit.status) && now < start && !exhausted) {
    return { kind: 'not-yet', from: start }
  }
  return { kind: 'none' }
}

export interface DayGroup<T> {
  /** `YYYY-MM-DD` local. */
  key: string
  heading: string
  items: T[]
}

/** Agrupa visitas ya ordenadas por el día de `getDate` (se conserva el orden). */
export function groupVisitsByDay<T>(
  items: ReadonlyArray<T>,
  getDate: (item: T) => DateLike,
  now: Date = new Date(),
): DayGroup<T>[] {
  const groups: DayGroup<T>[] = []
  for (const item of items) {
    const date = toDate(getDate(item))
    const key = toDateInputValue(date)
    const last = groups[groups.length - 1]
    if (last && last.key === key) {
      last.items.push(item)
    } else {
      groups.push({ key, heading: formatDayHeading(date, now), items: [item] })
    }
  }
  return groups
}

export const AGENDA_PAGE_SIZE = 20

/** Página `page` (desde 1) de `items`, con el total de páginas. La página se acota al rango válido. */
export function paginate<T>(
  items: ReadonlyArray<T>,
  page: number,
  pageSize: number = AGENDA_PAGE_SIZE,
): { items: T[]; page: number; pageCount: number } {
  const pageCount = Math.max(1, Math.ceil(items.length / pageSize))
  const current = Math.min(Math.max(1, page), pageCount)
  return { items: items.slice((current - 1) * pageSize, current * pageSize), page: current, pageCount }
}
