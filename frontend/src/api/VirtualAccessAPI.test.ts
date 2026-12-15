import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getVirtualAccess, UnexpectedVirtualAccessResponseError } from './VirtualAccessAPI'

const apiMock = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: apiMock }))

const BODY = { enabled: true, condominiumName: 'San Lorenzo', accessToken: 'tok', createdAt: '2026-12-10T15:00:00.000Z', rotatedAt: null }

beforeEach(() => vi.clearAllMocks())

describe('VirtualAccessAPI', () => {
  it('lee el estado con el nombre del condominio', async () => {
    apiMock.request.mockResolvedValue({ data: BODY })
    await expect(getVirtualAccess()).resolves.toEqual(BODY)
    expect(apiMock.request).toHaveBeenCalledWith({ method: 'get', url: '/concierge/virtual-access' })
  })

  it('trata condominiumName como requerido', async () => {
    const withoutName: Partial<typeof BODY> = { ...BODY }
    delete withoutName.condominiumName
    apiMock.request.mockResolvedValue({ data: withoutName })
    await expect(getVirtualAccess()).rejects.toBeInstanceOf(UnexpectedVirtualAccessResponseError)
  })

  it('un acceso activo sin token no se acepta', async () => {
    apiMock.request.mockResolvedValue({ data: { ...BODY, accessToken: null } })
    await expect(getVirtualAccess()).rejects.toBeInstanceOf(UnexpectedVirtualAccessResponseError)
  })
})
