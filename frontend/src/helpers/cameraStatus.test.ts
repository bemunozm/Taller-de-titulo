import { describe, expect, it } from 'vitest'
import { makeCamera, makeEntry } from '@/test/cameraFixtures'
import { getCameraStatus, sortCamerasForList, stoppedFunctions } from './cameraStatus'

describe('getCameraStatus', () => {
  it('funcionando cuando el servidor dice working y no hay nada detenido', () => {
    const info = getCameraStatus(makeCamera(), makeEntry({ state: 'working', plates: { enabled: true, worker: 'running' } }))
    expect(info).toMatchObject({ key: 'working', label: 'Funcionando', tone: 'success', problem: null })
  })

  it('en espera cuando no hay funciones encendidas ni nadie mirando', () => {
    const info = getCameraStatus(makeCamera(), makeEntry({ state: 'idle' }))
    expect(info).toMatchObject({ key: 'idle', label: 'En espera', tone: 'muted', problem: null })
  })

  it('sin registrar: dice qué pasa y permite reconectar', () => {
    const info = getCameraStatus(makeCamera(), makeEntry({ state: 'unregistered' }))
    expect(info).toMatchObject({ key: 'unregistered', label: 'Sin registrar', tone: 'danger' })
    expect(info.problem).toMatchObject({ title: 'Sin registrar', canReconnect: true })
    expect(info.problem?.text).toMatch(/Reconéctala/)
  })

  it('con fallas nombra la función detenida', () => {
    const info = getCameraStatus(
      makeCamera(),
      makeEntry({ state: 'degraded', plates: { enabled: true, worker: 'failed' }, guardian: { enabled: true, worker: 'running' } }),
    )
    expect(info).toMatchObject({ key: 'degraded', label: 'Con fallas', tone: 'warning' })
    expect(info.problem?.text).toBe('La lectura de patentes está detenida. Si sigue así, avisa a soporte.')
    expect(info.problem?.canReconnect).toBe(false)
  })

  it('con fallas en el Guardián y en patentes lo dice en plural', () => {
    const info = getCameraStatus(
      makeCamera(),
      makeEntry({ state: 'degraded', plates: { enabled: true, worker: 'missing' }, guardian: { enabled: true, worker: 'stopped' } }),
    )
    expect(info.problem?.text).toMatch(/lectura de patentes y el Guardián están detenidos/)
  })

  it('con fallas sin función detenida invita a reconectar', () => {
    const info = getCameraStatus(makeCamera(), makeEntry({ state: 'degraded' }))
    expect(info.problem?.canReconnect).toBe(true)
  })

  it('conectando cuando un proceso está iniciando (starting o pending)', () => {
    for (const worker of ['starting', 'pending']) {
      const info = getCameraStatus(makeCamera(), makeEntry({ state: 'working', plates: { enabled: true, worker } }))
      expect(info).toMatchObject({ key: 'connecting', label: 'Conectando', tone: 'accent' })
    }
  })

  it('un proceso detenido gana sobre otro que está iniciando', () => {
    const info = getCameraStatus(
      makeCamera(),
      makeEntry({ state: 'working', plates: { enabled: true, worker: 'starting' }, guardian: { enabled: true, worker: 'failed' } }),
    )
    expect(info.key).toBe('degraded')
  })

  it('una función apagada no cuenta aunque su proceso figure detenido', () => {
    const info = getCameraStatus(makeCamera(), makeEntry({ state: 'idle', plates: { enabled: false, worker: 'stopped' } }))
    expect(info.key).toBe('idle')
  })

  it('desactivada manda sobre todo, venga del servidor o de la cámara', () => {
    expect(getCameraStatus(makeCamera({ active: false }), makeEntry({ state: 'working' })).key).toBe('disabled')
    expect(getCameraStatus(makeCamera(), makeEntry({ state: 'disabled' })).key).toBe('disabled')
    expect(getCameraStatus(makeCamera({ active: false })).label).toBe('Desactivada')
  })

  it('sin el estado del servidor usa solo los datos de la cámara', () => {
    expect(getCameraStatus(makeCamera({ registeredInMediamtx: false })).key).toBe('unregistered')
    expect(getCameraStatus(makeCamera()).key).toBe('unknown')
  })
})

describe('stoppedFunctions', () => {
  it('devuelve solo las funciones encendidas con el proceso detenido', () => {
    expect(
      stoppedFunctions({ plates: { enabled: true, worker: 'restarting' }, guardian: { enabled: false, worker: 'failed' } }),
    ).toEqual(['La lectura de patentes'])
  })
})

describe('sortCamerasForList', () => {
  it('manda las desactivadas al final y respeta el orden de cada grupo', () => {
    const cameras = [
      makeCamera({ id: 'a', active: false }),
      makeCamera({ id: 'b' }),
      makeCamera({ id: 'c', active: false }),
      makeCamera({ id: 'd', active: undefined }),
    ]
    expect(sortCamerasForList(cameras).map((camera) => camera.id)).toEqual(['b', 'd', 'a', 'c'])
  })
})
