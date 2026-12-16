import { AuditAction, AuditModule } from './entities/audit-log.entity';

/**
 * Catálogo de la bitácora: qué agrupa cada `kind` del listado y qué valores
 * del enum tienen emisor hoy. Es la fuente única para el filtro `kind`, para
 * `GET /audit/catalog` y para la prueba que mantiene el catálogo al día.
 */

/** Agrupaciones del listado (`GET /audit?kind=`). */
export const AUDIT_KINDS = [
  'all',
  'changes',
  'gate',
  'sessions',
  'privacy',
] as const;
export type AuditKind = (typeof AUDIT_KINDS)[number];

/**
 * `entityType` de las aperturas del portón y la puerta: la apertura manual de
 * la web, la orden física entregada a los módulos, la retención del interlock
 * y la orden que el módulo rechazó (no ejecutada: también es una "apertura").
 */
export const GATE_ENTITY_TYPES: readonly string[] = [
  'ManualAccessOpen',
  'DoorOpenCommand',
  'DoorOpenHold',
  'DoorOpenRejected',
];

/** Acciones de sesión, de contraseña y del correo de la cuenta (identidad de login). */
export const SESSION_ACTIONS: readonly AuditAction[] = [
  AuditAction.LOGIN,
  AuditAction.LOGOUT,
  AuditAction.LOGIN_FAILED,
  AuditAction.PASSWORD_CHANGE,
  AuditAction.PASSWORD_RESET,
  AuditAction.ACCOUNT_CONFIRM,
  AuditAction.EMAIL_CHANGE_REQUEST,
  AuditAction.EMAIL_CHANGE_CONFIRM,
  AuditAction.EMAIL_CHANGE_CANCEL,
];

/** Apertura manual de la web: el contador "aperturas manuales" de las estadísticas. */
export const MANUAL_OPEN_ENTITY_TYPE = 'ManualAccessOpen';

/**
 * Acciones que ALGÚN código escribe hoy. El resto del enum se conserva (quitar
 * un valor exige una migración del tipo Postgres) pero el frontend no debe
 * ofrecerlo en un filtro: nunca habría filas.
 */
export const EMITTED_AUDIT_ACTIONS: readonly AuditAction[] = [
  AuditAction.CREATE,
  AuditAction.READ,
  AuditAction.UPDATE,
  AuditAction.DELETE,
  AuditAction.LOGIN,
  AuditAction.LOGOUT,
  AuditAction.LOGIN_FAILED,
  AuditAction.PASSWORD_CHANGE,
  AuditAction.PASSWORD_RESET,
  AuditAction.PERMISSION_GRANT,
  AuditAction.CAMERA_REGISTER,
  AuditAction.VISIT_CHECK_IN,
  AuditAction.VISIT_CHECK_OUT,
  AuditAction.VISIT_QR_VALIDATE,
  AuditAction.DATA_EXPORT,
  AuditAction.DATA_ERASURE,
  AuditAction.RETENTION_SWEEP,
  AuditAction.INVITATION_REQUEST,
  AuditAction.INVITATION_APPROVE,
  AuditAction.INVITATION_REJECT,
  AuditAction.INVITATION_CANCEL,
  AuditAction.INVITATION_EXPIRE,
  AuditAction.ACTIVATION_RESEND,
  AuditAction.CONSENT_GRANT,
  AuditAction.CONSENT_REVOKE,
  AuditAction.FACE_ENROLL,
  AuditAction.FACE_DELETE,
  AuditAction.FACE_ENROLL_REJECTED_BURST,
  AuditAction.FACE_IDENTIFICATION_REVIEW,
  AuditAction.FACE_CAMERA_LEARN,
  AuditAction.FACE_CAMERA_RETRACT,
  AuditAction.FACE_DERIVED_GENERATE,
  AuditAction.EMAIL_CHANGE_REQUEST,
  AuditAction.EMAIL_CHANGE_CONFIRM,
  AuditAction.EMAIL_CHANGE_CANCEL,
];

/** Módulos con al menos un emisor (`MEDIAMTX` no tiene). */
export const EMITTED_AUDIT_MODULES: readonly AuditModule[] = [
  AuditModule.AUTH,
  AuditModule.USERS,
  AuditModule.ROLES,
  AuditModule.PERMISSIONS,
  AuditModule.FAMILIES,
  AuditModule.CAMERAS,
  AuditModule.STREAMS,
  AuditModule.VISITS,
  AuditModule.VEHICLES,
  AuditModule.DETECTIONS,
  AuditModule.NOTIFICATIONS,
  AuditModule.DIGITAL_CONCIERGE,
  AuditModule.PRIVACY,
  AuditModule.UNITS,
  AuditModule.BIOMETRICS,
];

/** `entityType` que se escriben hoy (texto libre en la BD). */
export const AUDIT_ENTITY_TYPES: readonly string[] = [
  'User',
  'ApiKey',
  'PersonalData',
  'Camera',
  'Stream',
  'AnomalyEvent',
  'Family',
  'HouseholdInvitation',
  'Role',
  'Permission',
  'Vehicle',
  'Visit',
  'Unit',
  'Hub',
  'HubOta',
  'HubConfig',
  'HubReboot',
  'HubSecretRotation',
  'HubLinkRecovered',
  'HubDisplacement',
  'ManualAccessOpen',
  'DoorOpenCommand',
  'DoorOpenHold',
  'DoorOpenRejected',
  'RetentionRun',
  'NotificationPreferences',
  'PushDevice',
  'BiometricConsent',
  'FaceEnrollment',
  'FaceIdentification',
];

export interface AuditCatalog {
  kinds: readonly AuditKind[];
  modules: { module: AuditModule; emitted: boolean }[];
  actions: { action: AuditAction; emitted: boolean }[];
  entityTypes: readonly string[];
}

/** Catálogo completo con la marca `emitted` de cada valor del enum. */
export function buildAuditCatalog(): AuditCatalog {
  return {
    kinds: AUDIT_KINDS,
    modules: Object.values(AuditModule).map((module) => ({
      module,
      emitted: EMITTED_AUDIT_MODULES.includes(module),
    })),
    actions: Object.values(AuditAction).map((action) => ({
      action,
      emitted: EMITTED_AUDIT_ACTIONS.includes(action),
    })),
    entityTypes: AUDIT_ENTITY_TYPES,
  };
}
