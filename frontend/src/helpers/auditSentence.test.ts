import { describe, expect, it } from 'vitest'
import { makeAuditRow } from '@/test/auditFixtures'
import type { AuditLogRow } from '@/types/audit'
import { buildAuditSentence, isFailedLog, rowAreaLabel } from './auditSentence'

type Case = [name: string, overrides: Partial<AuditLogRow>, plain: string]

const NO_ACTOR: Partial<AuditLogRow> = { userId: null, user: null, actorRoles: [] }

/** Una prueba por combinación del catálogo real del contrato (sección 5). */
const CATALOG: Case[] = [
  ['AUTH LOGIN', { module: 'AUTH', action: 'LOGIN', entityType: 'User', entityLabel: null }, 'Carla Rojas inició sesión'],
  ['AUTH LOGOUT', { module: 'AUTH', action: 'LOGOUT', entityType: 'User', entityLabel: null }, 'Carla Rojas cerró sesión'],
  [
    'AUTH LOGIN_FAILED',
    { module: 'AUTH', action: 'LOGIN_FAILED', entityType: 'User', entityLabel: null, ...NO_ACTOR, newValue: { attemptedEmail: 'c***@gmail.com', reason: 'INVALID_PASSWORD' } },
    'Alguien intentó entrar con c•••@gmail.com',
  ],
  ['AUTH PASSWORD_CHANGE', { module: 'AUTH', action: 'PASSWORD_CHANGE', entityType: 'User', entityLabel: null }, 'Carla Rojas cambió su contraseña'],
  ['AUTH PASSWORD_RESET', { module: 'AUTH', action: 'PASSWORD_RESET', entityType: 'User', entityLabel: null }, 'Carla Rojas restableció su contraseña'],
  ['AUTH CREATE ApiKey', { module: 'AUTH', action: 'CREATE', entityType: 'ApiKey', entityLabel: 'Hub norte' }, 'Carla Rojas creó la clave de servicio Hub norte'],
  ['AUTH UPDATE ApiKey', { module: 'AUTH', action: 'UPDATE', entityType: 'ApiKey', entityLabel: 'Hub norte' }, 'Carla Rojas revocó la clave de servicio Hub norte'],
  ['PRIVACY DATA_EXPORT', { module: 'PRIVACY', action: 'DATA_EXPORT', entityType: 'User', entityLabel: null }, 'Carla Rojas descargó sus datos personales'],
  ['PRIVACY DATA_ERASURE', { module: 'PRIVACY', action: 'DATA_ERASURE', entityType: 'PersonalData', entityLabel: null }, 'Carla Rojas suprimió datos personales'],
  [
    'PRIVACY RETENTION_SWEEP',
    { module: 'PRIVACY', action: 'RETENTION_SWEEP', entityType: 'RetentionRun', entityLabel: null, ...NO_ACTOR, description: 'Barrido de retención de datos personales' },
    'El sistema ejecutó la limpieza de datos por plazo de conservación',
  ],
  ['BIOMETRICS CONSENT_GRANT', { module: 'BIOMETRICS', action: 'CONSENT_GRANT', entityType: 'BiometricConsent', entityLabel: null }, 'Carla Rojas autorizó el reconocimiento en el acceso'],
  [
    'BIOMETRICS CONSENT_REVOKE (propia)',
    { module: 'BIOMETRICS', action: 'CONSENT_REVOKE', entityType: 'BiometricConsent', entityLabel: null, newValue: { revokeReason: 'self' } },
    'Carla Rojas revocó su autorización de reconocimiento en el acceso',
  ],
  [
    'BIOMETRICS CONSENT_REVOKE (a pedido, por la administración)',
    { module: 'BIOMETRICS', action: 'CONSENT_REVOKE', entityType: 'BiometricConsent', entityLabel: null, newValue: { revokeReason: 'admin_on_request' } },
    'Carla Rojas revocó, a pedido de la persona, su autorización de reconocimiento en el acceso',
  ],
  ['BIOMETRICS FACE_ENROLL', { module: 'BIOMETRICS', action: 'FACE_ENROLL', entityType: 'FaceEnrollment', entityLabel: null, newValue: { pose: 'left' } }, 'Carla Rojas registró una toma de su rostro'],
  ['BIOMETRICS FACE_DELETE', { module: 'BIOMETRICS', action: 'FACE_DELETE', entityType: 'FaceEnrollment', entityLabel: null, oldValue: { pose: 'front' } }, 'Carla Rojas borró una toma de su rostro'],
  ['BIOMETRICS FACE_ENROLL_REJECTED_BURST', { module: 'BIOMETRICS', action: 'FACE_ENROLL_REJECTED_BURST', entityType: 'FaceEnrollment', entityLabel: null }, 'Carla Rojas acumuló muchos intentos rechazados al registrar su rostro'],
  ['BIOMETRICS READ (listado)', { module: 'BIOMETRICS', action: 'READ', entityType: 'BiometricConsent', entityLabel: null }, 'Carla Rojas consultó la lista de personas con reconocimiento en el acceso'],
  ['BIOMETRICS READ (recorte)', { module: 'BIOMETRICS', action: 'READ', entityType: 'FaceEnrollment', entityLabel: null }, 'Carla Rojas consultó el recorte de una de sus tomas'],
  ['BIOMETRICS FACE_IDENTIFICATION_REVIEW', { module: 'BIOMETRICS', action: 'FACE_IDENTIFICATION_REVIEW', entityType: 'FaceIdentification', entityLabel: null, newValue: { outcome: 'confirmed' } }, 'Carla Rojas revisó una identificación facial'],
  ['BIOMETRICS FACE_CAMERA_LEARN', { module: 'BIOMETRICS', action: 'FACE_CAMERA_LEARN', entityType: 'FaceIdentification', entityLabel: null }, 'Carla Rojas confirmó un paso y el sistema aprendió de la cámara para reconocer mejor a esa persona'],
  ['BIOMETRICS FACE_CAMERA_RETRACT', { module: 'BIOMETRICS', action: 'FACE_CAMERA_RETRACT', entityType: 'FaceIdentification', entityLabel: null }, 'Carla Rojas corrigió un paso y el sistema retiró lo que había aprendido de la cámara con esa confirmación'],
  ['BIOMETRICS FACE_DERIVED_GENERATE', { module: 'BIOMETRICS', action: 'FACE_DERIVED_GENERATE', entityType: 'BiometricConsent', entityLabel: null }, 'Carla Rojas generó versiones adicionales de las tomas registradas para reconocer mejor con la cámara'],
  ['BIOMETRICS READ (revisión, listado)', { module: 'BIOMETRICS', action: 'READ', entityType: 'FaceIdentification', entityLabel: null, description: 'Consulta de la revisión de la identificación facial en sombra' }, 'Carla Rojas consultó los pasos con identificación facial para revisar'],
  ['BIOMETRICS READ (revisión, resultados)', { module: 'BIOMETRICS', action: 'READ', entityType: 'FaceIdentification', entityLabel: null, description: 'Consulta de las métricas de la identificación facial en sombra' }, 'Carla Rojas consultó los resultados de la identificación facial en revisión'],
  ['BIOMETRICS READ (revisión, duplicados)', { module: 'BIOMETRICS', action: 'READ', entityType: 'FaceIdentification', entityLabel: null, description: 'Consulta de rostros duplicados entre cuentas' }, 'Carla Rojas buscó rostros parecidos entre cuentas'],
  ['BIOMETRICS READ (revisión, propuesta)', { module: 'BIOMETRICS', action: 'READ', entityType: 'FaceIdentification', entityLabel: null, description: 'Revelación de la propuesta de una identificación facial' }, 'Carla Rojas vio la propuesta del sistema en una identificación facial'],
  ['BIOMETRICS READ (revisión, personas)', { module: 'BIOMETRICS', action: 'READ', entityType: 'FaceIdentification', entityLabel: null, description: 'Búsqueda de personas para confirmar una identificación facial' }, 'Carla Rojas buscó personas para confirmar una identificación facial'],
  ['USERS CREATE', { module: 'USERS', action: 'CREATE', entityType: 'User', entityLabel: null }, 'Carla Rojas creó una cuenta'],
  ['USERS UPDATE perfil', { module: 'USERS', action: 'UPDATE', entityType: 'User', entityLabel: null, description: 'Usuario actualizó su perfil' }, 'Carla Rojas actualizó su perfil'],
  ['USERS UPDATE foto', { module: 'USERS', action: 'UPDATE', entityType: 'User', entityLabel: null, description: 'Usuario actualizó su foto de perfil' }, 'Carla Rojas cambió su foto de perfil'],
  ['USERS UPDATE deshabilitado', { module: 'USERS', action: 'UPDATE', entityType: 'User', entityLabel: null, description: 'Usuario deshabilitado temporalmente' }, 'Carla Rojas deshabilitó a un usuario'],
  ['USERS UPDATE habilitado', { module: 'USERS', action: 'UPDATE', entityType: 'User', entityLabel: null, description: 'Usuario habilitado nuevamente' }, 'Carla Rojas habilitó de nuevo a un usuario'],
  ['USERS UPDATE activación', { module: 'USERS', action: 'UPDATE', entityType: 'User', entityLabel: null, description: 'Correo de activación reenviado' }, 'Carla Rojas reenvió un correo de activación'],
  ['USERS UPDATE otro', { module: 'USERS', action: 'UPDATE', entityType: 'User', entityLabel: null, description: 'Información de usuario actualizada' }, 'Carla Rojas actualizó una cuenta'],
  ['USERS DELETE', { module: 'USERS', action: 'DELETE', entityType: 'User', entityLabel: null }, 'Carla Rojas deshabilitó a un usuario'],
  ['ROLES CREATE', { module: 'ROLES', action: 'CREATE', entityType: 'Role', entityLabel: 'Jardinería' }, 'Carla Rojas creó el rol Jardinería'],
  ['ROLES UPDATE', { module: 'ROLES', action: 'UPDATE', entityType: 'Role', entityLabel: 'Jardinería' }, 'Carla Rojas cambió el rol Jardinería'],
  ['ROLES PERMISSION_GRANT', { module: 'ROLES', action: 'PERMISSION_GRANT', entityType: 'Role', entityLabel: 'Jardinería' }, 'Carla Rojas cambió los permisos del rol Jardinería'],
  ['ROLES DELETE', { module: 'ROLES', action: 'DELETE', entityType: 'Role', entityLabel: 'Jardinería' }, 'Carla Rojas eliminó el rol Jardinería'],
  ['PERMISSIONS CREATE', { module: 'PERMISSIONS', action: 'CREATE', entityType: 'Permission', entityLabel: 'users.read' }, 'Carla Rojas creó el permiso users.read'],
  ['PERMISSIONS UPDATE', { module: 'PERMISSIONS', action: 'UPDATE', entityType: 'Permission', entityLabel: 'users.read' }, 'Carla Rojas cambió el permiso users.read'],
  ['PERMISSIONS DELETE', { module: 'PERMISSIONS', action: 'DELETE', entityType: 'Permission', entityLabel: 'users.read' }, 'Carla Rojas eliminó el permiso users.read'],
  ['CAMERAS CREATE', { module: 'CAMERAS', action: 'CREATE' }, 'Carla Rojas creó la cámara Portón 1'],
  ['CAMERAS UPDATE', { module: 'CAMERAS', action: 'UPDATE' }, 'Carla Rojas cambió la cámara Portón 1'],
  ['CAMERAS DELETE', { module: 'CAMERAS', action: 'DELETE' }, 'Carla Rojas eliminó la cámara Portón 1'],
  ['CAMERAS CAMERA_REGISTER', { module: 'CAMERAS', action: 'CAMERA_REGISTER' }, 'Carla Rojas registró la cámara Portón 1 en el servidor de video'],
  ['CAMERAS READ', { module: 'CAMERAS', action: 'READ' }, 'Carla Rojas consultó la dirección de origen de la cámara Portón 1'],
  ['STREAMS READ', { module: 'STREAMS', action: 'READ', entityType: 'Stream', entityLabel: null }, 'Carla Rojas vio una cámara en vivo'],
  ['DETECTIONS READ recorte', { module: 'DETECTIONS', action: 'READ', entityType: null, entityLabel: null, description: 'Consulta del recorte de una patente' }, 'Carla Rojas consultó el recorte de una patente'],
  ['DETECTIONS READ cuadro', { module: 'DETECTIONS', action: 'READ', entityType: null, entityLabel: null, description: 'Consulta del cuadro completo de una detección' }, 'Carla Rojas consultó el cuadro completo de una detección'],
  ['DETECTIONS READ intento', { module: 'DETECTIONS', action: 'READ', entityType: null, entityLabel: null, description: 'Consulta de un intento de acceso' }, 'Carla Rojas consultó un intento de acceso'],
  ['DETECTIONS UPDATE', { module: 'DETECTIONS', action: 'UPDATE', entityType: null, entityLabel: null, description: 'Respuesta a detección pendiente' }, 'Carla Rojas respondió una detección pendiente'],
  ['DETECTIONS UPDATE AnomalyEvent', { module: 'DETECTIONS', action: 'UPDATE', entityType: 'AnomalyEvent', entityLabel: null }, 'Carla Rojas revisó una anomalía del Guardián'],
  ['FAMILIES CREATE', { module: 'FAMILIES', action: 'CREATE', entityType: 'Family', entityLabel: 'Unidad A-101' }, 'Carla Rojas creó una familia de la Unidad A-101'],
  ['FAMILIES UPDATE', { module: 'FAMILIES', action: 'UPDATE', entityType: 'Family', entityLabel: 'Unidad A-101' }, 'Carla Rojas cambió una familia de la Unidad A-101'],
  ['FAMILIES UPDATE restaurada', { module: 'FAMILIES', action: 'UPDATE', entityType: 'Family', entityLabel: null, description: 'Familia restaurada' }, 'Carla Rojas restauró una familia'],
  ['FAMILIES DELETE', { module: 'FAMILIES', action: 'DELETE', entityType: 'Family', entityLabel: 'Unidad A-101' }, 'Carla Rojas eliminó una familia de la Unidad A-101'],
  ['FAMILIES INVITATION_REQUEST', { module: 'FAMILIES', action: 'INVITATION_REQUEST', entityType: 'HouseholdInvitation', entityLabel: null }, 'Carla Rojas pidió sumar a un familiar a su hogar'],
  ['FAMILIES INVITATION_APPROVE', { module: 'FAMILIES', action: 'INVITATION_APPROVE', entityType: 'HouseholdInvitation', entityLabel: null }, 'Carla Rojas aprobó la solicitud para sumar a un familiar'],
  ['FAMILIES INVITATION_REJECT', { module: 'FAMILIES', action: 'INVITATION_REJECT', entityType: 'HouseholdInvitation', entityLabel: null }, 'Carla Rojas rechazó la solicitud para sumar a un familiar'],
  ['FAMILIES INVITATION_CANCEL', { module: 'FAMILIES', action: 'INVITATION_CANCEL', entityType: 'HouseholdInvitation', entityLabel: null }, 'Carla Rojas canceló su solicitud para sumar a un familiar'],
  ['FAMILIES INVITATION_EXPIRE sin actor', { module: 'FAMILIES', action: 'INVITATION_EXPIRE', entityType: 'HouseholdInvitation', entityLabel: null, ...NO_ACTOR }, 'Venció una solicitud para sumar a un familiar'],
  ['VEHICLES CREATE', { module: 'VEHICLES', action: 'CREATE', entityType: 'Vehicle', entityLabel: 'AB**12' }, 'Carla Rojas registró el vehículo AB••12'],
  ['VEHICLES UPDATE', { module: 'VEHICLES', action: 'UPDATE', entityType: 'Vehicle', entityLabel: 'AB**12' }, 'Carla Rojas cambió el vehículo AB••12'],
  ['VEHICLES DELETE', { module: 'VEHICLES', action: 'DELETE', entityType: 'Vehicle', entityLabel: 'AB**12' }, 'Carla Rojas eliminó el vehículo AB••12'],
  ['VISITS CREATE', { module: 'VISITS', action: 'CREATE', entityType: 'Visit', entityLabel: 'Unidad A-101' }, 'Carla Rojas registró una visita para la Unidad A-101'],
  ['VISITS UPDATE', { module: 'VISITS', action: 'UPDATE', entityType: 'Visit', entityLabel: null }, 'Carla Rojas cambió una visita'],
  ['VISITS DELETE', { module: 'VISITS', action: 'DELETE', entityType: 'Visit', entityLabel: null }, 'Carla Rojas eliminó una visita'],
  ['VISITS VISIT_CHECK_IN', { module: 'VISITS', action: 'VISIT_CHECK_IN', entityType: 'Visit', entityLabel: null }, 'Carla Rojas registró el ingreso de una visita'],
  ['VISITS VISIT_CHECK_OUT', { module: 'VISITS', action: 'VISIT_CHECK_OUT', entityType: 'Visit', entityLabel: null }, 'Carla Rojas registró la salida de una visita'],
  ['VISITS VISIT_QR_VALIDATE', { module: 'VISITS', action: 'VISIT_QR_VALIDATE', entityType: 'Visit', entityLabel: null }, 'Carla Rojas validó el código de una visita'],
  ['UNITS CREATE', { module: 'UNITS', action: 'CREATE', entityType: 'Unit', entityLabel: 'A-101' }, 'Carla Rojas creó la unidad A-101'],
  ['UNITS UPDATE', { module: 'UNITS', action: 'UPDATE', entityType: 'Unit', entityLabel: 'A-101' }, 'Carla Rojas cambió la unidad A-101'],
  ['UNITS DELETE', { module: 'UNITS', action: 'DELETE', entityType: 'Unit', entityLabel: 'A-101' }, 'Carla Rojas eliminó la unidad A-101'],
  ['GATE ManualAccessOpen portón', { module: 'DIGITAL_CONCIERGE', action: 'CREATE', entityType: 'ManualAccessOpen', entityLabel: 'Portón vehicular' }, 'Carla Rojas abrió el portón a mano'],
  ['GATE ManualAccessOpen puerta', { module: 'DIGITAL_CONCIERGE', action: 'CREATE', entityType: 'ManualAccessOpen', entityLabel: 'Puerta peatonal' }, 'Carla Rojas abrió la puerta peatonal a mano'],
  [
    'GATE DoorOpenCommand sin actor',
    { module: 'DIGITAL_CONCIERGE', action: 'CREATE', entityType: 'DoorOpenCommand', entityLabel: 'Portón vehicular', ...NO_ACTOR, newValue: { source: 'lpr', delivered: true } },
    'Orden de apertura del portón',
  ],
  [
    'GATE DoorOpenCommand con actor',
    { module: 'DIGITAL_CONCIERGE', action: 'CREATE', entityType: 'DoorOpenCommand', entityLabel: 'Portón vehicular', newValue: { source: 'manual', delivered: true } },
    'Carla Rojas pidió abrir el portón',
  ],
  [
    'GATE DoorOpenHold',
    { module: 'DIGITAL_CONCIERGE', action: 'CREATE', entityType: 'DoorOpenHold', entityLabel: 'Portón vehicular', ...NO_ACTOR, newValue: { event: 'held', heldMs: 2400 } },
    'El portón esperó para abrir: había una persona en la puerta peatonal',
  ],
  [
    'GATE DoorOpenRejected',
    { module: 'DIGITAL_CONCIERGE', action: 'CREATE', entityType: 'DoorOpenRejected', entityLabel: 'Puerta peatonal', ...NO_ACTOR },
    'El módulo no ejecutó la orden de abrir la puerta peatonal',
  ],
  [
    'KIOSCO canje',
    { module: 'DIGITAL_CONCIERGE', action: 'VISIT_QR_VALIDATE', entityType: 'Visit', entityLabel: null, ...NO_ACTOR, newValue: { result: 'granted' } },
    'El kiosco canjeó un código de visita',
  ],
  ['HUB CREATE', { module: 'DIGITAL_CONCIERGE', action: 'CREATE', entityType: 'Hub', entityLabel: 'hub-001' }, 'Carla Rojas dio de alta el módulo de acceso hub-001'],
  ['HUB UPDATE', { module: 'DIGITAL_CONCIERGE', action: 'UPDATE', entityType: 'Hub', entityLabel: 'hub-001' }, 'Carla Rojas actualizó el módulo de acceso hub-001'],
  ['HUB OTA', { module: 'DIGITAL_CONCIERGE', action: 'UPDATE', entityType: 'HubOta', entityLabel: 'hub-001' }, 'Carla Rojas ordenó una actualización del módulo hub-001'],
  ['HUB CONFIG', { module: 'DIGITAL_CONCIERGE', action: 'UPDATE', entityType: 'HubConfig', entityLabel: 'hub-001' }, 'Carla Rojas ajustó la configuración del módulo hub-001'],
  ['HUB REBOOT', { module: 'DIGITAL_CONCIERGE', action: 'UPDATE', entityType: 'HubReboot', entityLabel: 'hub-001' }, 'Carla Rojas reinició el módulo hub-001'],
  ['HUB SECRET', { module: 'DIGITAL_CONCIERGE', action: 'UPDATE', entityType: 'HubSecretRotation', entityLabel: 'hub-001' }, 'Carla Rojas renovó la clave de seguridad del módulo hub-001'],
  [
    'HUB LINK',
    { module: 'DIGITAL_CONCIERGE', action: 'CREATE', entityType: 'HubLinkRecovered', entityLabel: 'hub-001', ...NO_ACTOR },
    'El módulo hub-001 recuperó la conexión',
  ],
  [
    'DETECTIONS READ búsqueda de patente',
    { module: 'DETECTIONS', action: 'READ', entityType: null, entityId: null, entityLabel: 'TB**40', description: 'Búsqueda en el historial de accesos' },
    'Carla Rojas buscó la patente TB••40 en el historial de accesos',
  ],
  [
    'DETECTIONS READ búsqueda de una patente muy corta',
    { module: 'DETECTIONS', action: 'READ', entityType: null, entityId: null, entityLabel: '***', description: 'Búsqueda en el historial de accesos' },
    'Carla Rojas buscó una patente en el historial de accesos',
  ],
  [
    'DETECTIONS READ búsqueda sin rótulo',
    { module: 'DETECTIONS', action: 'READ', entityType: null, entityId: null, entityLabel: null, description: 'Búsqueda en el historial de accesos' },
    'Carla Rojas buscó una patente en el historial de accesos',
  ],
  [
    'DETECTIONS DATA_EXPORT',
    { module: 'DETECTIONS', action: 'DATA_EXPORT', entityType: null, entityId: null, entityLabel: null, description: 'Exportación de tiempos de respuesta' },
    'Carla Rojas exportó los tiempos de respuesta',
  ],
  ['ROLES UPDATE restaurado', { module: 'ROLES', action: 'UPDATE', entityType: 'Role', entityLabel: 'Jardinería', description: 'Rol restaurado' }, 'Carla Rojas restauró el rol Jardinería'],
  [
    'HUB DISPLACEMENT',
    { module: 'DIGITAL_CONCIERGE', action: 'CREATE', entityType: 'HubDisplacement', entityLabel: 'hub-001', ...NO_ACTOR },
    'El módulo hub-001 se desconectó varias veces por reconexiones',
  ],
]

describe('buildAuditSentence: catálogo real', () => {
  it.each(CATALOG)('%s', (_name, overrides, plain) => {
    expect(buildAuditSentence(makeAuditRow(overrides)).plain).toBe(plain)
  })
})

describe('buildAuditSentence', () => {
  it('sin rótulo la frase sigue siendo correcta', () => {
    const sentence = buildAuditSentence(makeAuditRow({ module: 'CAMERAS', action: 'UPDATE', entityLabel: null }))
    expect(sentence.plain).toBe('Carla Rojas cambió una cámara')
  })

  it('el nombre de lo afectado va en negrita', () => {
    const { parts } = buildAuditSentence(makeAuditRow())
    expect(parts.filter((part) => part.strong).map((part) => part.text)).toEqual(['Carla Rojas', 'Portón 1'])
  })

  it('sin actor, un cambio se atribuye al sistema', () => {
    expect(buildAuditSentence(makeAuditRow({ ...NO_ACTOR })).plain).toBe('El sistema cambió la cámara Portón 1')
  })

  it('el canje denegado del kiosco dice por qué en la segunda línea', () => {
    const sentence = buildAuditSentence(
      makeAuditRow({ module: 'DIGITAL_CONCIERGE', action: 'VISIT_QR_VALIDATE', entityType: 'Visit', entityLabel: null, ...NO_ACTOR, newValue: { result: 'denied', reason: 'expired' } }),
    )
    expect(sentence.plain).toBe('El kiosco rechazó un código de visita')
    expect(sentence.detail).toBe('El código venció')
  })

  it('las solicitudes de invitación no nombran al invitado y el rechazo dice si lleva motivo', () => {
    const base = { module: 'FAMILIES', entityType: 'HouseholdInvitation', entityLabel: null } as const
    const request = buildAuditSentence(makeAuditRow({ ...base, action: 'INVITATION_REQUEST' }))
    expect(request.detail).toBe('Espera la aprobación de la administración')
    const approve = buildAuditSentence(makeAuditRow({ ...base, action: 'INVITATION_APPROVE', newValue: { email: 'p***@correo.cl', createdUserId: 'u9' } }))
    expect(approve.detail).toBe('Se creó la cuenta y salió el correo de activación')
    expect(approve.plain).not.toContain('correo.cl')
    expect(buildAuditSentence(makeAuditRow({ ...base, action: 'INVITATION_REJECT', newValue: { rejectionReasonProvided: true } })).detail).toBe('Con motivo para el titular')
    expect(buildAuditSentence(makeAuditRow({ ...base, action: 'INVITATION_REJECT', newValue: { rejectionReasonProvided: false } })).detail).toBeNull()
    const expired = buildAuditSentence(makeAuditRow({ ...base, action: 'INVITATION_EXPIRE', ...NO_ACTOR }))
    expect(expired.detail).toBe('Pasaron 30 días sin respuesta')
  })

  it('una aprobación sin correo de activación no dice que el correo salió', () => {
    const base = { module: 'FAMILIES', action: 'INVITATION_APPROVE', entityType: 'HouseholdInvitation', entityLabel: null } as const
    const notSent = buildAuditSentence(makeAuditRow({ ...base, newValue: { activationEmailSent: false } }))
    expect(notSent.detail).toBe('Se creó la cuenta, pero el correo de activación no salió')
    expect(notSent.detail).not.toContain('y salió')
    expect(buildAuditSentence(makeAuditRow({ ...base, newValue: { activationEmailSent: true } })).detail).toBe('Se creó la cuenta y salió el correo de activación')
  })

  it('la cancelación automática del sistema se lee bien sin actor', () => {
    const sentence = buildAuditSentence(
      makeAuditRow({ module: 'FAMILIES', action: 'INVITATION_CANCEL', entityType: 'HouseholdInvitation', entityLabel: null, ...NO_ACTOR }),
    )
    expect(sentence.plain).toBe('Se canceló automáticamente una solicitud para sumar a un familiar')
  })

  it('el reenvío de la activación por el titular tiene frase propia y una acción desconocida cae en la genérica', () => {
    const action = 'ACTIVATION_RESEND' as unknown as AuditLogRow['action']
    const resend = buildAuditSentence(makeAuditRow({ module: 'FAMILIES', action, entityType: 'User', entityLabel: null }))
    expect(resend.plain).toBe('Carla Rojas reenvió el correo de activación de un familiar')

    const unknown = 'SOMETHING_NEW' as unknown as AuditLogRow['action']
    expect(() => buildAuditSentence(makeAuditRow({ module: 'FAMILIES', action: unknown, entityType: 'User', entityLabel: null }))).not.toThrow()
    expect(buildAuditSentence(makeAuditRow({ module: 'FAMILIES', action: unknown, entityType: 'User', entityLabel: null })).plain.length).toBeGreaterThan(0)
  })

  it('una aprobación que falló dice que se intentó', () => {
    const sentence = buildAuditSentence(
      makeAuditRow({ module: 'FAMILIES', action: 'INVITATION_APPROVE', entityType: 'HouseholdInvitation', entityLabel: null, description: 'Aprobación - FAILED: conflicto' }),
    )
    expect(sentence.plain).toBe('Carla Rojas intentó aprobar la solicitud para sumar a un familiar')
    expect(sentence.failed).toBe(true)
  })

  it('un ingreso fallido sin correo legible no inventa uno', () => {
    const sentence = buildAuditSentence(makeAuditRow({ module: 'AUTH', action: 'LOGIN_FAILED', entityType: 'User', entityLabel: null, ...NO_ACTOR, newValue: { reason: 'INVALID_EMAIL' } }))
    expect(sentence.plain).toBe('Alguien intentó iniciar sesión sin lograrlo')
    expect(sentence.detail).toBe('El correo no es válido')
  })

  it('la exportación de tiempos dice el período y cuántas filas, sin mostrar la patente', () => {
    const sentence = buildAuditSentence(
      makeAuditRow({
        module: 'DETECTIONS',
        action: 'DATA_EXPORT',
        entityType: null,
        entityLabel: null,
        description: 'Exportación de tiempos de respuesta',
        newValue: { range: { from: '2026-12-01T03:00:00.000Z', to: '2026-12-09T02:59:59.999Z', timezone: 'America/Santiago' }, rowCount: 1284, total: 1284, truncated: false },
      }),
    )
    expect(sentence.detail).toBe('Pasadas del 1 dic al 8 dic · 1.284 filas')
  })

  it('una exportación fallida no afirma que se exportó', () => {
    const sentence = buildAuditSentence(
      makeAuditRow({ module: 'DETECTIONS', action: 'DATA_EXPORT', entityType: null, entityLabel: null, description: 'Exportación de tiempos de respuesta - FAILED: rango inválido', metadata: { statusCode: 400 } }),
    )
    expect(sentence.plain).toBe('Carla Rojas intentó exportar los tiempos de respuesta')
  })

  it('una búsqueda de patente fallida dice que se intentó', () => {
    const sentence = buildAuditSentence(
      makeAuditRow({ module: 'DETECTIONS', action: 'READ', entityType: null, entityLabel: 'TB**40', description: 'Búsqueda en el historial de accesos - FAILED: x', metadata: { statusCode: 500 } }),
    )
    expect(sentence.plain).toBe('Carla Rojas intentó buscar la patente TB••40 en el historial de accesos')
  })

  it('editar un rol dice cuántos permisos se agregaron y quitaron', () => {
    const role = { id: 'r1', name: 'Jardinería', description: null, permissions: ['visits.check-in', 'visits.read'] }
    const sentence = buildAuditSentence(
      makeAuditRow({
        module: 'ROLES',
        action: 'UPDATE',
        entityType: 'Role',
        entityLabel: 'Jardinería',
        description: 'Información de rol actualizada',
        oldValue: role,
        newValue: { ...role, permissions: ['visits.read', 'visits.create', 'cameras.read'] },
      }),
    )
    expect(sentence.plain).toBe('Carla Rojas cambió el rol Jardinería')
    expect(sentence.detail).toBe('Agregó 2, quitó 1 en permisos')
  })

  it('eliminar un rol no inventa un detalle de cambios', () => {
    const sentence = buildAuditSentence(
      makeAuditRow({ module: 'ROLES', action: 'DELETE', entityType: 'Role', entityLabel: 'Jardinería', description: 'Rol eliminado (borrado lógico)', oldValue: { id: 'r1', name: 'Jardinería', description: null, permissions: ['visits.read'] }, newValue: null }),
    )
    expect(sentence.plain).toBe('Carla Rojas eliminó el rol Jardinería')
    expect(sentence.detail).toBeNull()
  })

  it('la apertura manual dice de dónde viene', () => {
    const sentence = buildAuditSentence(makeAuditRow({ module: 'DIGITAL_CONCIERGE', action: 'CREATE', entityType: 'ManualAccessOpen', entityLabel: 'Portón vehicular' }))
    expect(sentence.detail).toBe('Desde la web')
  })

  it('el inicio de sesión muestra navegador y sistema', () => {
    const sentence = buildAuditSentence(makeAuditRow({ module: 'AUTH', action: 'LOGIN', entityType: 'User', entityLabel: null }))
    expect(sentence.detail).toBe('Chrome en Windows')
  })

  it('un cambio con antes y después resume lo que cambió', () => {
    const sentence = buildAuditSentence(
      makeAuditRow({ oldValue: { id: 'cam-1', enableLpr: false }, newValue: { id: 'cam-1', enableLpr: true } }),
    )
    expect(sentence.detail).toBe('Encendió la lectura de patentes')
  })

  describe('respaldo', () => {
    it('una acción antigua sin emisor se dice en español', () => {
      expect(buildAuditSentence(makeAuditRow({ module: 'VEHICLES', action: 'VEHICLE_AUTHORIZE', entityType: null })).plain).toBe('Carla Rojas autorizó un vehículo')
    })

    it('una combinación imprevista usa la descripción del servidor', () => {
      const sentence = buildAuditSentence(makeAuditRow({ module: 'NOTIFICATIONS', action: 'CREATE', entityType: null, description: 'Aviso enviado a todos' }))
      expect(sentence.plain).toBe('Carla Rojas realizó una acción en notificaciones')
      expect(sentence.detail).toBe('Aviso enviado a todos')
    })

    it('una acción desconocida (backend más nuevo) no rompe', () => {
      const sentence = buildAuditSentence(makeAuditRow({ module: 'CAMERAS', action: 'SOMETHING_NEW' as AuditLogRow['action'], description: null }))
      expect(sentence.plain).toContain('Carla Rojas')
      expect(sentence.detail).toBeNull()
    })
  })

  describe('registros fallidos', () => {
    const failed = makeAuditRow({ description: 'Configuración de cámara actualizada - FAILED: connect ECONNREFUSED 10.0.0.2:5432', metadata: { statusCode: 500 } })

    it('se marcan como "No se completó" sin mostrar el texto crudo', () => {
      const sentence = buildAuditSentence(failed)
      expect(sentence.failed).toBe(true)
      expect(sentence.detail).toBe('No se completó')
      expect(sentence.plain).not.toContain('ECONNREFUSED')
    })

    it('la frase no afirma que se hizo', () => {
      expect(buildAuditSentence(failed).plain).toBe('Carla Rojas intentó cambiar la cámara Portón 1')
    })

    it('un código de respuesta de error basta, aunque la descripción no lo diga', () => {
      expect(isFailedLog({ description: 'Cámara eliminada del sistema', metadata: { statusCode: 403 } })).toBe(true)
      expect(isFailedLog({ description: 'Cámara eliminada del sistema', metadata: { statusCode: 200 } })).toBe(false)
    })
  })
})

describe('registro del rostro', () => {
  it('la toma dice la pose en la segunda línea, sin imágenes ni nombres', () => {
    const enroll = buildAuditSentence(makeAuditRow({ module: 'BIOMETRICS', action: 'FACE_ENROLL', entityType: 'FaceEnrollment', entityLabel: null, newValue: { pose: 'left' } }))
    expect(enroll.detail).toBe('Toma hacia la izquierda')
    const remove = buildAuditSentence(makeAuditRow({ module: 'BIOMETRICS', action: 'FACE_DELETE', entityType: 'FaceEnrollment', entityLabel: null, oldValue: { pose: 'bogus' } }))
    expect(remove.detail).toBeNull()
  })

  it('la revocación a pedido se distingue de la propia solo por el motivo guardado', () => {
    const base = { module: 'BIOMETRICS', action: 'CONSENT_REVOKE', entityType: 'BiometricConsent', entityLabel: null } as const
    expect(buildAuditSentence(makeAuditRow({ ...base, newValue: { revokeReason: 'admin_on_request' } })).plain).toContain('a pedido de la persona')
    expect(buildAuditSentence(makeAuditRow({ ...base, newValue: { revokeReason: 'self' } })).plain).not.toContain('a pedido')
    expect(buildAuditSentence(makeAuditRow({ ...base, newValue: null })).plain).not.toContain('a pedido')
  })

  it.each([
    ['underage', 'la edad registrada de la cuenta pasó a ser menor de 18 años'],
    ['inactive', 'por inactividad'],
    ['account_disabled', 'se deshabilitó la cuenta'],
    ['erasure', 'supresión de datos'],
  ])('la revocación automática (%s), sin actor, la hace el sistema y no nombra a nadie', (revokeReason, fragment) => {
    const row = makeAuditRow({ module: 'BIOMETRICS', action: 'CONSENT_REVOKE', entityType: 'BiometricConsent', entityLabel: null, user: null, newValue: { revokeReason } })
    const sentence = buildAuditSentence(row)
    expect(sentence.plain).toMatch(/^Se revocó automáticamente/)
    expect(sentence.plain).toContain(fragment)
    expect(sentence.detail).toBe('Se borraron todas sus tomas')
  })

  it('un cambio de versión del texto no se cuenta como una revocación', () => {
    const row = makeAuditRow({ module: 'BIOMETRICS', action: 'CONSENT_REVOKE', entityType: 'BiometricConsent', entityLabel: null, newValue: { revokeReason: 'text_changed' } })
    expect(buildAuditSentence(row).plain).toBe('Carla Rojas aceptó la versión actualizada de la autorización de reconocimiento en el acceso')
  })

  it('una revocación que falló dice que se intentó', () => {
    const row = makeAuditRow({ module: 'BIOMETRICS', action: 'CONSENT_REVOKE', entityType: 'BiometricConsent', entityLabel: null, description: 'x - FAILED: boom' })
    expect(buildAuditSentence(row).plain).toBe('Carla Rojas intentó revocar su autorización de reconocimiento en el acceso')
  })

  it('la revisión dice qué se decidió, sin nombres', () => {
    const base = { module: 'BIOMETRICS', action: 'FACE_IDENTIFICATION_REVIEW', entityType: 'FaceIdentification', entityLabel: null } as const
    expect(buildAuditSentence(makeAuditRow({ ...base, newValue: { outcome: 'confirmed', confirmedUserId: 'u-1' } })).detail).toBe('Confirmó a una persona')
    expect(buildAuditSentence(makeAuditRow({ ...base, newValue: { outcome: 'unknown' } })).detail).toBe('La marcó como no registrada')
    expect(buildAuditSentence(makeAuditRow({ ...base, newValue: { outcome: 'unusable' } })).detail).toBe('La marcó como inutilizable')
    expect(buildAuditSentence(makeAuditRow({ ...base, newValue: { outcome: 'otra' } })).detail ?? null).toBeNull()
    expect(buildAuditSentence(makeAuditRow({ ...base })).plain).toBe('Carla Rojas revisó una identificación facial')
  })

  it('el aprendizaje desde la cámara cuenta tomas, sin nombres ni imágenes', () => {
    const learn = { module: 'BIOMETRICS', action: 'FACE_CAMERA_LEARN', entityType: 'FaceIdentification', entityLabel: null } as const
    expect(buildAuditSentence(makeAuditRow({ ...learn, newValue: { passageId: 'p1', vectorsAdded: 3, vectorsEvicted: 0 } })).detail).toBe('Se sumaron 3 tomas de cámara')
    expect(buildAuditSentence(makeAuditRow({ ...learn, newValue: { passageId: 'p1', vectorsAdded: 1, vectorsEvicted: 1 } })).detail).toBe('Se sumó 1 toma de cámara y se reemplazó 1 antigua')
    expect(buildAuditSentence(makeAuditRow({ ...learn, newValue: { passageId: 'p1', vectorsAdded: 2, vectorsEvicted: 2 } })).detail).toBe('Se sumaron 2 tomas de cámara y se reemplazaron 2 antiguas')
    expect(buildAuditSentence(makeAuditRow({ ...learn, newValue: { vectorsAdded: 'x' } })).detail ?? null).toBeNull()
    const retract = { module: 'BIOMETRICS', action: 'FACE_CAMERA_RETRACT', entityType: 'FaceIdentification', entityLabel: null } as const
    expect(buildAuditSentence(makeAuditRow({ ...retract, newValue: { passageId: 'p1', vectorsRemoved: 2 } })).detail).toBe('Se retiraron 2 tomas de cámara')
    expect(buildAuditSentence(makeAuditRow({ ...retract, newValue: { passageId: 'p1', vectorsRemoved: 1 } })).detail).toBe('Se retiró 1 toma de cámara')
  })

  it('la generación de versiones adicionales resume cuántas personas se procesaron', () => {
    const base = { module: 'BIOMETRICS', action: 'FACE_DERIVED_GENERATE', entityType: 'BiometricConsent', entityLabel: null } as const
    expect(buildAuditSentence(makeAuditRow({ ...base, newValue: { processed: 10, generated: 8, vectors: 40, skipped: 1, failed: 1 } })).detail).toBe('10 personas revisadas · 8 con versiones nuevas · 1 con error')
    expect(buildAuditSentence(makeAuditRow({ ...base, newValue: { processed: 1, generated: 1, failed: 0 } })).detail).toBe('1 persona revisada · 1 con versiones nuevas')
    expect(buildAuditSentence(makeAuditRow({ ...base })).detail ?? null).toBeNull()
  })

  it('el aprendizaje sin autor (lo hace el sistema) lo dice sin sujeto', () => {
    const row = makeAuditRow({ module: 'BIOMETRICS', action: 'FACE_CAMERA_LEARN', entityType: 'FaceIdentification', entityLabel: null, userId: null, user: null })
    expect(buildAuditSentence(row).plain).toMatch(/^El sistema aprendió de la cámara/)
  })

  it('el área se llama "Reconocimiento facial"', () => {
    expect(rowAreaLabel({ module: 'BIOMETRICS', action: 'FACE_ENROLL', entityType: 'FaceEnrollment' })).toBe('Reconocimiento facial')
  })
})

describe('rowAreaLabel', () => {
  it('las aperturas del portón son "Portón" y el canje del kiosco es "Visitas"', () => {
    expect(rowAreaLabel({ module: 'DIGITAL_CONCIERGE', action: 'CREATE', entityType: 'ManualAccessOpen' })).toBe('Portón')
    expect(rowAreaLabel({ module: 'DIGITAL_CONCIERGE', action: 'VISIT_QR_VALIDATE', entityType: 'Visit' })).toBe('Visitas')
  })

  it('autenticación se dice "Sesiones"', () => {
    expect(rowAreaLabel({ module: 'AUTH', action: 'LOGIN', entityType: 'User' })).toBe('Sesiones')
  })
})

describe('cambio de correo propio', () => {
  const base = { module: 'AUTH', entityType: 'User', entityLabel: null } as const

  it('cada acción tiene su frase', () => {
    expect(buildAuditSentence(makeAuditRow({ ...base, action: 'EMAIL_CHANGE_REQUEST' })).plain).toBe('Carla Rojas pidió cambiar su correo')
    expect(buildAuditSentence(makeAuditRow({ ...base, action: 'EMAIL_CHANGE_CONFIRM' })).plain).toBe('Carla Rojas confirmó el cambio de su correo')
    expect(buildAuditSentence(makeAuditRow({ ...base, action: 'EMAIL_CHANGE_CANCEL' })).plain).toBe('Carla Rojas canceló el cambio de su correo')
  })

  it('un pedido con la contraseña incorrecta se lee como intento', () => {
    const sentence = buildAuditSentence(
      makeAuditRow({ ...base, action: 'EMAIL_CHANGE_REQUEST', description: 'Cambio de correo - FAILED: La contraseña no es correcta.' }),
    )
    expect(sentence.plain).toBe('Carla Rojas intentó cambiar su correo')
    expect(sentence.failed).toBe(true)
  })

  it('el enlace que no sirvió no se atribuye a nadie', () => {
    const sentence = buildAuditSentence(
      makeAuditRow({ ...base, action: 'EMAIL_CHANGE_CONFIRM', ...NO_ACTOR, description: 'Confirmación - FAILED: enlace inválido' }),
    )
    expect(sentence.plain).toBe('Alguien intentó confirmar un cambio de correo con un enlace que no sirvió')
  })
})
