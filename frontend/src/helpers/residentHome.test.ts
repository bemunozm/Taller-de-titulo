import { describe, expect, it } from 'vitest'
import type { Movement, VehicleRow, VisitToday } from '@/types/home'
import {
  buildSummary,
  describeMovement,
  describeVehicleMovement,
  describeVisitToday,
  householdPlace,
  householdSummary,
  unitPlace,
  visitStateChip,
} from './residentHome'

const NOW = new Date('2026-12-09T18:00:00.000Z') // 15:00 en Chile

function visit(overrides: Partial<VisitToday>): VisitToday {
  return {
    id: 'v',
    visitorName: 'Javier Pérez',
    at: '2026-12-09T20:30:00.000Z',
    state: 'expected',
    byVehicle: false,
    validUntil: null,
    singleEntry: false,
    ...overrides,
  }
}

function vehicle(overrides: Partial<VehicleRow>): VehicleRow {
  return { id: 'c', plate: 'LPXD18', label: 'Suzuki Swift', lastMovement: null, away: false, ...overrides }
}

const text = (parts: ReturnType<typeof buildSummary>) => parts.map((part) => part.text).join('')

describe('buildSummary', () => {
  it('visitas esperadas, personas dentro y vehículos fuera', () => {
    const parts = buildSummary(
      [visit({}), visit({ id: '2', state: 'expected' }), visit({ id: '3', state: 'inside' })],
      [vehicle({ away: true })],
    )
    expect(text(parts)).toBe('Hoy esperas 2 visitas y hay 1 persona de visita en tu casa. Tu Suzuki Swift todavía está fuera.')
    expect(parts.filter((part) => part.strong).map((part) => part.text)).toEqual(['2 visitas', '1 persona'])
  })

  it('sin visitas dice que no espera, pero solo si la sección llegó', () => {
    expect(text(buildSummary([], []))).toBe('Hoy no esperas visitas.')
    expect(text(buildSummary(null, []))).toBe('')
    expect(text(buildSummary(null, [vehicle({ away: true })]))).toBe('Tu Suzuki Swift todavía está fuera.')
  })

  it('una sola visita y varios vehículos fuera', () => {
    expect(text(buildSummary([visit({})], [vehicle({ away: true }), vehicle({ id: 'd', away: true })]))).toBe(
      'Hoy esperas 1 visita. 2 de tus vehículos todavía están fuera.',
    )
  })

  it('un vehículo sin descripción se nombra por la patente', () => {
    expect(text(buildSummary([], [vehicle({ label: null, away: true })]))).toBe(
      'Hoy no esperas visitas. Tu LPXD18 todavía está fuera.',
    )
  })
})

describe('describeVisitToday y visitStateChip', () => {
  it('esperada: cómo llega y hasta cuándo puede entrar', () => {
    expect(describeVisitToday(visit({ validUntil: '2026-12-09T23:00:00.000Z' }), NOW)).toBe(
      'Llega a pie · puede entrar hasta las 20:00',
    )
    expect(describeVisitToday(visit({ byVehicle: true, singleEntry: true }), NOW)).toBe('Llega en auto · un solo ingreso')
  })

  it('dentro y salida', () => {
    expect(describeVisitToday(visit({ state: 'inside', byVehicle: true, at: '2026-12-09T17:10:00.000Z' }), NOW)).toBe(
      'Entró en auto hace 50 min',
    )
    expect(describeVisitToday(visit({ state: 'left', at: '2026-12-09T17:10:00.000Z' }), NOW)).toBe('Entró a pie a las 14:10 y ya salió')
  })

  it('cada estado tiene su etiqueta con texto (no solo color)', () => {
    expect(visitStateChip('expected').label).toBe('Esperada')
    expect(visitStateChip('inside').label).toBe('En el condominio')
    expect(visitStateChip('left').label).toBe('Salió')
    expect(visitStateChip('awaiting').label).toBe('Espera tu respuesta')
  })
})

describe('describeVehicleMovement', () => {
  it('entró hoy, salió ayer y no ha vuelto, y sin movimientos', () => {
    expect(describeVehicleMovement(vehicle({ lastMovement: { at: '2026-12-09T21:04:00.000Z', direction: 'entry' } }), NOW)).toBe(
      'Entró hoy a las 18:04',
    )
    expect(
      describeVehicleMovement(vehicle({ away: true, lastMovement: { at: '2026-12-09T00:40:00.000Z', direction: 'exit' } }), NOW),
    ).toBe('Salió ayer a las 21:40 y no ha vuelto')
    expect(describeVehicleMovement(vehicle({}), NOW)).toBe('Sin movimientos todavía')
  })

  it('un día más antiguo lleva la fecha', () => {
    expect(describeVehicleMovement(vehicle({ lastMovement: { at: '2026-12-02T21:04:00.000Z', direction: 'entry' } }), NOW)).toBe(
      'Entró el 2 dic a las 18:04',
    )
  })
})

describe('describeMovement', () => {
  function movement(overrides: Partial<Movement>): Movement {
    return { id: 'm', at: '2026-12-09T21:52:00.000Z', kind: 'visit-entry', subject: 'Ana Morales', ...overrides }
  }

  it('entradas y salidas en la voz de la casa', () => {
    expect(describeMovement(movement({}))).toMatchObject({ title: 'Entró Ana Morales', icon: 'person' })
    expect(describeMovement(movement({ kind: 'vehicle-entry', subject: 'Toyota Yaris' }))).toMatchObject({
      title: 'Entró tu Toyota Yaris',
      icon: 'vehicle',
    })
    expect(describeMovement(movement({ kind: 'vehicle-exit', subject: 'Toyota Yaris' })).title).toBe('Salió tu Toyota Yaris')
  })

  it('apertura a mano: el servidor solo manda las propias, así que siempre dice "Abriste"', () => {
    expect(describeMovement(movement({ kind: 'manual-open', subject: 'Puerta peatonal', own: true }))).toMatchObject({
      title: 'Abriste la puerta peatonal',
      detail: 'Desde tu celular.',
    })
    expect(describeMovement(movement({ kind: 'manual-open', subject: 'Portón vehicular' })).title).toBe('Abriste el portón vehicular')
  })
})

describe('householdPlace y householdSummary', () => {
  const household = { familyId: 'f', familyName: 'Familia Díaz', unit: 'Casa 22', memberCount: 4, members: [], canManage: true }

  it('la casa (o el nombre de la familia) y cuántas personas son', () => {
    expect(householdPlace(household)).toBe('Casa 22')
    expect(householdPlace({ ...household, unit: null })).toBe('Familia Díaz')
    expect(householdPlace(null)).toBeNull()
    expect(householdSummary(household)).toBe('4 personas · tú la administras')
    expect(householdSummary({ ...household, memberCount: 1, canManage: false })).toBe('1 persona')
  })
})

describe('unitPlace y householdPlace con la unidad detallada', () => {
  const household = { familyId: 'f', familyName: 'Familia Díaz', unit: '7', memberCount: 4, members: [], canManage: true }

  it('una casa se llama "Casa N" igual que en Familias', () => {
    expect(unitPlace({ identifier: '7', type: 'Casa' })).toBe('Casa 7')
    expect(unitPlace({ identifier: '7', type: ' casa ', block: null })).toBe('Casa 7')
  })

  it('un departamento, una casa con bloque o un identificador que ya dice "Casa" quedan como están', () => {
    expect(unitPlace({ identifier: 'A-101', type: 'Departamento' })).toBe('A-101')
    expect(unitPlace({ identifier: '7', type: 'Casa', block: 'B' })).toBe('7')
    expect(unitPlace({ identifier: 'Casa 14', type: 'Casa' })).toBe('Casa 14')
  })

  it('sin datos legibles devuelve null; un texto se respeta', () => {
    expect(unitPlace(null)).toBeNull()
    expect(unitPlace(undefined)).toBeNull()
    expect(unitPlace({ identifier: '  ' })).toBeNull()
    expect(unitPlace(' Casa 3 ')).toBe('Casa 3')
  })

  it('householdPlace prefiere la unidad con tipo y, sin ella, usa el resumen', () => {
    expect(householdPlace(household, { identifier: '7', type: 'Casa' })).toBe('Casa 7')
    expect(householdPlace(household)).toBe('Familia Díaz')
    expect(householdPlace(household, null)).toBe('Familia Díaz')
    expect(householdPlace({ ...household, unit: 'A-101' })).toBe('A-101')
    expect(householdPlace({ ...household, unit: null }, undefined)).toBe('Familia Díaz')
  })
})
