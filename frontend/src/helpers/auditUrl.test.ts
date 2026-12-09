import { describe, expect, it } from 'vitest'
import {
  auditFilterChanges,
  buildAuditQuery,
  buildAuditTotalsQuery,
  countActiveAuditFilters,
  DEFAULT_AUDIT_FILTERS,
  hasActiveAuditFilters,
  readAuditFilters,
} from './auditUrl'
import { describeRecordsRange, lastDaysRange, rangeIncludesToday, resolveRecordsRange } from './recordsRange'

const ORG = '3f1c2a52-0d0f-4c3e-9d57-1d4c3c2f9a10'

describe('readAuditFilters', () => {
  it('sin parámetros: 7 días, todo y sin consultas', () => {
    expect(readAuditFilters(new URLSearchParams())).toEqual(DEFAULT_AUDIT_FILTERS)
  })

  it('lee todo el estado de la URL', () => {
    const filters = readAuditFilters(
      new URLSearchParams(`range=custom&from=2026-12-01&to=2026-12-05&person=u1&area=CAMERAS&action=LOGIN_FAILED&kind=gate&reads=1&q=  portón &org=${ORG}&entityType=Camera&entityId=c1`),
    )
    expect(filters).toEqual({
      range: { preset: 'custom', from: '2026-12-01', to: '2026-12-05' },
      person: 'u1',
      area: 'CAMERAS',
      action: 'LOGIN_FAILED',
      kind: 'gate',
      includeReads: true,
      org: ORG,
      entityType: 'Camera',
      entityId: 'c1',
      query: 'portón',
    })
  })

  it('descarta lo inválido', () => {
    const filters = readAuditFilters(new URLSearchParams('range=ayer&kind=todo&area=drop table&action=x y&org=nope&reads=yes&from=2026-12-01&entityType=Camera'))
    expect(filters.range).toEqual({ preset: '7d', from: '', to: '' })
    expect(filters.kind).toBe('all')
    expect(filters.area).toBe('')
    expect(filters.action).toBe('')
    expect(filters.org).toBe('')
    expect(filters.includeReads).toBe(false)
    // Un tipo sin id no sirve para filtrar.
    expect(filters.entityType).toBe('')
  })

  it('recorta la búsqueda al largo que acepta el servidor', () => {
    expect(readAuditFilters(new URLSearchParams(`q=${'a'.repeat(300)}`)).query).toHaveLength(100)
  })

  it('las fechas solo valen con el período "Otro"', () => {
    expect(readAuditFilters(new URLSearchParams('range=30d&from=2026-12-01&to=2026-12-05')).range).toEqual({ preset: '30d', from: '', to: '' })
  })
})

describe('auditFilterChanges', () => {
  it('los valores por defecto se quitan de la URL', () => {
    const changes = auditFilterChanges(DEFAULT_AUDIT_FILTERS)
    expect(Object.values(changes).every((value) => value === null)).toBe(true)
  })

  it('lo elegido se escribe', () => {
    const changes = auditFilterChanges({ ...DEFAULT_AUDIT_FILTERS, kind: 'sessions', includeReads: true, person: 'u1', range: { preset: 'yesterday', from: '', to: '' } })
    expect(changes).toMatchObject({ kind: 'sessions', reads: '1', person: 'u1', range: 'yesterday', area: null })
  })

  it('ida y vuelta', () => {
    const original = { ...DEFAULT_AUDIT_FILTERS, kind: 'privacy' as const, area: 'PRIVACY', action: 'DATA_ERASURE', range: { preset: 'custom' as const, from: '2026-11-01', to: '2026-11-30' } }
    const params = new URLSearchParams()
    for (const [name, value] of Object.entries(auditFilterChanges(original))) if (value !== null) params.set(name, value)
    expect(readAuditFilters(params)).toEqual(original)
  })
})

describe('filtros activos', () => {
  it('el valor inicial no cuenta', () => {
    expect(hasActiveAuditFilters(DEFAULT_AUDIT_FILTERS)).toBe(false)
    expect(countActiveAuditFilters(DEFAULT_AUDIT_FILTERS)).toBe(0)
  })

  it('cada filtro suma', () => {
    const filters = { ...DEFAULT_AUDIT_FILTERS, person: 'u1', includeReads: true, range: { preset: 'today' as const, from: '', to: '' } }
    expect(hasActiveAuditFilters(filters)).toBe(true)
    expect(countActiveAuditFilters(filters)).toBe(3)
  })

  it('la acción cuenta como filtro', () => {
    const filters = { ...DEFAULT_AUDIT_FILTERS, action: 'LOGIN' }
    expect(hasActiveAuditFilters(filters)).toBe(true)
    expect(countActiveAuditFilters(filters)).toBe(1)
  })

  it('la búsqueda tiene su propio recuadro y no cuenta', () => {
    expect(hasActiveAuditFilters({ ...DEFAULT_AUDIT_FILTERS, query: 'portón' })).toBe(false)
  })
})

describe('buildAuditQuery', () => {
  const range = { from: '2026-12-02T03:00:00.000Z', to: '2026-12-09T02:59:59.999Z' }

  it('traduce los filtros a parámetros del servidor', () => {
    expect(buildAuditQuery({ ...DEFAULT_AUDIT_FILTERS, kind: 'gate', area: 'CAMERAS', person: 'u1', query: 'x', includeReads: true }, range, { isSuperAdmin: false })).toEqual({
      kind: 'gate',
      includeReads: true,
      module: 'CAMERAS',
      action: undefined,
      userId: 'u1',
      organizationId: undefined,
      entityType: undefined,
      entityId: undefined,
      startDate: range.from,
      endDate: range.to,
      search: 'x',
    })
  })

  it('la acción elegida se envía al servidor', () => {
    expect(buildAuditQuery({ ...DEFAULT_AUDIT_FILTERS, action: 'LOGIN_FAILED' }, range, { isSuperAdmin: false }).action).toBe('LOGIN_FAILED')
  })

  it('los totales se piden sin el tipo pero con todo lo demás', () => {
    const query = buildAuditQuery(
      { ...DEFAULT_AUDIT_FILTERS, kind: 'changes', area: 'ROLES', action: 'UPDATE', person: 'u1', includeReads: true, query: 'x', org: ORG },
      range,
      { isSuperAdmin: true },
    )
    const totals = buildAuditTotalsQuery(query)
    expect(query.kind).toBe('changes')
    expect(totals.kind).toBeUndefined()
    expect(totals).toMatchObject({ module: 'ROLES', action: 'UPDATE', userId: 'u1', includeReads: true, search: 'x', organizationId: ORG, startDate: range.from, endDate: range.to })
  })

  it('"Todo" no envía kind', () => {
    expect(buildAuditQuery(DEFAULT_AUDIT_FILTERS, range, { isSuperAdmin: false }).kind).toBeUndefined()
  })

  it('el condominio solo se envía si eres super administrador', () => {
    const filters = { ...DEFAULT_AUDIT_FILTERS, org: ORG }
    expect(buildAuditQuery(filters, range, { isSuperAdmin: false }).organizationId).toBeUndefined()
    expect(buildAuditQuery(filters, range, { isSuperAdmin: true }).organizationId).toBe(ORG)
  })
})

describe('recordsRange', () => {
  const now = new Date(2026, 11, 8, 15, 30)

  it('hoy, ayer, 7 y 30 días en hora local', () => {
    const today = resolveRecordsRange({ preset: 'today', from: '', to: '' }, now)
    const yesterday = resolveRecordsRange({ preset: 'yesterday', from: '', to: '' }, now)
    const week = resolveRecordsRange({ preset: '7d', from: '', to: '' }, now)
    if (!today.ok || !yesterday.ok || !week.ok) throw new Error('rango inválido')
    expect(new Date(today.from).getDate()).toBe(8)
    expect(new Date(yesterday.to).getDate()).toBe(7)
    expect(new Date(week.from).getDate()).toBe(2)
    expect(week.days).toBe(7)
  })

  it('un rango "Otro" invertido o de más de 90 días se explica', () => {
    expect(resolveRecordsRange({ preset: 'custom', from: '2026-12-05', to: '2026-12-01' }, now)).toMatchObject({ ok: false })
    const long = resolveRecordsRange({ preset: 'custom', from: '2026-01-01', to: '2026-12-01' }, now)
    expect(long).toEqual({ ok: false, error: 'El rango máximo es de 90 días.' })
  })

  it('solo avisa de registros nuevos si el período llega hasta hoy', () => {
    expect(rangeIncludesToday({ preset: '7d', from: '', to: '' }, now)).toBe(true)
    expect(rangeIncludesToday({ preset: 'yesterday', from: '', to: '' }, now)).toBe(false)
    expect(rangeIncludesToday({ preset: 'custom', from: '2026-12-01', to: '2026-12-05' }, now)).toBe(false)
    expect(rangeIncludesToday({ preset: 'custom', from: '2026-12-01', to: '2026-12-08' }, now)).toBe(true)
  })

  it('describe el período bajo el título', () => {
    expect(describeRecordsRange({ preset: '7d', from: '', to: '' }, now)).toBe('Últimos 7 días · del 2 al 8 de diciembre')
    expect(describeRecordsRange({ preset: 'today', from: '', to: '' }, now)).toBe('Hoy · martes 8 de diciembre')
    expect(describeRecordsRange({ preset: 'yesterday', from: '', to: '' }, now)).toBe('Ayer · lunes 7 de diciembre')
    expect(describeRecordsRange({ preset: 'custom', from: '2026-11-28', to: '2026-12-03' }, now)).toBe('Del 28 de noviembre al 3 de diciembre')
  })

  it('lastDaysRange arma un período personalizado que termina hoy', () => {
    expect(lastDaysRange(90, now)).toEqual({ preset: 'custom', from: '2026-09-10', to: '2026-12-08' })
  })
})
