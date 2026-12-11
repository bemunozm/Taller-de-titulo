/**
 * Permisos por defecto del sistema
 * Estructura: { name, description, module, action }
 * Nomenclatura: module.action
 */

export interface PermissionDefinition {
  name: string;
  description: string;
  module: string;
  action: string;
}

/**
 * Fase 4 · P5: ver los datos de TODO el condominio (no solo los de la familia
 * propia). Lo tienen Administrador, Conserje y Seguridad; el Residente no.
 * `GET /users` ya lo usa (sin él, el actor solo se ve a sí mismo); P5.C lo
 * extiende a visitas, vehículos, detecciones y familias.
 */
export const CONDOMINIUM_VIEW_ALL_PERMISSION = 'condominium.view-all';

/**
 * Fase 4 · P7.R (Ley 21.719, docs/modulos/privacidad-ley-21719.md §4):
 * ejercer la supresión u oposición de un titular (`POST /privacy/erasure`):
 * anonimizar de inmediato, en SU condominio, las visitas, sesiones,
 * detecciones y notificaciones de un RUT o patente, o a un usuario
 * deshabilitado. Lo tiene el Administrador (y el super-admin, que tiene todos).
 */
export const PRIVACY_MANAGE_PERMISSION = 'privacy.manage';

/**
 * Enrolamiento facial PROPIO (`/biometrics/me/*`): dar o revocar el
 * consentimiento biométrico y registrar o borrar las poses del propio rostro.
 * Residente, Administrador y Desarrollador (el Administrador debe tenerlo para
 * poder asignar el rol Residente: `RoleAssignmentPolicy`).
 */
export const BIOMETRICS_MANAGE_OWN_PERMISSION = 'biometrics.manage-own';

/**
 * Administración de la biometría del condominio (`/biometrics/users*`): ver
 * quién tiene consentimiento vigente y revocar y purgar a pedido de la
 * persona. Solo Administrador (y el super-admin, que tiene todos).
 */
export const BIOMETRICS_MANAGE_PERMISSION = 'biometrics.manage';

/**
 * Revisión de la identificación facial en sombra (`/biometrics/review/*`): ver
 * a quién propuso el sistema en cada paso peatonal, confirmar o descartar a
 * mano, y leer las métricas y los rostros duplicados entre cuentas. Solo
 * Administrador (y el super-admin, que tiene todos). El Conserje NO lo tiene:
 * el resultado de la identificación no llega a quien opera el acceso.
 */
export const BIOMETRICS_REVIEW_PERMISSION = 'biometrics.review';

/**
 * Participar en el piloto del registro del rostro. Solo pesa cuando
 * `FACE_ENROLLMENT_PILOT_ONLY` está encendido: entonces únicamente las cuentas
 * con este permiso pueden dar consentimiento y subir poses. NO lo trae ningún
 * rol de sistema (los roles de sistema son inmutables por la API): se entrega
 * con un rol personalizado. El Super Administrador lo recibe como todos los
 * permisos que existen.
 */
export const BIOMETRICS_PILOT_PERMISSION = 'biometrics.pilot';

/**
 * Apertura manual del portón o la puerta peatonal desde la web
 * (`POST /access/manual-open`). Super Administrador (todos los permisos),
 * Administrador y Conserje; el Residente no.
 */
export const MANUAL_OPEN_PERMISSION = 'access.manual-open';

/**
 * Recibir los avisos operativos de portería (vehículo esperando respuesta,
 * vehículo no autorizado, portón que no abrió, alertas del Guardián...). Es el
 * criterio de destinatarios 'personal de portería' del catálogo de avisos
 * (carpeta `notifications/catalog`). No existe otro permiso que distinga al Conserje
 * del Administrador (el Administrador tiene todo lo del Conserje), por eso es
 * un permiso propio: el super-admin puede dárselo a un rol personalizado.
 */
export const NOTIFICATIONS_RECEIVE_GATE_PERMISSION =
  'notifications.receive-gate';

/**
 * Recibir los avisos de administración (vehículo de residente sin propietario,
 * portón abierto a mano, cámara caída, alertas del Guardián...). Criterio de
 * destinatarios 'administración' del catálogo de avisos. NO da acceso a nada
 * más (ver los nombres de los demás destinatarios de un aviso depende de
 * `users.read`, el criterio de administración que ya existía).
 */
export const NOTIFICATIONS_RECEIVE_ADMIN_PERMISSION =
  'notifications.receive-admin';

/**
 * Quién puede ver los NOMBRES de las demás personas que recibieron un aviso
 * (`GET /notifications/:id`, `alsoReceivedBy.people`): quien ya puede ver a los
 * usuarios del condominio. Sin él solo se informa cuántas.
 */
export const NOTIFICATION_RECIPIENTS_VIEW_PERMISSION = 'users.read';

/**
 * Permiso de AUDIENCIA exento de las reglas de no-escalamiento de roles
 * (`RoleAssignmentPolicy`): SOLO `receive-gate`. Sin la excepción el
 * Administrador no podría asignar el rol Conserje (tiene `receive-gate`, que el
 * Administrador no tiene a propósito: no recibe los avisos de portería).
 * `receive-admin` NO está exento: un rol que no lo tiene no puede dar a otros
 * los avisos de administración.
 */
const AUDIENCE_PERMISSION_NAMES: ReadonlySet<string> = new Set([
  NOTIFICATIONS_RECEIVE_GATE_PERMISSION,
]);

export function isAudiencePermission(name: string): boolean {
  return AUDIENCE_PERMISSION_NAMES.has(name);
}

/** Prefijo de los permisos exclusivos de la plataforma (super-admin). */
export const PLATFORM_PERMISSION_PREFIX = 'platform.';

/** Módulo de los permisos exclusivos de la plataforma. */
export const PLATFORM_PERMISSION_MODULE = 'platform';

/** Permiso mínimo que hace falta para decidir si es de plataforma. */
export interface PlatformPermissionCandidate {
  name: string;
  module?: string | null;
}

/**
 * ¿Es un permiso exclusivo de la plataforma? Sí si su módulo es `platform` o
 * su nombre empieza por `platform.`, sin distinguir mayúsculas ni espacios
 * (`module` es texto libre: un permiso mal sembrado no debe escapar al veto).
 * Única definición: la usan `RolesService` (veto al armar un rol) y
 * `RoleAssignmentPolicy` (veto al asignarlo).
 */
export function isPlatformPermission(
  permission: PlatformPermissionCandidate,
): boolean {
  const module = (permission.module ?? '').trim().toLowerCase();
  const name = permission.name.trim().toLowerCase();
  return (
    module === PLATFORM_PERMISSION_MODULE ||
    name.startsWith(PLATFORM_PERMISSION_PREFIX)
  );
}

export const DEFAULT_PERMISSIONS: PermissionDefinition[] = [
  // ============================================
  // CONTROL DE ACCESO: apertura manual de portón/puerta
  // ============================================
  {
    name: MANUAL_OPEN_PERMISSION,
    description: 'Abrir manualmente el portón o la puerta peatonal',
    module: 'access',
    action: 'manual-open',
  },

  // ============================================
  // AUTENTICACIÓN
  // NOTA: la mayoría de rutas de auth (registro/login/recuperación) son
  // PÚBLICAS por diseño, y las de perfil solo requieren AuthGuard (cualquier
  // usuario autenticado) — no necesitan permiso granular. La EXCEPCIÓN es la
  // gestión de credenciales de máquina (API keys de servicio, tarea #18,
  // docs/modulos/auth-multitenant.md §10.3), que sí es sensible y admin-only.
  // ============================================
  {
    name: 'auth.manage-service-tokens',
    description: 'Generar API keys de servicio para credenciales de máquina',
    module: 'auth',
    action: 'manage-service-tokens',
  },

  // ============================================
  // PLATAFORMA / MULTI-TENANT (tarea #19, doc §7b)
  // Exclusivo de la plataforma (Super Administrador) — crear condominios
  // (organization de better-auth) y sus administradores. NO se asigna a
  // "Administrador" (ese rol está acotado a SU condominio).
  // ============================================
  {
    name: 'platform.manage-organizations',
    description: 'Crear condominios (organizaciones) y su administrador',
    module: 'platform',
    action: 'manage-organizations',
  },
  // Fase 1, Bloque A1.1 (docs/modulos/agente-cerebro.md §7/§11 — H1): provisionar
  // hubs físicos (secret propio + organizationId) — mismo criterio exclusivo
  // de plataforma que 'platform.manage-organizations'. Desde la P5,
  // DataInitializationService sincroniza al arrancar los roles de sistema con
  // su definición (un permiso nuevo llega solo a los roles ya sembrados).
  {
    name: 'platform.manage-hubs',
    description: 'Provisionar y gestionar hubs físicos (citófono)',
    module: 'platform',
    action: 'manage-hubs',
  },

  // ============================================
  // CONDOMINIO (Fase 4 · P5): alcance de lectura dentro del condominio
  // ============================================
  {
    name: CONDOMINIUM_VIEW_ALL_PERMISSION,
    description: 'Ver datos de todo el condominio',
    module: 'condominium',
    action: 'view-all',
  },

  // ============================================
  // GESTIÓN DE USUARIOS
  // ============================================
  {
    name: 'users.create',
    description: 'Crear usuarios',
    module: 'users',
    action: 'create',
  },
  {
    name: 'users.read',
    description: 'Ver usuarios',
    module: 'users',
    action: 'read',
  },
  {
    name: 'users.update',
    description: 'Actualizar usuarios',
    module: 'users',
    action: 'update',
  },
  {
    name: 'users.delete',
    description: 'Eliminar usuarios',
    module: 'users',
    action: 'delete',
  },
  {
    name: 'users.profile',
    description: 'Ver perfil propio',
    module: 'users',
    action: 'profile',
  },
  {
    name: 'users.update-profile',
    description: 'Actualizar perfil propio',
    module: 'users',
    action: 'update-profile',
  },
  {
    name: 'users.change-password',
    description: 'Cambiar contraseña propia',
    module: 'users',
    action: 'change-password',
  },

  // ============================================
  // GESTIÓN DE ROLES
  // ============================================
  {
    name: 'roles.create',
    description: 'Crear roles',
    module: 'roles',
    action: 'create',
  },
  {
    name: 'roles.read',
    description: 'Ver roles',
    module: 'roles',
    action: 'read',
  },
  {
    name: 'roles.update',
    description: 'Actualizar roles',
    module: 'roles',
    action: 'update',
  },
  {
    name: 'roles.delete',
    description: 'Eliminar roles',
    module: 'roles',
    action: 'delete',
  },
  {
    name: 'roles.assign-permissions',
    description: 'Asignar permisos a roles',
    module: 'roles',
    action: 'assign-permissions',
  },

  // ============================================
  // GESTIÓN DE PERMISOS
  // ============================================
  {
    name: 'permissions.create',
    description: 'Crear permisos',
    module: 'permissions',
    action: 'create',
  },
  {
    name: 'permissions.read',
    description: 'Ver permisos',
    module: 'permissions',
    action: 'read',
  },
  {
    name: 'permissions.update',
    description: 'Actualizar permisos',
    module: 'permissions',
    action: 'update',
  },
  {
    name: 'permissions.delete',
    description: 'Eliminar permisos',
    module: 'permissions',
    action: 'delete',
  },

  // ============================================
  // GESTIÓN DE FAMILIAS
  // ============================================
  {
    name: 'families.create',
    description: 'Crear familias',
    module: 'families',
    action: 'create',
  },
  {
    name: 'families.read',
    description: 'Ver familias',
    module: 'families',
    action: 'read',
  },
  {
    name: 'families.update',
    description: 'Actualizar familias',
    module: 'families',
    action: 'update',
  },
  {
    name: 'families.delete',
    description: 'Eliminar familias',
    module: 'families',
    action: 'delete',
  },
  {
    name: 'families.add-member',
    description: 'Agregar miembros a familia',
    module: 'families',
    action: 'add-member',
  },
  {
    name: 'families.remove-member',
    description: 'Remover miembros de familia',
    module: 'families',
    action: 'remove-member',
  },
  {
    name: 'families.invite-own-member',
    description:
      'Solicitar sumar a un familiar a la propia familia (solo el titular del hogar; un administrador aprueba la solicitud)',
    module: 'families',
    action: 'invite-own-member',
  },

  // ============================================
  // GESTIÓN DE UNIDADES (Departamentos, Casas, etc.)
  // ============================================
  {
    name: 'units.create',
    description: 'Crear unidades',
    module: 'units',
    action: 'create',
  },
  {
    name: 'units.read',
    description: 'Ver unidades',
    module: 'units',
    action: 'read',
  },
  {
    name: 'units.update',
    description: 'Actualizar unidades',
    module: 'units',
    action: 'update',
  },
  {
    name: 'units.delete',
    description: 'Eliminar unidades',
    module: 'units',
    action: 'delete',
  },
  {
    name: 'units.view-stats',
    description: 'Ver estadísticas de unidades',
    module: 'units',
    action: 'view-stats',
  },
  {
    name: 'units.view-available',
    description: 'Ver unidades disponibles',
    module: 'units',
    action: 'view-available',
  },
  {
    name: 'units.search',
    description: 'Buscar unidades',
    module: 'units',
    action: 'search',
  },

  // ============================================
  // GESTIÓN DE VEHÍCULOS
  // ============================================
  {
    name: 'vehicles.create',
    description: 'Registrar vehículos',
    module: 'vehicles',
    action: 'create',
  },
  {
    name: 'vehicles.read',
    description: 'Ver vehículos',
    module: 'vehicles',
    action: 'read',
  },
  {
    name: 'vehicles.update',
    description: 'Actualizar vehículos',
    module: 'vehicles',
    action: 'update',
  },
  {
    name: 'vehicles.delete',
    description: 'Eliminar vehículos',
    module: 'vehicles',
    action: 'delete',
  },

  // ============================================
  // GESTIÓN DE VISITAS
  // ============================================
  {
    name: 'visits.create',
    description: 'Crear visitas',
    module: 'visits',
    action: 'create',
  },
  {
    name: 'visits.read',
    description: 'Ver visitas',
    module: 'visits',
    action: 'read',
  },
  {
    name: 'visits.update',
    description: 'Actualizar visitas',
    module: 'visits',
    action: 'update',
  },
  {
    name: 'visits.delete',
    description: 'Eliminar visitas',
    module: 'visits',
    action: 'delete',
  },
  {
    name: 'visits.approve',
    description: 'Aprobar visitas',
    module: 'visits',
    action: 'approve',
  },
  {
    name: 'visits.reject',
    description: 'Rechazar visitas',
    module: 'visits',
    action: 'reject',
  },
  {
    name: 'visits.check-in',
    description: 'Registrar entrada de visita',
    module: 'visits',
    action: 'check-in',
  },
  {
    name: 'visits.check-out',
    description: 'Registrar salida de visita',
    module: 'visits',
    action: 'check-out',
  },
  {
    name: 'visits.validate-qr',
    description: 'Validar código QR de visita',
    module: 'visits',
    action: 'validate-qr',
  },

  // ============================================
  // GESTIÓN DE CÁMARAS
  // ============================================
  {
    name: 'cameras.create',
    description: 'Registrar cámaras',
    module: 'cameras',
    action: 'create',
  },
  {
    name: 'cameras.read',
    description: 'Ver cámaras',
    module: 'cameras',
    action: 'read',
  },
  {
    name: 'cameras.update',
    description: 'Actualizar cámaras',
    module: 'cameras',
    action: 'update',
  },
  {
    name: 'cameras.delete',
    description: 'Eliminar cámaras',
    module: 'cameras',
    action: 'delete',
  },
  {
    name: 'cameras.enable-ia',
    description: 'Habilitar/deshabilitar IA en cámara',
    module: 'cameras',
    action: 'enable-ia',
  },
  {
    name: 'cameras.view-stream',
    description: 'Ver transmisión de cámara',
    module: 'cameras',
    action: 'view-stream',
  },

  // ============================================
  // GESTIÓN DE TRANSMISIONES (STREAMS)
  // ============================================
  {
    name: 'streams.read',
    description: 'Ver transmisiones',
    module: 'streams',
    action: 'read',
  },
  {
    name: 'streams.create',
    description: 'Crear transmisiones',
    module: 'streams',
    action: 'create',
  },
  {
    name: 'streams.delete',
    description: 'Eliminar transmisiones',
    module: 'streams',
    action: 'delete',
  },

  // ============================================
  // GESTIÓN DE DETECCIONES
  // ============================================
  {
    name: 'detections.create',
    description: 'Registrar detecciones',
    module: 'detections',
    action: 'create',
  },
  {
    name: 'detections.read',
    description: 'Ver detecciones',
    module: 'detections',
    action: 'read',
  },
  {
    name: 'detections.update',
    description: 'Actualizar detecciones',
    module: 'detections',
    action: 'update',
  },
  {
    name: 'detections.delete',
    description: 'Eliminar detecciones',
    module: 'detections',
    action: 'delete',
  },
  {
    name: 'detections.approve',
    description: 'Aprobar detecciones pendientes',
    module: 'detections',
    action: 'approve',
  },
  {
    name: 'detections.list-pending',
    description: 'Listar detecciones pendientes',
    module: 'detections',
    action: 'list-pending',
  },
  {
    name: 'detections.check-status',
    description: 'Verificar estado de detecciones',
    module: 'detections',
    action: 'check-status',
  },
  {
    name: 'anomalies.resolve',
    description:
      'Revisar y resolver anomalías del Guardián (revisada, descartada, falsa alarma)',
    module: 'anomalies',
    action: 'resolve',
  },

  // ============================================
  // GESTIÓN DE NOTIFICACIONES
  // ============================================
  {
    name: 'notifications.read',
    description: 'Ver notificaciones',
    module: 'notifications',
    action: 'read',
  },
  {
    name: 'notifications.create',
    description: 'Enviar notificaciones',
    module: 'notifications',
    action: 'create',
  },
  {
    name: 'notifications.mark-read',
    description: 'Marcar notificación como leída',
    module: 'notifications',
    action: 'mark-read',
  },
  {
    name: 'notifications.delete',
    description: 'Eliminar notificaciones',
    module: 'notifications',
    action: 'delete',
  },
  {
    name: NOTIFICATIONS_RECEIVE_GATE_PERMISSION,
    description: 'Recibir los avisos operativos de portería',
    module: 'notifications',
    action: 'receive-gate',
  },
  {
    name: NOTIFICATIONS_RECEIVE_ADMIN_PERMISSION,
    description: 'Recibir los avisos de administración del condominio',
    module: 'notifications',
    action: 'receive-admin',
  },

  // ============================================
  // CONSERJE DIGITAL
  // ============================================
  {
    name: 'digital-concierge.access',
    description: 'Acceder a conserjería digital',
    module: 'digital-concierge',
    action: 'access',
  },
  {
    name: 'digital-concierge.manage',
    description: 'Gestionar conserjería digital',
    module: 'digital-concierge',
    action: 'manage',
  },

  // ============================================
  // GESTIÓN DE TOKENS
  // ============================================
  {
    name: 'tokens.create',
    description: 'Crear tokens',
    module: 'tokens',
    action: 'create',
  },
  {
    name: 'tokens.read',
    description: 'Ver tokens',
    module: 'tokens',
    action: 'read',
  },
  {
    name: 'tokens.update',
    description: 'Actualizar tokens',
    module: 'tokens',
    action: 'update',
  },
  {
    name: 'tokens.delete',
    description: 'Eliminar tokens',
    module: 'tokens',
    action: 'delete',
  },
  {
    name: 'tokens.cleanup',
    description: 'Limpiar tokens expirados',
    module: 'tokens',
    action: 'cleanup',
  },

  // ============================================
  // WORKERS (Sistema de tareas)
  // ============================================
  {
    name: 'workers.read',
    description: 'Ver estado de workers',
    module: 'workers',
    action: 'read',
  },
  {
    name: 'workers.manage',
    description: 'Gestionar workers',
    module: 'workers',
    action: 'manage',
  },

  // ============================================
  // MEDIAMTX (Sistema de streaming)
  // ============================================
  {
    name: 'mediamtx.read',
    description: 'Ver configuración MediaMTX',
    module: 'mediamtx',
    action: 'read',
  },
  {
    name: 'mediamtx.update',
    description: 'Actualizar configuración MediaMTX',
    module: 'mediamtx',
    action: 'update',
  },

  // ============================================
  // PANEL ADMINISTRATIVO
  // ============================================
  {
    name: 'admin.dashboard',
    description: 'Acceder al panel administrativo',
    module: 'admin',
    action: 'dashboard',
  },
  {
    name: 'admin.reports',
    description: 'Ver reportes del sistema',
    module: 'admin',
    action: 'reports',
  },
  {
    name: 'admin.settings',
    description: 'Configurar sistema',
    module: 'admin',
    action: 'settings',
  },
  {
    name: 'admin.logs',
    description: 'Ver registros del sistema',
    module: 'admin',
    action: 'logs',
  },

  // ============================================
  // AUDITORÍA
  // ============================================
  {
    name: 'audit.read',
    description: 'Ver registros de auditoría',
    module: 'audit',
    action: 'read',
  },

  // ============================================
  // LOGS DEL SISTEMA (de plataforma: solo el super-admin los lee, P5)
  // ============================================
  {
    name: 'logs.read',
    description: 'Ver logs de comunicación entre servicios',
    module: 'logs',
    action: 'read',
  },

  // ============================================
  // PRIVACIDAD (Fase 4 · P7.R, Ley 21.719)
  // ============================================
  {
    name: PRIVACY_MANAGE_PERMISSION,
    description:
      'Ejercer derechos de los titulares: suprimir o anonimizar datos personales del condominio',
    module: 'privacy',
    action: 'manage',
  },

  // ============================================
  // BIOMETRÍA (enrolamiento facial del residente)
  // ============================================
  {
    name: BIOMETRICS_MANAGE_OWN_PERMISSION,
    description:
      'Dar o revocar el consentimiento biométrico propio y registrar o borrar las poses del propio rostro',
    module: 'biometrics',
    action: 'manage-own',
  },
  {
    name: BIOMETRICS_MANAGE_PERMISSION,
    description:
      'Ver quién tiene consentimiento biométrico vigente en el condominio y revocarlo y purgarlo a pedido de la persona',
    module: 'biometrics',
    action: 'manage',
  },
  {
    name: BIOMETRICS_REVIEW_PERMISSION,
    description:
      'Revisar la identificación facial en sombra: ver a quién propuso el sistema en cada paso peatonal, confirmarlo o descartarlo a mano, y ver las métricas y los rostros duplicados entre cuentas',
    module: 'biometrics',
    action: 'review',
  },
  {
    name: BIOMETRICS_PILOT_PERMISSION,
    description:
      'Participar en el piloto de reconocimiento facial (registrar el propio rostro mientras el piloto está restringido)',
    module: 'biometrics',
    action: 'pilot',
  },
];

/** Nombres de los permisos de sistema: no se renombran ni se borran por la API (P5). */
export const SYSTEM_PERMISSION_NAMES: ReadonlySet<string> = new Set(
  DEFAULT_PERMISSIONS.map((permission) => permission.name),
);

export function isSystemPermissionName(name: string): boolean {
  return SYSTEM_PERMISSION_NAMES.has(name);
}
