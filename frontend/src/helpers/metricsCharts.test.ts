import { describe, expect, it } from 'vitest'
import { buildHourlyGrid, heatLevel, niceAxis, xLabelIndexes } from './metricsCharts'

describe('niceAxis', () => {
  it('usa números redondos y cubre el máximo', () => {
    expect(niceAxis(151)).toEqual({ max: 200, ticks: [0, 50, 100, 150, 200] })
    expect(niceAxis(3)).toEqual({ max: 3, ticks: [0, 1, 2, 3] })
    expect(niceAxis(8)).toEqual({ max: 8, ticks: [0, 2, 4, 6, 8] })
  })

  it('sin datos devuelve un eje válido', () => {
    expect(niceAxis(0).max).toBeGreaterThan(0)
  })
})

describe('xLabelIndexes', () => {
  it('muestra todos los días si son pocos y reparte sin pegarse a los bordes si son muchos', () => {
    expect(xLabelIndexes(5)).toEqual([0, 1, 2, 3, 4])
    const many = xLabelIndexes(30)
    expect(many.length).toBeLessThanOrEqual(6)
    expect(many[0]).not.toBe(0)
    expect(xLabelIndexes(0)).toEqual([])
  })
})

describe('buildHourlyGrid', () => {
  it('ordena las 168 celdas por día de la semana y hora', () => {
    const grid = buildHourlyGrid([
      { weekday: 1, hour: 8, count: 5 },
      { weekday: 3, hour: 8, count: 7 },
      { weekday: 7, hour: 23, count: 1 },
    ])
    expect(grid.cells[0][8]).toBe(5)
    expect(grid.cells[6][23]).toBe(1)
    expect(grid.hourTotals[8]).toBe(12)
    expect(grid.max).toBe(7)
    expect(grid.totalMax).toBe(12)
    expect(grid.total).toBe(13)
  })

  it('la celda sin pasadas queda tenue y la más alta, con todo el color', () => {
    expect(heatLevel(0, 10)).toBe(10)
    expect(heatLevel(10, 10)).toBe(100)
    expect(heatLevel(5, 0)).toBe(10)
  })
})
