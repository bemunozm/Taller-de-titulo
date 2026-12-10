import { describe, expect, it } from 'vitest'
import { adminHomeWireSchema as adminHomeSchema, residentHomeSchema } from './home'

const NOW = '2026-12-09T18:00:00.000Z'

const TODAY = {
  passes: { total: 184, entries: 112, exits: 72, yesterdaySameTime: 150 },
  visits: { total: 23, insideNow: 5 },
  denied: { total: 3, yesterdaySameTime: 1 },
  manualOpenings: { total: 4, lastAt: NOW },
  peak: { hour: 8, passes: 31 },
  anomalies: { total: 5, open: 2 },
  typicalStayMinutes: 80,
}

function adminResponse(overrides: Record<string, unknown> = {}) {
  return {
    generatedAt: NOW,
    attention: { ok: true, data: [] },
    today: { ok: true, data: TODAY },
    week: { ok: true, data: [{ date: '2026-12-09', passes: 184 }] },
    system: {
      ok: true,
      data: {
        video: { health: 'ok', registered: 6, total: 6 },
        plates: { health: 'ok', reading: 2, enabled: 2 },
        guardian: { health: 'ok', watching: 3, enabled: 3 },
        accessPoints: [],
        passage: 'clear',
        intercom: null,
      },
    },
    gate: { ok: true, data: { insideNow: 5, awaitingResponse: 1, expectedLaterToday: 9, nextArrival: null, lastManualOpening: null } },
    community: {
      ok: true,
      data: {
        units: { total: 48, withFamily: 45, withoutFamily: 3 },
        families: { total: 46, withoutUnit: 1 },
        accounts: { total: 132, notActivated: 3 },
        vehicles: { total: 87, addedThisWeek: 2 },
      },
    },
    ...overrides,
  }
}

describe('adminHomeSchema', () => {
  it('acepta la respuesta del contrato; changes y household son opcionales', () => {
    const parsed = adminHomeSchema.parse(adminResponse())
    expect(parsed.changes).toBeUndefined()
    expect(parsed.household).toBeUndefined()
    expect(parsed.today.ok && parsed.today.data.passes.total).toBe(184)
  })

  it('una sección que el servidor marca fallida llega como fallida, sin tumbar las demás', () => {
    const parsed = adminHomeSchema.parse(adminResponse({ today: { ok: false } }))
    expect(parsed.today).toEqual({ ok: false })
    expect(parsed.system.ok).toBe(true)
  })

  it('una sección con forma inesperada se trata como fallida, no como ceros', () => {
    const parsed = adminHomeSchema.parse(adminResponse({ today: { ok: true, data: { passes: 'muchos' } } }))
    expect(parsed.today).toEqual({ ok: false })
    expect(parsed.week.ok).toBe(true)
  })

  it('un pendiente de un tipo que este frontend no conoce se descarta; los conocidos se conservan', () => {
    const parsed = adminHomeSchema.parse(
      adminResponse({
        attention: {
          ok: true,
          data: [
            { kind: 'plates-stopped', severity: 'warning', since: null, label: 'Acceso HD' },
            { kind: 'tipo-del-futuro', severity: 'warning', since: null },
          ],
        },
      }),
    )
    expect(parsed.attention.ok && parsed.attention.data).toEqual([
      { kind: 'plates-stopped', severity: 'warning', since: null, label: 'Acceso HD' },
    ])
  })

  it('el nombre del condominio es opcional y puede ser null (un servidor anterior no lo manda)', () => {
    expect(adminHomeSchema.parse(adminResponse()).condominiumName).toBeUndefined()
    expect(adminHomeSchema.parse(adminResponse({ condominiumName: null })).condominiumName).toBeNull()
    expect(adminHomeSchema.parse(adminResponse({ condominiumName: 'San Lorenzo' })).condominiumName).toBe('San Lorenzo')
  })

  it('la fecha del servidor es obligatoria', () => {
    expect(adminHomeSchema.safeParse({ ...adminResponse(), generatedAt: undefined }).success).toBe(false)
  })
})

describe('residentHomeSchema', () => {
  it('sin familia: household null', () => {
    const parsed = residentHomeSchema.parse({ generatedAt: NOW, household: null })
    expect(parsed.household).toBeNull()
    expect(parsed.visitsToday).toBeUndefined()
  })

  it('con familia: visitas, vehículos y movimientos, cada uno en su sección', () => {
    const parsed = residentHomeSchema.parse({
      generatedAt: NOW,
      household: { familyId: 'f', familyName: 'Díaz', unit: 'Casa 22', memberCount: 4, members: [{ id: 'u', name: 'Marcela' }], canManage: true },
      visitsToday: { ok: true, data: [{ id: 'v', visitorName: 'Javier', at: NOW, state: 'expected', byVehicle: false, validUntil: null, singleEntry: false }] },
      vehicles: { ok: false },
      movements: { ok: true, data: [] },
    })
    expect(parsed.vehicles).toEqual({ ok: false })
    expect(parsed.visitsToday?.ok).toBe(true)
  })
})
