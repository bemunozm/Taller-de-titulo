import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getCamerasStatus } from './CameraAPI'

const http = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('@/lib/axios', () => ({ default: http }))

const ENTRY = {
  id: 'c1',
  state: 'working',
  video: { registered: true, ready: null },
  plates: { enabled: true, worker: 'running' },
  guardian: { enabled: false, worker: null },
}
const SYSTEM = { video: 'ok', plates: 'ok', guardian: 'degraded', platesStopped: 0, guardianStopped: 2 }

beforeEach(() => {
  vi.clearAllMocks()
})

describe('getCamerasStatus', () => {
  it('lee el resumen del sistema y cada cámara', async () => {
    http.get.mockResolvedValue({ data: { system: SYSTEM, cameras: [ENTRY] } })

    const status = await getCamerasStatus()

    expect(http.get).toHaveBeenCalledWith('/cameras/status')
    expect(status.system).toEqual(SYSTEM)
    expect(status.cameras[0]).toMatchObject({ id: 'c1', state: 'working', plates: { enabled: true, worker: 'running' } })
  })

  it.each([
    ['falta', undefined],
    ['es null', null],
    ['no es un objeto', 'ok'],
    ['video desconocido', { ...SYSTEM, video: 'quizas' }],
    ['patentes desconocido', { ...SYSTEM, plates: 42 }],
    ['sin el campo guardian', { video: 'ok', plates: 'ok' }],
  ])('si el resumen del sistema %s queda sin dato (nunca "ok")', async (_label, system) => {
    http.get.mockResolvedValue({ data: { system, cameras: [ENTRY] } })

    const status = await getCamerasStatus()

    expect(status.system).toBeUndefined()
    expect(status.cameras).toHaveLength(1)
  })

  it('un estado de cámara desconocido cuenta como en espera y no tumba la respuesta', async () => {
    http.get.mockResolvedValue({ data: { system: SYSTEM, cameras: [{ ...ENTRY, state: 'rarísimo', plates: 7 }] } })

    const status = await getCamerasStatus()

    expect(status.cameras[0].state).toBe('idle')
    expect(status.cameras[0].plates).toEqual({ enabled: false, worker: null })
  })
})
