import type { AuditLogRow } from '@/types/audit'
import type { SystemLogDetail } from '@/types/logs'
import { formatMilliseconds, type TechnicalDataModel, type TechnicalRow } from './technicalData'

/**
 * Datos técnicos de un registro: lo que sirve para soporte, con nombre y unidad, y el registro tal como
 * lo entregó el servidor en JSON (sin reconstruir ni agregar nada).
 */

/** ¿La IP llegó enmascarada del servidor (para quien no es super administrador)? */
export function isMaskedIp(ip: string): boolean {
  return ip.includes('•') || ip === '***'
}

export function getAuditTechnicalData(log: AuditLogRow): TechnicalDataModel {
  const rows: TechnicalRow[] = [{ label: 'Registro', value: log.id, mono: true, copy: true }]
  rows.push({ label: 'Módulo', value: log.module, mono: true })
  rows.push({ label: 'Acción', value: log.action, mono: true })
  if (log.entityType) rows.push({ label: 'Tipo de dato', value: log.entityType, mono: true })
  if (log.entityId) rows.push({ label: 'Identificador del dato', value: log.entityId, mono: true, copy: true })
  const meta = log.metadata
  if (meta?.method || meta?.endpoint) rows.push({ label: 'Petición', value: [meta.method, meta.endpoint].filter(Boolean).join(' '), mono: true })
  if (typeof meta?.statusCode === 'number') rows.push({ label: 'Código de respuesta', value: String(meta.statusCode) })
  if (typeof meta?.duration === 'number') rows.push({ label: 'Tiempo de respuesta', value: formatMilliseconds(meta.duration) })
  if (meta?.requestId) rows.push({ label: 'Identificador de seguimiento', value: meta.requestId, mono: true, copy: true })
  // La IP se muestra como llegó: el servidor la enmascara para quien no es super administrador.
  if (meta?.ip) rows.push({ label: isMaskedIp(meta.ip) ? 'Dirección IP (parcial)' : 'Dirección IP', value: meta.ip, mono: true })
  if (meta?.userAgent) rows.push({ label: 'Navegador (texto completo)', value: meta.userAgent.slice(0, 300), mono: true })
  return { rows, json: JSON.stringify(log, null, 2), filename: `auditoria-${log.id.slice(0, 8)}` }
}

export function getSystemLogTechnicalData(log: SystemLogDetail): TechnicalDataModel {
  const rows: TechnicalRow[] = [{ label: 'Registro', value: log.id, mono: true, copy: true }]
  rows.push({ label: 'Servicio (código)', value: log.service, mono: true })
  rows.push({ label: 'Tipo (código)', value: log.type, mono: true })
  rows.push({ label: 'Nivel (código)', value: log.level, mono: true })
  if (log.method || log.url) rows.push({ label: 'Petición', value: [log.method, log.url].filter(Boolean).join(' '), mono: true })
  if (log.correlationId) rows.push({ label: 'Identificador de seguimiento', value: log.correlationId, mono: true, copy: true })
  if (log.ipAddress) rows.push({ label: 'Dirección IP', value: log.ipAddress, mono: true })
  if (log.userAgent) rows.push({ label: 'Navegador (texto completo)', value: log.userAgent.slice(0, 300), mono: true })
  return { rows, json: JSON.stringify(log, null, 2), filename: `registro-${log.id.slice(0, 8)}` }
}
