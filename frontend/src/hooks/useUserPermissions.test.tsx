import { renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestQueryClient } from '@/test/renderWithProviders'
import { CAMILA, IVAN, ROLES, SELF_ID } from '@/test/userFixtures'
import { useUserPermissions } from './useUserPermissions'

vi.mock('@/lib/axios', () => ({ default: { get: vi.fn() } }))

const roleApi = vi.hoisted(() => ({ listRoles: vi.fn() }))
vi.mock('@/api/RoleAPI', () => roleApi)

const session = vi.hoisted(() => ({ permissions: [] as string[], isSuperAdmin: false }))
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    hasPermission: (permission: string) => session.permissions.includes(permission),
    isSuperAdmin: session.isSuperAdmin,
    userPermissions: session.permissions,
    user: { id: SELF_ID },
  }),
}))

function wrapper(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  session.permissions = []
  session.isSuperAdmin = false
  roleApi.listRoles.mockResolvedValue(ROLES)
})

describe('useUserPermissions', () => {
  it('refleja los permisos reales, no el nombre del rol', () => {
    session.permissions = ['users.read', 'users.update']
    const { result } = renderHook(() => useUserPermissions(), { wrapper: wrapper(createTestQueryClient()) })

    expect(result.current).toMatchObject({ canRead: true, canCreate: false, canUpdate: true, canErase: false, isSuperAdmin: false, viewerId: SELF_ID })
  })

  it('privacy.manage habilita borrar los datos', () => {
    session.permissions = ['users.read', 'users.update', 'privacy.manage']
    const { result } = renderHook(() => useUserPermissions(), { wrapper: wrapper(createTestQueryClient()) })

    expect(result.current.canErase).toBe(true)
  })

  it('con roles.read trae los roles reales de GET /roles; sin él, no los pide', async () => {
    session.permissions = ['users.read', 'users.update', 'roles.read']
    const withRoles = renderHook(() => useUserPermissions(), { wrapper: wrapper(createTestQueryClient()) })
    await waitFor(() => expect(withRoles.result.current.roles).toHaveLength(3))

    roleApi.listRoles.mockClear()
    session.permissions = ['users.read', 'users.update']
    const withoutRoles = renderHook(() => useUserPermissions(), { wrapper: wrapper(createTestQueryClient()) })
    expect(withoutRoles.result.current.roles).toEqual([])
    expect(roleApi.listRoles).not.toHaveBeenCalled()
  })

  it('actionsFor aplica la tabla del contrato a una cuenta concreta', () => {
    session.permissions = ['users.read', 'users.update', 'visits.read', 'privacy.manage']
    const { result } = renderHook(() => useUserPermissions(), { wrapper: wrapper(createTestQueryClient()) })

    expect(result.current.actionsFor(CAMILA)).toMatchObject({ edit: true, disable: true, erase: false })
    expect(result.current.actionsFor(IVAN)).toMatchObject({ enable: true, erase: true, edit: false })
  })

  it('sin users.update no ofrece ninguna acción', () => {
    session.permissions = ['users.read']
    const { result } = renderHook(() => useUserPermissions(), { wrapper: wrapper(createTestQueryClient()) })

    expect(result.current.actionsFor(CAMILA)).toMatchObject({ edit: false, disable: false, enable: false, resend: false, erase: false })
  })
})
