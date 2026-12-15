import { describe, expect, it } from 'vitest'
import type { Camera } from '@/types/index'
import { countOnlineCameras, filterCameras, getCameraMount, getCameraName, getUnavailableReason } from './cameras'

function camera(overrides: Partial<Camera> = {}): Camera {
  return { id: 'cam-id', name: 'Acceso principal', registeredInMediamtx: true, ...overrides }
}

describe('cameras helpers', () => {
  it('usa el mountPath y, sin él, el id para conectarse', () => {
    expect(getCameraMount(camera({ mountPath: 'mount-x' }))).toBe('mount-x')
    expect(getCameraMount(camera())).toBe('cam-id')
  })

  it('el nombre cae al mountPath y luego al id si viene vacío', () => {
    expect(getCameraName(camera({ name: '', mountPath: 'mount-x' }))).toBe('mount-x')
    expect(getCameraName(camera({ name: '' }))).toBe('cam-id')
  })

  it('distingue desactivada, no registrada y disponible; sin `active` cuenta como activa', () => {
    expect(getUnavailableReason(camera({ active: false }))).toBe('inactive')
    expect(getUnavailableReason(camera({ registeredInMediamtx: false }))).toBe('unregistered')
    expect(getUnavailableReason(camera({ active: false, registeredInMediamtx: false }))).toBe('inactive')
    expect(getUnavailableReason(camera())).toBeNull()
    expect(getUnavailableReason(camera({ active: true }))).toBeNull()
  })

  it('cuenta en línea solo las activas y registradas', () => {
    expect(countOnlineCameras([camera(), camera({ active: false }), camera({ registeredInMediamtx: false })])).toBe(1)
  })

  it('filtra por nombre o ubicación sin distinguir mayúsculas ni tildes', () => {
    const cameras = [
      camera({ id: '1', name: 'Estacionamiento 01', location: 'Visitas' }),
      camera({ id: '2', name: 'Quincho', location: 'Área común' }),
      camera({ id: '3', name: 'Piscina' }),
    ]

    expect(filterCameras(cameras, 'ESTACION').map((c) => c.id)).toEqual(['1'])
    expect(filterCameras(cameras, 'area').map((c) => c.id)).toEqual(['2'])
    expect(filterCameras(cameras, 'pisc').map((c) => c.id)).toEqual(['3'])
    expect(filterCameras(cameras, '   ')).toHaveLength(3)
    expect(filterCameras(cameras, 'zzz')).toHaveLength(0)
  })
})
