import type { TraceTone } from './traceTone'

/**
 * Valores que el backend guarda en `AccessAttempt.decision`
 * (detections.service.ts y expiration.service.ts).
 */
export const ACCESS_DECISIONS = ['Permitido', 'Denegado', 'Duplicado', 'Pendiente', 'Expirado', 'Registrado'] as const

export type AccessDecision = (typeof ACCESS_DECISIONS)[number]

export interface AccessDecisionMeta {
  /** Nombre que ve la persona (el valor del servidor no se muestra tal cual). */
  label: string
  tone: TraceTone
  /** Qué pasó con el paso, en una línea. */
  description: string
}

// `Record<AccessDecision, …>` obliga a declarar aquí cualquier decisión nueva.
const ACCESS_DECISION_META: Record<AccessDecision, AccessDecisionMeta> = {
  Permitido: { label: 'Permitido', tone: 'success', description: 'Patente conocida o con pase: el portón se abrió' },
  Denegado: { label: 'Denegado', tone: 'danger', description: 'Nadie lo autorizó o alguien lo rechazó' },
  Pendiente: {
    label: 'Por aprobar',
    tone: 'warning',
    description: 'Patente desconocida esperando respuesta',
  },
  Expirado: { label: 'Sin respuesta', tone: 'muted', description: 'Nadie respondió en 5 minutos' },
  Duplicado: {
    label: 'Repetido',
    tone: 'muted',
    description: 'Segunda lectura del mismo paso; no abre de nuevo',
  },
  Registrado: {
    label: 'Solo registrado',
    tone: 'accent',
    description: 'Cámara en modo "solo registrar": no abre nada',
  },
}

const ACCESS_DECISION_SET: ReadonlySet<string> = new Set(ACCESS_DECISIONS)

export function isAccessDecision(value: unknown): value is AccessDecision {
  return typeof value === 'string' && ACCESS_DECISION_SET.has(value)
}

/** Etiqueta, tono y descripción; una decisión desconocida se muestra tal cual, en neutro. */
export function getAccessDecisionMeta(decision: string | null | undefined): AccessDecisionMeta {
  if (isAccessDecision(decision)) {
    return ACCESS_DECISION_META[decision]
  }

  return {
    label: decision || 'Sin decisión',
    tone: 'muted',
    description: 'Decisión no reconocida',
  }
}

/**
 * Decisión que se muestra ahora: un intento `Pendiente` cuyo plazo ya pasó se
 * ve como `Expirado` sin esperar a que el servidor lo cierre.
 */
export function getEffectiveDecision(
  attempt: { decision: string; expiresAt?: string | null },
  now: Date = new Date(),
): string {
  if (attempt.decision === 'Pendiente' && attempt.expiresAt) {
    const expiresAt = new Date(attempt.expiresAt).getTime()
    if (!Number.isNaN(expiresAt) && expiresAt <= now.getTime()) return 'Expirado'
  }
  return attempt.decision
}

export type AttemptDirection = 'entry' | 'exit' | 'unknown'

const DIRECTION_LABELS: Record<AttemptDirection, string> = {
  entry: 'Entrada',
  exit: 'Salida',
  unknown: 'Sin determinar',
}

export function getDirectionLabel(direction: AttemptDirection): string {
  return DIRECTION_LABELS[direction]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/**
 * Dirección de un intento de acceso. Se prefiere la de la pasada
 * (`passage.direction`, ya resuelta por prioridad entre cámaras); si es
 * `unknown` o no hay pasada, `detection.meta.direction` (la reporta el worker
 * LPR) y, por último, el sufijo de `method` (`Patente - Entrada|Salida`;
 * `Patente - Registro` no trae dirección). Es independiente del método.
 */
export function getAttemptDirection(attempt: {
  method?: string | null
  detection?: { meta?: unknown } | null
  passage?: { direction?: string | null } | null
}): AttemptDirection {
  const fromPassage = attempt.passage?.direction
  if (fromPassage === 'entry' || fromPassage === 'exit') return fromPassage

  const meta = attempt.detection?.meta
  const fromMeta = isRecord(meta) ? meta.direction : undefined
  if (fromMeta === 'entry' || fromMeta === 'exit') return fromMeta

  const suffix = attempt.method?.split(' - ')[1]?.trim()
  if (suffix === 'Entrada') return 'entry'
  if (suffix === 'Salida') return 'exit'
  return 'unknown'
}
