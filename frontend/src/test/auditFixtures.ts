import type { AuditLogRow } from '@/types/audit'
import type { SystemLogRow } from '@/types/logs'

let counter = 0

/** Una fila de la bitácora con lo mínimo; cada prueba pisa lo que le interesa. */
export function makeAuditRow(overrides: Partial<AuditLogRow> = {}): AuditLogRow {
  counter += 1
  return {
    id: `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`,
    organizationId: 'org-1',
    module: 'CAMERAS',
    action: 'UPDATE',
    userId: 'user-1',
    user: { id: 'user-1', name: 'Carla Rojas', email: 'carla.rojas@sanlorenzo.cl' },
    actorRoles: ['Administrador'],
    entityId: 'cam-1',
    entityType: 'Camera',
    entityLabel: 'Portón 1',
    oldValue: null,
    newValue: null,
    metadata: { ip: '190.12.34.12', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0 Safari/537.36' },
    description: 'Configuración de cámara actualizada',
    createdAt: '2026-12-08T18:28:00.000Z',
    ...overrides,
  }
}

export function makeLogRow(overrides: Partial<SystemLogRow> = {}): SystemLogRow {
  counter += 1
  return {
    id: `11111111-1111-4111-8111-${String(counter).padStart(12, '0')}`,
    level: 'INFO',
    type: 'HTTP_REQUEST',
    service: 'BACKEND',
    message: 'Se consultó la lista de visitas',
    method: 'GET',
    url: '/visits',
    statusCode: 200,
    responseTime: 41,
    errorMessage: null,
    correlationId: null,
    ipAddress: null,
    createdAt: '2026-12-08T18:32:08.000Z',
    ...overrides,
  }
}
