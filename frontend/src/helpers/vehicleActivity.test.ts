import { describe, expect, it } from 'vitest'
import {
  formatCalendarDate,
  formatPassageMoment,
  formatRegisteredOn,
  formatVehicleMeta,
  getPassageDirectionLabel,
} from './vehicleActivity'

// Sábado 5 de diciembre de 2026, 17:42 (hora local).
const NOW = new Date(2026, 11, 5, 17, 42)

describe('formatPassageMoment', () => {
  it('hoy y ayer con la hora', () => {
    expect(formatPassageMoment(new Date(2026, 11, 5, 18, 4), NOW)).toBe('Hoy, 18:04')
    expect(formatPassageMoment(new Date(2026, 11, 4, 21, 15), NOW)).toBe('Ayer, 21:15')
  })

  it('otro día: la fecha corta y la hora', () => {
    expect(formatPassageMoment(new Date(2026, 11, 2, 11, 30), NOW)).toBe('2 dic, 11:30')
  })

  it('otro año: suma el año', () => {
    expect(formatPassageMoment(new Date(2025, 9, 14, 9, 20), NOW)).toBe('14 oct 2025, 09:20')
  })

  it('compacto: un día lejano va sin hora', () => {
    expect(formatPassageMoment(new Date(2026, 11, 2, 11, 30), NOW, true)).toBe('2 dic')
    expect(formatPassageMoment(new Date(2026, 11, 5, 18, 4), NOW, true)).toBe('Hoy, 18:04')
  })

  it('una fecha inválida es vacía', () => {
    expect(formatPassageMoment('no es fecha', NOW)).toBe('')
  })
})

describe('getPassageDirectionLabel', () => {
  it.each([
    ['entry', 'Entró'],
    ['exit', 'Salió'],
    ['unknown', 'Pasó'],
  ] as const)('%s -> %s', (direction, label) => {
    expect(getPassageDirectionLabel(direction)).toBe(label)
  })
})

describe('formatRegisteredOn', () => {
  it('hoy, ayer y fechas', () => {
    expect(formatRegisteredOn(new Date(2026, 11, 5, 9, 0), NOW)).toBe('Registrado hoy')
    expect(formatRegisteredOn(new Date(2026, 11, 4, 9, 0), NOW)).toBe('Registrado ayer')
    expect(formatRegisteredOn(new Date(2026, 10, 3, 9, 0), NOW)).toBe('Registrado el 3 nov')
  })
})

describe('formatCalendarDate / formatVehicleMeta', () => {
  it('fecha larga, con el año si no es el actual', () => {
    expect(formatCalendarDate(new Date(2026, 2, 12), NOW)).toBe('12 de marzo')
    expect(formatCalendarDate(new Date(2025, 2, 12), NOW)).toBe('12 de marzo de 2025')
  })

  it('registrado y editado otro día', () => {
    expect(formatVehicleMeta(new Date(2026, 2, 12), new Date(2026, 10, 3), NOW)).toBe(
      'Registrado el 12 de marzo · editado el 3 de noviembre',
    )
  })

  it('editado el mismo día: no repite la fecha', () => {
    expect(formatVehicleMeta(new Date(2026, 2, 12, 9), new Date(2026, 2, 12, 18), NOW)).toBe('Registrado el 12 de marzo')
  })
})
