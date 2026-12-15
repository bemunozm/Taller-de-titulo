import { describe, expect, it } from 'vitest'
import { DUPLICATE_PLATE_MESSAGE, getPlateSlots, getPlateStatus, UNCOMMON_PLATE_MESSAGE } from './plateField'

const base = { focused: false }

describe('getPlateStatus', () => {
  it('vacío', () => {
    expect(getPlateStatus({ ...base, value: '' })).toEqual({ kind: 'empty', tone: 'neutral', message: 'Sin guiones ni espacios' })
  })

  it('escribiendo: cuenta lo que falta', () => {
    expect(getPlateStatus({ value: 'KJTR', focused: true })).toEqual({ kind: 'typing', tone: 'neutral', message: 'Faltan 2 caracteres' })
    expect(getPlateStatus({ value: 'KJTR4', focused: true }).message).toBe('Falta 1 carácter')
  })

  it('con un solo carácter pide al menos dos, aunque no tenga el foco', () => {
    expect(getPlateStatus({ ...base, value: 'K' }).message).toBe('Escribe al menos 2 caracteres')
  })

  it('válida: 4 letras y 2 números, o 2 y 4', () => {
    expect(getPlateStatus({ ...base, value: 'KJTR42' })).toEqual({ kind: 'valid', tone: 'success', message: 'Formato chileno' })
    expect(getPlateStatus({ ...base, value: 'AB1234' }).kind).toBe('valid')
  })

  it('una moto (5 caracteres) sin el foco avisa pero no bloquea', () => {
    expect(getPlateStatus({ ...base, value: 'RWK58' })).toEqual({ kind: 'uncommon', tone: 'warning', message: UNCOMMON_PLATE_MESSAGE })
  })

  it('una de más de seis que no calza avisa aunque tenga el foco', () => {
    expect(getPlateStatus({ value: 'ABCDE12', focused: true }).kind).toBe('uncommon')
  })

  it('duplicada y error mandan sobre lo demás', () => {
    expect(getPlateStatus({ ...base, value: 'KJTR42', duplicate: true })).toEqual({
      kind: 'duplicate',
      tone: 'danger',
      message: DUPLICATE_PLATE_MESSAGE,
    })
    expect(getPlateStatus({ ...base, value: 'K', error: 'Mal' })).toEqual({ kind: 'error', tone: 'danger', message: 'Mal' })
  })

  it('bloqueada: muestra la ayuda y nada más', () => {
    expect(getPlateStatus({ ...base, value: 'KJTR42', locked: true, lockedHint: 'No se cambia' })).toEqual({
      kind: 'locked',
      tone: 'neutral',
      message: 'No se cambia',
    })
  })
})

describe('getPlateSlots', () => {
  const chars = (value: string, focused: boolean) => getPlateSlots(value, focused).map((slot) => slot.char)
  const dots = (value: string, focused: boolean) => getPlateSlots(value, focused).map((slot) => slot.dotBefore)

  it('vacío: seis espacios esperando, con los puntos en su sitio', () => {
    expect(chars('', false)).toEqual(['', '', '', '', '', ''])
    expect(dots('', false)).toEqual([false, false, true, false, true, false])
  })

  it('escribiendo con el foco: rellena hasta seis', () => {
    expect(chars('KJTR', true)).toEqual(['K', 'J', 'T', 'R', '', ''])
  })

  it('seis exactos: KJ·TR·42', () => {
    expect(chars('KJTR42', false)).toEqual(['K', 'J', 'T', 'R', '4', '2'])
    expect(dots('KJTR42', false)).toEqual([false, false, true, false, true, false])
  })

  it('sin el foco y corta, o más larga: los caracteres tal cual, sin puntos', () => {
    expect(chars('RWK58', false)).toEqual(['R', 'W', 'K', '5', '8'])
    expect(dots('RWK58', false).some(Boolean)).toBe(false)
    expect(chars('ABCDE12', true)).toHaveLength(7)
  })
})
