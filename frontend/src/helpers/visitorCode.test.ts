import { describe, expect, it } from 'vitest'
import { applyPaste, extractCode, isCompleteCode, typedCode } from './visitorCode'

describe('typedCode', () => {
  it.each([
    ['k7mq', 'K7MQ'],
    ['K7MQ-2', 'K7MQ2'],
    ['k7mq-2rx9', 'K7MQ2RX9'],
    // 0, 1, O, I y L no existen en el alfabeto: se ignoran al tipear.
    ['K0O1IL7', 'K7'],
    ['K7MQ-2RX9XYZ', 'K7MQ2RX9'],
    ['', ''],
  ])('%j -> %j', (raw, expected) => {
    expect(typedCode(raw)).toBe(expected)
  })
})

describe('extractCode', () => {
  it.each([
    ['K7MQ2RX9', 'K7MQ2RX9'],
    ['k7mq-2rx9', 'K7MQ2RX9'],
    ['  k7mq 2rx9 ', 'K7MQ2RX9'],
    ['Código: K7MQ-2RX9', 'K7MQ2RX9'],
    ['Tu código de visita es k7mq-2rx9. Muéstralo en la entrada.', 'K7MQ2RX9'],
    ['Pase: K7MQ2RX9 válido hoy', 'K7MQ2RX9'],
  ])('%j -> %j', (text, expected) => {
    expect(extractCode(text)).toBe(expected)
  })

  it('un texto largo con dos códigos distintos es ambiguo', () => {
    expect(extractCode('Uno K7MQ-2RX9 y otro 3ABC-DEF4')).toBeNull()
  })

  it('el mismo código repetido no es ambiguo', () => {
    expect(extractCode('K7MQ-2RX9 (repite: K7MQ-2RX9)')).toBe('K7MQ2RX9')
  })

  it('un texto largo sin código legible devuelve null', () => {
    expect(extractCode('Hola, nos vemos mañana en la entrada del condominio')).toBeNull()
    expect(extractCode('')).toBeNull()
  })

  it('un código con caracteres fuera del alfabeto no se acepta', () => {
    expect(extractCode('Código: K0MQ-2RX9 listo para entrar')).toBeNull()
  })
})

describe('applyPaste', () => {
  it('un código completo reemplaza lo escrito', () => {
    expect(applyPaste('AB', 'k7mq-2rx9')).toBe('K7MQ2RX9')
  })

  it('un trozo corto se suma si cabe', () => {
    expect(applyPaste('K7MQ', '2rx9')).toBe('K7MQ2RX9')
  })

  it('un trozo que no cabe se rechaza', () => {
    expect(applyPaste('K7MQ2', '2RX9')).toBeNull()
  })

  it('un texto sin código se rechaza', () => {
    expect(applyPaste('', 'nada que ver por aqui')).toBeNull()
  })
})

describe('isCompleteCode', () => {
  it('exige 8 símbolos del alfabeto', () => {
    expect(isCompleteCode('K7MQ2RX9')).toBe(true)
    expect(isCompleteCode('K7MQ2RX')).toBe(false)
    expect(isCompleteCode('K7MQ2RX0')).toBe(false)
  })
})
