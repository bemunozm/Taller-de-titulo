import { describe, expect, it } from 'vitest'
import {
  AUDIT_ACTION_LABELS,
  AUDIT_MODULE_LABELS,
  AuditAction,
  AuditModule,
  EMITTED_AUDIT_ACTIONS,
  EMITTED_AUDIT_MODULES,
  getAuditActionLabel,
  getAuditModuleLabel,
} from './audit'

/**
 * Copia a mano de `AuditModule` y `AuditAction` del backend (`audit-log.entity.ts`). Si el
 * backend agrega o renombra un valor, este test falla hasta replicarlo en `types/audit.ts`.
 */
const BACKEND_MODULES = [
  'AUTH', 'USERS', 'ROLES', 'PERMISSIONS', 'FAMILIES', 'CAMERAS', 'STREAMS', 'VISITS', 'VEHICLES',
  'DETECTIONS', 'NOTIFICATIONS', 'DIGITAL_CONCIERGE', 'MEDIAMTX', 'PRIVACY', 'UNITS',
  'BIOMETRICS',
]

const BACKEND_ACTIONS = [
  'CREATE', 'READ', 'UPDATE', 'DELETE', 'LOGIN', 'LOGOUT', 'LOGIN_FAILED', 'PASSWORD_CHANGE', 'PASSWORD_RESET',
  'ACCOUNT_CONFIRM', 'PERMISSION_GRANT', 'PERMISSION_REVOKE', 'ROLE_ASSIGN', 'ROLE_UNASSIGN', 'CAMERA_REGISTER',
  'CAMERA_LPR_ENABLE', 'CAMERA_LPR_DISABLE', 'CAMERA_ACTIVATE', 'CAMERA_DEACTIVATE', 'VISIT_APPROVE', 'VISIT_REJECT',
  'VISIT_CHECK_IN', 'VISIT_CHECK_OUT', 'VISIT_QR_VALIDATE', 'DETECTION_CREATED', 'DETECTION_MATCHED',
  'VEHICLE_REGISTER', 'VEHICLE_AUTHORIZE', 'VEHICLE_REVOKE', 'FAMILY_MEMBER_ADD', 'FAMILY_MEMBER_REMOVE',
  'DATA_EXPORT', 'DATA_ERASURE', 'RETENTION_SWEEP',
  'INVITATION_REQUEST', 'INVITATION_APPROVE', 'INVITATION_REJECT', 'INVITATION_CANCEL', 'INVITATION_EXPIRE',
  'ACTIVATION_RESEND',
  'CONSENT_GRANT', 'CONSENT_REVOKE', 'FACE_ENROLL', 'FACE_DELETE', 'FACE_ENROLL_REJECTED_BURST', 'FACE_IDENTIFICATION_REVIEW',
  'FACE_CAMERA_LEARN', 'FACE_CAMERA_RETRACT', 'FACE_DERIVED_GENERATE',
  'EMAIL_CHANGE_REQUEST', 'EMAIL_CHANGE_CONFIRM', 'EMAIL_CHANGE_CANCEL',
]

describe('enums de auditoría', () => {
  it('replican los del backend', () => {
    expect(Object.values(AuditModule).sort()).toEqual([...BACKEND_MODULES].sort())
    expect(Object.values(AuditAction).sort()).toEqual([...BACKEND_ACTIONS].sort())
  })

  it('cada valor tiene su etiqueta en español', () => {
    for (const module of BACKEND_MODULES) expect(AUDIT_MODULE_LABELS[module as AuditModule]).toBeTruthy()
    for (const action of BACKEND_ACTIONS) expect(AUDIT_ACTION_LABELS[action as AuditAction]).toBeTruthy()
  })

  it('un valor desconocido se muestra legible', () => {
    expect(getAuditModuleLabel('NEW_MODULE')).toBe('NEW MODULE')
    expect(getAuditActionLabel('SOMETHING_NEW')).toBe('SOMETHING NEW')
  })

  it('las etiquetas de privacidad, unidades y retención existen', () => {
    expect(getAuditModuleLabel('PRIVACY')).toBe('Privacidad')
    expect(getAuditModuleLabel('UNITS')).toBe('Unidades')
    expect(getAuditActionLabel('DATA_EXPORT')).toBe('Exportación de datos personales')
    expect(getAuditActionLabel('DATA_ERASURE')).toBe('Supresión de datos personales')
    expect(getAuditActionLabel('RETENTION_SWEEP')).toBe('Limpieza por plazo de conservación')
  })

  it('la revisión de la identificación facial tiene etiqueta y emisor', () => {
    expect(getAuditActionLabel('FACE_IDENTIFICATION_REVIEW')).toBe('Revisión de identificación facial')
    expect(EMITTED_AUDIT_ACTIONS).toContain('FACE_IDENTIFICATION_REVIEW')
    expect(EMITTED_AUDIT_ACTIONS).toHaveLength(Object.values(AuditAction).length - 17)
  })

  it('las etiquetas del registro del rostro existen', () => {
    expect(getAuditModuleLabel('BIOMETRICS')).toBe('Reconocimiento facial')
    expect(getAuditActionLabel('CONSENT_GRANT')).toBe('Autorización de reconocimiento facial')
    expect(getAuditActionLabel('CONSENT_REVOKE')).toBe('Revocación de autorización facial')
    expect(getAuditActionLabel('FACE_ENROLL')).toBe('Registro de rostro')
    expect(getAuditActionLabel('FACE_DELETE')).toBe('Borrado de toma de rostro')
    expect(getAuditActionLabel('FACE_ENROLL_REJECTED_BURST')).toBe('Muchos intentos rechazados al registrar el rostro')
  })

  it('los módulos que se ofrecen son los 15 con emisor (igual a backend/src/audit/audit-catalog.ts)', () => {
    expect(EMITTED_AUDIT_MODULES).toHaveLength(15)
    expect(EMITTED_AUDIT_MODULES).toContain('BIOMETRICS')
    expect(EMITTED_AUDIT_MODULES).toContain('NOTIFICATIONS')
    expect(EMITTED_AUDIT_MODULES).not.toContain('MEDIAMTX')
  })
})
