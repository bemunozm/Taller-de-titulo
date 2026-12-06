import { formatClock, formatDayAndClock } from '@/helpers/visitsView'

/**
 * Qué hace el portón con una patente registrada. La etiqueta de la lista dice la
 * consecuencia ("Abre solo"), no la categoría; el color se reserva para lo que
 * se sale de la norma. Todo es puro y recibe `now` para poder probarse sin reloj.
 */

export type GateKind = 'opens' | 'visit' | 'visit-today' | 'visit-none' | 'desk' | 'inactive'
export type GateTone = 'muted' | 'accent' | 'success' | 'warning'

export interface GateVehicle {
  active?: boolean | null
  accessLevel?: string | null
  hasActiveVisit?: boolean
}

export interface GateLabel {
  kind: GateKind
  label: string
  tone: GateTone
}

/** `all`: lista completa; `visits`: la pestaña Visitas, donde importa si la visita rige hoy. */
export type GateView = 'all' | 'visits'

export function getGateLabel(vehicle: GateVehicle, view: GateView = 'all'): GateLabel {
  if (vehicle.active === false) return { kind: 'inactive', label: 'Inactivo', tone: 'muted' }

  switch (vehicle.accessLevel) {
    case 'residente':
      return { kind: 'opens', label: 'Abre solo', tone: 'muted' }
    case 'visitante':
      if (view === 'visits') {
        return vehicle.hasActiveVisit
          ? { kind: 'visit-today', label: 'Visita vigente hoy', tone: 'success' }
          : { kind: 'visit-none', label: 'Sin visita vigente', tone: 'muted' }
      }
      return vehicle.hasActiveVisit
        ? { kind: 'visit', label: 'Con visita vigente', tone: 'accent' }
        : { kind: 'visit-none', label: 'Sin visita vigente', tone: 'muted' }
    default:
      // Servicio, sin nivel o un literal desconocido: el portón no abre solo.
      return { kind: 'desk', label: 'Portería decide', tone: 'warning' }
  }
}

export interface ActiveVisitInfo {
  visitorName: string
  validUntil: string
}

export interface GateSentenceContext {
  /** Nombre del propietario; `null` si no tiene. */
  ownerName?: string | null
  /** El propietario es quien mira (solo para el residente): "mientras sigas viviendo". */
  ownerIsViewer?: boolean
  /** Visita que hoy deja pasar al vehículo (solo la ve quien ve todo el condominio). */
  activeVisit?: ActiveVisitInfo | null
  /** Quien mira puede volver a activar un vehículo inactivo. */
  canReactivate?: boolean
}

export interface GateSentence {
  kind: 'opens' | 'visit' | 'desk' | 'inactive'
  tone: 'success' | 'accent' | 'warning' | 'muted'
  title: string
  description: string
}

/** Frase bajo el selector "¿Cómo entra?" del formulario: cambia con el nivel elegido ('' = sin nivel). */
export function getAccessChoiceSentence(level: string | null | undefined): string {
  switch (level) {
    case 'residente':
      return 'El portón abre solo al reconocer la patente.'
    case 'visitante':
      return 'Abre solo si la patente tiene una visita vigente.'
    case 'servicio':
      return 'No abre solo: portería decide cada ingreso.'
    default:
      return 'Sin nivel: el portón no abre solo y portería decide cada ingreso.'
  }
}

function lowerFirst(value: string): string {
  return value.charAt(0).toLowerCase() + value.slice(1)
}

/** "las 22:00" si vence hoy; "mañana a las 10:00" o "el sáb 12 a las 10:00" si vence otro día. */
function formatUntil(validUntil: string, now: Date): string {
  const date = new Date(validUntil)
  if (Number.isNaN(date.getTime())) return 'más tarde'
  const sameDay =
    date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate()
  return sameDay ? `las ${formatClock(date)}` : lowerFirst(formatDayAndClock(date, now))
}

/** La frase del panel: explica la etiqueta en una línea. */
export function getGateSentence(
  vehicle: GateVehicle,
  context: GateSentenceContext = {},
  now: Date = new Date(),
): GateSentence {
  if (vehicle.active === false) {
    return {
      kind: 'inactive',
      tone: 'muted',
      title: 'Inactivo',
      description: context.canReactivate
        ? 'El portón la trata como una patente desconocida.'
        : 'El portón la trata como una patente desconocida. Solo la administración puede volver a activarlo.',
    }
  }

  switch (vehicle.accessLevel) {
    case 'residente': {
      const who = context.ownerIsViewer ? 'sigas' : context.ownerName ? `${context.ownerName} siga` : null
      return {
        kind: 'opens',
        tone: 'success',
        title: 'El portón abre solo',
        description: who
          ? `Al reconocer la patente, mientras ${who} viviendo en el condominio.`
          : 'Al reconocer la patente.',
      }
    }
    case 'visitante': {
      const visit = context.activeVisit
      return {
        kind: 'visit',
        tone: 'accent',
        title: 'Abre con una visita vigente',
        description: visit
          ? `Tiene una visita vigente: ${visit.visitorName}, hasta ${formatUntil(visit.validUntil, now)}.`
          : 'Solo si la patente tiene una visita vigente ese día.',
      }
    }
    default:
      return {
        kind: 'desk',
        tone: 'warning',
        title: 'Portería decide cada ingreso',
        description: 'El portón no abre solo: llega un aviso a portería para aprobar o rechazar.',
      }
  }
}
