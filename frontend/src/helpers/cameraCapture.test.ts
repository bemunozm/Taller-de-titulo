import { describe, expect, it } from 'vitest'
import { buildCaptureFilename } from './cameraCapture'

describe('buildCaptureFilename', () => {
  it('normaliza el nombre y agrega fecha y hora locales', () => {
    const date = new Date(2026, 11, 5, 9, 4, 7)

    expect(buildCaptureFilename('Acceso Principal', date)).toBe('acceso-principal-2026-12-05-090407.png')
  })

  it('quita tildes y símbolos que un sistema de archivos no acepta', () => {
    const date = new Date(2026, 0, 2, 23, 59, 1)

    expect(buildCaptureFilename('Estacionamiento Ñandú / 02: "Visitas"', date)).toBe(
      'estacionamiento-nandu-02-visitas-2026-01-02-235901.png',
    )
  })

  it('usa un nombre genérico si no queda nada utilizable', () => {
    const date = new Date(2026, 0, 2, 0, 0, 0)

    expect(buildCaptureFilename('???', date)).toBe('camara-2026-01-02-000000.png')
  })
})
