import { describe, expect, it } from 'vitest'
import {
  ACCESS_DECISIONS,
  getAccessDecisionMeta,
  getAttemptDirection,
  getDirectionLabel,
  getEffectiveDecision,
  isAccessDecision,
} from './accessDecision'

describe('isAccessDecision', () => {
  it.each(['Permitido', 'Denegado', 'Duplicado', 'Pendiente', 'Expirado', 'Registrado'])('reconoce %s', (value) => {
    expect(isAccessDecision(value)).toBe(true)
  })

  // 'Aprovado' era el valor que comparaba el frontend; el backend nunca lo emite.
  it.each(['Aprovado', 'permitido', '', null, undefined, 1])('rechaza %o', (value) => {
    expect(isAccessDecision(value)).toBe(false)
  })
})

describe('getAccessDecisionMeta: nombres nuevos', () => {
  it.each([
    ['Permitido', 'Permitido', 'success'],
    ['Denegado', 'Denegado', 'danger'],
    ['Pendiente', 'Por aprobar', 'warning'],
    ['Expirado', 'Sin respuesta', 'muted'],
    ['Duplicado', 'Repetido', 'muted'],
    ['Registrado', 'Solo registrado', 'accent'],
  ])('%s se llama "%s" con tono %s', (decision, label, tone) => {
    const meta = getAccessDecisionMeta(decision)
    expect(meta.label).toBe(label)
    expect(meta.tone).toBe(tone)
    expect(meta.description).not.toBe('')
  })

  it('ninguna etiqueta repite el nombre técnico salvo Permitido y Denegado', () => {
    const technical = ACCESS_DECISIONS.filter((decision) => getAccessDecisionMeta(decision).label === decision)
    expect(technical).toEqual(['Permitido', 'Denegado'])
  })

  it('una decisión desconocida se muestra tal cual, en neutro', () => {
    expect(getAccessDecisionMeta('Manual-X')).toEqual({
      label: 'Manual-X',
      tone: 'muted',
      description: 'Decisión no reconocida',
    })
    expect(getAccessDecisionMeta('').label).toBe('Sin decisión')
  })
})

describe('getEffectiveDecision', () => {
  const now = new Date('2026-12-05T18:00:00.000Z')

  it('un pendiente vencido se ve como Expirado', () => {
    expect(getEffectiveDecision({ decision: 'Pendiente', expiresAt: '2026-12-05T17:59:00.000Z' }, now)).toBe('Expirado')
  })

  it('un pendiente vigente, o sin plazo, sigue pendiente', () => {
    expect(getEffectiveDecision({ decision: 'Pendiente', expiresAt: '2026-12-05T18:03:00.000Z' }, now)).toBe('Pendiente')
    expect(getEffectiveDecision({ decision: 'Pendiente', expiresAt: null }, now)).toBe('Pendiente')
  })

  it('las demás decisiones no cambian', () => {
    expect(getEffectiveDecision({ decision: 'Permitido', expiresAt: '2020-01-01T00:00:00.000Z' }, now)).toBe('Permitido')
  })
})

describe('getAttemptDirection', () => {
  it('prefiere la dirección de la pasada sobre meta y method', () => {
    expect(
      getAttemptDirection({
        method: 'Patente - Entrada',
        detection: { meta: { direction: 'entry' } },
        passage: { direction: 'exit' },
      }),
    ).toBe('exit')
  })

  it('con pasada unknown cae a meta y luego al sufijo de method', () => {
    expect(getAttemptDirection({ passage: { direction: 'unknown' }, detection: { meta: { direction: 'exit' } } })).toBe('exit')
    expect(getAttemptDirection({ passage: { direction: 'unknown' }, method: 'Patente - Entrada' })).toBe('entry')
    expect(getAttemptDirection({ passage: { direction: 'unknown' }, method: 'Patente - Registro' })).toBe('unknown')
  })

  it('sin pasada deduce del sufijo; la dirección no depende del método', () => {
    expect(getAttemptDirection({ passage: null, method: 'Patente - Salida' })).toBe('exit')
    expect(getAttemptDirection({ method: 'Manual - Conserje' })).toBe('unknown')
  })

  it('ignora valores inesperados', () => {
    expect(getAttemptDirection({ passage: { direction: 'sideways' }, method: 'Patente - Registro' })).toBe('unknown')
    expect(getAttemptDirection({ method: null, detection: { meta: 'texto' } })).toBe('unknown')
    expect(getAttemptDirection({ detection: { meta: { direction: 'both' } } })).toBe('unknown')
  })

  it('etiqueta Entrada, Salida o Sin determinar', () => {
    expect(getDirectionLabel('entry')).toBe('Entrada')
    expect(getDirectionLabel('exit')).toBe('Salida')
    expect(getDirectionLabel('unknown')).toBe('Sin determinar')
  })
})
