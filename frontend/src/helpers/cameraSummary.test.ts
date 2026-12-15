import { describe, expect, it } from 'vitest'
import { PASSAGE_LINE, makeCamera, zoneOf } from '@/test/cameraFixtures'
import { countZones, opensGate, summarizeGuardian, summarizePassage, summarizePlates, summarizeWhatItDoes } from './cameraSummary'

describe('summarizePlates', () => {
  it('apagado', () => {
    expect(summarizePlates(makeCamera({ enableLpr: false }))).toEqual({ sentence: 'Apagado.', warning: null })
  })

  it('solo registrar es el valor por defecto y no abre el portón', () => {
    expect(summarizePlates(makeCamera({ enableLpr: true, lprSettings: null })).sentence).toBe('Registra cada patente. No abre el portón.')
    expect(summarizePlates(makeCamera({ enableLpr: true, lprSettings: { action: 'register' } })).sentence).toBe(
      'Registra cada patente. No abre el portón.',
    )
  })

  it('control de acceso abre el portón y dice hacia dónde', () => {
    const open = (direction: 'entry' | 'exit' | 'both') =>
      summarizePlates(makeCamera({ enableLpr: true, lprSettings: { action: 'access', direction } })).sentence
    expect(open('entry')).toBe('Abre el portón a los vehículos autorizados que entran.')
    expect(open('exit')).toBe('Abre el portón a los vehículos autorizados que salen.')
    expect(open('both')).toBe('Abre el portón a los vehículos autorizados.')
  })
})

describe('opensGate', () => {
  it('solo con patentes encendido y en control de acceso', () => {
    expect(opensGate(makeCamera({ enableLpr: true, lprSettings: { action: 'access' } }))).toBe(true)
    expect(opensGate(makeCamera({ enableLpr: false, lprSettings: { action: 'access' } }))).toBe(false)
    expect(opensGate(makeCamera({ enableLpr: true, lprSettings: { action: 'register' } }))).toBe(false)
  })
})

describe('summarizeGuardian', () => {
  it('encendido sin zonas avisa que falta dibujar', () => {
    expect(summarizeGuardian(makeCamera({ enableGuardian: true }))).toEqual({
      sentence: 'Encendido, sin zonas: no avisará de nada.',
      warning: 'Falta dibujar al menos una zona.',
    })
  })

  it('encendido con solo la línea de paso no avisa que falta una zona', () => {
    const summary = summarizeGuardian(makeCamera({ enableGuardian: true, guardianPassageLine: PASSAGE_LINE }))
    expect(summary.warning).toBeNull()
  })

  it('cuenta zonas de alerta y las que protegen el portón', () => {
    const camera = makeCamera({
      enableGuardian: true,
      guardianZones: [zoneOf('intrusion'), zoneOf('loitering'), zoneOf('gate-safety')],
    })
    expect(countZones(camera)).toEqual({ alert: 2, gate: 1 })
    expect(summarizeGuardian(camera)).toEqual({ sentence: '2 zonas de alerta y 1 que protege el portón.', warning: null })
  })

  it('una sola zona de alerta, en singular', () => {
    expect(summarizeGuardian(makeCamera({ enableGuardian: true, guardianZones: [zoneOf('intrusion')] })).sentence).toBe('1 zona de alerta.')
  })

  it('una zona que protege el portón explica el efecto', () => {
    expect(summarizeGuardian(makeCamera({ enableGuardian: true, guardianZones: [zoneOf('gate-safety')] })).sentence).toBe(
      '1 zona protege el portón: no se abre solo si hay una persona.',
    )
  })

  it('zona que protege el portón con el Guardián apagado: dice que no actúa y avisa', () => {
    expect(summarizeGuardian(makeCamera({ enableGuardian: false, guardianZones: [zoneOf('gate-safety')] }))).toEqual({
      sentence: 'Apagado. Tiene 1 zona que protege el portón, pero no está actuando.',
      warning: 'Enciéndelo para que el portón espere a las personas.',
    })
  })

  it('zonas de alerta con el Guardián apagado no dan aviso de portón', () => {
    const summary = summarizeGuardian(makeCamera({ enableGuardian: false, guardianZones: [zoneOf('intrusion'), zoneOf('intrusion')] }))
    expect(summary.sentence).toBe('Apagado. Tiene 2 zonas de alerta, pero no están actuando.')
    expect(summary.warning).toBeNull()
  })

  it('apagado y sin zonas', () => {
    expect(summarizeGuardian(makeCamera()).sentence).toBe('Apagado.')
  })

  it('lee zonas en el formato antiguo como alerta', () => {
    const legacy = [[{ x: 0.1, y: 0.1 }, { x: 0.9, y: 0.1 }, { x: 0.9, y: 0.9 }]]
    expect(countZones({ guardianZones: legacy })).toEqual({ alert: 1, gate: 0 })
  })
})

describe('summarizePassage', () => {
  it('sin línea invita a dibujarla', () => {
    expect(summarizePassage(makeCamera())).toMatchObject({ sentence: 'Sin línea de paso.', hasLine: false, warning: null })
  })

  it('con línea cuenta entradas y salidas', () => {
    expect(summarizePassage(makeCamera({ enableGuardian: true, guardianPassageLine: PASSAGE_LINE }))).toMatchObject({
      sentence: 'Cuenta quién entra y quién sale por la línea.',
      hasLine: true,
      warning: null,
    })
  })

  it('línea con el Guardián apagado avisa que no contará', () => {
    expect(summarizePassage(makeCamera({ enableGuardian: false, guardianPassageLine: PASSAGE_LINE })).warning).toBe(
      'Enciende el Guardián para que cuente.',
    )
  })
})

describe('summarizeWhatItDoes', () => {
  it('solo video cuando nada está encendido', () => {
    expect(summarizeWhatItDoes(makeCamera())).toEqual({ opensGate: false, tags: ['Solo video'] })
  })

  it('abre el portón va aparte y no repite "Registra patentes"', () => {
    expect(summarizeWhatItDoes(makeCamera({ enableLpr: true, lprSettings: { action: 'access' } }))).toEqual({ opensGate: true, tags: [] })
  })

  it('registra patentes cuando está encendido en solo registrar', () => {
    expect(summarizeWhatItDoes(makeCamera({ enableLpr: true })).tags).toEqual(['Registra patentes'])
  })

  it('suma zonas, portón y conteo solo con el Guardián encendido', () => {
    const camera = makeCamera({
      enableGuardian: true,
      guardianZones: [zoneOf('intrusion'), zoneOf('intrusion'), zoneOf('gate-safety')],
      guardianPassageLine: PASSAGE_LINE,
    })
    expect(summarizeWhatItDoes(camera).tags).toEqual(['2 zonas de alerta', 'Protege el portón', 'Cuenta personas'])
    expect(summarizeWhatItDoes({ ...camera, enableGuardian: false }).tags).toEqual(['Solo video'])
  })
})
