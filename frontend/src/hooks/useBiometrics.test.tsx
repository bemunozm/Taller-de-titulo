import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeBiometricStateWire, makeBiometricUserRowWire } from '@/test/biometricsFixtures'
import { BIOMETRIC_STATE_KEY, BIOMETRICS_KEY, useBiometricMutations, useBiometricState, useBiometricUsers, useRevokeBiometricForUser } from './useBiometrics'

const apiMock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), delete: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: apiMock }))

const http = (status: number, data: unknown) => Object.assign(new Error('x'), { isAxiosError: true, response: { status, data } })

function setup() {
  // Sin recolección de la caché: los datos puestos con setQueryData sin observadores no deben desaparecer.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  return { client, wrapper }
}

const CONSENT = { grantedAt: '2026-12-10T09:00:00Z', textVersion: '1.1', current: true }

beforeEach(() => vi.clearAllMocks())

describe('useBiometricState', () => {
  it('lee el estado con su propia clave de caché', async () => {
    apiMock.get.mockResolvedValueOnce({ data: makeBiometricStateWire() })
    const { client, wrapper } = setup()

    const { result } = renderHook(() => useBiometricState(), { wrapper })

    await waitFor(() => expect(result.current.data?.consentTextVersion).toBe('1.1'))
    expect(client.getQueryData(BIOMETRIC_STATE_KEY)).toBe(result.current.data)
    expect(BIOMETRIC_STATE_KEY[0]).toBe('biometrics')
  })

  it('con enabled=false no pide nada', () => {
    const { wrapper } = setup()
    renderHook(() => useBiometricState(false), { wrapper })
    expect(apiMock.get).not.toHaveBeenCalled()
  })

  it('un error queda como error (no como "sin consentimiento")', async () => {
    apiMock.get.mockRejectedValueOnce(http(500, {}))
    const { wrapper } = setup()
    const { result } = renderHook(() => useBiometricState(), { wrapper })
    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(result.current.data).toBeUndefined()
  })
})

describe('useBiometricMutations', () => {
  it('otorgar y revocar guardan en la caché el estado que devuelve el servidor', async () => {
    apiMock.post.mockResolvedValueOnce({ data: makeBiometricStateWire({ consent: CONSENT }) })
    apiMock.delete.mockResolvedValueOnce({ data: makeBiometricStateWire({ consent: null }) })
    const { client, wrapper } = setup()
    const { result } = renderHook(() => useBiometricMutations(), { wrapper })

    await act(async () => {
      await result.current.grantConsent.mutateAsync({ textVersion: '1.1', adultDeclared: true })
    })
    expect(apiMock.post.mock.calls[0]).toEqual(['/biometrics/me/consent', { textVersion: '1.1', adultDeclared: true }])
    expect(client.getQueryData(BIOMETRIC_STATE_KEY)).toMatchObject({ consent: { textVersion: '1.1', current: true } })

    await act(async () => {
      await result.current.revokeConsent.mutateAsync()
    })
    expect(client.getQueryData(BIOMETRIC_STATE_KEY)).toMatchObject({ consent: null })
  })

  it('borrar una pose guarda el estado sin esa pose', async () => {
    const enrollment = { id: 'e1', pose: 'front', quality: 0.9, createdAt: '2026-12-10T10:00:00Z' }
    apiMock.delete.mockResolvedValueOnce({ data: makeBiometricStateWire({ consent: CONSENT, enrollments: [] }) })
    const { client, wrapper } = setup()
    client.setQueryData(BIOMETRIC_STATE_KEY, { enrollments: [enrollment] })
    const { result } = renderHook(() => useBiometricMutations(), { wrapper })

    await act(async () => {
      await result.current.deleteEnrollment.mutateAsync('e1')
    })

    expect(apiMock.delete).toHaveBeenCalledWith('/biometrics/me/enrollments/e1')
    expect(client.getQueryData(BIOMETRIC_STATE_KEY)).toMatchObject({ enrollments: [] })
  })

  it('si borrar falla (404), vuelve a leer el estado real', async () => {
    apiMock.delete.mockRejectedValueOnce(http(404, {}))
    const { client, wrapper } = setup()
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    const { result } = renderHook(() => useBiometricMutations(), { wrapper })

    await act(async () => {
      await expect(result.current.deleteEnrollment.mutateAsync('zzz')).rejects.toMatchObject({ status: 404 })
    })

    expect(invalidate).toHaveBeenCalledWith({ queryKey: BIOMETRIC_STATE_KEY })
  })

  it('una respuesta que no es un estado es un error y no pisa la caché', async () => {
    apiMock.post.mockResolvedValueOnce({ data: 'basura' })
    const { client, wrapper } = setup()
    client.setQueryData(BIOMETRIC_STATE_KEY, 'previo')
    const { result } = renderHook(() => useBiometricMutations(), { wrapper })

    await act(async () => {
      await expect(result.current.grantConsent.mutateAsync({ textVersion: '1.1', adultDeclared: true })).rejects.toBeInstanceOf(Error)
    })

    expect(client.getQueryData(BIOMETRIC_STATE_KEY)).toBe('previo')
  })
})

describe('administración', () => {
  it('lista por página y revoca a pedido refrescando la lista', async () => {
    apiMock.get.mockResolvedValue({ data: { items: [makeBiometricUserRowWire()], total: 1, page: 1, limit: 25 } })
    apiMock.delete.mockResolvedValueOnce({ data: { userId: 'u1', revoked: true, purgedEnrollments: 3 } })
    const { client, wrapper } = setup()
    const users = renderHook(() => useBiometricUsers(1), { wrapper })
    const revoke = renderHook(() => useRevokeBiometricForUser(), { wrapper })
    await waitFor(() => expect(users.result.current.data?.items).toHaveLength(1))
    expect(apiMock.get).toHaveBeenCalledWith('/biometrics/users', { params: { page: 1, limit: 25 } })
    const invalidate = vi.spyOn(client, 'invalidateQueries')

    await act(async () => {
      await revoke.result.current.mutateAsync({ userId: 'u1', reason: 'Lo pidió en conserjería' })
    })

    expect(apiMock.delete).toHaveBeenCalledWith('/biometrics/users/u1/consent', { data: { reason: 'Lo pidió en conserjería' } })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: [...BIOMETRICS_KEY, 'users'] })
  })

  it('revocar pasa organizationId por query al servidor', async () => {
    apiMock.delete.mockResolvedValueOnce({ data: { userId: 'u1', revoked: true, purgedEnrollments: 3 } })
    const { wrapper } = setup()
    const revoke = renderHook(() => useRevokeBiometricForUser(), { wrapper })

    await act(async () => {
      await revoke.result.current.mutateAsync({ userId: 'u1', organizationId: 'org-1' })
    })

    expect(apiMock.delete).toHaveBeenCalledWith('/biometrics/users/u1/consent', { data: {}, params: { organizationId: 'org-1' } })
  })
})
