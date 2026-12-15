import { describe, expect, it } from 'vitest'
import { guardianFaceModeSchema, parseGuardianFaceMode } from '@/types/index'
import {
  FACE_MODE_ORDER,
  faceModeCapturesFace,
  faceModeCompares,
  faceModeExtraPermission,
  faceModeRaises,
  faceModeRank,
  selectableFaceModes,
} from './guardianFaceMode'

describe('niveles del rostro', () => {
  it('conoce shadow y un valor desconocido cae a off', () => {
    expect(parseGuardianFaceMode('shadow')).toBe('shadow')
    expect(guardianFaceModeSchema.parse('shadow')).toBe('shadow')
    for (const raw of ['identify', 'SHADOW', '', null, undefined, 3]) expect(parseGuardianFaceMode(raw)).toBe('off')
  })

  it('el orden va de menor a mayor alcance', () => {
    expect(FACE_MODE_ORDER).toEqual(['off', 'bestshot', 'shadow'])
    expect(faceModeRank('off')).toBe(0)
    expect(faceModeRank('shadow')).toBe(2)
    expect(faceModeRank('desconocido')).toBe(0)
  })

  it('captura el rostro en bestshot y shadow, no en off ni desconocido', () => {
    expect(faceModeCapturesFace('off')).toBe(false)
    expect(faceModeCapturesFace('bestshot')).toBe(true)
    expect(faceModeCapturesFace('shadow')).toBe(true)
    expect(faceModeCapturesFace('identify')).toBe(false)
    expect(faceModeCapturesFace(undefined)).toBe(false)
  })

  it('solo shadow compara', () => {
    expect(faceModeCompares('shadow')).toBe(true)
    expect(faceModeCompares('bestshot')).toBe(false)
    expect(faceModeCompares('off')).toBe(false)
    expect(faceModeCompares('identify')).toBe(false)
  })

  it('shadow exige biometrics.manage; los otros no piden permiso extra', () => {
    expect(faceModeExtraPermission('shadow')).toBe('biometrics.manage')
    expect(faceModeExtraPermission('bestshot')).toBeNull()
    expect(faceModeExtraPermission('off')).toBeNull()
    expect(faceModeExtraPermission('raro')).toBeNull()
  })

  it('detecta si un cambio sube el alcance', () => {
    expect(faceModeRaises('bestshot', 'shadow')).toBe(true)
    expect(faceModeRaises('shadow', 'bestshot')).toBe(false)
    expect(faceModeRaises('shadow', 'shadow')).toBe(false)
    expect(faceModeRaises(undefined, 'bestshot')).toBe(true)
  })

  it('ofrece solo los niveles que los permisos permiten', () => {
    const has = (...granted: string[]) => (permission: string) => granted.includes(permission)
    expect(selectableFaceModes(has())).toEqual([])
    expect(selectableFaceModes(has('biometrics.manage'))).toEqual([])
    expect(selectableFaceModes(has('cameras.enable-ia'))).toEqual(['off', 'bestshot'])
    expect(selectableFaceModes(has('cameras.enable-ia', 'biometrics.manage'))).toEqual(['off', 'bestshot', 'shadow'])
  })
})
