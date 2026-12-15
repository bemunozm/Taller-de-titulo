import { getAccessDecisionMeta, type AccessDecisionMeta } from './accessDecision'

/**
 * Resultado del interlock de seguridad del portón. El backend deja la decisión
 * en `Permitido` y agrega al `reason` un sufijo " - Apertura <estado>: ...".
 * Solo se detecta por el prefijo; el resto del texto solo afina la causa.
 */
export type GateSafetyOutcome =
  | { kind: 'held'; seconds: number | null; joined: boolean }
  | { kind: 'cancelled'; cause: 'person' | 'no-signal' | 'unknown'; seconds: number | null }
  | { kind: 'failed' }
  | { kind: 'discarded' }
  /** Una persona abrió con el aviso a la vista: el portón SÍ se abrió. */
  | { kind: 'warned'; cause: 'person' | 'no-signal' | 'unknown' }

function gateCause(reason: string): 'person' | 'no-signal' | 'unknown' {
  return /sin señal/i.test(reason) ? 'no-signal' : /persona/i.test(reason) ? 'person' : 'unknown'
}

function secondsAfter(reason: string, pattern: RegExp): number | null {
  const match = pattern.exec(reason)
  if (!match) return null
  const seconds = Number(match[1])
  return Number.isFinite(seconds) ? seconds : null
}

/** Último tramo ` - ` del motivo: el backend siempre agrega ahí el sufijo del interlock. */
function lastSegment(reason: string): string {
  const parts = reason.split(' - ')
  return (parts[parts.length - 1] ?? '').trim()
}

/**
 * Qué hizo el interlock con la apertura, o `null` si el motivo no habla de él. Solo mira el
 * ÚLTIMO tramo ` - ` y por su inicio: el resto del motivo puede traer texto libre.
 */
export function gateSafetyOutcome(reason: string | null | undefined): GateSafetyOutcome | null {
  if (!reason) return null
  const suffix = lastSegment(reason)
  if (suffix.startsWith('Apertura cancelada')) {
    return { kind: 'cancelled', cause: gateCause(suffix), seconds: secondsAfter(suffix, /durante (\d+) s/) }
  }
  if (suffix.startsWith('Apertura fallida')) return { kind: 'failed' }
  if (suffix.startsWith('Apertura descartada')) return { kind: 'discarded' }
  if (suffix.startsWith('Apertura con aviso')) return { kind: 'warned', cause: gateCause(suffix) }
  if (suffix.startsWith('Apertura retenida')) {
    return {
      kind: 'held',
      seconds: secondsAfter(suffix, /^Apertura retenida (\d+) s/),
      joined: /junto con la anterior/i.test(suffix),
    }
  }
  return null
}

/** El portón NO se abrió (o todavía no) aunque el vehículo estaba autorizado. */
export function gateDidNotOpen(outcome: GateSafetyOutcome | null): boolean {
  if (!outcome) return false
  if (outcome.kind === 'warned') return false
  return outcome.kind !== 'held' || outcome.seconds === null
}

/** Frase para cuando el portón se abrió pese al interlock ("Se abrió con una persona en la puerta peatonal."), o `null`. */
export function gateOpenedSentence(outcome: GateSafetyOutcome | null): string | null {
  if (outcome?.kind === 'held' && outcome.seconds !== null) {
    return `Esperó ${outcome.seconds} s porque había una persona en la puerta peatonal.`
  }
  if (outcome?.kind === 'warned') {
    if (outcome.cause === 'person') return 'Se abrió con una persona en la puerta peatonal.'
    if (outcome.cause === 'no-signal') return 'Se abrió sin señal de la cámara de la puerta peatonal.'
    return 'Se abrió con un aviso de la puerta peatonal.'
  }
  return null
}

/** Nota corta para listas compactas ("Había una persona en la puerta peatonal"), o `null` sin interlock. */
export function gateOutcomeNote(outcome: GateSafetyOutcome | null): string | null {
  if (!outcome) return null
  switch (outcome.kind) {
    case 'held':
      return outcome.seconds !== null
        ? `Esperó ${outcome.seconds} s por una persona en la puerta peatonal`
        : 'Espera que se despeje la puerta peatonal'
    case 'cancelled':
      if (outcome.cause === 'no-signal') return 'Sin señal de la cámara de seguridad del portón'
      if (outcome.cause === 'person') return 'Había una persona en la puerta peatonal'
      return 'Apertura cancelada'
    case 'failed':
      return 'Error al abrir el portón'
    case 'discarded':
      return 'Apertura descartada'
    case 'warned':
      if (outcome.cause === 'person') return 'Se abrió con una persona en la puerta peatonal'
      if (outcome.cause === 'no-signal') return 'Se abrió sin señal de la cámara de la puerta peatonal'
      return 'Se abrió con un aviso de la puerta peatonal'
  }
}

/**
 * Etiqueta, tono y descripción del resultado de un paso. Igual que
 * `getAccessDecisionMeta`, salvo un `Permitido` cuyo portón no se abrió: ahí se
 * muestra en advertencia, no en el verde de "permitido".
 */
export function getAttemptStatusMeta(decision: string | null | undefined, reason?: string | null): AccessDecisionMeta {
  if (decision === 'Permitido') {
    const outcome = gateSafetyOutcome(reason)
    if (outcome?.kind === 'held' && outcome.seconds === null) {
      return { label: 'En espera', tone: 'warning', description: 'Vehículo autorizado: la apertura espera a que se despeje la puerta peatonal' }
    }
    if (outcome && gateDidNotOpen(outcome)) {
      return { label: 'No se abrió', tone: 'warning', description: 'Vehículo autorizado, pero el portón no se abrió' }
    }
  }
  return getAccessDecisionMeta(decision)
}
