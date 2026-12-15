import { describe, expect, it } from 'vitest'
import { makeAvailableUnit, makeUnit } from '@/test/householdFixtures'
import {
  buildUnitIdentifier,
  describeBulkResult,
  describeFloor,
  describePeople,
  describeUnitKind,
  getUnitState,
  joinList,
  unitTitle,
} from './unitDisplay'

describe('describeFloor', () => {
  it('un piso negativo se lee "Subterráneo N"', () => {
    expect(describeFloor(-1)).toBe('Subterráneo 1')
    expect(describeFloor(-3)).toBe('Subterráneo 3')
  })

  it('un piso positivo o cero se lee "Piso N"; sin piso no hay texto', () => {
    expect(describeFloor(2)).toBe('Piso 2')
    expect(describeFloor(0)).toBe('Piso 0')
    expect(describeFloor(null)).toBeNull()
    expect(describeFloor(undefined)).toBeNull()
  })
})

describe('describeUnitKind', () => {
  it('une tipo y piso', () => {
    expect(describeUnitKind({ type: 'Departamento', floor: 1 })).toBe('Departamento · Piso 1')
    expect(describeUnitKind({ type: 'Bodega', floor: -1 })).toBe('Bodega · Subterráneo 1')
    expect(describeUnitKind({ type: 'Casa', floor: null })).toBe('Casa')
  })

  it('sin tipo ni piso dice "Sin tipo"', () => {
    expect(describeUnitKind({ type: null, floor: null })).toBe('Sin tipo')
  })
})

describe('buildUnitIdentifier', () => {
  it('BLOQUE-NÚMERO con el bloque en mayúsculas, o solo el número', () => {
    expect(buildUnitIdentifier('a', '305')).toBe('A-305')
    expect(buildUnitIdentifier('Torre 1', '12')).toBe('TORRE 1-12')
    expect(buildUnitIdentifier('', '14')).toBe('14')
    expect(buildUnitIdentifier(null, ' 14 ')).toBe('14')
  })

  it('sin número aún no hay identificador completo', () => {
    expect(buildUnitIdentifier('', '')).toBe('')
    expect(buildUnitIdentifier('B', '')).toBe('B-')
  })
})

describe('unitTitle', () => {
  it('una casa sin bloque se llama "Casa N"; el resto, su identificador', () => {
    expect(unitTitle(makeUnit())).toBe('Casa 14')
    expect(unitTitle(makeAvailableUnit())).toBe('A-201')
    expect(unitTitle(makeUnit({ type: 'Casa', block: 'B', identifier: 'B-3' }))).toBe('B-3')
  })
})

describe('getUnitState', () => {
  it('eliminada y desactivada mandan sobre ocupada o disponible', () => {
    expect(getUnitState(makeUnit())).toBe('occupied')
    expect(getUnitState(makeAvailableUnit())).toBe('available')
    expect(getUnitState(makeUnit({ active: false }))).toBe('inactive')
    expect(getUnitState(makeUnit({ active: false, deletedAt: '2026-11-03T15:00:00.000Z' }))).toBe('deleted')
  })
})

describe('describePeople', () => {
  it('singular, plural y sin miembros', () => {
    expect(describePeople(0)).toBe('Sin miembros')
    expect(describePeople(1)).toBe('1 persona')
    expect(describePeople(4)).toBe('4 personas')
  })
})

describe('joinList y describeBulkResult', () => {
  it('une con comas y "y"', () => {
    expect(joinList(['B-104'])).toBe('B-104')
    expect(joinList(['B-104', 'B-105', 'B-110'])).toBe('B-104, B-105 y B-110')
  })

  it('con muchos elementos resume el resto', () => {
    const many = Array.from({ length: 15 }, (_unused, index) => `U-${index + 1}`)
    expect(joinList(many, 12)).toBe('U-1, U-2, U-3, U-4, U-5, U-6, U-7, U-8, U-9, U-10, U-11, U-12 y 3 más')
  })

  it('el resultado dice cuántas se crearon y cuáles se saltaron', () => {
    expect(describeBulkResult({ created: new Array(9).fill({}), skipped: ['B-104', 'B-105', 'B-110'] })).toEqual({
      title: 'Se crearon 9 unidades',
      detail: '3 ya existían y se saltaron: B-104, B-105 y B-110.',
    })
    expect(describeBulkResult({ created: new Array(1).fill({}), skipped: [] })).toEqual({ title: 'Se creó 1 unidad', detail: null })
    expect(describeBulkResult({ created: [], skipped: ['A-1'] })).toEqual({
      title: 'No se creó ninguna unidad',
      detail: '1 ya existía y se saltó: A-1.',
    })
  })
})
