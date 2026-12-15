import { formatChileDateTime } from '@/helpers/chileTime'
import { getAuditActionLabel, type AuditLogRow } from '@/types/audit'
import { entityTypeLabel } from './auditFormat'
import { buildAuditSentence, rowAreaLabel } from './auditSentence'
import { escapeCsvCell } from './traceCsv'
import { visibleUserEmail } from './userDisplay'

const BOM = '﻿'

/**
 * Cabeceras en español llano. La fecha dice su zona. La de condominio solo está si algún registro
 * la trae (super administrador).
 */
export const AUDIT_CSV_HEADERS = [
  'Fecha (hora de Chile)',
  'Quién',
  'Correo de quien lo hizo',
  'Qué pasó',
  'Área',
  'Acción',
  'Tipo de lo afectado',
  'Identificador de lo afectado',
  'Detalle',
  'IP',
  'Resultado',
] as const

/**
 * CSV de la bitácora filtrada: se abre bien en Excel (BOM UTF-8, comillas escapadas, fecha en hora de
 * Chile). La IP sale tal como llegó del servidor: enmascarada si quien exporta no es super administrador.
 */
export function buildAuditCsv(logs: ReadonlyArray<AuditLogRow>): string {
  const withOrganization = logs.some((log) => log.organization !== undefined)
  const headers: string[] = [...AUDIT_CSV_HEADERS]
  if (withOrganization) headers.push('Condominio')
  const rows = logs.map((log) => {
    const sentence = buildAuditSentence(log)
    const cells = [
      formatChileDateTime(log.createdAt),
      log.user?.name || 'Sistema',
      visibleUserEmail(log.user?.email) ?? '',
      sentence.plain,
      rowAreaLabel(log),
      getAuditActionLabel(log.action),
      entityTypeLabel(log.entityType),
      log.entityId ?? '',
      sentence.failed ? '' : (sentence.detail ?? ''),
      log.metadata?.ip ?? '',
      sentence.failed ? 'No se completó' : 'Listo',
    ]
    if (withOrganization) cells.push(log.organization?.name ?? '')
    return cells
  })
  const lines = [headers, ...rows].map((row) => row.map(escapeCsvCell).join(','))
  return `${BOM}${lines.join('\r\n')}\r\n`
}
