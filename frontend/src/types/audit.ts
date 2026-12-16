/**
 * Enums de auditoría: copia EXACTA de `backend/src/audit/entities/audit-log.entity.ts`
 * (`AuditModule` y `AuditAction`). Un valor que el backend no tiene no
 * aparece nunca en los registros, y uno que falta aquí queda sin etiqueta ni
 * filtro: si el backend agrega o renombra uno, se replica acá.
 */
export const AuditModule = {
  AUTH: 'AUTH',
  USERS: 'USERS',
  ROLES: 'ROLES',
  PERMISSIONS: 'PERMISSIONS',
  FAMILIES: 'FAMILIES',
  CAMERAS: 'CAMERAS',
  STREAMS: 'STREAMS',
  VISITS: 'VISITS',
  VEHICLES: 'VEHICLES',
  DETECTIONS: 'DETECTIONS',
  NOTIFICATIONS: 'NOTIFICATIONS',
  DIGITAL_CONCIERGE: 'DIGITAL_CONCIERGE',
  MEDIAMTX: 'MEDIAMTX',
  // Fase 4 · P7.R: exportación, supresión y retención de datos personales.
  PRIVACY: 'PRIVACY',
  // Unidades del condominio (crear, editar, desactivar, eliminar y restaurar).
  UNITS: 'UNITS',
  // Consentimiento biométrico y registro del rostro del residente.
  BIOMETRICS: 'BIOMETRICS',
} as const

export type AuditModule = (typeof AuditModule)[keyof typeof AuditModule]

export const AuditAction = {
  // CRUD
  CREATE: 'CREATE',
  READ: 'READ',
  UPDATE: 'UPDATE',
  DELETE: 'DELETE',

  // Auth
  LOGIN: 'LOGIN',
  LOGOUT: 'LOGOUT',
  LOGIN_FAILED: 'LOGIN_FAILED',
  PASSWORD_CHANGE: 'PASSWORD_CHANGE',
  PASSWORD_RESET: 'PASSWORD_RESET',
  ACCOUNT_CONFIRM: 'ACCOUNT_CONFIRM',

  // Permisos y roles
  PERMISSION_GRANT: 'PERMISSION_GRANT',
  PERMISSION_REVOKE: 'PERMISSION_REVOKE',
  ROLE_ASSIGN: 'ROLE_ASSIGN',
  ROLE_UNASSIGN: 'ROLE_UNASSIGN',

  // Cámaras
  CAMERA_REGISTER: 'CAMERA_REGISTER',
  CAMERA_LPR_ENABLE: 'CAMERA_LPR_ENABLE',
  CAMERA_LPR_DISABLE: 'CAMERA_LPR_DISABLE',
  CAMERA_ACTIVATE: 'CAMERA_ACTIVATE',
  CAMERA_DEACTIVATE: 'CAMERA_DEACTIVATE',

  // Visitas
  VISIT_APPROVE: 'VISIT_APPROVE',
  VISIT_REJECT: 'VISIT_REJECT',
  VISIT_CHECK_IN: 'VISIT_CHECK_IN',
  VISIT_CHECK_OUT: 'VISIT_CHECK_OUT',
  VISIT_QR_VALIDATE: 'VISIT_QR_VALIDATE',

  // Detecciones
  DETECTION_CREATED: 'DETECTION_CREATED',
  DETECTION_MATCHED: 'DETECTION_MATCHED',

  // Vehículos
  VEHICLE_REGISTER: 'VEHICLE_REGISTER',
  VEHICLE_AUTHORIZE: 'VEHICLE_AUTHORIZE',
  VEHICLE_REVOKE: 'VEHICLE_REVOKE',

  // Familias
  FAMILY_MEMBER_ADD: 'FAMILY_MEMBER_ADD',
  FAMILY_MEMBER_REMOVE: 'FAMILY_MEMBER_REMOVE',

  // Solicitudes de invitación al hogar (el titular pide, la administración decide)
  INVITATION_REQUEST: 'INVITATION_REQUEST',
  INVITATION_APPROVE: 'INVITATION_APPROVE',
  INVITATION_REJECT: 'INVITATION_REJECT',
  INVITATION_CANCEL: 'INVITATION_CANCEL',
  INVITATION_EXPIRE: 'INVITATION_EXPIRE',
  ACTIVATION_RESEND: 'ACTIVATION_RESEND',

  // Privacidad (Fase 4 · P7.R, Ley 21.719)
  DATA_EXPORT: 'DATA_EXPORT',
  DATA_ERASURE: 'DATA_ERASURE',
  RETENTION_SWEEP: 'RETENTION_SWEEP',

  // Registro del rostro del residente (módulo BIOMETRICS)
  CONSENT_GRANT: 'CONSENT_GRANT',
  CONSENT_REVOKE: 'CONSENT_REVOKE',
  FACE_ENROLL: 'FACE_ENROLL',
  FACE_DELETE: 'FACE_DELETE',
  FACE_ENROLL_REJECTED_BURST: 'FACE_ENROLL_REJECTED_BURST',
  FACE_IDENTIFICATION_REVIEW: 'FACE_IDENTIFICATION_REVIEW',
  FACE_CAMERA_LEARN: 'FACE_CAMERA_LEARN',
  FACE_CAMERA_RETRACT: 'FACE_CAMERA_RETRACT',
  FACE_DERIVED_GENERATE: 'FACE_DERIVED_GENERATE',

  // Cambio del correo propio con contraseña y confirmación de la dirección nueva (módulo AUTH)
  EMAIL_CHANGE_REQUEST: 'EMAIL_CHANGE_REQUEST',
  EMAIL_CHANGE_CONFIRM: 'EMAIL_CHANGE_CONFIRM',
  EMAIL_CHANGE_CANCEL: 'EMAIL_CHANGE_CANCEL',
} as const

export type AuditAction = (typeof AuditAction)[keyof typeof AuditAction]

export const AUDIT_MODULE_LABELS: Record<AuditModule, string> = {
  AUTH: 'Autenticación',
  USERS: 'Usuarios',
  ROLES: 'Roles',
  PERMISSIONS: 'Permisos',
  FAMILIES: 'Familias',
  CAMERAS: 'Cámaras',
  STREAMS: 'Transmisiones',
  VISITS: 'Visitas',
  VEHICLES: 'Vehículos',
  DETECTIONS: 'Detecciones',
  NOTIFICATIONS: 'Notificaciones',
  DIGITAL_CONCIERGE: 'Conserje digital',
  MEDIAMTX: 'Servidor de video',
  PRIVACY: 'Privacidad',
  UNITS: 'Unidades',
  BIOMETRICS: 'Reconocimiento facial',
}

export const AUDIT_ACTION_LABELS: Record<AuditAction, string> = {
  CREATE: 'Crear',
  READ: 'Consultar',
  UPDATE: 'Actualizar',
  DELETE: 'Eliminar',
  LOGIN: 'Inicio de sesión',
  LOGOUT: 'Cierre de sesión',
  LOGIN_FAILED: 'Inicio de sesión fallido',
  PASSWORD_CHANGE: 'Cambio de contraseña',
  PASSWORD_RESET: 'Restablecimiento de contraseña',
  ACCOUNT_CONFIRM: 'Confirmación de cuenta',
  PERMISSION_GRANT: 'Otorgar permiso',
  PERMISSION_REVOKE: 'Revocar permiso',
  ROLE_ASSIGN: 'Asignar rol',
  ROLE_UNASSIGN: 'Quitar rol',
  CAMERA_REGISTER: 'Registrar cámara',
  CAMERA_LPR_ENABLE: 'Activar lector de patentes',
  CAMERA_LPR_DISABLE: 'Desactivar lector de patentes',
  CAMERA_ACTIVATE: 'Activar cámara',
  CAMERA_DEACTIVATE: 'Desactivar cámara',
  VISIT_APPROVE: 'Aprobar visita',
  VISIT_REJECT: 'Rechazar visita',
  VISIT_CHECK_IN: 'Ingreso de visita',
  VISIT_CHECK_OUT: 'Salida de visita',
  VISIT_QR_VALIDATE: 'Validar QR de visita',
  DETECTION_CREATED: 'Detección registrada',
  DETECTION_MATCHED: 'Detección asociada',
  VEHICLE_REGISTER: 'Registrar vehículo',
  VEHICLE_AUTHORIZE: 'Autorizar vehículo',
  VEHICLE_REVOKE: 'Revocar vehículo',
  FAMILY_MEMBER_ADD: 'Agregar miembro',
  FAMILY_MEMBER_REMOVE: 'Quitar miembro',
  INVITATION_REQUEST: 'Solicitud de invitación',
  INVITATION_APPROVE: 'Aprobación de invitación',
  INVITATION_REJECT: 'Rechazo de invitación',
  INVITATION_CANCEL: 'Cancelación de invitación',
  INVITATION_EXPIRE: 'Vencimiento de invitación',
  ACTIVATION_RESEND: 'Reenvío de activación',
  DATA_EXPORT: 'Exportación de datos personales',
  DATA_ERASURE: 'Supresión de datos personales',
  RETENTION_SWEEP: 'Limpieza por plazo de conservación',
  CONSENT_GRANT: 'Autorización de reconocimiento facial',
  CONSENT_REVOKE: 'Revocación de autorización facial',
  FACE_ENROLL: 'Registro de rostro',
  FACE_DELETE: 'Borrado de toma de rostro',
  FACE_ENROLL_REJECTED_BURST: 'Muchos intentos rechazados al registrar el rostro',
  FACE_IDENTIFICATION_REVIEW: 'Revisión de identificación facial',
  FACE_CAMERA_LEARN: 'Aprendizaje desde la cámara',
  FACE_CAMERA_RETRACT: 'Retiro de aprendizaje de la cámara',
  FACE_DERIVED_GENERATE: 'Generación de versiones adicionales de tomas',
  EMAIL_CHANGE_REQUEST: 'Pedido de cambio de correo',
  EMAIL_CHANGE_CONFIRM: 'Confirmación de cambio de correo',
  EMAIL_CHANGE_CANCEL: 'Cancelación de cambio de correo',
}

function isAuditModule(value: string): value is AuditModule {
  return Object.prototype.hasOwnProperty.call(AUDIT_MODULE_LABELS, value)
}

function isAuditAction(value: string): value is AuditAction {
  return Object.prototype.hasOwnProperty.call(AUDIT_ACTION_LABELS, value)
}

/** Etiqueta en español; un valor desconocido (backend más nuevo) se muestra legible. */
export function getAuditModuleLabel(value: string): string {
  return isAuditModule(value) ? AUDIT_MODULE_LABELS[value] : value.replace(/_/g, ' ')
}

export function getAuditActionLabel(value: string): string {
  return isAuditAction(value) ? AUDIT_ACTION_LABELS[value] : value.replace(/_/g, ' ')
}

/**
 * Módulos con algún emisor hoy (verificado contra el backend). Es el respaldo si
 * `GET /audit/catalog` no responde: `MEDIAMTX` nunca tendría filas. Igual a `EMITTED_AUDIT_MODULES` del backend.
 */
export const EMITTED_AUDIT_MODULES: ReadonlyArray<AuditModule> = [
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
]

/**
 * Acciones con algún emisor hoy (verificado contra el backend). Es el respaldo si `GET /audit/catalog`
 * no responde: las otras 17 existen en el enum pero ninguna fila nueva las trae.
 */
export const EMITTED_AUDIT_ACTIONS: ReadonlyArray<AuditAction> = [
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
  AuditAction.VISIT_QR_VALIDATE,
  AuditAction.VISIT_CHECK_IN,
  AuditAction.VISIT_CHECK_OUT,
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
]

/** Agrupaciones del listado (`GET /audit?kind=`). */
export const AUDIT_KINDS = ['all', 'changes', 'gate', 'sessions', 'privacy'] as const
export type AuditKind = (typeof AUDIT_KINDS)[number]

export function isAuditKind(value: unknown): value is AuditKind {
  return typeof value === 'string' && (AUDIT_KINDS as ReadonlyArray<string>).includes(value)
}

/** Quien hizo la acción: solo estos tres campos llegan del servidor. */
export interface AuditActor {
  id: string
  name: string
  email: string
}

export interface AuditMetadata {
  /** La IP llega ya enmascarada para quien no es super administrador: se muestra tal cual. */
  ip?: string
  userAgent?: string
  requestId?: string
  endpoint?: string
  method?: string
  statusCode?: number
  duration?: number
}

export interface AuditLogRow {
  id: string
  organizationId: string | null
  module: AuditModule
  action: AuditAction
  /** `null`: el sistema, el módulo del portón o un intento fallido. */
  userId: string | null
  user: AuditActor | null
  /** Nombres de rol del actor; vacío si no hay actor. */
  actorRoles: string[]
  entityId: string | null
  entityType: string | null
  /** Texto legible de lo afectado ("Portón 1"); `null` en filas antiguas. Nunca lleva nombres de personas. */
  entityLabel: string | null
  oldValue: unknown
  newValue: unknown
  metadata: AuditMetadata | null
  description: string | null
  createdAt: string
  /** Solo para el super administrador; `null` = fila sin condominio. */
  organization?: { id: string; name: string } | null
}

export interface AuditPageMeta {
  total: number
  page: number
  limit: number
  totalPages: number
}

export interface AuditPage {
  data: AuditLogRow[]
  meta: AuditPageMeta
}

/** Filtros de `GET /audit`; `AuditStatsQuery` son los mismos sin paginación. */
export interface AuditListQuery {
  kind?: AuditKind
  includeReads?: boolean
  module?: string
  action?: string
  userId?: string
  organizationId?: string
  entityType?: string
  entityId?: string
  startDate?: string
  endDate?: string
  search?: string
  page?: number
  limit?: number
}

export type AuditStatsQuery = Omit<AuditListQuery, 'page' | 'limit'>

export interface AuditStats {
  totalLogs: number
  people: number
  manualOpenings: number
  /** Solo el super administrador lo recibe; para el resto es `null` y no se muestra. */
  failedLogins: number | null
  moduleStats: Array<{ module: string; count: number }>
  topUsers: Array<{ userId: string; name: string | null; email: string | null; count: number }>
}

export interface AuditPerson {
  id: string
  name: string
}

export interface AuditCatalog {
  kinds: AuditKind[]
  modules: Array<{ module: string; emitted: boolean }>
  actions: Array<{ action: string; emitted: boolean }>
  entityTypes: string[]
}
