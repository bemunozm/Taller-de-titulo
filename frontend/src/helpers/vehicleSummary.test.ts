import { describe, expect, it } from 'vitest'
import { formatCountdown, getVehicleSummary, getVisitorName, secondsUntil, type VehicleSummaryInput } from './vehicleSummary'

const at = (hours: number, minutes: number) => new Date(2026, 11, 5, hours, minutes, 0).toISOString()
const NOW = new Date(2026, 11, 5, 18, 30, 0)

const base: VehicleSummaryInput = {
  decision: 'Permitido',
  method: 'Patente - Entrada',
  reason: 'Vehículo residente registrado y activo',
  createdAt: at(18, 4),
  passage: { direction: 'entry' },
  residente: { name: 'Camila Rojas', family: { name: 'Rojas Pérez', address: 'Casa 14' } },
}

describe('getVehicleSummary', () => {
  it('Permitido de un residente: "Entró a las 18:04" y el portón se abrió solo', () => {
    const summary = getVehicleSummary(base, NOW)

    expect(summary.who).toBe('Familia Rojas Pérez')
    expect(summary.headline).toBe('Entró a las 18:04')
    expect(summary.explanation).toBe('Vehículo de la familia Rojas Pérez, Casa 14. El portón se abrió solo.')
    expect(summary.direction).toBe('entry')
  })

  it('Permitido en una salida dice "Salió"; sin dirección, "Pasó"', () => {
    expect(getVehicleSummary({ ...base, passage: { direction: 'exit' } }, NOW).headline).toBe('Salió a las 18:04')
    expect(getVehicleSummary({ ...base, passage: null, method: 'Patente - Registro' }, NOW).headline).toBe('Pasó a las 18:04')
  })

  it('una visita se nombra por el visitante que trae la razón', () => {
    const summary = getVehicleSummary({ ...base, reason: 'Entrada autorizada - María González' }, NOW)

    expect(summary.who).toBe('Visita de María González')
    expect(summary.explanation).toBe('Visita de María González. El portón se abrió solo.')
  })

  it('autorizado a mano por la portería no dice que el portón se abrió solo', () => {
    const summary = getVehicleSummary({ ...base, method: 'Manual - Conserje', passage: null }, NOW)

    expect(summary.explanation).toContain('Lo autorizó la portería.')
    expect(summary.explanation).not.toContain('solo')
  })

  it('Denegado: "No entró", con el motivo del servidor y sin inventar quién lo rechazó', () => {
    const summary = getVehicleSummary({ ...base, decision: 'Denegado', reason: 'Visita expirada - Pedro', residente: null }, NOW)

    expect(summary.who).toBe('Visita de Pedro')
    expect(summary.headline).toBe('No entró')
    expect(summary.explanation).toBe('Nadie lo autorizó o alguien lo rechazó. Motivo: Visita expirada - Pedro.')
  })

  it('Denegado sin dirección conocida dice "No pasó"', () => {
    expect(getVehicleSummary({ ...base, decision: 'Denegado', passage: null, method: 'Patente - Registro' }, NOW).headline).toBe('No pasó')
  })

  it('Pendiente: "Espera en la entrada" y explica que alguien debe responder', () => {
    const summary = getVehicleSummary(
      { ...base, decision: 'Pendiente', reason: 'Vehículo inactivo - requiere aprobación', residente: null, expiresAt: at(18, 35) },
      NOW,
    )

    expect(summary.who).toBe('Vehículo desconocido')
    expect(summary.headline).toBe('Espera en la entrada')
    expect(summary.explanation).toContain('necesita que alguien la apruebe')
    expect(summary.explanation).toContain('Motivo: Vehículo inactivo - requiere aprobación.')
  })

  it('un Pendiente cuyo plazo ya venció se cuenta como "Nadie respondió"', () => {
    const summary = getVehicleSummary({ ...base, decision: 'Pendiente', residente: null, expiresAt: at(18, 10) }, NOW)

    expect(summary.headline).toBe('Nadie respondió')
    expect(summary.explanation).toBe('El aviso llegó a portería y se cerró solo a los 5 minutos.')
  })

  it('Expirado: "Nadie respondió"', () => {
    expect(getVehicleSummary({ ...base, decision: 'Expirado', residente: null }, NOW).headline).toBe('Nadie respondió')
  })

  it('Duplicado: segunda lectura, sin abrir de nuevo', () => {
    const summary = getVehicleSummary({ ...base, decision: 'Duplicado' }, NOW)

    expect(summary.headline).toBe('Segunda lectura del mismo paso')
    expect(summary.explanation).toBe('El sistema ya había registrado este paso, así que no abrió de nuevo.')
  })

  it('Registrado: la cámara solo registra', () => {
    const summary = getVehicleSummary({ ...base, decision: 'Registrado' }, NOW)

    expect(summary.headline).toBe('Quedó registrado')
    expect(summary.explanation).toContain('solo registrar')
  })

  it('una decisión desconocida no inventa nada: usa la razón o lo dice', () => {
    expect(getVehicleSummary({ ...base, decision: 'Rara', reason: 'Algo pasó' }, NOW).explanation).toBe('Algo pasó.')
    expect(getVehicleSummary({ ...base, decision: 'Rara', reason: null }, NOW).explanation).toBe('El servidor no explicó este resultado.')
  })
})

describe('getVisitorName', () => {
  it('lee el nombre tras el guion solo en razones de visita', () => {
    expect(getVisitorName('Salida registrada - Ana Pérez')).toBe('Ana Pérez')
    expect(getVisitorName('Visita cancelada - Ana Pérez')).toBe('Ana Pérez')
    expect(getVisitorName('Vehículo inactivo - requiere aprobación')).toBeNull()
    expect(getVisitorName(null)).toBeNull()
  })
})

describe('cuenta regresiva', () => {
  it('segundos que faltan, sin bajar de cero', () => {
    expect(secondsUntil(at(18, 33), NOW)).toBe(180)
    expect(secondsUntil(at(18, 0), NOW)).toBe(0)
    expect(secondsUntil(null, NOW)).toBeNull()
    expect(secondsUntil('no es fecha', NOW)).toBeNull()
  })

  it('se muestra como minutos:segundos', () => {
    expect(formatCountdown(192)).toBe('3:12')
    expect(formatCountdown(59)).toBe('0:59')
    expect(formatCountdown(300)).toBe('5:00')
  })
})
