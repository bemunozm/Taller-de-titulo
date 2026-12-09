import { describe, expect, it } from 'vitest'
import { parseUserAgent } from './userAgent'

describe('parseUserAgent', () => {
  it.each([
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36', 'Chrome en Windows'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0', 'Edge en Windows'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Safari/605.1.15', 'Safari en macOS'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Mobile/15E148 Safari/604.1', 'Safari en iPhone'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 CriOS/120.0.6099.119 Mobile/15E148 Safari/604.1', 'Chrome en iPhone'],
    ['Mozilla/5.0 (Linux; Android 13; SM-A515F) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile Safari/537.36', 'Chrome en Android'],
    ['Mozilla/5.0 (Linux; Android 13; SM-A515F) AppleWebKit/537.36 SamsungBrowser/23.0 Chrome/115.0 Mobile Safari/537.36', 'Samsung Internet en Android'],
    ['Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0', 'Firefox en Linux'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36 OPR/106.0', 'Opera en Windows'],
  ])('%s', (ua, label) => {
    expect(parseUserAgent(ua).label).toBe(label)
  })

  it('un programa automático no se confunde con un navegador', () => {
    expect(parseUserAgent('axios/1.7.2').label).toBe('Programa automático')
    expect(parseUserAgent('okhttp/4.12.0').label).toBe('Aplicación')
  })

  it('sin texto o irreconocible no inventa nada', () => {
    expect(parseUserAgent(undefined).label).toBeNull()
    expect(parseUserAgent('').label).toBeNull()
    expect(parseUserAgent('???').label).toBeNull()
  })

  it('con solo el sistema, dice el sistema', () => {
    expect(parseUserAgent('(Windows NT 10.0)').label).toBe('Windows')
  })

  it('un texto enorme se recorta antes de analizarlo y termina al instante', () => {
    const hostile = `${'(('.repeat(500_000)}Chrome/1 Windows`
    const started = performance.now()
    const result = parseUserAgent(hostile)
    expect(performance.now() - started).toBeLessThan(200)
    // Lo que queda fuera del recorte no cuenta.
    expect(result.label).toBeNull()
  })
})
