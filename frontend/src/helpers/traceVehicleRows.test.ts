import { describe, expect, it } from 'vitest'
import { makeAttempt, makeCrossing } from '@/test/traceFixtures'
import { crossingIdFromRowId, crossingRowId, mergeVehicleRows, sideToExtend, type VehicleFeedRow } from './traceVehicleRows'

const at = (minute: number) => new Date(2026, 11, 5, 18, minute, 0).toISOString()

const attemptRow = (id: string, minute: number): VehicleFeedRow => ({
  kind: 'attempt',
  id,
  time: at(minute),
  attempt: makeAttempt({ id, createdAt: at(minute) }),
})
const crossingRow = (id: string, minute: number): VehicleFeedRow => {
  const crossing = makeCrossing({ id, crossedAt: at(minute) })
  return { kind: 'crossing', id: crossingRowId(crossing), time: at(minute), crossing }
}

describe('traceVehicleRows', () => {
  it('el id de la fila de un cruce lleva prefijo y se puede deshacer; el de un intento no', () => {
    const crossing = makeCrossing({ id: 'abc' })
    expect(crossingRowId(crossing)).toBe('crossing-abc')
    expect(crossingIdFromRowId('crossing-abc')).toBe('abc')
    expect(crossingIdFromRowId('a41f09c2-7be3')).toBeNull()
  })

  it('mezcla intentos y cruces por hora, el más nuevo primero', () => {
    const merged = mergeVehicleRows(
      { rows: [attemptRow('a1', 50), attemptRow('a2', 30)], hasMore: false },
      { rows: [crossingRow('x1', 40), crossingRow('x2', 10)], hasMore: false },
    )
    expect(merged.map((row) => row.id)).toEqual(['a1', 'crossing-x1', 'a2', 'crossing-x2'])
  })

  it('con más páginas en una lista oculta lo más viejo que lo cargado de ella', () => {
    const merged = mergeVehicleRows(
      { rows: [attemptRow('a1', 50), attemptRow('a2', 30)], hasMore: true },
      { rows: [crossingRow('x1', 45), crossingRow('x2', 10)], hasMore: false },
    )
    // Los intentos cargados llegan hasta el minuto 30: el cruce de las 18:10 podría quedar antes de un intento aún no cargado.
    expect(merged.map((row) => row.id)).toEqual(['a1', 'crossing-x1', 'a2'])
  })

  it('si las dos tienen más páginas, el piso es el más reciente de los dos', () => {
    const merged = mergeVehicleRows(
      { rows: [attemptRow('a1', 50), attemptRow('a2', 20)], hasMore: true },
      { rows: [crossingRow('x1', 45), crossingRow('x2', 35)], hasMore: true },
    )
    expect(merged.map((row) => row.id)).toEqual(['a1', 'crossing-x1', 'crossing-x2'])
  })

  it('sin filas no hay piso aunque diga que hay más', () => {
    expect(mergeVehicleRows({ rows: [], hasMore: true }, { rows: [crossingRow('x1', 5)], hasMore: false }).map((row) => row.id)).toEqual(['crossing-x1'])
  })

  it('"Ver más" pide la lista que llegó menos atrás en el tiempo', () => {
    const attempts = { rows: [attemptRow('a1', 50), attemptRow('a2', 40)], hasMore: true }
    const crossings = { rows: [crossingRow('x1', 45), crossingRow('x2', 20)], hasMore: true }
    expect(sideToExtend(attempts, crossings)).toBe('attempts')
    expect(sideToExtend({ ...attempts, hasMore: false }, crossings)).toBe('crossings')
    expect(sideToExtend(attempts, { ...crossings, hasMore: false })).toBe('attempts')
    expect(sideToExtend({ ...attempts, hasMore: false }, { ...crossings, hasMore: false })).toBeNull()
  })
})
