import { describe, expect, it } from 'vitest'
import {
  buildWeekBars,
  condominiumPlace,
  formatAgo,
  formatAnomaliesToday,
  formatAtMoment,
  formatCountdown,
  formatPeak,
  formatSinceText,
  formatStayMinutes,
  formatUpdated,
} from './homeFormat'

const NOW = new Date('2026-12-09T18:00:00.000Z') // 15:00 en Chile

describe('formatAgo', () => {
  it('segundos, minutos, horas y días', () => {
    expect(formatAgo(new Date(NOW.getTime() - 20_000).toISOString(), NOW)).toBe('hace 20 s')
    expect(formatAgo(new Date(NOW.getTime() - 12 * 60_000).toISOString(), NOW)).toBe('hace 12 min')
    expect(formatAgo(new Date(NOW.getTime() - 2 * 3_600_000).toISOString(), NOW)).toBe('hace 2 h')
    expect(formatAgo(new Date(NOW.getTime() - 3 * 86_400_000).toISOString(), NOW)).toBe('hace 3 días')
  })

  it('un instante reciente o futuro es "ahora"; una fecha inválida, vacío', () => {
    expect(formatAgo(NOW.toISOString(), NOW)).toBe('ahora')
    expect(formatAgo(new Date(NOW.getTime() + 60_000).toISOString(), NOW)).toBe('ahora')
    expect(formatAgo('no es una fecha', NOW)).toBe('')
  })
})

describe('formatUpdated', () => {
  it('"Actualizado hace 20 s" y "Actualizado ahora"; sin dato, nada', () => {
    expect(formatUpdated(NOW.getTime() - 20_000, NOW)).toBe('Actualizado hace 20 s')
    expect(formatUpdated(NOW.getTime(), NOW)).toBe('Actualizado ahora')
    expect(formatUpdated(0, NOW)).toBe('')
  })
})

describe('formatSinceText y formatAtMoment (hora de Chile)', () => {
  it('de hoy: solo la hora', () => {
    expect(formatSinceText('2026-12-09T18:20:00.000Z', NOW)).toBe('desde las 15:20')
    expect(formatAtMoment('2026-12-09T17:48:00.000Z', NOW)).toBe('a las 14:48')
  })

  it('de otro día: con la fecha', () => {
    expect(formatSinceText('2026-12-07T18:20:00.000Z', NOW)).toBe('desde el 7 dic 15:20')
    expect(formatAtMoment('2026-12-07T17:48:00.000Z', NOW)).toBe('el 7 dic a las 14:48')
  })

  it('sin fecha, vacío', () => {
    expect(formatSinceText(null, NOW)).toBe('')
    expect(formatSinceText('basura', NOW)).toBe('')
  })
})

describe('formatCountdown', () => {
  it('segundos, minutos con resto y nunca negativo', () => {
    expect(formatCountdown(new Date(NOW.getTime() + 40_000).toISOString(), NOW)).toBe('40 s')
    expect(formatCountdown(new Date(NOW.getTime() + 125_000).toISOString(), NOW)).toBe('2 min 5 s')
    expect(formatCountdown(new Date(NOW.getTime() + 120_000).toISOString(), NOW)).toBe('2 min')
    expect(formatCountdown(new Date(NOW.getTime() - 5_000).toISOString(), NOW)).toBe('0 s')
  })
})

describe('cifras de "Hoy"', () => {
  it('hora punta, alertas del Guardián y estadía', () => {
    expect(formatPeak({ hour: 8, passes: 31 })).toBe('08:00 a 09:00 · 31 pasos')
    expect(formatPeak({ hour: 23, passes: 1 })).toBe('23:00 a 00:00 · 1 paso')
    expect(formatAnomaliesToday({ total: 5, open: 2 })).toBe('5 hoy · 2 sin revisar')
    expect(formatAnomaliesToday({ total: 3, open: 0 })).toBe('3 hoy')
    expect(formatAnomaliesToday({ total: 0, open: 0 })).toBe('Ninguna hoy')
    expect(formatStayMinutes(80)).toBe('1 h 20 min')
    expect(formatStayMinutes(45)).toBe('45 min')
    expect(formatStayMinutes(120)).toBe('2 h')
  })
})

describe('buildWeekBars', () => {
  const days = [
    { date: '2026-12-03', passes: 162 },
    { date: '2026-12-04', passes: 203 },
    { date: '2026-12-05', passes: 0 },
    { date: '2026-12-09', passes: 101 },
  ]

  it('la altura es relativa al día más alto y el último día es "hoy"', () => {
    const bars = buildWeekBars(days)
    expect(bars[1].ratio).toBe(1)
    expect(bars[0].ratio).toBeCloseTo(162 / 203)
    expect(bars[3].isToday).toBe(true)
    expect(bars[3].label).toBe('hoy')
    expect(bars[0].label).toBe('jue')
    expect(bars[3].dayLong).toContain('hasta ahora')
  })

  it('un día sin pasos no dibuja barra, y uno con pocos siempre se ve', () => {
    expect(buildWeekBars(days)[2].ratio).toBe(0)
    expect(buildWeekBars([{ date: '2026-12-08', passes: 1 }, { date: '2026-12-09', passes: 1000 }])[0].ratio).toBeGreaterThan(0)
  })

  it('una semana sin ningún paso no divide por cero', () => {
    expect(buildWeekBars([{ date: '2026-12-09', passes: 0 }])[0].ratio).toBe(0)
    expect(buildWeekBars([])).toEqual([])
  })
})

describe('condominiumPlace', () => {
  it('antepone "Condominio" sin repetirlo; sin nombre, nada', () => {
    expect(condominiumPlace('San Lorenzo')).toBe('Condominio San Lorenzo')
    expect(condominiumPlace('Condominio Los Aromos')).toBe('Condominio Los Aromos')
    expect(condominiumPlace('  ')).toBeNull()
    expect(condominiumPlace(null)).toBeNull()
    expect(condominiumPlace(undefined)).toBeNull()
  })
})
