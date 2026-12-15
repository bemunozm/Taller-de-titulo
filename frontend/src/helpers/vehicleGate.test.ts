import { describe, expect, it } from 'vitest'
import {
  RESIDENT_WITHOUT_OWNER_WARNING,
  getAccessChoiceSentence,
  getGateLabel,
  getGateSentence,
  getUnownedResidentWarning,
} from './vehicleGate'

// Sábado 5 de diciembre de 2026, 17:42 (hora local).
const NOW = new Date(2026, 11, 5, 17, 42)

describe('getGateLabel', () => {
  it('residente activo: "Abre solo", en gris', () => {
    expect(getGateLabel({ active: true, accessLevel: 'residente' })).toEqual({ kind: 'opens', label: 'Abre solo', tone: 'muted' })
  })

  it('inactivo: "Inactivo" aunque sea residente', () => {
    expect(getGateLabel({ active: false, accessLevel: 'residente' })).toEqual({ kind: 'inactive', label: 'Inactivo', tone: 'muted' })
  })

  it.each([['servicio'], [null], [undefined], ['otro']])('servicio, sin nivel u otro (%s): "Portería decide", en advertencia', (level) => {
    expect(getGateLabel({ active: true, accessLevel: level })).toEqual({ kind: 'desk', label: 'Portería decide', tone: 'warning' })
  })

  it('visitante en la lista general: "Con visita vigente" si la tiene, si no gris', () => {
    expect(getGateLabel({ accessLevel: 'visitante', hasActiveVisit: true })).toEqual({
      kind: 'visit',
      label: 'Con visita vigente',
      tone: 'accent',
    })
    expect(getGateLabel({ accessLevel: 'visitante', hasActiveVisit: false })).toEqual({
      kind: 'visit-none',
      label: 'Sin visita vigente',
      tone: 'muted',
    })
  })

  it('visitante en la pestaña Visitas: "Visita vigente hoy" en éxito o "Sin visita vigente" en gris', () => {
    expect(getGateLabel({ accessLevel: 'visitante', hasActiveVisit: true }, 'visits')).toEqual({
      kind: 'visit-today',
      label: 'Visita vigente hoy',
      tone: 'success',
    })
    expect(getGateLabel({ accessLevel: 'visitante' }, 'visits').label).toBe('Sin visita vigente')
  })
})

describe('getGateSentence', () => {
  it('residente: el portón abre solo mientras el propietario siga viviendo', () => {
    const sentence = getGateSentence({ accessLevel: 'residente' }, { ownerName: 'Camila Rojas' }, NOW)
    expect(sentence).toMatchObject({ kind: 'opens', tone: 'success', title: 'El portón abre solo' })
    expect(sentence.description).toBe('Al reconocer la patente, mientras Camila Rojas siga viviendo en el condominio.')
  })

  it('residente mirando su propio vehículo: "mientras sigas viviendo"', () => {
    expect(getGateSentence({ accessLevel: 'residente' }, { ownerName: 'Camila Rojas', ownerIsViewer: true }, NOW).description).toBe(
      'Al reconocer la patente, mientras sigas viviendo en el condominio.',
    )
  })

  it('residente sin propietario: no inventa un nombre', () => {
    expect(getGateSentence({ accessLevel: 'residente' }, {}, NOW).description).toBe('Al reconocer la patente.')
  })

  it('visitante sin visita a la vista: la condición', () => {
    expect(getGateSentence({ accessLevel: 'visitante' }, {}, NOW)).toMatchObject({
      kind: 'visit',
      tone: 'accent',
      title: 'Abre con una visita vigente',
      description: 'Solo si la patente tiene una visita vigente ese día.',
    })
  })

  it('visitante con visita que vence hoy: nombra a quien viene y la hora', () => {
    const validUntil = new Date(2026, 11, 5, 22, 0).toISOString()
    expect(getGateSentence({ accessLevel: 'visitante' }, { activeVisit: { visitorName: 'María González', validUntil } }, NOW).description).toBe(
      'Tiene una visita vigente: María González, hasta las 22:00.',
    )
  })

  it('visitante con visita que vence mañana: dice el día', () => {
    const validUntil = new Date(2026, 11, 6, 10, 0).toISOString()
    expect(getGateSentence({ accessLevel: 'visitante' }, { activeVisit: { visitorName: 'Pedro', validUntil } }, NOW).description).toBe(
      'Tiene una visita vigente: Pedro, hasta mañana a las 10:00.',
    )
  })

  it('servicio: portería decide cada ingreso', () => {
    expect(getGateSentence({ accessLevel: 'servicio' }, {}, NOW)).toMatchObject({
      kind: 'desk',
      tone: 'warning',
      title: 'Portería decide cada ingreso',
      description: 'El portón no abre solo: llega un aviso a portería para aprobar o rechazar.',
    })
  })

  it('inactivo: quien puede reactivar no recibe la advertencia', () => {
    const sentence = getGateSentence({ active: false, accessLevel: 'residente' }, { canReactivate: true }, NOW)
    expect(sentence).toMatchObject({ kind: 'inactive', title: 'Inactivo' })
    expect(sentence.description).toBe('El portón la trata como una patente desconocida.')
  })

  it('inactivo visto por quien no puede reactivar: dice por qué', () => {
    expect(getGateSentence({ active: false, accessLevel: 'residente' }, { canReactivate: false }, NOW).description).toBe(
      'El portón la trata como una patente desconocida. Solo la administración puede volver a activarlo.',
    )
  })
})

describe('getAccessChoiceSentence', () => {
  it.each([
    ['residente', 'El portón abre solo al reconocer la patente.'],
    ['visitante', 'Abre solo si la patente tiene una visita vigente.'],
    ['servicio', 'No abre solo: portería decide cada ingreso.'],
    ['', 'Sin nivel: el portón no abre solo y portería decide cada ingreso.'],
  ])('%s', (level, expected) => {
    expect(getAccessChoiceSentence(level)).toBe(expected)
  })
})

describe('getUnownedResidentWarning', () => {
  it('residente activo sin propietario: avisa que cada pasada pedirá aprobación', () => {
    expect(getUnownedResidentWarning({ accessLevel: 'residente', active: true, hasOwner: false })).toBe(RESIDENT_WITHOUT_OWNER_WARNING)
    expect(RESIDENT_WITHOUT_OWNER_WARNING).toBe('Sin propietario, el portón no abrirá solo: cada pasada pedirá aprobación.')
  })

  it('sin dato de activo se trata como activo (el formulario no lo conoce)', () => {
    expect(getUnownedResidentWarning({ accessLevel: 'residente', hasOwner: false })).toBe(RESIDENT_WITHOUT_OWNER_WARNING)
  })

  it('con propietario no avisa', () => {
    expect(getUnownedResidentWarning({ accessLevel: 'residente', active: true, hasOwner: true })).toBeNull()
  })

  it('inactivo no avisa: el portón ya lo trata como desconocido', () => {
    expect(getUnownedResidentWarning({ accessLevel: 'residente', active: false, hasOwner: false })).toBeNull()
  })

  it.each(['visitante', 'servicio', '', null, undefined, 'otro'])('nivel %j no avisa', (accessLevel) => {
    expect(getUnownedResidentWarning({ accessLevel, active: true, hasOwner: false })).toBeNull()
  })
})

describe('residente sin propietario', () => {
  it('la etiqueta de la lista no dice "Abre solo"', () => {
    expect(getGateLabel({ accessLevel: 'residente', active: true, hasOwner: false })).toEqual({ kind: 'desk', label: 'Sin propietario', tone: 'warning' })
    expect(getGateLabel({ accessLevel: 'residente', active: true, hasOwner: true }).label).toBe('Abre solo')
    expect(getGateLabel({ accessLevel: 'residente', active: true }).label).toBe('Abre solo')
  })

  it('la frase del panel explica que falta el propietario', () => {
    const sentence = getGateSentence({ accessLevel: 'residente', active: true, hasOwner: false })
    expect(sentence.kind).toBe('desk')
    expect(sentence.tone).toBe('warning')
    expect(sentence.title).toBe('No abre solo: falta el propietario')
  })

  it('inactivo sigue siendo inactivo aunque no tenga propietario', () => {
    expect(getGateLabel({ accessLevel: 'residente', active: false, hasOwner: false }).kind).toBe('inactive')
  })
})
