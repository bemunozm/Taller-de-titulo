import { describe, expect, it } from 'vitest'
import type { Community } from '@/types/home'
import { buildCommunityRows } from './homeCommunity'

function community(overrides: Partial<Community> = {}): Community {
  return {
    units: { total: 48, withFamily: 45, withoutFamily: 3 },
    families: { total: 46, withoutUnit: 1 },
    accounts: { total: 132, notActivated: 3 },
    vehicles: { total: 87, addedThisWeek: 2 },
    ...overrides,
  }
}

describe('buildCommunityRows', () => {
  it('casas: el total es con familia + sin familia y el texto dice lo que falta', () => {
    const [units] = buildCommunityRows(community())
    expect(units.total).toBe(48)
    expect(units.total).toBe(45 + 3)
    expect(units.detail).toBe('45 con familia · 3 sin familia')
  })

  it('"Todas con familia" solo cuando no falta ninguna y hay casas', () => {
    const [full] = buildCommunityRows(community({ units: { total: 48, withFamily: 48, withoutFamily: 0 } }))
    expect(full.detail).toBe('Todas con familia')
    const [none] = buildCommunityRows(community({ units: { total: 0, withFamily: 0, withoutFamily: 0 } }))
    expect(none.detail).toBe('Todavía no hay casas registradas')
  })

  it('familias, cuentas y vehículos dicen lo pendiente o que no falta nada', () => {
    const rows = buildCommunityRows(community())
    expect(rows[1].detail).toBe('1 todavía sin casa asignada')
    expect(rows[2].detail).toBe('3 no han activado su cuenta')
    expect(rows[3].detail).toBe('2 agregados esta semana')
    const clean = buildCommunityRows(
      community({ families: { total: 46, withoutUnit: 0 }, accounts: { total: 132, notActivated: 0 }, vehicles: { total: 87, addedThisWeek: 0 } }),
    )
    expect(clean[1].detail).toBe('Todas con casa asignada')
    expect(clean[2].detail).toBe('Todas activaron su cuenta')
    expect(clean[3].detail).toBe('Ninguno nuevo esta semana')
  })
})
