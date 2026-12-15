import { beforeEach, describe, expect, it, vi } from 'vitest'
import { axiosError } from '@/test/traceFixtures'
import {
  EXPORT_AUDIT_CAP,
  getAuditCatalog,
  getAuditLogById,
  getAuditLogs,
  getAuditPeople,
  getAuditStats,
  listAllAuditLogs,
  toAuditRow,
} from './AuditAPI'

const http = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: http }))

const ROW = {
  id: '00000000-0000-4000-8000-000000000001',
  organizationId: 'org-1',
  module: 'CAMERAS',
  action: 'UPDATE',
  userId: 'u1',
  user: { id: 'u1', name: 'Carla Rojas', email: 'carla@x.cl', extra: 'no debe pasar' },
  actorRoles: ['Administrador', 7],
  entityId: 'cam-1',
  entityType: 'Camera',
  entityLabel: 'Portón 1',
  oldValue: { enableLpr: false },
  newValue: { enableLpr: true },
  metadata: { ip: '190.•••.•••.12', userAgent: 'x', statusCode: 200, secret: 'no debe pasar' },
  description: 'Configuración de cámara actualizada',
  createdAt: '2026-12-08T18:28:00.000Z',
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('toAuditRow', () => {
  it('conserva solo los campos conocidos y la IP tal como llega (ya enmascarada para quien no es super administrador)', () => {
    const row = toAuditRow(ROW)
    expect(row?.metadata).toEqual({ ip: '190.•••.•••.12', userAgent: 'x', statusCode: 200 })
    expect(row?.user).toEqual({ id: 'u1', name: 'Carla Rojas', email: 'carla@x.cl' })
    expect(row?.actorRoles).toEqual(['Administrador'])
    expect(row?.entityLabel).toBe('Portón 1')
    expect(row).not.toHaveProperty('organization')
  })

  it('la organización solo existe si el servidor la envía (super administrador); null = fila sin condominio', () => {
    expect(toAuditRow({ ...ROW, organization: { id: 'o1', name: 'San Lorenzo' } })?.organization).toEqual({ id: 'o1', name: 'San Lorenzo' })
    expect(toAuditRow({ ...ROW, organization: null })?.organization).toBeNull()
  })

  it('una fila sin id o sin fecha se descarta; los campos de texto vacíos quedan en null', () => {
    expect(toAuditRow({ ...ROW, id: 5 })).toBeNull()
    expect(toAuditRow({ ...ROW, createdAt: undefined })).toBeNull()
    expect(toAuditRow({ ...ROW, entityLabel: '', userId: '' })).toMatchObject({ entityLabel: null, userId: null })
    expect(toAuditRow(null)).toBeNull()
  })
})

describe('getAuditLogs', () => {
  it('manda solo los filtros con valor (lo vacío y los falsos no viajan, los verdaderos van como true)', async () => {
    http.get.mockResolvedValue({ data: { data: [ROW], meta: { total: 1, page: 1, limit: 40, totalPages: 1 } } })
    await getAuditLogs({ kind: 'changes', includeReads: true, module: '', action: 'LOGIN', userId: undefined, search: 'portón', page: 2, limit: 40 })
    expect(http.get).toHaveBeenCalledWith('/audit', {
      params: { kind: 'changes', includeReads: true, action: 'LOGIN', search: 'portón', page: 2, limit: 40 },
    })
    await getAuditLogs({ includeReads: false })
    expect(http.get).toHaveBeenLastCalledWith('/audit', { params: {} })
  })

  it('arma la página con los metadatos y descarta filas ilegibles', async () => {
    http.get.mockResolvedValue({ data: { data: [ROW, { id: 1 }], meta: { total: 30, page: 2, limit: 20, totalPages: 2 } } })
    const page = await getAuditLogs({})
    expect(page.data).toHaveLength(1)
    expect(page.meta).toEqual({ total: 30, page: 2, limit: 20, totalPages: 2 })
  })

  it('una respuesta sin forma no rompe: página vacía', async () => {
    http.get.mockResolvedValue({ data: 'nada' })
    expect(await getAuditLogs({})).toEqual({ data: [], meta: { total: 0, page: 1, limit: 0, totalPages: 0 } })
  })

  it('un 403 dice que no tienes permiso; otros errores, un mensaje propio', async () => {
    http.get.mockRejectedValueOnce(axiosError(403, ''))
    await expect(getAuditLogs({})).rejects.toMatchObject({ status: 403, message: 'No tienes permiso para ver la auditoría' })
    http.get.mockRejectedValueOnce(new Error('Network Error'))
    await expect(getAuditLogs({})).rejects.toMatchObject({ message: 'Network Error' })
  })
})

describe('getAuditLogById', () => {
  it('pide el registro con el id codificado; el 200 sin cuerpo es "no existe" (null)', async () => {
    http.get.mockResolvedValueOnce({ data: ROW }).mockResolvedValueOnce({ data: '' })
    expect((await getAuditLogById('a/b'))?.id).toBe(ROW.id)
    expect(http.get).toHaveBeenCalledWith('/audit/a%2Fb')
    expect(await getAuditLogById('x')).toBeNull()
  })

  it('un id inválido (400) tiene su mensaje', async () => {
    http.get.mockRejectedValue(axiosError(400, ''))
    await expect(getAuditLogById('x')).rejects.toMatchObject({ status: 400, message: 'El enlace de este registro no es válido' })
  })
})

describe('getAuditStats', () => {
  it('normaliza los totales: números reales, ingresos fallidos solo si llegan, y las listas de actividad', async () => {
    http.get.mockResolvedValue({
      data: {
        totalLogs: 312,
        people: 9,
        manualOpenings: 14,
        failedLogins: null,
        moduleStats: [{ module: 'CAMERAS', count: 120 }, { module: 5 }],
        topUsers: [
          { userId: 'u1', name: 'Carla Rojas', email: 'c@x.cl', count: 45 },
          { userId: 'u2', name: null, email: null, count: 3 },
          { name: 'sin id', count: 9 },
        ],
      },
    })
    const stats = await getAuditStats({ kind: undefined, startDate: 'a' })
    expect(http.get).toHaveBeenCalledWith('/audit/stats', { params: { startDate: 'a' } })
    expect(stats).toMatchObject({ totalLogs: 312, people: 9, manualOpenings: 14, failedLogins: null })
    expect(stats.moduleStats).toEqual([{ module: 'CAMERAS', count: 120 }])
    expect(stats.topUsers).toEqual([
      { userId: 'u1', name: 'Carla Rojas', email: 'c@x.cl', count: 45 },
      { userId: 'u2', name: null, email: null, count: 3 },
    ])
    expect(stats).not.toHaveProperty('actionStats')
  })

  it('el super administrador recibe los ingresos fallidos', async () => {
    http.get.mockResolvedValue({ data: { totalLogs: 1, failedLogins: 4 } })
    expect((await getAuditStats()).failedLogins).toBe(4)
  })

  it('un valor que no es número cuenta como cero y un 403 se explica', async () => {
    http.get.mockResolvedValueOnce({ data: { totalLogs: '312', people: -2 } })
    expect(await getAuditStats()).toMatchObject({ totalLogs: 0, people: 0 })
    http.get.mockRejectedValueOnce(axiosError(403, ''))
    await expect(getAuditStats()).rejects.toMatchObject({ message: 'No tienes permiso para ver los totales' })
  })
})

describe('getAuditPeople y getAuditCatalog', () => {
  it('personas: solo id y nombre, con el rango como filtro', async () => {
    http.get.mockResolvedValue({ data: [{ id: 'u1', name: 'Carla Rojas', email: 'no' }, { name: 'sin id' }] })
    expect(await getAuditPeople({ startDate: 'a', endDate: 'b', organizationId: undefined })).toEqual([{ id: 'u1', name: 'Carla Rojas' }])
    expect(http.get).toHaveBeenCalledWith('/audit/people', { params: { startDate: 'a', endDate: 'b' } })
  })

  it('catálogo: solo lo que el servidor marca con emisor es verdadero', async () => {
    http.get.mockResolvedValue({
      data: {
        kinds: ['all', 'changes', 'otro'],
        modules: [{ module: 'CAMERAS', emitted: true }, { module: 'MEDIAMTX', emitted: false }],
        actions: [{ action: 'LOGIN', emitted: true }, { action: 'ROLE_ASSIGN' }],
        entityTypes: ['Camera', 3],
      },
    })
    const catalog = await getAuditCatalog()
    expect(catalog.kinds).toEqual(['all', 'changes'])
    expect(catalog.modules).toEqual([{ module: 'CAMERAS', emitted: true }, { module: 'MEDIAMTX', emitted: false }])
    expect(catalog.actions).toEqual([{ action: 'LOGIN', emitted: true }, { action: 'ROLE_ASSIGN', emitted: false }])
    expect(catalog.entityTypes).toEqual(['Camera'])
  })
})

describe('listAllAuditLogs', () => {
  const pageOf = (count: number, total: number) => ({
    data: {
      data: Array.from({ length: count }, (_, index) => ({ ...ROW, id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}` })),
      meta: { total, page: 1, limit: 200, totalPages: Math.ceil(total / 200) },
    },
  })

  it('baja de 200 en 200 hasta tener todo y no marca truncado', async () => {
    http.get.mockResolvedValueOnce(pageOf(200, 250)).mockResolvedValueOnce(pageOf(50, 250))
    const result = await listAllAuditLogs({ kind: 'gate' })
    expect(result.items).toHaveLength(250)
    expect(result).toMatchObject({ total: 250, truncated: false })
    expect(http.get.mock.calls.map((call) => (call[1] as { params: { page: number; limit: number } }).params)).toEqual([
      { kind: 'gate', page: 1, limit: 200 },
      { kind: 'gate', page: 2, limit: 200 },
    ])
  })

  it('se detiene en el tope y avisa que hubo más', async () => {
    http.get.mockImplementation(async () => pageOf(200, 9000))
    const result = await listAllAuditLogs({})
    expect(result.items).toHaveLength(EXPORT_AUDIT_CAP)
    expect(result).toMatchObject({ total: 9000, truncated: true })
    expect(http.get).toHaveBeenCalledTimes(EXPORT_AUDIT_CAP / 200)
  })

  it('una página vacía corta el ciclo', async () => {
    http.get.mockResolvedValue(pageOf(0, 10))
    const result = await listAllAuditLogs({})
    expect(result.items).toHaveLength(0)
    expect(http.get).toHaveBeenCalledTimes(1)
  })
})
