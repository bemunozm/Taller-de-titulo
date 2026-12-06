import type { AnomalyStatus } from '@/types/anomaly'

/** Ruta del detalle de una anomalía. */
export function anomalyDetailPath(id: string): string {
  return `/traceability/anomalies/${encodeURIComponent(id)}`
}

/** Confianza de la IA como porcentaje entero ("92%"). */
export function formatAnomalyConfidence(confidence: number): string {
  return `${Math.round(confidence * 100)}%`
}

/** Duración en segundos como "1 min 5 s" / "45 s"; `null` si no hay dato. */
export function formatAnomalyDuration(seconds: number | null | undefined): string | null {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return null
  const total = Math.round(seconds)
  const minutes = Math.floor(total / 60)
  const rest = total % 60
  return minutes > 0 ? `${minutes} min ${rest} s` : `${rest} s`
}

export interface AnomalyStatusAction {
  /** Estado al que lleva la acción. */
  target: AnomalyStatus
  label: string
  /** Título del diálogo de confirmación. */
  dialogTitle: string
  /** Texto del botón de confirmación. */
  confirmLabel: string
  toastMessage: string
}

const STATUS_ACTIONS: Record<AnomalyStatus, AnomalyStatusAction> = {
  reviewed: {
    target: 'reviewed',
    label: 'Marcar revisada',
    dialogTitle: 'Marcar como revisada',
    confirmLabel: 'Marcar revisada',
    toastMessage: 'Anomalía marcada como revisada',
  },
  dismissed: {
    target: 'dismissed',
    label: 'Descartar',
    dialogTitle: 'Descartar anomalía',
    confirmLabel: 'Descartar',
    toastMessage: 'Anomalía descartada',
  },
  false_alarm: {
    target: 'false_alarm',
    label: 'Falsa alarma',
    dialogTitle: 'Marcar como falsa alarma',
    confirmLabel: 'Marcar falsa alarma',
    toastMessage: 'Anomalía marcada como falsa alarma',
  },
  open: {
    target: 'open',
    label: 'Reabrir',
    dialogTitle: 'Reabrir anomalía',
    confirmLabel: 'Reabrir',
    toastMessage: 'Anomalía reabierta',
  },
}

/** Acciones según el estado actual: una abierta se resuelve; una resuelta solo se reabre. */
export function anomalyStatusActions(status: AnomalyStatus): AnomalyStatusAction[] {
  return status === 'open'
    ? [STATUS_ACTIONS.reviewed, STATUS_ACTIONS.dismissed, STATUS_ACTIONS.false_alarm]
    : [STATUS_ACTIONS.open]
}

/** Refresco mientras la IA analiza: cada 5 s y como máximo 24 veces (~2 min). */
export const ANOMALY_AI_POLL_MS = 5_000
export const ANOMALY_AI_POLL_MAX_UPDATES = 24

/**
 * Intervalo de refresco mientras la IA analiza (`aiStatus = 'pending'`), con
 * tope de intentos: complementa a `security:anomaly_updated` si el socket cae.
 */
export function anomalyAiPollInterval(isPending: boolean, updateCount: number): number | false {
  return isPending && updateCount < ANOMALY_AI_POLL_MAX_UPDATES ? ANOMALY_AI_POLL_MS : false
}
