import type { AuditLogRow } from '@/types/audit'
import { buildAuditSentence } from './auditSentence'
import { softenMask } from './auditDiff'

/**
 * "Qué pasó" de los registros que son una acción y no una edición (abrir el portón, un ingreso
 * fallido, el canje de un QR…): una frase con su resultado y unos pocos datos con nombre.
 */

export interface AuditFact {
  label: string
  value: string
}

export interface AuditHappened {
  headline: string
  tone: 'success' | 'warning' | 'danger' | 'neutral'
  /** Aclaración bajo el título ("No hay cambios que comparar…"). */
  note: string | null
  facts: AuditFact[]
}

const ACTION_ENTITY_TYPES: ReadonlyArray<string> = [
  'ManualAccessOpen',
  'DoorOpenCommand',
  'DoorOpenHold',
  'DoorOpenRejected',
  'HubLinkRecovered',
  'HubDisplacement',
  'RetentionRun',
  'HubOta',
  'HubConfig',
  'HubReboot',
  'HubSecretRotation',
]

const NOT_AN_EDIT = 'No hay cambios que comparar: fue una acción, no una edición.'

const SOURCES: Record<string, string> = {
  manual: 'Apertura desde la web',
  lpr: 'Lector de patentes',
  'lpr-approval': 'Aprobada por la conserjería',
  agent_tool: 'Asistente de voz',
  concierge_response: 'Respuesta de un residente',
  kiosk_qr: 'Código QR en el kiosco',
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** ¿Este registro se cuenta como un hecho y no como un cambio de datos? */
export function isActionRecord(log: Pick<AuditLogRow, 'action' | 'entityType'>): boolean {
  if (log.action === 'LOGIN_FAILED' || log.action === 'VISIT_QR_VALIDATE' || log.action === 'RETENTION_SWEEP') return true
  return log.entityType !== null && ACTION_ENTITY_TYPES.includes(log.entityType)
}

export function buildAuditHappened(log: AuditLogRow): AuditHappened | null {
  if (!isActionRecord(log)) return null
  const sentence = buildAuditSentence(log)
  const nv = isRecord(log.newValue) ? log.newValue : {}
  const facts: AuditFact[] = []
  const door = log.entityLabel ? softenMask(log.entityLabel) : null
  if (door) facts.push({ label: 'Acceso', value: door })
  const source = typeof nv.source === 'string' ? SOURCES[nv.source] : undefined
  if (source) facts.push({ label: 'Motivo', value: source })

  if (log.action === 'LOGIN_FAILED') {
    if (typeof nv.attemptedEmail === 'string') facts.push({ label: 'Correo usado', value: softenMask(nv.attemptedEmail) })
    return { headline: 'No pudo iniciar sesión', tone: 'danger', note: sentence.detail, facts }
  }
  if (log.action === 'VISIT_QR_VALIDATE') {
    const granted = nv.result === 'granted'
    return { headline: granted ? 'El código sirvió y la visita pudo entrar' : 'El código fue rechazado', tone: granted ? 'success' : 'danger', note: granted ? null : sentence.detail, facts }
  }
  if (log.action === 'RETENTION_SWEEP') {
    return { headline: sentence.plain, tone: 'neutral', note: null, facts }
  }
  if (log.entityType === 'DoorOpenCommand') {
    const delivered = typeof nv.delivered === 'boolean' ? nv.delivered : typeof nv.modules === 'number' ? nv.modules > 0 : true
    return {
      headline: delivered ? 'Orden entregada al módulo del acceso' : 'La orden no llegó a ningún módulo',
      tone: delivered ? 'success' : 'warning',
      note: NOT_AN_EDIT,
      facts,
    }
  }
  if (log.entityType === 'DoorOpenRejected') {
    return { headline: 'El módulo no ejecutó la orden', tone: 'warning', note: NOT_AN_EDIT, facts }
  }
  if (log.entityType === 'ManualAccessOpen') {
    return { headline: 'Apertura pedida desde la web', tone: 'success', note: NOT_AN_EDIT, facts }
  }
  return { headline: sentence.plain, tone: 'neutral', note: NOT_AN_EDIT, facts }
}
