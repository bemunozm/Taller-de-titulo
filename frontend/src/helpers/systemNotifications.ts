import type { SystemNotificationData } from '@/services/pushClient'
import type { NotificationItem, NotificationPatch } from '@/types/notifications'

/** Aviso de una visita que espera aprobación (el que `sw.js` deja fijo en pantalla). */
export const CALL_EVENT_KEY = 'intercom.call'

/** Ids de los avisos que ya no esperan respuesta (resueltos o vencidos) según la caché de pendientes. */
export function settledNotificationIds(items: readonly NotificationItem[] | undefined): Set<string> {
  return new Set((items ?? []).filter((item) => item.status === 'resolved' || item.status === 'expired').map((item) => item.id))
}

/** ¿Un `notification:updated` deja esos avisos sin nada que responder (resuelto, vencido o eliminado)? */
export function patchSettlesNotifications(patch: NotificationPatch): boolean {
  return patch.deleted === true || patch.status === 'resolved' || patch.status === 'expired'
}

/**
 * ¿Hay que quitar de la bandeja del sistema este aviso? Sí si su aviso dentro de Vigilia ya se resolvió o
 * venció (lo respondió esta persona u otro integrante de la familia), o si es un llamado de visita cuya espera
 * ya terminó. Un llamado vigente se deja: sigue esperando respuesta.
 */
export function isStaleSystemNotification(
  data: SystemNotificationData,
  settledIds: ReadonlySet<string>,
  nowMs: number,
): boolean {
  if (data.notificationId !== null && settledIds.has(data.notificationId)) return true
  if (data.eventKey !== CALL_EVENT_KEY || data.expiresAt === null) return false
  const expiresAt = Date.parse(data.expiresAt)
  return Number.isFinite(expiresAt) && expiresAt <= nowMs
}
