import { describe, expect, it } from 'vitest'
import vercelJsonRaw from '../vercel.json?raw'

interface VercelHeader {
  key: string
  value: string
}

interface VercelHeaderRule {
  source: string
  headers: VercelHeader[]
}

interface VercelConfig {
  rewrites: Array<{ source: string; destination: string }>
  headers: VercelHeaderRule[]
}

const config = JSON.parse(vercelJsonRaw) as VercelConfig

function globalHeaders(): Map<string, string> {
  const rule = config.headers.find((r) => r.source === '/(.*)')
  return new Map((rule?.headers ?? []).map((h) => [h.key, h.value]))
}

describe('vercel.json security headers', () => {
  it('keeps the SPA rewrite for every route except /mediapipe/ (a missing model must 404, not return index.html)', () => {
    expect(config.rewrites).toHaveLength(1)
    const [rewrite] = config.rewrites
    expect(rewrite?.destination).toBe('/')
    // El patrón de Vercel (path-to-regexp) con grupos y lookahead se evalúa igual como RegExp anclada.
    const matches = (path: string) => new RegExp(`^${rewrite?.source}$`).test(path)
    expect(matches('/')).toBe(true)
    expect(matches('/visits/new')).toBe(true)
    expect(matches('/settings/face-recognition')).toBe(true)
    expect(matches('/mediapipe/1.4.0-64184e22/face_landmarker.task')).toBe(false)
    expect(matches('/mediapipe/1.4.0-64184e22/falta.wasm')).toBe(false)
  })

  it('serves /mediapipe/ files with an immutable cache (the folder name carries the version and model hash)', () => {
    const rule = config.headers.find((r) => r.source === '/mediapipe/(.*)')
    expect(rule?.headers).toContainEqual({ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' })
  })

  it('applies a headers rule to every route', () => {
    expect(config.headers.some((r) => r.source === '/(.*)')).toBe(true)
  })

  it('blocks MIME sniffing and limits referrer leakage', () => {
    const headers = globalHeaders()
    expect(headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(headers.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin')
  })

  it('denies framing via X-Frame-Options and frame-ancestors', () => {
    const headers = globalHeaders()
    expect(headers.get('X-Frame-Options')).toBe('DENY')
    expect(headers.get('Content-Security-Policy')).toBe("frame-ancestors 'none'")
  })

  it('does not restrict script or connect sources (would break WebRTC/WHEP)', () => {
    const csp = globalHeaders().get('Content-Security-Policy') ?? ''
    expect(csp).not.toMatch(/script-src|connect-src|default-src/)
  })

  it('allows microphone and camera for same origin only and denies the rest', () => {
    const policy = globalHeaders().get('Permissions-Policy') ?? ''
    expect(policy).toContain('microphone=(self)')
    expect(policy).toContain('camera=(self)')
    expect(policy).toContain('geolocation=()')
    expect(policy).toContain('payment=()')
    expect(policy).toContain('usb=()')
  })
})
