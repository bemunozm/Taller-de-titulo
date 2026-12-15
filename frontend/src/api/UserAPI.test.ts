import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AxiosError, AxiosHeaders, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { ApiError } from '@/helpers/httpErrors'
import { makePage, makeUser } from '@/test/userFixtures'
import {
  ANONYMIZED_USER_ENABLE_MESSAGE,
  createUser,
  enableUser,
  eraseUserData,
  getFamilyOptions,
  getUserOptions,
  getUsers,
  RESEND_COOLDOWN_MESSAGE,
  resendActivation,
} from './UserAPI'

const apiMock = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn(), post: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: apiMock }))

function httpError(status: number, data: unknown = {}): AxiosError {
  const config: InternalAxiosRequestConfig = { headers: new AxiosHeaders() }
  const response: AxiosResponse = { status, statusText: '', headers: {}, config, data }
  return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, undefined, response)
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('getUsers', () => {
  it('pide la página al servidor con sus parámetros y devuelve items, totales y conteos', async () => {
    const page = makePage([makeUser()])
    apiMock.get.mockResolvedValueOnce({ data: page })

    await expect(getUsers({ search: 'rojas', status: 'pending', page: 2, limit: 25 })).resolves.toBe(page)

    expect(apiMock.get).toHaveBeenCalledWith('/users', { params: { search: 'rojas', status: 'pending', page: 2, limit: 25 } })
  })
})

describe('getUserOptions', () => {
  it('usa GET /users/options y excluye las cuentas deshabilitadas o anonimizadas', async () => {
    apiMock.get.mockResolvedValueOnce({
      data: [
        { id: 'u-1', name: 'Ana', deletedAt: null },
        { id: 'u-2', name: 'Bruno', deletedAt: '2026-10-01T00:00:00.000Z' },
        { id: 'u-3', name: 'Usuario eliminado', deletedAt: '2026-09-01T00:00:00.000Z', anonymizedAt: '2026-10-01T00:00:00.000Z' },
        { id: 'u-4', name: 'Carla' },
      ],
    })

    expect((await getUserOptions()).map((user) => user.id)).toEqual(['u-1', 'u-4'])
    expect(apiMock.get).toHaveBeenCalledWith('/users/options')
  })
})

describe('getFamilyOptions', () => {
  it('usa GET /families/options', async () => {
    apiMock.get.mockResolvedValueOnce({ data: [{ id: 'f-1', name: 'Familia Castro', organizationId: 'o-1', active: true, unit: null }] })

    expect(await getFamilyOptions()).toHaveLength(1)
    expect(apiMock.get).toHaveBeenCalledWith('/families/options')
  })
})

describe('createUser', () => {
  it('devuelve la cuenta y si el correo de activación salió', async () => {
    const user = makeUser()
    apiMock.post.mockResolvedValueOnce({ data: { message: 'ok', activationEmailSent: false, user } })

    expect(await createUser({ name: 'A', email: 'a@b.cl', rut: '1-9', roleIds: [] })).toEqual({ user, activationEmailSent: false })
  })

  it('una respuesta sin el dato se toma como enviado (servidor antiguo)', async () => {
    apiMock.post.mockResolvedValueOnce({ data: { message: 'ok', user: makeUser() } })

    expect((await createUser({ name: 'A', email: 'a@b.cl', rut: '1-9', roleIds: [] })).activationEmailSent).toBe(true)
  })

  it('409 conserva el campo que señala el servidor', async () => {
    apiMock.post.mockRejectedValueOnce(httpError(409, { message: 'El correo ya existe', field: 'email' }))

    const error = await createUser({ name: 'A', email: 'a@b.cl', rut: '1-9', roleIds: [] }).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ status: 409, field: 'email' })
  })
})

describe('enableUser', () => {
  it('409 (cuenta anonimizada): mensaje claro de que no se puede recuperar', async () => {
    apiMock.patch.mockRejectedValueOnce(httpError(409, { message: 'La cuenta fue anonimizada' }))

    const error = await enableUser('u-1').catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ status: 409, message: ANONYMIZED_USER_ENABLE_MESSAGE })
  })

  it('otro error conserva el mensaje del backend', async () => {
    apiMock.patch.mockRejectedValueOnce(httpError(403, { message: 'Sin permiso' }))

    await expect(enableUser('u-1')).rejects.toThrow('Sin permiso')
  })
})

describe('resendActivation', () => {
  it('POST /users/:id/resend-activation', async () => {
    apiMock.post.mockResolvedValueOnce({ data: { activationEmailSent: true, activationEmailSentAt: '2026-12-07T12:00:00.000Z' } })

    expect(await resendActivation('u-1')).toMatchObject({ activationEmailSent: true })
    expect(apiMock.post).toHaveBeenCalledWith('/users/u-1/resend-activation')
  })

  it('429 (menos de 60 s desde el último envío): mensaje claro, no el genérico', async () => {
    apiMock.post.mockRejectedValueOnce(httpError(429, { message: 'ThrottlerException: Too Many Requests' }))

    const error = await resendActivation('u-1').catch((caught: unknown) => caught)

    expect(error).toMatchObject({ status: 429, message: RESEND_COOLDOWN_MESSAGE })
  })

  it('503 (el correo no salió): mensaje del servidor', async () => {
    apiMock.post.mockRejectedValueOnce(httpError(503, { message: 'No se pudo enviar el correo de activación.' }))

    await expect(resendActivation('u-1')).rejects.toThrow('No se pudo enviar el correo de activación.')
  })
})

describe('eraseUserData', () => {
  it('POST /privacy/erasure solo con el userId', async () => {
    apiMock.post.mockResolvedValueOnce({ data: { criterion: 'userId', id: 'u-1', complete: true } })

    expect(await eraseUserData('u-1')).toMatchObject({ complete: true })
    expect(apiMock.post).toHaveBeenCalledWith('/privacy/erasure', { userId: 'u-1' })
  })

  it('403 de una cuenta de personal: el mensaje del servidor', async () => {
    apiMock.post.mockRejectedValueOnce(httpError(403, { message: 'Solo la plataforma (super-admin) puede anonimizar una cuenta de personal del condominio' }))

    await expect(eraseUserData('u-1')).rejects.toThrow('Solo la plataforma')
  })
})
