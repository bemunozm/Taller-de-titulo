import { describe, expect, it } from 'vitest'
import { buildVisitorAccessUrl, posterFilename, wrapLines } from './virtualAccess'

describe('buildVisitorAccessUrl', () => {
  it('arma la dirección con el origen recibido, sin dominios fijos', () => {
    expect(buildVisitorAccessUrl('https://vigilia.example.cl', 'aB3-_xYz')).toBe('https://vigilia.example.cl/acceso/aB3-_xYz')
  })

  it('no duplica la barra final del origen', () => {
    expect(buildVisitorAccessUrl('http://localhost:5173/', 'tok')).toBe('http://localhost:5173/acceso/tok')
  })

  it('codifica un token con caracteres reservados', () => {
    expect(buildVisitorAccessUrl('https://a.cl', 'a/b?c')).toBe('https://a.cl/acceso/a%2Fb%3Fc')
  })
})

describe('posterFilename', () => {
  it('quita tildes y símbolos', () => {
    expect(posterFilename('Condominio San Lorenzo Ñuñoa')).toBe('afiche-acceso-qr-condominio-san-lorenzo-nunoa.png')
  })

  it('sin nombre usa uno genérico', () => {
    expect(posterFilename('')).toBe('afiche-acceso-qr.png')
  })
})

describe('wrapLines', () => {
  it('parte entre palabras', () => {
    expect(wrapLines('CONDOMINIO PARQUE SAN LORENZO', 20, 2)).toEqual(['CONDOMINIO PARQUE', 'SAN LORENZO'])
  })

  it('une el resto en la última línea si pasa el máximo', () => {
    expect(wrapLines('A BB CCC DDDD', 3, 2)).toEqual(['A', 'BB CCC DDDD'])
  })

  it('una palabra larga se deja entera', () => {
    expect(wrapLines('SUPERCALIFRAGILISTICO', 5, 2)).toEqual(['SUPERCALIFRAGILISTICO'])
  })
})
