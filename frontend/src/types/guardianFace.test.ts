import { describe, expect, it } from 'vitest'
import { pedestrianPassageFacePath } from '@/helpers/mediaPaths'
import { cameraSchema, parseGuardianFaceMode } from './index'

const BASE_CAMERA = { id: '11111111-1111-4111-8111-111111111111', name: 'Acceso HD' }

describe('guardianFaceMode de la cámara', () => {
  it('los valores conocidos se leen tal cual', () => {
    expect(parseGuardianFaceMode('off')).toBe('off')
    expect(parseGuardianFaceMode('bestshot')).toBe('bestshot')
    expect(parseGuardianFaceMode('shadow')).toBe('shadow')
  })

  it('ausente, nulo o desconocido (incluidos niveles futuros) = off', () => {
    for (const raw of [undefined, null, '', 'SHADOW', 'identify', 'BESTSHOT', 3, {}]) {
      expect(parseGuardianFaceMode(raw)).toBe('off')
    }
  })

  it('cameraSchema conserva bestshot y shadow, reduce un valor desconocido a off y acepta que falte', () => {
    expect(cameraSchema.parse({ ...BASE_CAMERA, guardianFaceMode: 'bestshot' }).guardianFaceMode).toBe('bestshot')
    expect(cameraSchema.parse({ ...BASE_CAMERA, guardianFaceMode: 'shadow' }).guardianFaceMode).toBe('shadow')
    expect(cameraSchema.parse({ ...BASE_CAMERA, guardianFaceMode: 'identify' }).guardianFaceMode).toBe('off')
    const missing = cameraSchema.parse(BASE_CAMERA)
    expect(parseGuardianFaceMode(missing.guardianFaceMode)).toBe('off')
  })
})

describe('pedestrianPassageFacePath', () => {
  it('con hasFace: GET /pedestrian-passages/:id/face (id codificado)', () => {
    expect(pedestrianPassageFacePath({ id: 'abc', hasFace: true })).toBe('/pedestrian-passages/abc/face')
    expect(pedestrianPassageFacePath({ id: 'a/b', hasFace: true })).toBe('/pedestrian-passages/a%2Fb/face')
  })

  it('sin rostro, sin flag o sin paso: null (nadie pide un archivo que no existe)', () => {
    expect(pedestrianPassageFacePath({ id: 'abc', hasFace: false })).toBeNull()
    expect(pedestrianPassageFacePath({ id: 'abc' })).toBeNull()
    expect(pedestrianPassageFacePath(null)).toBeNull()
    expect(pedestrianPassageFacePath(undefined)).toBeNull()
  })
})
