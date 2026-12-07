import { describe, expect, it } from 'vitest'
import { getAccessDecisionMeta } from './accessDecision'
import { gateSafetyOutcome, getAttemptStatusMeta } from './gateSafety'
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

  describe('Permitido con el interlock de seguridad del portón', () => {
    const withSuffix = (suffix: string) => ({ ...base, reason: `${base.reason} - ${suffix}` })

    it.each([
      [
        'Apertura cancelada: persona en la puerta peatonal durante 30 s',
        'Vehículo autorizado. El portón no se abrió: había una persona en la puerta peatonal durante 30 s.',
      ],
      [
        'Apertura cancelada: sin señal de la cámara de seguridad del portón',
        'Vehículo autorizado. El portón no se abrió: no hay señal de la cámara de seguridad del portón.',
      ],
      ['Apertura fallida: error al enviar la orden', 'Vehículo autorizado. El portón no se abrió: hubo un error al enviar la orden.'],
      ['Apertura descartada: abortada', 'Vehículo autorizado. El portón no se abrió: la apertura se descartó.'],
    ])('no abrió: %s', (suffix, explanation) => {
      const summary = getVehicleSummary(withSuffix(suffix), NOW)

      expect(summary.headline).toBe('El portón no se abrió')
      expect(summary.context).toBe('el portón no se abrió')
      expect(summary.explanation).toBe(explanation)
      expect(summary.explanation).not.toContain('se abrió solo')
      expect(summary.headline).not.toMatch(/Entró|Salió|Pasó/)
      expect(getAttemptStatusMeta('Permitido', withSuffix(suffix).reason).tone).toBe('warning')
    })

    it('retenida con segundos: abrió, y la explicación dice cuánto esperó', () => {
      const input = withSuffix('Apertura retenida 4 s: persona en la puerta peatonal')
      const summary = getVehicleSummary(input, NOW)

      expect(summary.headline).toBe('Entró a las 18:04')
      expect(summary.explanation).toBe(
        'Vehículo de la familia Rojas Pérez, Casa 14. El portón se abrió solo. Esperó 4 s porque había una persona en la puerta peatonal.',
      )
      expect(getAttemptStatusMeta('Permitido', input.reason).tone).toBe('success')
    })

    it('retenida sin segundos: la apertura espera a que se despeje la puerta', () => {
      const waiting = getVehicleSummary(withSuffix('Apertura retenida: persona en la puerta peatonal'), NOW)
      expect(waiting.headline).toBe('La apertura está en espera')
      expect(waiting.explanation).toBe('Vehículo autorizado. La apertura espera a que se despeje la puerta peatonal.')

      const joined = getVehicleSummary(
        withSuffix('Apertura retenida: se abrirá junto con la anterior (persona en la puerta peatonal)'),
        NOW,
      )
      expect(joined.explanation).toBe(
        'Vehículo autorizado. La apertura espera a que se despeje la puerta peatonal y se abrirá junto con la anterior.',
      )
      expect(getAttemptStatusMeta('Permitido', withSuffix('Apertura retenida: x').reason)).toMatchObject({
        label: 'En espera',
        tone: 'warning',
      })
    })

    it.each([
      [
        'Apertura con aviso: había una persona en la puerta peatonal',
        'Vehículo de la familia Rojas Pérez, Casa 14. El portón se abrió solo. Se abrió con una persona en la puerta peatonal.',
      ],
      [
        'Apertura con aviso: sin señal de la cámara de seguridad del portón',
        'Vehículo de la familia Rojas Pérez, Casa 14. El portón se abrió solo. Se abrió sin señal de la cámara de la puerta peatonal.',
      ],
    ])('con aviso, abrió: conserva el look de abierto y lo aclara (%s)', (suffix, explanation) => {
      const input = withSuffix(suffix)
      const summary = getVehicleSummary(input, NOW)

      expect(summary.headline).toBe('Entró a las 18:04')
      expect(summary.explanation).toBe(explanation)
      expect(getAttemptStatusMeta('Permitido', input.reason)).toEqual(getAccessDecisionMeta('Permitido'))
    })

    it('con aviso abierto por la portería: "Lo autorizó la portería." más la aclaración', () => {
      const summary = getVehicleSummary(
        { ...withSuffix('Apertura con aviso: había una persona en la puerta peatonal'), method: 'Manual - Conserje', passage: null },
        NOW,
      )

      expect(summary.explanation).toContain('Lo autorizó la portería. Se abrió con una persona en la puerta peatonal.')
    })

    it('un Permitido sin sufijo queda exactamente como antes', () => {
      const summary = getVehicleSummary(base, NOW)

      expect(summary.headline).toBe('Entró a las 18:04')
      expect(summary.explanation).toBe('Vehículo de la familia Rojas Pérez, Casa 14. El portón se abrió solo.')
      expect(getAttemptStatusMeta('Permitido', base.reason)).toEqual(getAccessDecisionMeta('Permitido'))
    })
  })

  describe('gateSafetyOutcome', () => {
    it('detecta por prefijo, en cualquier parte del texto', () => {
      expect(gateSafetyOutcome('Visita autorizada - Ana - Apertura cancelada: persona en la puerta peatonal durante 30 s')).toEqual({
        kind: 'cancelled',
        cause: 'person',
        seconds: 30,
      })
      expect(gateSafetyOutcome('Apertura fallida: x')).toEqual({ kind: 'failed' })
      expect(gateSafetyOutcome('Apertura descartada: x')).toEqual({ kind: 'discarded' })
      expect(gateSafetyOutcome('a - Apertura retenida 4 s: p')).toEqual({ kind: 'held', seconds: 4, joined: false })
      expect(gateSafetyOutcome('a - Apertura con aviso: sin señal de la cámara de seguridad del portón')).toEqual({
        kind: 'warned',
        cause: 'no-signal',
      })
      expect(gateSafetyOutcome('a - Apertura con aviso: había una persona en la puerta peatonal')).toEqual({
        kind: 'warned',
        cause: 'person',
      })
    })

    it('texto libre con un prefijo en medio no cuenta; solo el último tramo ` - `', () => {
      expect(gateSafetyOutcome('Visita - Apertura cancelada por el dueño - Entrada autorizada')).toBeNull()
      expect(gateSafetyOutcome('Nota: Apertura fallida ayer - Entrada autorizada')).toBeNull()
      expect(gateSafetyOutcome('Entrada autorizada - Apertura cancelada: sin señal de la cámara de seguridad del portón')).toEqual({
        kind: 'cancelled',
        cause: 'no-signal',
        seconds: null,
      })
      const free = getVehicleSummary({ ...base, reason: 'Apertura cancelada por el dueño - Entrada autorizada' }, NOW)
      expect(free.headline).toBe('Entró a las 18:04')
      expect(free.explanation).toBe('Vehículo de la familia Rojas Pérez, Casa 14. El portón se abrió solo.')
    })

    it.each([[null], [undefined], [''], ['Vehículo residente registrado y activo']])('sin sufijo (%j) = null', (reason) => {
      expect(gateSafetyOutcome(reason)).toBeNull()
    })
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
