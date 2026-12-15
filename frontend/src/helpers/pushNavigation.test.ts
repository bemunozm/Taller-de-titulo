import { describe, expect, it } from 'vitest'
import { normalizeAppPath } from './pushNavigation'

const ORIGIN = 'https://vigilia.test'

describe('normalizeAppPath', () => {
  it.each([
    ['/notifications?item=abc', '/notifications?item=abc'],
    ['/traceability/123', '/traceability/123'],
    ['  /visits?visit=9#x  ', '/visits?visit=9#x'],
    ['/', '/'],
  ])('acepta la ruta interna %s', (input, expected) => {
    expect(normalizeAppPath(input, ORIGIN)).toBe(expected)
  })

  it.each([
    ['otro origen', 'https://evil.example/x'],
    ['mismo esquema sin origen', '//evil.example/x'],
    ['barra invertida', '/\\evil.example'],
    ['javascript:', 'javascript:alert(1)'],
    ['relativa', 'notifications'],
    ['vacía', ''],
    ['el kiosko', '/digital-concierge'],
    ['dentro del kiosko', '/digital-concierge/panel?x=1'],
    ['demasiado larga', `/${'a'.repeat(600)}`],
    ['no es texto', 42],
    ['nula', null],
  ])('rechaza %s', (_name, input) => {
    expect(normalizeAppPath(input, ORIGIN)).toBeNull()
  })
})
