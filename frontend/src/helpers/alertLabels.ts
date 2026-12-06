import type { AnomalyStatus } from '@/types/anomaly'
import { anomalyTypeLabel } from './securityAlerts'
import type { TraceTone } from './traceTone'

/**
 * Etiquetas de las alertas del Guardián, iguales en la lista y en el detalle.
 * El estado y el riesgo son dos cosas distintas: el estado dice qué hizo una
 * persona con la alerta; el riesgo, qué vio la IA.
 */

export interface AlertLabel {
  label: string
  tone: TraceTone
}

const STATUS_LABELS: Record<AnomalyStatus, AlertLabel> = {
  open: { label: 'Abierta', tone: 'warning' },
  reviewed: { label: 'Revisada', tone: 'success' },
  false_alarm: { label: 'Falsa alarma', tone: 'accent' },
  dismissed: { label: 'Descartada', tone: 'muted' },
}

export function alertStatusLabel(status: AnomalyStatus): AlertLabel {
  return STATUS_LABELS[status]
}

/** Qué significa cada estado, para el cuadro de resolución. */
export const ALERT_STATUS_HELP: Record<AnomalyStatus, string> = {
  open: 'Nadie la ha revisado',
  reviewed: 'Alguien la vio y era real',
  false_alarm: 'Alguien la vio y no era nada',
  dismissed: 'Se cerró sin revisar',
}

const RISK_LABELS: Record<string, AlertLabel> = {
  HIGH: { label: 'Riesgo alto', tone: 'danger' },
  MEDIUM: { label: 'Riesgo medio', tone: 'warning' },
  // El riesgo bajo va en neutro: el verde se leería como "todo bien" y todavía es una alerta.
  LOW: { label: 'Riesgo bajo', tone: 'muted' },
}

/**
 * Riesgo que mostró la IA. Mientras analiza dice "Analizando"; si falló o no
 * se usó (o devolvió un nivel desconocido) dice "Sin evaluar".
 */
export function alertRiskLabel(
  suspicionLevel: string | null | undefined,
  aiStatus: string | null | undefined,
): AlertLabel {
  if (aiStatus === 'pending') return { label: 'Analizando', tone: 'accent' }
  const known = suspicionLevel ? RISK_LABELS[suspicionLevel.toUpperCase()] : undefined
  return known ?? { label: 'Sin evaluar', tone: 'muted' }
}

/** Tipo de la alerta: "Intrusión en zona prohibida", "Merodeo prolongado" o "Actividad anómala". */
export function alertTypeText(type: string | null | undefined): string {
  return anomalyTypeLabel(type ?? null)
}

/** Texto de lo que dijo la IA, o por qué no hay. */
export function alertAiText(alert: {
  aiStatus?: string | null
  aiReasoning?: string | null
}): { kind: 'pending' | 'text' | 'failed' | 'skipped' | 'none'; text: string } {
  if (alert.aiStatus === 'pending') return { kind: 'pending', text: 'La IA está revisando la imagen. Se actualiza sola.' }
  const reasoning = alert.aiReasoning?.trim()
  if (reasoning) return { kind: 'text', text: reasoning }
  if (alert.aiStatus === 'failed') return { kind: 'failed', text: 'La IA no pudo revisar este evento. Míralo tú con la foto.' }
  if (alert.aiStatus === 'skipped') return { kind: 'skipped', text: 'La IA no revisó este evento.' }
  return { kind: 'none', text: 'Sin evaluación de la IA.' }
}
