import { describe, expect, it } from 'vitest'
import { shortCustomRange } from './recordsRange'

// Miércoles 9 de diciembre de 2026.
const NOW = new Date(2026, 11, 9, 10, 0)

describe('shortCustomRange', () => {
  it('escribe el rango en pocas letras', () => {
    expect(shortCustomRange({ preset: 'custom', from: '2026-09-11', to: '2026-12-09' }, NOW)).toBe('11 sep – 9 dic')
  })

  it('dentro de un mismo mes no repite el mes', () => {
    expect(shortCustomRange({ preset: 'custom', from: '2026-10-15', to: '2026-10-30' }, NOW)).toBe('15 – 30 oct')
    expect(shortCustomRange({ preset: 'custom', from: '2025-10-15', to: '2025-10-30' }, NOW)).toBe('15 – 30 oct 2025')
  })

  it('un solo día no repite la fecha', () => {
    expect(shortCustomRange({ preset: 'custom', from: '2026-12-01', to: '2026-12-01' }, NOW)).toBe('1 dic')
  })

  it('suma el año solo a la fecha que no es del año en curso', () => {
    expect(shortCustomRange({ preset: 'custom', from: '2025-12-20', to: '2026-01-05' }, NOW)).toBe('20 dic 2025 – 5 ene')
  })

  it('con una sola fecha usa esa para las dos puntas', () => {
    expect(shortCustomRange({ preset: 'custom', from: '', to: '2026-12-03' }, NOW)).toBe('3 dic')
  })

  it('sin período propio o sin fechas no hay texto', () => {
    expect(shortCustomRange({ preset: '7d', from: '', to: '' }, NOW)).toBeNull()
    expect(shortCustomRange({ preset: 'custom', from: '', to: '' }, NOW)).toBeNull()
  })
})
