import { addDaysToKey, chileDayKey, formatChileClock } from '@/helpers/chileTime'
import { formatAgo, plural } from '@/helpers/homeFormat'
import { formatDayShort } from '@/helpers/metricsFormat'
import type { TraceTone } from '@/helpers/traceTone'
import { householdUnitLabel } from '@/types/household'
import type { Household, Movement, VehicleRow, VisitToday, VisitTodayState } from '@/types/home'

/** Textos del Inicio del residente. Todos reciben `now` para poder probarse sin reloj. */

export interface SummaryPart {
  text: string
  strong?: boolean
}

function vehicleName(vehicle: Pick<VehicleRow, 'label' | 'plate'>): string {
  return vehicle.label ?? vehicle.plate
}

/**
 * La frase de arriba: "Hoy esperas 2 visitas y hay 1 persona de visita en tu casa. Tu Suzuki Swift
 * todavía está fuera." Cada mitad solo aparece si su sección llegó (`null` = no se sabe): nunca se
 * afirma "no esperas visitas" porque falló la consulta.
 */
export function buildSummary(
  visits: ReadonlyArray<VisitToday> | null,
  vehicles: ReadonlyArray<VehicleRow> | null,
): SummaryPart[] {
  const parts: SummaryPart[] = []

  if (visits !== null) {
    const expected = visits.filter((visit) => visit.state === 'expected').length
    const inside = visits.filter((visit) => visit.state === 'inside').length
    const people = (count: number) => plural(count, 'persona', 'personas')
    if (expected > 0 && inside > 0) {
      parts.push(
        { text: 'Hoy esperas ' },
        { text: plural(expected, 'visita', 'visitas'), strong: true },
        { text: ' y hay ' },
        { text: people(inside), strong: true },
        { text: ' de visita en tu casa.' },
      )
    } else if (expected > 0) {
      parts.push({ text: 'Hoy esperas ' }, { text: plural(expected, 'visita', 'visitas'), strong: true }, { text: '.' })
    } else if (inside > 0) {
      parts.push({ text: 'Hoy hay ' }, { text: people(inside), strong: true }, { text: ' de visita en tu casa.' })
    } else {
      parts.push({ text: 'Hoy no esperas visitas.' })
    }
  }

  if (vehicles !== null) {
    const away = vehicles.filter((vehicle) => vehicle.away)
    if (away.length === 1) {
      parts.push({ text: `${parts.length > 0 ? ' ' : ''}Tu ${vehicleName(away[0])} todavía está fuera.` })
    } else if (away.length > 1) {
      parts.push({ text: `${parts.length > 0 ? ' ' : ''}${away.length} de tus vehículos todavía están fuera.` })
    }
  }

  return parts
}

export interface VisitStateChip {
  label: string
  tone: TraceTone
}

const VISIT_CHIPS: Record<VisitTodayState, VisitStateChip> = {
  expected: { label: 'Esperada', tone: 'accent' },
  inside: { label: 'En el condominio', tone: 'success' },
  left: { label: 'Salió', tone: 'muted' },
  awaiting: { label: 'Espera tu respuesta', tone: 'warning' },
}

export function visitStateChip(state: VisitTodayState): VisitStateChip {
  return VISIT_CHIPS[state]
}

/** La segunda línea de una visita de hoy: cómo llega y hasta cuándo puede entrar, o cuándo entró. */
export function describeVisitToday(visit: VisitToday, now: Date): string {
  const mode = visit.byVehicle ? 'en auto' : 'a pie'
  switch (visit.state) {
    case 'expected': {
      const parts = [`Llega ${mode}`]
      const until = visit.validUntil ? formatChileClock(visit.validUntil) : ''
      if (until) parts.push(`puede entrar hasta las ${until}`)
      if (visit.singleEntry) parts.push('un solo ingreso')
      return parts.join(' · ')
    }
    case 'inside':
      return `Entró ${mode} ${formatAgo(visit.at, now)}`
    case 'left': {
      const clock = formatChileClock(visit.at)
      return clock ? `Entró ${mode} a las ${clock} y ya salió` : `Entró ${mode} y ya salió`
    }
    case 'awaiting':
      return `Espera que le respondas · ${visit.byVehicle ? 'llegó en auto' : 'llegó a pie'}`
  }
}

/** `hoy`, `ayer` o `el 8 dic`, según el día de Chile. */
function dayWord(iso: string, now: Date): string {
  const key = chileDayKey(new Date(iso))
  const today = chileDayKey(now)
  if (key === today) return 'hoy'
  if (key === addDaysToKey(today, -1)) return 'ayer'
  return `el ${formatDayShort(key)}`
}

/** `Entró hoy a las 18:04` · `Salió ayer a las 21:40 y no ha vuelto` · `Sin movimientos todavía`. */
export function describeVehicleMovement(vehicle: VehicleRow, now: Date): string {
  const last = vehicle.lastMovement
  if (!last) return 'Sin movimientos todavía'
  const clock = formatChileClock(last.at)
  if (!clock) return 'Sin movimientos todavía'
  const when = `${dayWord(last.at, now)} a las ${clock}`
  return last.direction === 'entry'
    ? `Entró ${when}`
    : `Salió ${when}${vehicle.away ? ' y no ha vuelto' : ''}`
}

function accessPointPhrase(subject: string): string {
  if (/^portón/i.test(subject)) return `el ${subject.charAt(0).toLowerCase()}${subject.slice(1)}`
  if (/^puerta/i.test(subject)) return `la ${subject.charAt(0).toLowerCase()}${subject.slice(1)}`
  return subject
}

export interface MovementView {
  title: string
  detail: string | null
  icon: 'person' | 'vehicle' | 'gate'
}

/** Una fila de "Últimos movimientos" en la voz de quien vive ahí: "Entró tu Toyota Yaris", "Abriste la puerta peatonal". */
export function describeMovement(movement: Movement): MovementView {
  switch (movement.kind) {
    case 'visit-entry':
      return { title: `Entró ${movement.subject}`, detail: null, icon: 'person' }
    case 'visit-exit':
      return { title: `Salió ${movement.subject}`, detail: null, icon: 'person' }
    case 'vehicle-entry':
      return { title: `Entró tu ${movement.subject}`, detail: null, icon: 'vehicle' }
    case 'vehicle-exit':
      return { title: `Salió tu ${movement.subject}`, detail: null, icon: 'vehicle' }
    case 'manual-open':
      // El servidor solo manda las aperturas de quien mira: siempre son propias.
      return { title: `Abriste ${accessPointPhrase(movement.subject)}`, detail: 'Desde tu celular.', icon: 'gate' }
  }
}

/**
 * "Casa 7" a partir de la unidad tal como llega de `GET /families/mine` (`{ identifier, type }`). Una casa se
 * llama "Casa N" igual que en Familias; un departamento queda con su identificador ("A-101"). Sin datos, `null`.
 */
export function unitPlace(unit: unknown): string | null {
  if (typeof unit === 'string') return unit.trim() === '' ? null : unit.trim()
  if (typeof unit !== 'object' || unit === null) return null
  const { identifier, type, block } = unit as Record<string, unknown>
  if (typeof identifier !== 'string' || identifier.trim() === '') return householdUnitLabel(unit)
  const id = identifier.trim()
  const isHouse =
    typeof type === 'string' && type.trim().toLowerCase() === 'casa' && (typeof block !== 'string' || block.trim() === '')
  // Si el identificador ya empieza con "Casa" no se repite.
  if (isHouse && !/^casa\b/i.test(id)) return `Casa ${id}`
  // Sin tipo (`GET /families/mine` solo trae el identificador), la regla compartida nombra la casa numérica.
  return householdUnitLabel(unit) ?? id
}

/**
 * `Casa 22` (o el nombre de la familia si no tiene casa): lo que va junto a la fecha. `detailedUnit` es la unidad
 * con su tipo (de `GET /families/mine`); el resumen solo trae el identificador, que para una casa es "7".
 */
export function householdPlace(household: Household | null | undefined, detailedUnit?: unknown): string | null {
  if (!household) return null
  const detailed = unitPlace(detailedUnit)
  if (detailed) return detailed
  // Un número suelto ("22") no dice de qué es: sin el tipo de la unidad se prefiere el nombre de la familia.
  const summaryUnit = household.unit?.trim()
  return summaryUnit && !/^\d+$/.test(summaryUnit) ? summaryUnit : household.familyName
}

/** `4 personas · tú la administras`. */
export function householdSummary(household: Household): string {
  const people = plural(household.memberCount, 'persona', 'personas')
  return household.canManage ? `${people} · tú la administras` : people
}
