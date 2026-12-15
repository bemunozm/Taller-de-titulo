import { CanceledError } from 'axios'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { CONSENT_TEXT, makeBiometricStateWire, makeBiometricUserRow, makeBiometricUserRowWire } from '@/test/biometricsFixtures'
import {
  deleteBiometricEnrollment,
  getBiometricState,
  grantBiometricConsent,
  listBiometricUsers,
  revokeBiometricConsent,
  revokeBiometricConsentForUser,
  uploadFaceEnrollment,
} from './BiometricsAPI'

const apiMock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), delete: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: apiMock }))

const http = (status: number, data: unknown) => Object.assign(new Error('x'), { isAxiosError: true, response: { status, data } })
const jpeg = () => new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' })

beforeEach(() => vi.clearAllMocks())

describe('GET /biometrics/me', () => {
  it('parsea el estado y descarta poses desconocidas', async () => {
    apiMock.get.mockResolvedValueOnce({
      data: makeBiometricStateWire({
        consent: { grantedAt: '2026-12-10T09:00:00Z', textVersion: '1.0', current: true },
        enrollments: [
          { id: 'a', pose: 'front', quality: 0.9, createdAt: '2026-12-10T10:00:00Z' },
          { id: 'b', pose: 'sideways', quality: 0.8, createdAt: '2026-12-10T10:01:00Z' },
        ],
        poses: ['front', 'left', 'tilt'],
      }),
    })

    const state = await getBiometricState()

    expect(apiMock.get).toHaveBeenCalledWith('/biometrics/me', { signal: undefined })
    expect(state.enrollments.map((entry) => entry.pose)).toEqual(['front'])
    expect(state.poses).toEqual(['front', 'left'])
    expect(state.consent).toEqual({ grantedAt: '2026-12-10T09:00:00Z', textVersion: '1.0', current: true })
    expect(state.consentText).toBe(CONSENT_TEXT)
  })

  it('`consentText` ausente, vacío o que no es texto queda en null (no se inventa uno)', async () => {
    for (const consentText of [undefined, '', '   ', 42]) {
      apiMock.get.mockResolvedValueOnce({ data: makeBiometricStateWire({ consentText }) })
      expect((await getBiometricState()).consentText).toBeNull()
    }
  })

  it('una respuesta que no es un estado es un error, no un "sin consentimiento"', async () => {
    apiMock.get.mockResolvedValueOnce({ data: 'basura' })
    await expect(getBiometricState()).rejects.toBeInstanceOf(ApiError)
  })

  it('un consentimiento ilegible es un error', async () => {
    apiMock.get.mockResolvedValueOnce({ data: makeBiometricStateWire({ consent: { nope: 1 } }) })
    await expect(getBiometricState()).rejects.toBeInstanceOf(ApiError)
  })

  it('un motivo de inelegibilidad desconocido no se confunde con menor de edad', async () => {
    apiMock.get.mockResolvedValueOnce({ data: makeBiometricStateWire({ eligible: false, ineligibleReason: 'otro' }) })
    expect((await getBiometricState()).ineligibleReason).toBe('unknown')
  })

  it('un 403 trae un ApiError con su código', async () => {
    apiMock.get.mockRejectedValueOnce(http(403, {}))
    await expect(getBiometricState()).rejects.toMatchObject({ status: 403 })
  })
})

describe('consentimiento y poses', () => {
  it('otorgar manda SIEMPRE la versión y la declaración de mayoría de edad', async () => {
    apiMock.post.mockResolvedValue({ data: makeBiometricStateWire() })

    await grantBiometricConsent({ textVersion: '1.0', adultDeclared: true })

    expect(apiMock.post).toHaveBeenCalledWith('/biometrics/me/consent', { textVersion: '1.0', adultDeclared: true })
  })

  it('otorgar con 503 sin mensaje usa el texto del reconocimiento no disponible', async () => {
    apiMock.post.mockRejectedValueOnce(http(503, { code: 'FACE_UNAVAILABLE' }))
    await expect(grantBiometricConsent({ textVersion: '1.0', adultDeclared: true })).rejects.toMatchObject({ status: 503, message: expect.stringContaining('no está disponible') })
  })

  it('revocar usa DELETE y devuelve el estado', async () => {
    apiMock.delete.mockResolvedValueOnce({ data: makeBiometricStateWire({ consent: null }) })
    const state = await revokeBiometricConsent()
    expect(apiMock.delete).toHaveBeenCalledWith('/biometrics/me/consent')
    expect(state.consent).toBeNull()
  })

  it('borrar una pose codifica el id y devuelve el estado', async () => {
    apiMock.delete.mockResolvedValueOnce({ data: makeBiometricStateWire() })
    await deleteBiometricEnrollment('a/b')
    expect(apiMock.delete).toHaveBeenCalledWith('/biometrics/me/enrollments/a%2Fb')
  })

  it('borrar una pose que ya no existe es un 404 legible', async () => {
    apiMock.delete.mockRejectedValueOnce(http(404, {}))
    await expect(deleteBiometricEnrollment('x')).rejects.toMatchObject({ status: 404, message: 'Esa toma ya no existe.' })
  })
})

describe('POST /biometrics/me/enrollments', () => {
  const enrollment = { id: 'e1', pose: 'front', quality: 0.93, createdAt: '2026-12-10T10:00:00Z' }

  it('manda multipart con `file` y `pose` y devuelve la pose aceptada con el estado', async () => {
    apiMock.post.mockResolvedValueOnce({ data: { accepted: true, enrollment, state: makeBiometricStateWire({ enrollments: [enrollment] }) } })

    const result = await uploadFaceEnrollment({ file: jpeg(), pose: 'front' })

    const [url, body, config] = apiMock.post.mock.calls[0] as [string, FormData, { headers: Record<string, string>; signal?: AbortSignal }]
    expect(url).toBe('/biometrics/me/enrollments')
    expect(body).toBeInstanceOf(FormData)
    expect(body.get('pose')).toBe('front')
    const file = body.get('file')
    expect(file).toBeInstanceOf(Blob)
    expect((file as Blob).size).toBe(3)
    expect(config.headers['Content-Type']).toBe('multipart/form-data')
    expect(result).toMatchObject({ kind: 'accepted', enrollment: { id: 'e1', pose: 'front' } })
    expect(result.kind === 'accepted' && result.state?.enrollments).toHaveLength(1)
  })

  it('con el ángulo del teléfono agrega clientYaw y clientPitch (4 decimales) y nada más', async () => {
    apiMock.post.mockResolvedValue({ data: { accepted: true } })

    await uploadFaceEnrollment({ file: jpeg(), pose: 'left', clientYaw: 0.31234567, clientPitch: -0.00004 })
    const body = apiMock.post.mock.calls[0][1] as FormData
    expect(body.get('clientYaw')).toBe('0.3123')
    expect(body.get('clientPitch')).toBe('-0.0000')
    expect([...body.keys()].sort()).toEqual(['clientPitch', 'clientYaw', 'file', 'pose'])
  })

  it('sin ángulo, con un solo valor o con valores no finitos no manda ningún campo extra', async () => {
    apiMock.post.mockResolvedValue({ data: { accepted: true } })

    await uploadFaceEnrollment({ file: jpeg(), pose: 'front' })
    await uploadFaceEnrollment({ file: jpeg(), pose: 'front', clientYaw: null, clientPitch: null })
    await uploadFaceEnrollment({ file: jpeg(), pose: 'front', clientYaw: 0.2 })
    await uploadFaceEnrollment({ file: jpeg(), pose: 'front', clientYaw: Number.NaN, clientPitch: 0.1 })
    for (const call of apiMock.post.mock.calls) expect([...(call[1] as FormData).keys()].sort()).toEqual(['file', 'pose'])
  })

  it('un 201 con cuerpo ilegible sigue siendo aceptado, con estado null para que se vuelva a pedir', async () => {
    apiMock.post.mockResolvedValueOnce({ data: { accepted: true } })
    expect(await uploadFaceEnrollment({ file: jpeg(), pose: 'left' })).toEqual({ kind: 'accepted', enrollment: null, state: null })
  })

  it('un 422 NO lanza: es un rechazo con su motivo y la pose detectada', async () => {
    apiMock.post.mockRejectedValueOnce(http(422, { accepted: false, reason: 'wrong_pose', detectedPose: 'left' }))
    expect(await uploadFaceEnrollment({ file: jpeg(), pose: 'front' })).toEqual({ kind: 'rejected', reason: 'wrong_pose', detectedPose: 'left', yaw: null, pitch: null })
  })

  it('un 422 con yaw y pitch los entrega; valores no numéricos quedan en null', async () => {
    apiMock.post.mockRejectedValueOnce(http(422, { accepted: false, reason: 'wrong_pose', detectedPose: 'front', yaw: 0.05, pitch: -0.1 }))
    expect(await uploadFaceEnrollment({ file: jpeg(), pose: 'left' })).toEqual({ kind: 'rejected', reason: 'wrong_pose', detectedPose: 'front', yaw: 0.05, pitch: -0.1 })
    apiMock.post.mockRejectedValueOnce(http(422, { accepted: false, reason: 'wrong_pose', detectedPose: 'front', yaw: '0.1', pitch: null }))
    expect(await uploadFaceEnrollment({ file: jpeg(), pose: 'left' })).toEqual({ kind: 'rejected', reason: 'wrong_pose', detectedPose: 'front', yaw: null, pitch: null })
  })

  it('un 422 con motivo o pose desconocidos cae en `unknown` y null', async () => {
    apiMock.post.mockRejectedValueOnce(http(422, { accepted: false, reason: 'rara', detectedPose: 'arriba-izquierda' }))
    expect(await uploadFaceEnrollment({ file: jpeg(), pose: 'front' })).toEqual({ kind: 'rejected', reason: 'unknown', detectedPose: null, yaw: null, pitch: null })
  })

  it.each([
    [409, { code: 'CONSENT_REQUIRED' }, 'consent_required'],
    [409, { code: 'ENROLLMENT_LIMIT' }, 'limit'],
    [409, { code: 'ENROLLMENT_CONFLICT' }, 'conflict'],
    [409, {}, 'conflict'],
    [409, { code: 'FRONT_REQUIRED' }, 'front_required'],
    [400, { message: 'x' }, 'invalid'],
    [403, {}, 'underage'],
    [429, {}, 'rate_limited'],
    [429, { statusCode: 429, message: 'ThrottlerException' }, 'rate_limited'],
    [503, { code: 'FACE_UNAVAILABLE' }, 'unavailable'],
    [500, {}, 'unavailable'],
  ] as const)('HTTP %i %j -> error %s', async (status, body, code) => {
    apiMock.post.mockRejectedValueOnce(http(status, body))
    expect(await uploadFaceEnrollment({ file: jpeg(), pose: 'front' })).toEqual({ kind: 'error', code, status, retryAfterSeconds: null })
  })

  it.each([
    ['FACE_BUSY', 'busy'],
    ['FACE_IN_PROGRESS', 'in_progress'],
  ] as const)('429 %s -> %s, con los segundos que sugiere el servidor', async (serverCode, code) => {
    apiMock.post.mockRejectedValueOnce(http(429, { code: serverCode, message: 'x', retryAfterSeconds: 3 }))
    expect(await uploadFaceEnrollment({ file: jpeg(), pose: 'front' })).toEqual({ kind: 'error', code, status: 429, retryAfterSeconds: 3 })
  })

  it('un 429 reintentable sin segundos válidos deja retryAfterSeconds en null', async () => {
    for (const retryAfterSeconds of [undefined, 0, -1, 'tres']) {
      apiMock.post.mockRejectedValueOnce(http(429, { code: 'FACE_BUSY', retryAfterSeconds }))
      expect(await uploadFaceEnrollment({ file: jpeg(), pose: 'front' })).toMatchObject({ code: 'busy', retryAfterSeconds: null })
    }
  })

  it('un 422 `different_person` es un rechazo, no un error', async () => {
    apiMock.post.mockRejectedValueOnce(http(422, { accepted: false, reason: 'different_person', detectedPose: null }))
    expect(await uploadFaceEnrollment({ file: jpeg(), pose: 'left' })).toEqual({ kind: 'rejected', reason: 'different_person', detectedPose: null, yaw: null, pitch: null })
  })

  it('el multipart lleva SOLO `file` y `pose`: cualquier otro campo hace que el servidor responda 400', async () => {
    apiMock.post.mockResolvedValueOnce({ data: { accepted: true } })
    await uploadFaceEnrollment({ file: jpeg(), pose: 'left' })
    const body = (apiMock.post.mock.calls[0] as [string, FormData])[1]
    expect([...body.keys()].sort()).toEqual(['file', 'pose'])
  })

  it('sin respuesta (red caída) es `network`', async () => {
    apiMock.post.mockRejectedValueOnce(Object.assign(new Error('Network Error'), { isAxiosError: true }))
    expect(await uploadFaceEnrollment({ file: jpeg(), pose: 'front' })).toEqual({ kind: 'error', code: 'network', status: null, retryAfterSeconds: null })
  })

  it('pasa el AbortSignal a la llamada y relanza la cancelación', async () => {
    const controller = new AbortController()
    apiMock.post.mockRejectedValueOnce(new CanceledError('canceled'))

    await expect(uploadFaceEnrollment({ file: jpeg(), pose: 'front' }, controller.signal)).rejects.toBeInstanceOf(CanceledError)

    expect((apiMock.post.mock.calls[0] as unknown[])[2]).toMatchObject({ signal: controller.signal })
  })
})

describe('administración', () => {
  it('lista con página y límite y descarta filas ilegibles', async () => {
    apiMock.get.mockResolvedValueOnce({
      data: {
        items: [makeBiometricUserRowWire(), { name: 'sin id' }],
        total: 2,
        page: 2,
        limit: 10,
      },
    })

    const page = await listBiometricUsers({ page: 2, limit: 10 })

    expect(apiMock.get).toHaveBeenCalledWith('/biometrics/users', { params: { page: 2, limit: 10 } })
    expect(page.items).toEqual([makeBiometricUserRow()])
    expect(page).toMatchObject({ total: 2, page: 2, limit: 10 })
  })

  it('userId filtra a una persona: va por query junto a la paginación; sin él no se manda', async () => {
    apiMock.get.mockResolvedValue({ data: { items: [makeBiometricUserRowWire()], total: 1, page: 1, limit: 25 } })

    const page = await listBiometricUsers({ userId: 'u1' })
    await listBiometricUsers({ userId: '' })
    await listBiometricUsers()

    expect(apiMock.get.mock.calls.map((call) => (call[1] as { params: unknown }).params)).toEqual([
      { page: 1, limit: 25, userId: 'u1' },
      { page: 1, limit: 25 },
      { page: 1, limit: 25 },
    ])
    expect(page.items).toEqual([makeBiometricUserRow()])
  })

  it('con userId, una respuesta vacía llega como página vacía', async () => {
    apiMock.get.mockResolvedValueOnce({ data: { items: [], total: 0, page: 1, limit: 25 } })
    const page = await listBiometricUsers({ userId: 'u9' })
    expect(page).toMatchObject({ items: [], total: 0, page: 1, limit: 25 })
  })

  it('una fila sin hogar deja unit y family en null y conserva el condominio', async () => {
    apiMock.get.mockResolvedValueOnce({ data: { items: [makeBiometricUserRowWire({ unit: null, family: null })], total: 1, page: 1, limit: 25 } })
    const page = await listBiometricUsers()
    expect(page.items).toEqual([makeBiometricUserRow({ unit: null, family: null })])
  })

  it('una fila de un backend anterior (sin organization, unit ni family) llega con esos campos en null', async () => {
    const legacy = makeBiometricUserRowWire()
    delete legacy.organization
    delete legacy.unit
    delete legacy.family
    apiMock.get.mockResolvedValueOnce({ data: { items: [legacy], total: 1, page: 1, limit: 25 } })
    const page = await listBiometricUsers()
    expect(page.items).toEqual([makeBiometricUserRow({ organization: null, unit: null, family: null })])
  })

  it('organization, unit y family mal formados caen en null sin descartar la fila', async () => {
    apiMock.get.mockResolvedValueOnce({
      data: {
        items: [
          makeBiometricUserRowWire({ organization: 'org-1', unit: { id: 7, identifier: 'Casa' }, family: [] }),
          makeBiometricUserRowWire({ userId: 'u2', organization: { name: 'sin id' }, unit: { identifier: 'sin id' }, family: { name: 'sin id' } }),
        ],
        total: 2,
        page: 1,
        limit: 25,
      },
    })
    const page = await listBiometricUsers()
    expect(page.items).toEqual([
      makeBiometricUserRow({ organization: null, unit: null, family: null }),
      makeBiometricUserRow({ userId: 'u2', organization: null, unit: null, family: null }),
    ])
  })

  it('revocar a pedido manda el motivo recortado en el cuerpo del DELETE', async () => {
    apiMock.delete.mockResolvedValueOnce({ data: { userId: 'u1', revoked: true, purgedEnrollments: 4 } })

    const result = await revokeBiometricConsentForUser({ userId: 'u 1', reason: '  lo pidió por escrito  ' })

    expect(apiMock.delete).toHaveBeenCalledWith('/biometrics/users/u%201/consent', { data: { reason: 'lo pidió por escrito' } })
    expect(result).toEqual({ userId: 'u1', revoked: true, purgedEnrollments: 4 })
  })

  it('con organizationId lo manda por query y no en el cuerpo', async () => {
    apiMock.delete.mockResolvedValueOnce({ data: { userId: 'u1', revoked: true, purgedEnrollments: 2 } })

    await revokeBiometricConsentForUser({ userId: 'u1', reason: 'pedido', organizationId: 'org-1' })

    expect(apiMock.delete).toHaveBeenCalledWith('/biometrics/users/u1/consent', { data: { reason: 'pedido' }, params: { organizationId: 'org-1' } })
  })

  it('un 400 por falta de organizationId llega con el mensaje del servidor o uno legible', async () => {
    apiMock.delete.mockRejectedValueOnce(http(400, { message: 'organizationId es obligatorio' }))
    await expect(revokeBiometricConsentForUser({ userId: 'u1' })).rejects.toMatchObject({ status: 400, message: 'organizationId es obligatorio' })

    apiMock.delete.mockRejectedValueOnce(http(400, {}))
    await expect(revokeBiometricConsentForUser({ userId: 'u1' })).rejects.toMatchObject({ status: 400, message: expect.stringContaining('condominio') })
  })

  it('sin motivo manda un cuerpo vacío y un 404 es legible', async () => {
    apiMock.delete.mockRejectedValueOnce(http(404, {}))
    await expect(revokeBiometricConsentForUser({ userId: 'u1' })).rejects.toMatchObject({ status: 404 })
    expect(apiMock.delete).toHaveBeenCalledWith('/biometrics/users/u1/consent', { data: {} })
  })
})
