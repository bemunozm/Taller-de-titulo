import { describe, expect, it } from 'vitest'
import type { SystemStatus } from '@/api/CameraAPI'
import { describeHealth } from './cameraHealth'

const OK: SystemStatus = { video: 'ok', plates: 'ok', guardian: 'ok', platesStopped: 0, guardianStopped: 0 }

describe('describeHealth', () => {
  it('todo en orden: tres indicadores sin fallas', () => {
    const indicators = describeHealth(OK)
    expect(indicators.map((indicator) => indicator.text)).toEqual([
      'Video funcionando',
      'Lectura de patentes funcionando',
      'Guardián funcionando',
    ])
    expect(indicators.every((indicator) => !indicator.failing)).toBe(true)
  })

  it('video detenido es una falla', () => {
    const [video] = describeHealth({ ...OK, video: 'down' })
    expect(video).toMatchObject({ text: 'Video detenido: ninguna cámara transmite', failing: true, tone: 'danger' })
  })

  it('patentes degradado cuenta las cámaras detenidas', () => {
    const [, plates] = describeHealth({ ...OK, plates: 'degraded', platesStopped: 1 })
    expect(plates).toMatchObject({ text: 'Lectura de patentes: 1 cámara detenida', failing: true, tone: 'warning' })
    const [, many] = describeHealth({ ...OK, plates: 'degraded', platesStopped: 3 })
    expect(many.text).toBe('Lectura de patentes: 3 cámaras detenidas')
  })

  it('función apagada se muestra "en espera" y no es falla', () => {
    const [, , guardian] = describeHealth({ ...OK, guardian: 'disabled' })
    expect(guardian).toMatchObject({ text: 'Guardián en espera', failing: false, tone: 'muted' })
  })

  it('función caída', () => {
    const [, plates, guardian] = describeHealth({ ...OK, plates: 'down', guardian: 'down' })
    expect(plates.text).toBe('Lectura de patentes detenida')
    expect(guardian.text).toBe('Guardián detenido')
  })
})

