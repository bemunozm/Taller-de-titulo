import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/helpers/httpErrors'
import { CAMILA } from '@/test/userFixtures'
import { invalidateHousehold } from './householdKeys'
import { useUserAccountActions } from './useUserAccountActions'

const userApi = vi.hoisted(() => ({
  disableUser: vi.fn(),
  enableUser: vi.fn(),
  resendActivation: vi.fn(),
  eraseUserData: vi.fn(),
}))
vi.mock('@/api/UserAPI', () => userApi)
vi.mock('@/lib/axios', () => ({ default: { get: vi.fn() } }))
vi.mock('react-toastify', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))

function setup() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  return { queryClient, invalidate, wrapper }
}

const invalidatedKeys = (spy: ReturnType<typeof setup>['invalidate']) => spy.mock.calls.map(([filters]) => JSON.stringify(filters?.queryKey))

const HOUSEHOLD_KEYS = [
  ['units'],
  ['families'],
  ['family'],
  ['users'],
  ['settings-summary', 'units'],
  ['settings-summary', 'families'],
  ['settings-summary', 'users'],
].map((key) => JSON.stringify(key))

beforeEach(() => {
  vi.clearAllMocks()
  userApi.disableUser.mockResolvedValue({ message: 'ok', affected: 1 })
  userApi.enableUser.mockResolvedValue({ message: 'ok', affected: 1 })
  userApi.eraseUserData.mockResolvedValue({ complete: true })
  userApi.resendActivation.mockResolvedValue({ activationEmailSent: true, activationEmailSentAt: '2026-12-07T12:00:00.000Z' })
})

describe('invalidateHousehold', () => {
  it('refresca unidades, familias, usuarios y las filas de la portada (incluida la de usuarios)', async () => {
    const { queryClient, invalidate } = setup()

    await invalidateHousehold(queryClient)

    expect(invalidatedKeys(invalidate)).toEqual(expect.arrayContaining(HOUSEHOLD_KEYS))
  })
})

describe('useUserAccountActions: caché', () => {
  it.each(['disable', 'enable', 'erase'] as const)('%s deja al día unidades, familias, usuarios y la portada', async (action) => {
    const { invalidate, wrapper } = setup()
    const { result } = renderHook(() => useUserAccountActions(), { wrapper })

    await act(async () => {
      await result.current[action].mutateAsync(CAMILA)
    })

    await waitFor(() => expect(invalidatedKeys(invalidate)).toEqual(expect.arrayContaining(HOUSEHOLD_KEYS)))
  })

  it('también tras un error (un 403 o 409 deja las listas viejas)', async () => {
    const { invalidate, wrapper } = setup()
    userApi.disableUser.mockRejectedValue(new ApiError('Forbidden', 403))
    const { result } = renderHook(() => useUserAccountActions(), { wrapper })

    await act(async () => {
      await result.current.disable.mutateAsync(CAMILA).catch(() => undefined)
    })

    await waitFor(() => expect(invalidatedKeys(invalidate)).toEqual(expect.arrayContaining(HOUSEHOLD_KEYS)))
  })

  it('reenviar el correo solo refresca usuarios: no mueve a nadie de familia ni de unidad', async () => {
    const { invalidate, wrapper } = setup()
    const { result } = renderHook(() => useUserAccountActions(), { wrapper })

    await act(async () => {
      await result.current.resend.mutateAsync(CAMILA)
    })

    await waitFor(() => expect(invalidatedKeys(invalidate)).toContain(JSON.stringify(['users'])))
    expect(invalidatedKeys(invalidate)).not.toContain(JSON.stringify(['units']))
    expect(invalidatedKeys(invalidate)).not.toContain(JSON.stringify(['families']))
  })
})
