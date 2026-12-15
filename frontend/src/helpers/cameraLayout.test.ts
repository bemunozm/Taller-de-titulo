import { describe, expect, it } from 'vitest'
import { fitMosaicGrid, fitStage } from './cameraLayout'

const GAP = 12

describe('fitMosaicGrid', () => {
  it('11 cámaras en 1616×734: 4 columnas × 3 filas, cuadros de ~395px que caben sin scroll', () => {
    const fit = fitMosaicGrid({ count: 11, width: 1616, height: 734, gap: GAP })

    expect(fit).toMatchObject({ columns: 4, rows: 3, scrolls: false })
    expect(fit.tileWidth).toBeCloseTo(395, 5)
    expect(fit.rows * fit.tileHeight + (fit.rows - 1) * GAP).toBeLessThanOrEqual(734)
  })

  it('15 cámaras en 1616×734: 5 columnas × 3 filas', () => {
    const fit = fitMosaicGrid({ count: 15, width: 1616, height: 734, gap: GAP })

    expect(fit).toMatchObject({ columns: 5, rows: 3, scrolls: false })
    expect(fit.tileWidth).toBeCloseTo(313.6, 5)
  })

  it('elige el MENOR número de columnas que cabe', () => {
    // 2 cámaras: una columna no cabe en alto, dos sí.
    expect(fitMosaicGrid({ count: 2, width: 1616, height: 734, gap: GAP })).toMatchObject({ columns: 2, rows: 1 })
  })

  it('la grilla siempre ocupa todo el ancho: columnas × cuadro + gaps = ancho', () => {
    for (const count of [2, 3, 7, 11, 15, 24]) {
      const fit = fitMosaicGrid({ count, width: 1318, height: 600, gap: GAP })
      expect(fit.columns * fit.tileWidth + GAP * (fit.columns - 1)).toBeCloseTo(1318, 5)
    }
  })

  it('si ninguna cabe con cuadros legibles usa el mayor número de columnas ≥ 260px y hace scroll', () => {
    const fit = fitMosaicGrid({ count: 11, width: 600, height: 400, gap: GAP })

    expect(fit.scrolls).toBe(true)
    expect(fit.columns).toBe(2)
    expect(fit.rows).toBe(6)
    expect(fit.tileWidth).toBeGreaterThanOrEqual(260)
  })

  it('15 cámaras en 1318×554: los cuadros caben solo por debajo de 260px, así que hay scroll', () => {
    const fit = fitMosaicGrid({ count: 15, width: 1318, height: 554, gap: GAP })

    expect(fit).toMatchObject({ columns: 4, scrolls: true })
    expect(fit.tileWidth).toBeGreaterThanOrEqual(260)
  })

  it('un ancho menor al mínimo usa una columna y scroll', () => {
    expect(fitMosaicGrid({ count: 4, width: 200, height: 900, gap: GAP })).toMatchObject({ columns: 1, scrolls: true })
  })

  it('sin medidas todavía no se rompe', () => {
    expect(fitMosaicGrid({ count: 5, width: 0, height: 0, gap: GAP })).toMatchObject({ columns: 1, scrolls: true })
  })
})

describe('fitStage', () => {
  const base = { listWidth: 340, gap: 20 }

  it('el marco ocupa todo el ancho que deja la lista y su alto es el 16:9 de ese ancho', () => {
    expect(fitStage({ ...base, width: 1616, height: 900 })).toEqual({ frameWidth: 1256, frameHeight: 707 })
  })

  it('si el alto disponible es menor, el alto del marco se limita (el video queda con franjas)', () => {
    expect(fitStage({ ...base, width: 1616, height: 600 })).toEqual({ frameWidth: 1256, frameHeight: 600 })
  })

  it('1318 de ancho: marco de 958 de ancho', () => {
    expect(fitStage({ ...base, width: 1318, height: 700 })).toEqual({ frameWidth: 958, frameHeight: 539 })
  })

  it('ventana muy baja: respeta el alto mínimo y deja scroll de página', () => {
    expect(fitStage({ ...base, width: 1616, height: 150 })).toMatchObject({ frameHeight: 320 })
  })
})
