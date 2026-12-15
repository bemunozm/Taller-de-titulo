import { getAttemptDirection, getEffectiveDecision, type AttemptDirection } from './accessDecision'
import { gateDidNotOpen, gateOpenedSentence, gateSafetyOutcome, type GateSafetyOutcome } from './gateSafety'
import { formatClock } from './visitsView'

/**
 * Frase y explicación de un paso de vehículo, derivadas de lo que el servidor
 * entrega: decisión, razón, método, residente/familia y dirección. No se
 * inventa nada que el servidor no mande (quién respondió, por qué puerta...).
 */

/** Minutos que un aviso espera respuesta (igual que `PENDING_DECISION_TTL_MINUTES` del servidor). */
export const PENDING_TTL_MINUTES = 5

export interface VehicleSummaryInput {
  decision: string
  reason?: string | null
  method?: string | null
  createdAt: string
  expiresAt?: string | null
  residente?: { name: string; family?: { name: string; address?: string | null } | null } | null
  detection?: { meta?: unknown } | null
  passage?: { direction?: string | null } | null
}

export interface VehicleSummary {
  /** "Familia Rojas Pérez", "Visita de María González" o "Vehículo desconocido". */
  who: string
  /** Complemento corto para la lista: "Casa 14", "espera en la entrada"... */
  context: string
  /** "Entró a las 18:04", "No entró", "Espera en la entrada", "Nadie respondió". */
  headline: string
  /** Una o dos frases que explican el resultado. */
  explanation: string
  direction: AttemptDirection
}

// Razones del servidor que terminan en " - <nombre del visitante>".
const VISIT_REASON = /^(Entrada autorizada|Reingreso autorizado|Salida registrada|Visita |Ingreso ya registrado|Salida ya registrada)/

/** Nombre del visitante cuando la razón del intento es de una visita. */
export function getVisitorName(reason: string | null | undefined): string | null {
  if (!reason || !VISIT_REASON.test(reason)) return null
  const name = reason.split(' - ')[1]?.trim()
  return name ? name : null
}

function isManual(method: string | null | undefined): boolean {
  return (method ?? '').startsWith('Manual')
}

function describeVehicle(input: VehicleSummaryInput): { who: string; origin: string; place: string | null } {
  const visitor = getVisitorName(input.reason)
  const family = input.residente?.family?.name ?? null
  const address = input.residente?.family?.address?.trim() || null
  if (visitor) {
    return { who: `Visita de ${visitor}`, origin: `Visita de ${visitor}`, place: address ? `va a ${address}` : null }
  }
  if (family) {
    return { who: `Familia ${family}`, origin: `Vehículo de la familia ${family}`, place: address }
  }
  return { who: 'Vehículo desconocido', origin: 'Vehículo sin registro', place: null }
}

function withPeriod(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`
}

function describeGateOutcome(outcome: GateSafetyOutcome): string {
  switch (outcome.kind) {
    case 'held':
      return outcome.joined
        ? 'La apertura espera a que se despeje la puerta peatonal y se abrirá junto con la anterior.'
        : 'La apertura espera a que se despeje la puerta peatonal.'
    case 'cancelled':
      if (outcome.cause === 'no-signal') return 'El portón no se abrió: no hay señal de la cámara de seguridad del portón.'
      if (outcome.cause === 'person') {
        return `El portón no se abrió: había una persona en la puerta peatonal${outcome.seconds !== null ? ` durante ${outcome.seconds} s` : ''}.`
      }
      return 'El portón no se abrió: la apertura se canceló.'
    case 'failed':
      return 'El portón no se abrió: hubo un error al enviar la orden.'
    case 'discarded':
      return 'El portón no se abrió: la apertura se descartó.'
    case 'warned':
      // Solo se llega aquí si el portón no abrió, y con aviso sí abrió: no ocurre.
      return gateOpenedSentence(outcome) ?? ''
  }
}

export function getVehicleSummary(input: VehicleSummaryInput, now: Date = new Date()): VehicleSummary {
  const decision = getEffectiveDecision({ decision: input.decision, expiresAt: input.expiresAt }, now)
  const direction = getAttemptDirection(input)
  const time = formatClock(input.createdAt)
  const vehicle = describeVehicle(input)
  const reason = input.reason?.trim()

  const entryExit = (entry: string, exit: string, other: string): string =>
    direction === 'entry' ? entry : direction === 'exit' ? exit : other

  switch (decision) {
    case 'Permitido': {
      const outcome = gateSafetyOutcome(input.reason)
      if (outcome && gateDidNotOpen(outcome)) {
        return {
          who: vehicle.who,
          context: outcome.kind === 'held' ? 'espera la puerta peatonal' : 'el portón no se abrió',
          headline: outcome.kind === 'held' ? 'La apertura está en espera' : 'El portón no se abrió',
          explanation: `Vehículo autorizado. ${describeGateOutcome(outcome)}`,
          direction,
        }
      }
      const opened = isManual(input.method) ? 'Lo autorizó la portería.' : 'El portón se abrió solo.'
      const openedSentence = gateOpenedSentence(outcome)
      const waited = openedSentence ? ` ${openedSentence}` : ''
      return {
        who: vehicle.who,
        context: vehicle.place ?? '',
        headline: entryExit(`Entró a las ${time}`, `Salió a las ${time}`, `Pasó a las ${time}`),
        explanation: `${vehicle.origin}${vehicle.place && !vehicle.origin.startsWith('Visita') ? `, ${vehicle.place}` : ''}. ${opened}${waited}`,
        direction,
      }
    }
    case 'Denegado':
      return {
        who: vehicle.who,
        context: isManual(input.method) ? 'la portería lo rechazó' : 'nadie lo autorizó',
        headline: entryExit('No entró', 'No salió', 'No pasó'),
        explanation: `Nadie lo autorizó o alguien lo rechazó.${reason ? ` Motivo: ${withPeriod(reason)}` : ''}`,
        direction,
      }
    case 'Pendiente':
      return {
        who: vehicle.who,
        context: entryExit('espera en la entrada', 'espera en la salida', 'espera una respuesta'),
        headline: entryExit('Espera en la entrada', 'Espera en la salida', 'Espera una respuesta'),
        explanation: `Esta patente necesita que alguien la apruebe o la rechace.${reason ? ` Motivo: ${withPeriod(reason)}` : ''}`,
        direction,
      }
    case 'Expirado':
      return {
        who: vehicle.who,
        context: 'nadie respondió a tiempo',
        headline: 'Nadie respondió',
        explanation: `El aviso llegó a portería y se cerró solo a los ${PENDING_TTL_MINUTES} minutos.`,
        direction,
      }
    case 'Duplicado':
      return {
        who: vehicle.who,
        context: 'segunda lectura del mismo paso',
        headline: 'Segunda lectura del mismo paso',
        explanation: 'El sistema ya había registrado este paso, así que no abrió de nuevo.',
        direction,
      }
    case 'Registrado':
      return {
        who: vehicle.who,
        context: vehicle.place ?? '',
        headline: 'Quedó registrado',
        explanation: 'La cámara está en modo "solo registrar": guarda la patente sin abrir el portón ni avisar a nadie.',
        direction,
      }
    default:
      return {
        who: vehicle.who,
        context: '',
        headline: 'Paso registrado',
        explanation: reason ? withPeriod(reason) : 'El servidor no explicó este resultado.',
        direction,
      }
  }
}

/** Segundos que faltan para `expiresAt` (0 si ya pasó); `null` si no hay plazo. */
export function secondsUntil(expiresAt: string | null | undefined, now: Date = new Date()): number | null {
  if (!expiresAt) return null
  const target = new Date(expiresAt).getTime()
  if (Number.isNaN(target)) return null
  return Math.max(0, Math.ceil((target - now.getTime()) / 1000))
}

/** "3:12" para los segundos restantes. */
export function formatCountdown(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}
