import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AxiosError, AxiosHeaders, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { RATE_LIMIT_MESSAGE } from '@/helpers/httpErrors'
import {
  acceptPrivacyPolicy,
  authenticateUser,
  completeOnboarding,
  getUser,
  confirmAccount,
  forgotPassword,
  requestConfirmationCode,
  updatePasswordWithToken,
  validateToken,
} from './AuthAPI'

const axiosMock = vi.hoisted(() => ({
  api: Object.assign(vi.fn(), { get: vi.fn(), post: vi.fn() }),
  authApi: { get: vi.fn(), post: vi.fn() },
}))
vi.mock('@/lib/axios', () => ({ default: axiosMock.api, authApi: axiosMock.authApi }))

function httpError(status: number, data: unknown = {}): AxiosError {
  const config: InternalAxiosRequestConfig = { headers: new AxiosHeaders() }
  const response: AxiosResponse = { status, statusText: '', headers: {}, config, data }
  return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, undefined, response)
}

const THROTTLED = httpError(429, { statusCode: 429, message: 'ThrottlerException: Too Many Requests' })

beforeEach(() => {
  vi.clearAllMocks()
})

describe('AuthAPI: endpoints públicos con throttling', () => {
  it.each([
    ['validate-token', () => validateToken({ token: 't' })],
    ['confirm-account', () => confirmAccount({ token: 't' })],
    ['forgot-password', () => forgotPassword({ email: 'a@b.cl' })],
    ['reset-password', () => updatePasswordWithToken({ formData: { password: 'x', password_confirmation: 'x' }, token: 't' })],
    ['request-code', () => requestConfirmationCode({ email: 'a@b.cl' })],
  ] as const)('%s: un 429 muestra el mensaje amable', async (_endpoint, call) => {
    axiosMock.api.post.mockRejectedValueOnce(THROTTLED)

    await expect(call()).rejects.toThrow(RATE_LIMIT_MESSAGE)
  })

  it('sign-in: un 429 de better-auth muestra el mensaje amable', async () => {
    axiosMock.authApi.post.mockRejectedValueOnce(httpError(429, { message: 'Too many requests' }))

    await expect(authenticateUser({ email: 'a@b.cl', password: 'x' })).rejects.toThrow(RATE_LIMIT_MESSAGE)
  })

  it('mantiene el mensaje del backend para otros errores', async () => {
    axiosMock.api.post.mockRejectedValueOnce(httpError(400, { message: 'El token expiró' }))

    await expect(validateToken({ token: 't' })).rejects.toThrow('El token expiró')
  })

  it('red caída: lanza con un mensaje (antes resolvía undefined y parecía un éxito)', async () => {
    axiosMock.api.post.mockRejectedValueOnce(new AxiosError('Network Error', 'ERR_NETWORK'))

    await expect(validateToken({ token: 't' })).rejects.toThrow('El enlace de recuperación es inválido o expiró')
  })
})

describe('AuthAPI: onboarding del residente', () => {
  it('accept-privacy envía la versión de la política y la de los términos', async () => {
    axiosMock.api.post.mockResolvedValueOnce({ data: {} })

    await acceptPrivacyPolicy({ privacy: '6.0', terms: '1.0' })

    expect(axiosMock.api.post).toHaveBeenCalledWith('/auth/onboarding/accept-privacy', { version: '6.0', termsVersion: '1.0' })
  })

  it('accept-privacy sin versión de términos (backend anterior) envía solo la política', async () => {
    axiosMock.api.post.mockResolvedValueOnce({ data: {} })

    await acceptPrivacyPolicy({ privacy: '6.0' })

    expect(axiosMock.api.post).toHaveBeenCalledWith('/auth/onboarding/accept-privacy', { version: '6.0' })
  })

  it('accept-privacy: el 400 con code LEGAL_VERSION_OUTDATED conserva el code', async () => {
    axiosMock.api.post.mockRejectedValueOnce(httpError(400, { message: 'Versión desactualizada', code: 'LEGAL_VERSION_OUTDATED' }))

    await expect(acceptPrivacyPolicy({ privacy: '2.0', terms: '1.0' })).rejects.toMatchObject({ status: 400, code: 'LEGAL_VERSION_OUTDATED' })
  })

  it('accept-privacy: un 400 sin code (validación) no lo trae', async () => {
    axiosMock.api.post.mockRejectedValueOnce(httpError(400, { message: 'version must match' }))

    await expect(acceptPrivacyPolicy({ privacy: '2.0', terms: '1.0' })).rejects.toMatchObject({ status: 400, code: null })
  })

  it('accept-privacy: el 400 (la versión no es la vigente) conserva el status y dice qué pasó', async () => {
    axiosMock.api.post.mockRejectedValueOnce(httpError(400, {}))

    await expect(acceptPrivacyPolicy({ privacy: '2.0', terms: '1.0' })).rejects.toMatchObject({
      status: 400,
      message: 'Esas versiones de la política o de los términos ya no son las vigentes.',
    })
  })

  it('complete llama al endpoint sin cuerpo', async () => {
    axiosMock.api.post.mockResolvedValueOnce({ data: {} })

    await completeOnboarding()

    expect(axiosMock.api.post).toHaveBeenCalledWith('/auth/onboarding/complete')
  })

  it('complete: el 409 (política sin aceptar o ya no vigente) conserva el status y explica qué falta', async () => {
    axiosMock.api.post.mockRejectedValueOnce(httpError(409, {}))

    await expect(completeOnboarding()).rejects.toMatchObject({
      status: 409,
      message: 'Antes de terminar tienes que aceptar la versión vigente de la política de privacidad.',
    })
  })
})

describe('AuthAPI: GET /auth/user tolerante', () => {
  const BASE = {
    id: '11111111-1111-4111-8111-111111111111',
    rut: '11.111.111-1',
    name: 'Ana',
    email: 'ana@example.com',
    phone: '+56911111111',
    createdAt: '2026-10-01T00:00:00Z',
    updatedAt: '2026-10-01T00:00:00Z',
    deletedAt: null,
  }

  it('un backend antiguo (sin los campos nuevos) sigue parseando y no activa el onboarding', async () => {
    axiosMock.api.mockResolvedValueOnce({ data: BASE })

    const user = await getUser()

    expect(user.onboardingCompletedAt).toBeUndefined()
    expect(user.isHouseholdHead).toBeUndefined()
  })

  it('lee los campos del onboarding y del titular', async () => {
    axiosMock.api.mockResolvedValueOnce({
      data: { ...BASE, onboardingCompletedAt: null, privacyPolicyAcceptedVersion: '3.0', privacyPolicyAcceptedAt: '2026-12-09T10:00:00Z', isHouseholdHead: true, familyId: 'f-1' },
    })

    const user = await getUser()

    expect(user).toMatchObject({ onboardingCompletedAt: null, privacyPolicyAcceptedVersion: '3.0', isHouseholdHead: true, familyId: 'f-1' })
  })

  it('lee la versión de la política que el servidor acepta hoy', async () => {
    axiosMock.api.mockResolvedValueOnce({ data: { ...BASE, currentPrivacyPolicyVersion: '4.0' } })

    expect((await getUser()).currentPrivacyPolicyVersion).toBe('4.0')
  })

  it('un campo con otra forma no rompe la sesión', async () => {
    axiosMock.api.mockResolvedValueOnce({ data: { ...BASE, isHouseholdHead: 'si', onboardingCompletedAt: 42 } })

    const user = await getUser()

    expect(user.isHouseholdHead).toBeUndefined()
    expect(user.onboardingCompletedAt).toBeUndefined()
  })
})
