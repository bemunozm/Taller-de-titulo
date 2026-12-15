import {
  getEffectiveVisitStatus,
  getVisitScanState,
  isVisitStatus,
  type ScannableVisit,
} from '@/helpers/visitStatus'
import { formatClock, formatDayAndClock, formatUntil } from '@/helpers/visitsView'

/**
 * La respuesta de portería a una lectura: una sola pregunta, ¿puede entrar?
 * Verde es sí, celeste es que ya está adentro, ámbar es "todavía no" o
 * "revisa", rojo es no y gris es una lectura que no llegó a ser un pase.
 * Todo es puro: recibe la hora para poder probarse sin reloj.
 */

export type ScanVerdictTone = 'success' | 'accent' | 'warning' | 'danger' | 'neutral'

export type ScanVerdictIcon = 'check' | 'exit' | 'clock' | 'x' | 'search' | 'qr' | 'wifi' | 'lock'

/** Qué puede registrar el guardia con esta lectura; `null` si nada. */
export type ScanAction = 'check-in' | 'check-out'

export type ScanVerdictId =
  | 'can-enter'
  | 'can-reenter'
  | 'inside'
  | 'inside-late'
  | 'not-yet'
  | 'awaiting-approval'
  | 'expired'
  | 'cancelled'
  | 'denied'
  | 'no-uses-left'
  | 'finished'
  | 'unknown-code'
  | 'not-vigilia'
  | 'cannot-verify'
  | 'forbidden'
  | 'unknown-status'

export interface ScanVerdict {
  id: ScanVerdictId
  tone: ScanVerdictTone
  icon: ScanVerdictIcon
  title: string
  reason: string
  action: ScanAction | null
}

type DateLike = Date | string

/** Lo que el veredicto necesita de una visita; `Visit` lo cumple. */
export interface ScanVisit extends ScannableVisit {
  exitTime?: DateLike | null
  entryTime?: DateLike | null
  host?: { name: string } | null
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1)
}

/** "a las 15:00" si es hoy, "ayer a las 23:00", "mañana a las 10:00" o "el vie 11 a las 10:00". */
function describeMoment(value: DateLike, now: Date): string {
  const text = formatDayAndClock(value, now)
  if (text.startsWith('Hoy a ')) return text.slice('Hoy '.length)
  if (text.startsWith('Ayer') || text.startsWith('Mañana')) return lowerFirst(text)
  return `el ${text}`
}

/** "a las 14:10" pasa a "hoy a las 14:10" en frases que ya no son del momento. */
function withToday(moment: string): string {
  return moment.startsWith('a las') ? `hoy ${moment}` : moment
}

/** Quién respondió o debe responder: el nombre del anfitrión o, si no llegó, "El residente". */
function hostName(visit: ScanVisit): string | null {
  const name = visit.host?.name?.trim()
  return name ? name : null
}

function remainingUsesText(visit: ScanVisit): string {
  if (visit.maxUses === null || visit.maxUses === undefined) return 'sin límite de ingresos'
  const left = Math.max(0, visit.maxUses - (visit.usedCount || 0))
  return left === 1 ? 'le queda 1 ingreso' : `le quedan ${left} ingresos`
}

function usedAllText(visit: ScanVisit): string {
  const max = visit.maxUses ?? 0
  return max === 1 ? 'Ya usó su único ingreso' : `Ya usó sus ${max} ingresos`
}

function build(
  id: ScanVerdictId,
  tone: ScanVerdictTone,
  icon: ScanVerdictIcon,
  title: string,
  reason: string,
  action: ScanAction | null = null,
): ScanVerdict {
  return { id, tone, icon, title, reason, action }
}

/** El veredicto de una visita leída. */
export function getVisitVerdict(visit: ScanVisit, now: Date = new Date()): ScanVerdict {
  if (!isVisitStatus(visit.status)) {
    return build('unknown-status', 'neutral', 'search', 'No pudimos leer este pase', 'Pídele a la visita que anuncie su llegada por el citófono')
  }

  const scan = getVisitScanState(visit, now)

  if (scan.canCheckOut) {
    const entered = visit.entryTime ? `Entró ${describeMoment(visit.entryTime, now)}` : 'Está dentro del condominio'
    if (scan.validation) {
      return build('inside-late', 'warning', 'exit', 'Está adentro, fuera de horario', `El pase venció ${describeMoment(visit.validUntil, now)}`, 'check-out')
    }
    return build('inside', 'accent', 'exit', 'Está adentro', entered, 'check-out')
  }

  if (scan.canCheckIn) {
    if (visit.status === 'ready') {
      const left = remainingUsesText(visit)
      const exit = visit.exitTime ? `Salió ${describeMoment(visit.exitTime, now)}` : 'Ya estuvo adentro'
      return build('can-reenter', 'success', 'check', 'Puede volver a entrar', `${exit} · ${left}`, 'check-in')
    }
    return build('can-enter', 'success', 'check', 'Puede entrar', `Pase vigente ${lowerFirst(formatUntil(visit.validUntil, now))}`, 'check-in')
  }

  switch (visit.status) {
    case 'awaiting_approval':
      if (getEffectiveVisitStatus(visit, now) === 'expired') break
      return build(
        'awaiting-approval',
        'warning',
        'clock',
        'Falta la respuesta del residente',
        `${hostName(visit) ?? 'El residente'} aún no aprueba esta visita`,
      )
    case 'denied':
      return build('denied', 'danger', 'x', 'No puede entrar', 'El residente rechazó esta visita')
    case 'cancelled':
      return build('cancelled', 'danger', 'x', 'No puede entrar', `${hostName(visit) ?? 'El residente'} canceló esta visita`)
    case 'completed':
      return build(
        'finished',
        'neutral',
        'check',
        'Visita finalizada',
        visit.exitTime ? `Salió ${withToday(describeMoment(visit.exitTime, now))}` : 'Esta visita ya terminó',
      )
    default:
      break
  }

  // Quedan: vencidas (de cualquier estado), pases que aún no empiezan y pases sin ingresos.
  if (visit.status === 'expired' || getEffectiveVisitStatus(visit, now) === 'expired') {
    return build('expired', 'danger', 'x', 'No puede entrar', `El pase venció ${describeMoment(visit.validUntil, now)}`)
  }
  if (now < new Date(visit.validFrom)) {
    return build('not-yet', 'warning', 'clock', 'Todavía no puede entrar', `El pase vale desde ${describeMoment(visit.validFrom, now).replace(/^a las /, 'las ')}`)
  }
  return build('no-uses-left', 'danger', 'x', 'No puede entrar', usedAllText(visit))
}

/** Un QR que no es de un pase: la cámara sigue buscando, no se detiene. */
export const NOT_VIGILIA_VERDICT: ScanVerdict = build(
  'not-vigilia',
  'neutral',
  'qr',
  'Este código no es de Vigilia',
  'Pídele a la visita el código de su pase',
)

/** Lo que salió mal al buscar un código, por estado HTTP; `null` es red caída o sin respuesta. */
export function getLookupErrorVerdict(status: number | null): ScanVerdict {
  if (status === 404) {
    return build('unknown-code', 'neutral', 'search', 'No reconocemos este código', 'No hay ningún pase con este código')
  }
  if (status === 400) return NOT_VIGILIA_VERDICT
  if (status === 403) {
    return build('forbidden', 'neutral', 'lock', 'Tu cuenta no puede validar pases', 'Pídele acceso a la administración')
  }
  if (status === 429) {
    return build('cannot-verify', 'neutral', 'wifi', 'No pudimos verificar el código', 'Hiciste muchas lecturas seguidas: espera un momento')
  }
  return build('cannot-verify', 'neutral', 'wifi', 'No pudimos verificar el código', 'Revisa la conexión de este equipo')
}

/** La hora de un registro, para "Lo último que registraste" y el aviso de registrado. */
export function formatCheckTime(value: DateLike): string {
  return formatClock(value)
}
