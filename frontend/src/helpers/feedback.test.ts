import { describe, expect, it, vi } from 'vitest'
import { buildFeedbackContext } from './feedback'

describe('buildFeedbackContext', () => {
  it('arma la ruta sin query, el tamaño de ventana y el navegador', () => {
    const context = buildFeedbackContext({ pathname: '/visits', viewportWidth: 390.4, viewportHeight: 844, userAgent: 'Mozilla/5.0' })

    expect(context).toEqual({ path: '/visits', viewport: '390x844', userAgent: 'Mozilla/5.0' })
  })

  it('recorta cada campo a su tope y omite los vacíos', () => {
    const context = buildFeedbackContext({ pathname: '/' + 'a'.repeat(400), viewportWidth: 0, viewportHeight: 0, userAgent: 'u'.repeat(500) })

    expect(context.path).toHaveLength(200)
    expect(context.userAgent).toHaveLength(300)
    expect(context).not.toHaveProperty('viewport')
    expect(buildFeedbackContext({ pathname: 'sin-barra', viewportWidth: 1, viewportHeight: 1, userAgent: ' ' })).toEqual({ viewport: '1x1' })
  })

  it('suma la versión de la app si existe', () => {
    vi.stubGlobal('__APP_VERSION__', 'abc-123')
    expect(buildFeedbackContext({ pathname: '/', viewportWidth: 1, viewportHeight: 1, userAgent: '' }).appVersion).toBe('abc-123')
    vi.unstubAllGlobals()
  })
})
