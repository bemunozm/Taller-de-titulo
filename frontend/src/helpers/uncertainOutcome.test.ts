import { AxiosError, AxiosHeaders, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { describe, expect, it } from 'vitest'
import { ApiError, toApiError } from './httpErrors'
import { isOutcomeUncertain, UNCERTAIN_SAVE_MESSAGE } from './uncertainOutcome'

function axiosError(status: number | null): AxiosError {
  const config: InternalAxiosRequestConfig = { headers: new AxiosHeaders() }
  if (status === null) {
    return new AxiosError('Network Error', 'ERR_NETWORK', config)
  }
  const response: AxiosResponse = { status, statusText: '', headers: {}, config, data: {} }
  return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_RESPONSE', config, undefined, response)
}

describe('isOutcomeUncertain', () => {
  it.each([502, 503, 504])('ApiError con estado %s: no sabemos si se guardó', (status) => {
    expect(isOutcomeUncertain(new ApiError('x', status))).toBe(true)
  })

  it('ApiError de una petición sin respuesta (networkFailure): no sabemos si se guardó', () => {
    expect(isOutcomeUncertain(new ApiError('x', null, null, null, true))).toBe(true)
  })

  it('ApiError sin estado que no viene de la red (p. ej. un Error local) NO es incierto', () => {
    expect(isOutcomeUncertain(new ApiError('x', null))).toBe(false)
    expect(isOutcomeUncertain(toApiError(new Error('boom'), 'fallback'))).toBe(false)
    expect(isOutcomeUncertain(toApiError(new TypeError('x is undefined'), 'fallback'))).toBe(false)
  })

  it.each([
    ['red caída', new AxiosError('Network Error', 'ERR_NETWORK')],
    ['timeout', new AxiosError('timeout of 10000ms exceeded', 'ECONNABORTED')],
    ['timeout del socket', new AxiosError('connect ETIMEDOUT', 'ETIMEDOUT')],
  ])('toApiError conserva el origen de red de un error de axios sin respuesta: %s', (_label, error) => {
    const normalized = toApiError(error, 'fallback')
    expect(normalized.networkFailure).toBe(true)
    expect(isOutcomeUncertain(normalized)).toBe(true)
  })

  it.each([502, 503, 504])('toApiError de un %s de axios es incierto', (status) => {
    const normalized = toApiError(axiosError(status), 'fallback')
    expect(normalized.networkFailure).toBe(false)
    expect(isOutcomeUncertain(normalized)).toBe(true)
  })

  it.each([400, 409, 422, 500])('toApiError de un %s de axios no es incierto', (status) => {
    expect(isOutcomeUncertain(toApiError(axiosError(status), 'fallback'))).toBe(false)
  })

  it.each([400, 401, 403, 404, 409, 422, 429, 500])('ApiError %s: el servidor respondió, resultado conocido', (status) => {
    expect(isOutcomeUncertain(new ApiError('x', status))).toBe(false)
  })

  it('un error de axios sin respuesta (red caída, timeout) es incierto', () => {
    expect(isOutcomeUncertain(axiosError(null))).toBe(true)
    expect(isOutcomeUncertain(new AxiosError('timeout of 10000ms exceeded', 'ECONNABORTED'))).toBe(true)
  })

  it.each([502, 503, 504])('un error de axios %s es incierto', (status) => {
    expect(isOutcomeUncertain(axiosError(status))).toBe(true)
  })

  it.each([400, 409, 500])('un error de axios %s no es incierto', (status) => {
    expect(isOutcomeUncertain(axiosError(status))).toBe(false)
  })

  it('un error que no es HTTP no se considera incierto', () => {
    expect(isOutcomeUncertain(new Error('boom'))).toBe(false)
    expect(isOutcomeUncertain('texto')).toBe(false)
    expect(isOutcomeUncertain(undefined)).toBe(false)
  })

  it('el mensaje dice que hay que revisar la lista', () => {
    expect(UNCERTAIN_SAVE_MESSAGE).toBe('No pudimos confirmar si se guardó. Revisa tu lista antes de volver a intentarlo.')
  })
})
