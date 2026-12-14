import { describe, expect, it } from 'vitest'
import { BIOMETRIC_POSES, FACE_REJECTION_REASONS } from '@/types/biometrics'
import type { EnrollmentErrorCode, FaceRejectionReason } from '@/types/biometrics'
import {
  CAMERA_MESSAGES,
  ENROLLMENT_ERROR_MESSAGES,
  POSE_INSTRUCTIONS,
  REJECTION_MESSAGES,
  describeCameraProblem,
  describeEnrollmentError,
  describeGuidance,
  describeRejection,
} from './biometricMessages'

const ERROR_CODES: EnrollmentErrorCode[] = [
  'consent_required',
  'limit',
  'conflict',
  'front_required',
  'busy',
  'in_progress',
  'unavailable',
  'underage',
  'rate_limited',
  'invalid',
  'network',
]

describe('mensajes del registro del rostro', () => {
  it('hay un texto por cada motivo de rechazo del contrato y para uno desconocido', () => {
    for (const reason of [...FACE_REJECTION_REASONS, 'unknown'] as FaceRejectionReason[]) {
      expect(describeRejection(reason).trim()).not.toBe('')
    }
    expect(describeRejection('algo-nuevo' as FaceRejectionReason)).toBe(REJECTION_MESSAGES.unknown)
  })

  it('different_person dice que la toma no coincide con la de frente', () => {
    expect(FACE_REJECTION_REASONS).toContain('different_person')
    expect(describeRejection('different_person')).toBe('Esta toma no coincide con tu toma de frente. Tiene que ser la misma persona en todas.')
  })

  it('los tres códigos nuevos de la subida tienen un mensaje propio y distinto de límite de intentos', () => {
    const texts = new Set([
      describeEnrollmentError('front_required'),
      describeEnrollmentError('busy'),
      describeEnrollmentError('in_progress'),
      describeEnrollmentError('rate_limited'),
    ])
    expect(texts.size).toBe(4)
  })

  it('hay un texto por cada código de error y para uno desconocido', () => {
    for (const code of ERROR_CODES) expect(describeEnrollmentError(code).trim()).not.toBe('')
    expect(describeEnrollmentError('otro' as EnrollmentErrorCode)).toBe(ENROLLMENT_ERROR_MESSAGES.invalid)
  })

  it('hay un texto por cada problema de cámara y para uno desconocido', () => {
    for (const problem of ['denied', 'unavailable', 'busy', 'error'] as const) expect(describeCameraProblem(problem).trim()).not.toBe('')
    expect(describeCameraProblem('otro' as 'error')).toBe(CAMERA_MESSAGES.error)
  })

  it('hay una instrucción por cada pose', () => {
    for (const pose of BIOMETRIC_POSES) expect(POSE_INSTRUCTIONS[pose].trim()).not.toBe('')
  })

  it('wrong_pose nombra la pose detectada cuando viene y no inventa una cuando no', () => {
    expect(describeRejection('wrong_pose', 'left', 'front')).toContain('hacia la izquierda')
    expect(describeRejection('wrong_pose', 'left', 'front')).toBe('Parece que miras hacia la izquierda. Mira de frente a la cámara y toma otra.')
    expect(describeRejection('wrong_pose', 'left')).toContain('hacia la izquierda')
    expect(describeRejection('wrong_pose', null, 'front')).toBe(REJECTION_MESSAGES.wrong_pose)
    expect(describeRejection('wrong_pose', 'front', 'front')).toBe(REJECTION_MESSAGES.wrong_pose)
  })

  it('wrong_pose con yaw/pitch dice hacia dónde corregir', () => {
    // Pidió izquierda (franja 0.20..0.85) y quedó casi de frente.
    expect(describeRejection('wrong_pose', 'front', 'left', 0.05, 0)).toBe('Gira un poco más hacia tu izquierda y toma otra.')
    expect(describeRejection('wrong_pose', 'front', 'right', -0.1, 0)).toBe('Gira un poco más hacia tu derecha y toma otra.')
    expect(describeRejection('wrong_pose', 'front', 'down', 0, 0.1)).toBe('Baja un poco más la cabeza y toma otra.')
    expect(describeRejection('wrong_pose', 'front', 'up', 0, -0.1)).toBe('Sube un poco más la cabeza y toma otra.')
    expect(describeRejection('wrong_pose', null, 'left', 0.9, 0)).toBe('Giraste demasiado. Vuelve un poco y toma otra.')
    expect(describeRejection('wrong_pose', null, 'left', 0.4, 0.7)).toBe('Endereza la cabeza y toma otra.')
    expect(describeRejection('wrong_pose', null, 'front', 0.25, 0)).toBe('Endereza la cabeza y toma otra.')
  })

  it('con yaw/pitch ausentes o dentro de la franja se mantienen los mensajes de respaldo', () => {
    expect(describeRejection('wrong_pose', 'left', 'front', null, null)).toBe('Parece que miras hacia la izquierda. Mira de frente a la cámara y toma otra.')
    expect(describeRejection('wrong_pose', 'front', 'front', 0.01, 0.01)).toBe(REJECTION_MESSAGES.wrong_pose)
    expect(describeRejection('blurry', null, 'left', 0.05, 0)).toBe(REJECTION_MESSAGES.blurry)
  })

  it('textos de la guía en vivo', () => {
    expect(describeGuidance({ status: 'in_target', direction: null })).toBe('Mantén así…')
    expect(describeGuidance({ status: 'turn_less', direction: 'right' })).toBe('Te pasaste, vuelve un poco')
    expect(describeGuidance({ status: 'straighten', direction: 'up' })).toBe('Endereza la cabeza')
    expect(describeGuidance({ status: 'no_face', direction: null })).toBe('No vemos tu cara')
    expect(describeGuidance({ status: 'turn_more', direction: 'left' })).toBe('Gira un poco más hacia tu izquierda')
  })

  it('la redacción no tiene género ni rayas largas', () => {
    const all = [...Object.values(REJECTION_MESSAGES), ...Object.values(ENROLLMENT_ERROR_MESSAGES), ...Object.values(CAMERA_MESSAGES)].join(' ')
    expect(all).not.toMatch(/quieto|quieta|solo o sola|—/i)
  })

  it('los mensajes no hablan de privacidad ni de qué se hace con el rostro', () => {
    const all = [
      ...Object.values(REJECTION_MESSAGES),
      ...Object.values(ENROLLMENT_ERROR_MESSAGES),
      ...Object.values(CAMERA_MESSAGES),
      ...Object.values(POSE_INSTRUCTIONS),
    ].join(' ')
    expect(all).not.toMatch(/privacidad|biom[eé]tric|almacen|guard(a|amos|ado)|borra(mos|do)|plantilla|datos personales/i)
  })
})
