import { describe, expect, it } from 'vitest'
import { friendlyErrorMessage } from './friendlyError'
import { ApiError } from './httpErrors'

const FALLBACK = 'No pudimos cargar la lista.'

describe('friendlyErrorMessage', () => {
  it('conserva el mensaje propio de la aplicación', () => {
    expect(friendlyErrorMessage(new ApiError('No tienes permiso para ver esta lista.', 403), FALLBACK)).toBe('No tienes permiso para ver esta lista.')
    expect(friendlyErrorMessage(new ApiError('Demasiados intentos. Espera un momento e intenta de nuevo.', 429), FALLBACK)).toBe(
      'Demasiados intentos. Espera un momento e intenta de nuevo.',
    )
  })

  it('reemplaza el texto técnico crudo del servidor por el mensaje en español', () => {
    expect(friendlyErrorMessage(new ApiError('Internal server error', 500), FALLBACK)).toBe(FALLBACK)
    expect(friendlyErrorMessage(new ApiError('Forbidden resource', 403), FALLBACK)).toBe(FALLBACK)
    expect(friendlyErrorMessage(new ApiError('Network Error', null), FALLBACK)).toBe(FALLBACK)
    expect(friendlyErrorMessage(new ApiError('  ', 500), FALLBACK)).toBe(FALLBACK)
  })

  it('usa el mensaje de respaldo con cualquier error que no sea de la capa de la aplicación', () => {
    expect(friendlyErrorMessage(new Error('boom'), FALLBACK)).toBe(FALLBACK)
    expect(friendlyErrorMessage(null, FALLBACK)).toBe(FALLBACK)
  })
})
