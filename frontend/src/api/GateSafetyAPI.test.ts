import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getGateSafetyStatus } from './GateSafetyAPI'

const http = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: http }))

beforeEach(() => {
  vi.clearAllMocks()
})

describe('getGateSafetyStatus', () => {
  it.each(['not-configured', 'clear', 'occupied', 'no-signal'])('lee %s', async (status) => {
    http.get.mockResolvedValue({ data: { status } })

    await expect(getGateSafetyStatus()).resolves.toBe(status)
    expect(http.get).toHaveBeenCalledWith('/gate-safety/status')
  })

  it.each([[{ status: 'otra-cosa' }], [{}], [null], ['occupied']])('una respuesta bien formada con otra forma (%j) es not-configured', async (data) => {
    http.get.mockResolvedValue({ data })

    await expect(getGateSafetyStatus()).resolves.toBe('not-configured')
  })

  it('un error de la solicitud (429, red, timeout) se propaga, no se disfraza de not-configured', async () => {
    const error = Object.assign(new Error('Too Many Requests'), { response: { status: 429 } })
    http.get.mockRejectedValue(error)

    await expect(getGateSafetyStatus()).rejects.toBe(error)
  })
})
