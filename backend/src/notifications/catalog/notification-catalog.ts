import {
  NOTIFICATIONS_RECEIVE_ADMIN_PERMISSION,
  NOTIFICATIONS_RECEIVE_GATE_PERMISSION,
} from '../../common/constants/default-permissions.constant';
import {
  NotificationPriority,
  NotificationType,
} from '../entities/notification.entity';

/**
 * Catálogo de avisos de Vigilia: FUENTE ÚNICA (en código) de qué avisa el
 * sistema, a quién, con qué urgencia y por qué canal. Lo expone
 * `GET /notifications/preferences` (filtrado por lo que le corresponde a cada
 * usuario) y lo consume la tubería de entrega (`NotificationsService.notify`).
 *
 * Los valores por defecto de cada canal son los del tablero aprobado
 * (`NotiMatriz`). Agregar un aviso nuevo = agregar una entrada aquí; ver
 * `README.md` de este módulo.
 */

export const NOTIFICATION_TOPICS = [
  'visits',
  'vehicles-gate',
  'security',
  'account',
  'system',
] as const;
export type NotificationTopic = (typeof NOTIFICATION_TOPICS)[number];

/** Títulos de los temas (pantalla de preferencias y centro de avisos). */
export const NOTIFICATION_TOPIC_LABELS: Readonly<
  Record<NotificationTopic, string>
> = {
  visits: 'Visitas',
  'vehicles-gate': 'Vehículos y portón',
  security: 'Seguridad',
  account: 'Cuenta',
  system: 'Sistema',
};

export const NOTIFICATION_URGENCIES = [
  'needs-response',
  'important',
  'info',
] as const;
/**
 * `needs-response`: hay que decidir ahora; `important`: conviene verlo pronto;
 * `info`: es para saber.
 */
export type NotificationUrgency = (typeof NOTIFICATION_URGENCIES)[number];

/**
 * Valor de fábrica del canal "dentro de Vigilia": `always` no se puede apagar,
 * `on` viene prendido, `off` viene apagado.
 */
export type InAppDefault = 'always' | 'on' | 'off';

/**
 * Valor de fábrica del canal "con la app cerrada": `on` viene prendido,
 * `optional` viene apagado y cada quien lo puede prender, `none` no se envía
 * nunca por este canal.
 */
export type PushDefault = 'on' | 'optional' | 'none';

/**
 * Regla declarativa de destinatarios. Se resuelven por PERMISO (nunca por
 * nombre de rol) y siempre dentro de UN condominio; el contexto del aviso
 * (`RecipientContext`) aporta los puntos de anclaje.
 *
 *  - `host`: quien registró la visita (`hostId`).
 *  - `host-family`: la familia de quien registró la visita (incluye a quien la
 *    registró).
 *  - `family`: los miembros de la familia `familyId`.
 *  - `explicit`: las personas que el emisor indica en `userIds` (la persona
 *    afectada, el propietario, los residentes que eligió el conserje digital);
 *    el resolvedor igual exige que sean activas y del condominio.
 *  - `gate-staff`: personal de portería = usuarios activos del condominio con
 *    `notifications.receive-gate`.
 *  - `administration`: administración = usuarios activos del condominio con
 *    `notifications.receive-admin`.
 *  - `super-admin`: super administradores de la plataforma (sin condominio).
 */
export type RecipientRule =
  | 'host'
  | 'host-family'
  | 'family'
  | 'explicit'
  | 'gate-staff'
  | 'administration'
  /** Quienes pueden crear cuentas (`users.create`): aprueban las solicitudes de invitación. */
  | 'user-managers'
  | 'super-admin';

/** Permiso del super administrador (exclusivo de la plataforma, prefijo `platform.`). */
export const SUPER_ADMIN_PERMISSION = 'platform.manage-organizations';

/** Permiso que habilita crear cuentas (y por tanto aprobar solicitudes de invitación). */
export const USERS_CREATE_PERMISSION = 'users.create';

/** Permiso que califica a cada regla basada en permisos. */
export const RULE_PERMISSIONS: Readonly<
  Partial<Record<RecipientRule, string>>
> = {
  'gate-staff': NOTIFICATIONS_RECEIVE_GATE_PERMISSION,
  administration: NOTIFICATIONS_RECEIVE_ADMIN_PERMISSION,
  'user-managers': USERS_CREATE_PERMISSION,
  'super-admin': SUPER_ADMIN_PERMISSION,
};

/** Ruta interna de la app a la que lleva el aviso. */
export interface NotificationRoute {
  /** Con marcadores `:param` (solo `[A-Za-z]`). */
  readonly template: string;
  /** Ruta si falta algún parámetro del `template`. */
  readonly fallback: string | null;
}

/** Texto GENÉRICO del aviso con la app cerrada: sin patentes, nombres, RUT, teléfonos ni unidad. */
export interface PushCopy {
  readonly title: string;
  readonly body: string;
}

export const NOTIFICATION_EVENT_KEYS = [
  'visit.created',
  'visit.arrived',
  'visit.left',
  'visit.cancelled',
  'visit.expiring',
  'visit.expired',
  'visit.completed',
  'visit.vehicle-detected',
  'intercom.call',
  'intercom.missed',
  'vehicle.pending',
  'vehicle.pending-expired',
  'vehicle.unauthorized',
  'vehicle.resident-without-owner',
  'vehicle.changed',
  'plate.read-allowed',
  'gate.manual-open',
  'gate.not-opened',
  'guardian.alert',
  'camera.down',
  'gate-module.offline',
  'kiosk.codes-blocked',
  'agent.action-pending',
  'agent.action-resolved',
  'account.changed',
  'family.member-changed',
  'household-invitation.requested',
  'household-invitation.decided',
  'system.errors',
  'system.test',
] as const;
export type NotificationEventKey = (typeof NOTIFICATION_EVENT_KEYS)[number];

export interface NotificationEventDefinition {
  readonly key: NotificationEventKey;
  readonly topic: NotificationTopic;
  readonly urgency: NotificationUrgency;
  /** Nombre del aviso en la pantalla de preferencias. */
  readonly label: string;
  /** Una frase que explica cuándo llega. */
  readonly description: string;
  /** Título por defecto dentro de Vigilia (el emisor puede dar uno más preciso). */
  readonly title: string;
  readonly recipients: readonly RecipientRule[];
  readonly inApp: InAppDefault;
  readonly push: PushDefault;
  /** Texto genérico con la app cerrada; `null` cuando `push` es `none`. */
  readonly pushCopy: PushCopy | null;
  /**
   * El emisor puede dar el texto con la app cerrada (`NotifyInput.pushCopy`)
   * en lugar de `pushCopy`, que queda de respaldo. Solo eventos cuyo texto
   * necesita el dato para decidir rápido y que el producto aceptó mostrar en
   * la pantalla bloqueada (`intercom.call`: el nombre que dio la visita y
   * si viene en vehículo; nunca RUT, patente, teléfono ni la unidad).
   */
  readonly senderPushCopy?: boolean;
  /** Vida máxima del aviso con la app cerrada (segundos); se acorta si la espera vence antes. */
  readonly pushTtlSeconds: number;
  /**
   * Permisos de los que basta UNO para que el aviso le corresponda a un
   * usuario (visible en sus preferencias). Lista vacía: le corresponde a todos
   * los usuarios con condominio.
   */
  readonly appliesTo: readonly string[];
  /** Tipo legado del enum de Postgres (el frontend actual lo usa). */
  readonly legacyType: NotificationType;
  readonly route: NotificationRoute | null;
  /** No aparece en preferencias (avisos de prueba). */
  readonly hidden?: boolean;
}

const MINUTE = 60;
const HOUR = 60 * MINUTE;

/** TTL con la app cerrada: lo que pide respuesta caduca rápido, lo informativo dura horas. */
const TTL_NEEDS_RESPONSE = 2 * MINUTE;
/**
 * Visita esperando por el conserje: el residente puede aprobarla mientras la
 * solicitud siga vigente (también después de que cuelgue la llamada), así que
 * el aviso vive un poco más que el resto de los que piden respuesta. Igual se
 * acorta a lo que le queda a la solicitud.
 */
const TTL_INTERCOM_CALL = 5 * MINUTE;
const TTL_IMPORTANT = HOUR;
const TTL_INFO = 6 * HOUR;

const VISITS_READ = 'visits.read';

export const NOTIFICATION_CATALOG: Readonly<
  Record<NotificationEventKey, NotificationEventDefinition>
> = {
  // ------------------------------------------------------------------ Visitas
  'visit.created': {
    key: 'visit.created',
    topic: 'visits',
    urgency: 'info',
    label: 'Visita registrada',
    description:
      'Se registró o aprobó una visita a nombre tuyo o de tu familia.',
    title: 'Visita registrada',
    recipients: ['host', 'host-family'],
    inApp: 'on',
    push: 'none',
    pushCopy: null,
    pushTtlSeconds: TTL_INFO,
    appliesTo: [VISITS_READ],
    legacyType: NotificationType.VISIT_APPROVED,
    route: { template: '/visits?visit=:visitId', fallback: '/visits' },
  },
  'visit.arrived': {
    key: 'visit.arrived',
    topic: 'visits',
    urgency: 'important',
    label: 'Llegó una visita',
    description:
      'Llegó una visita que registró alguien de tu familia (los conserjes también lo reciben).',
    title: 'Llegó la visita',
    recipients: ['host', 'host-family', 'gate-staff'],
    inApp: 'on',
    push: 'on',
    pushCopy: {
      title: 'Llegó una visita',
      body: 'Abre Vigilia para ver quién llegó.',
    },
    pushTtlSeconds: TTL_IMPORTANT,
    appliesTo: [VISITS_READ, NOTIFICATIONS_RECEIVE_GATE_PERMISSION],
    legacyType: NotificationType.VISIT_CHECK_IN,
    route: { template: '/visits?visit=:visitId', fallback: '/visits' },
  },
  'visit.left': {
    key: 'visit.left',
    topic: 'visits',
    urgency: 'info',
    label: 'Salió una visita',
    description: 'Una visita registrada por tu familia salió del condominio.',
    title: 'Se retiró la visita',
    recipients: ['host', 'host-family'],
    inApp: 'on',
    push: 'none',
    pushCopy: null,
    pushTtlSeconds: TTL_INFO,
    appliesTo: [VISITS_READ],
    legacyType: NotificationType.VISIT_CHECK_OUT,
    route: { template: '/visits?visit=:visitId', fallback: '/visits' },
  },
  'visit.cancelled': {
    key: 'visit.cancelled',
    topic: 'visits',
    urgency: 'info',
    label: 'Visita cancelada o rechazada',
    description:
      'Se canceló o se rechazó una visita (los conserjes también lo reciben).',
    title: 'Visita cancelada',
    recipients: ['host', 'gate-staff'],
    inApp: 'on',
    push: 'none',
    pushCopy: null,
    pushTtlSeconds: TTL_INFO,
    appliesTo: [VISITS_READ, NOTIFICATIONS_RECEIVE_GATE_PERMISSION],
    legacyType: NotificationType.VISIT_REJECTED,
    route: { template: '/visits?visit=:visitId', fallback: '/visits' },
  },
  'visit.expiring': {
    key: 'visit.expiring',
    topic: 'visits',
    urgency: 'info',
    label: 'Visita por vencer',
    description: 'Una visita tuya vence en una o dos horas.',
    title: 'Visita por vencer',
    recipients: ['host'],
    inApp: 'on',
    push: 'none',
    pushCopy: null,
    pushTtlSeconds: TTL_INFO,
    appliesTo: [VISITS_READ],
    legacyType: NotificationType.VISIT_EXPIRING_SOON,
    route: { template: '/visits?visit=:visitId', fallback: '/visits' },
  },
  'visit.expired': {
    key: 'visit.expired',
    topic: 'visits',
    urgency: 'info',
    label: 'Visita vencida',
    description: 'Una visita tuya venció sin que llegara.',
    title: 'Visita vencida',
    recipients: ['host'],
    inApp: 'on',
    push: 'none',
    pushCopy: null,
    pushTtlSeconds: TTL_INFO,
    appliesTo: [VISITS_READ],
    legacyType: NotificationType.VISIT_EXPIRED,
    route: { template: '/visits?visit=:visitId', fallback: '/visits' },
  },
  'visit.completed': {
    key: 'visit.completed',
    topic: 'visits',
    urgency: 'info',
    label: 'Visita finalizada',
    description: 'Una visita tuya usó todos sus ingresos o terminó su período.',
    title: 'Visita finalizada',
    recipients: ['host'],
    inApp: 'on',
    push: 'none',
    pushCopy: null,
    pushTtlSeconds: TTL_INFO,
    appliesTo: [VISITS_READ],
    legacyType: NotificationType.VISIT_COMPLETED,
    route: { template: '/visits?visit=:visitId', fallback: '/visits' },
  },
  'visit.vehicle-detected': {
    key: 'visit.vehicle-detected',
    topic: 'visits',
    urgency: 'info',
    label: 'Vehículo de tu visita en el portón',
    description:
      'La cámara del portón leyó el vehículo de una visita tuya (entrada o salida).',
    title: 'Vehículo de tu visita detectado',
    recipients: ['host'],
    inApp: 'on',
    push: 'none',
    pushCopy: null,
    pushTtlSeconds: TTL_INFO,
    appliesTo: [VISITS_READ],
    legacyType: NotificationType.VEHICLE_DETECTED,
    route: { template: '/visits', fallback: '/visits' },
  },
  'intercom.call': {
    key: 'intercom.call',
    topic: 'visits',
    urgency: 'needs-response',
    label: 'Llaman del citófono',
    description:
      'Alguien llama desde la portería y hay que aprobar o rechazar su ingreso (la espera dura lo mismo que la solicitud de visita).',
    title: 'Visitante en portería',
    recipients: ['explicit'],
    inApp: 'always',
    push: 'on',
    // Respaldo: el conserje manda el texto con el nombre de la visita y el
    // canal (`buildIntercomCallPushCopy`).
    pushCopy: {
      title: 'Visita esperando en la entrada',
      body: 'Una visita quiere ingresar. Toca para aprobar o rechazar.',
    },
    senderPushCopy: true,
    pushTtlSeconds: TTL_INTERCOM_CALL,
    appliesTo: [VISITS_READ],
    legacyType: NotificationType.VISITOR_ARRIVAL,
    route: {
      template: '/notifications?item=:notificationId',
      fallback: '/notifications',
    },
  },
  'intercom.missed': {
    key: 'intercom.missed',
    topic: 'visits',
    urgency: 'info',
    label: 'Llamada del citófono sin atender',
    description: 'Nadie respondió una llamada del citófono a tu casa.',
    title: 'Llamada del citófono sin atender',
    recipients: ['explicit', 'gate-staff'],
    inApp: 'on',
    push: 'none',
    pushCopy: null,
    pushTtlSeconds: TTL_INFO,
    appliesTo: [VISITS_READ, NOTIFICATIONS_RECEIVE_GATE_PERMISSION],
    legacyType: NotificationType.SYSTEM_ALERT,
    route: { template: '/visits', fallback: '/visits' },
  },

  // ------------------------------------------------------- Vehículos y portón
  'vehicle.pending': {
    key: 'vehicle.pending',
    topic: 'vehicles-gate',
    urgency: 'needs-response',
    label: 'Vehículo esperando respuesta',
    description:
      'Un vehículo espera en el portón y hay que decidir si entra. Si la espera vence, el aviso ya no se muestra.',
    title: 'Vehículo esperando respuesta',
    recipients: ['gate-staff'],
    inApp: 'always',
    push: 'on',
    pushCopy: {
      title: 'Hay un vehículo esperando en el portón',
      body: 'Abre Vigilia para decidir si entra.',
    },
    pushTtlSeconds: TTL_NEEDS_RESPONSE,
    appliesTo: [NOTIFICATIONS_RECEIVE_GATE_PERMISSION],
    legacyType: NotificationType.UNKNOWN_VEHICLE,
    route: { template: '/traceability/:attemptId', fallback: '/traceability' },
  },
  'vehicle.pending-expired': {
    key: 'vehicle.pending-expired',
    topic: 'vehicles-gate',
    urgency: 'important',
    label: 'Espera vencida sin respuesta',
    description: 'Un vehículo esperó en el portón y nadie respondió a tiempo.',
    title: 'Venció la espera de un vehículo',
    recipients: ['gate-staff', 'administration'],
    inApp: 'on',
    push: 'optional',
    pushCopy: {
      title: 'Venció la espera de un vehículo',
      body: 'Nadie respondió a tiempo. Abre Vigilia para revisarlo.',
    },
    pushTtlSeconds: TTL_IMPORTANT,
    appliesTo: [
      NOTIFICATIONS_RECEIVE_GATE_PERMISSION,
      NOTIFICATIONS_RECEIVE_ADMIN_PERMISSION,
    ],
    legacyType: NotificationType.SYSTEM_ALERT,
    route: { template: '/traceability/:attemptId', fallback: '/traceability' },
  },
  'vehicle.unauthorized': {
    key: 'vehicle.unauthorized',
    topic: 'vehicles-gate',
    urgency: 'important',
    label: 'Vehículo no autorizado',
    description: 'Un vehículo sin autorización intentó entrar.',
    title: 'Vehículo no autorizado',
    recipients: ['gate-staff', 'administration'],
    inApp: 'on',
    push: 'on',
    pushCopy: {
      title: 'Un vehículo no autorizado intentó entrar',
      body: 'Abre Vigilia para ver el detalle.',
    },
    pushTtlSeconds: TTL_IMPORTANT,
    appliesTo: [
      NOTIFICATIONS_RECEIVE_GATE_PERMISSION,
      NOTIFICATIONS_RECEIVE_ADMIN_PERMISSION,
    ],
    legacyType: NotificationType.UNKNOWN_VEHICLE,
    route: { template: '/traceability/:attemptId', fallback: '/traceability' },
  },
  'vehicle.resident-without-owner': {
    key: 'vehicle.resident-without-owner',
    topic: 'vehicles-gate',
    urgency: 'important',
    label: 'Vehículo de residente sin propietario',
    description:
      'Un vehículo de residente intentó entrar pero su propietario ya no está activo en el condominio.',
    title: 'Vehículo de residente sin propietario',
    recipients: ['administration'],
    inApp: 'on',
    push: 'optional',
    pushCopy: {
      title: 'Un vehículo de residente quedó sin propietario',
      body: 'Abre Vigilia para revisarlo.',
    },
    pushTtlSeconds: TTL_IMPORTANT,
    appliesTo: [NOTIFICATIONS_RECEIVE_ADMIN_PERMISSION],
    legacyType: NotificationType.SYSTEM_ALERT,
    route: { template: '/vehicles', fallback: '/vehicles' },
  },
  'vehicle.changed': {
    key: 'vehicle.changed',
    topic: 'vehicles-gate',
    urgency: 'info',
    label: 'Cambios en los vehículos de tu familia',
    description:
      'Se registró, cambió o eliminó un vehículo tuyo o de tu familia.',
    title: 'Cambio en un vehículo',
    recipients: ['explicit'],
    inApp: 'on',
    push: 'none',
    pushCopy: null,
    pushTtlSeconds: TTL_INFO,
    appliesTo: ['vehicles.read'],
    legacyType: NotificationType.VEHICLE_UPDATED,
    route: { template: '/vehicles', fallback: '/vehicles' },
  },
  'plate.read-allowed': {
    key: 'plate.read-allowed',
    topic: 'vehicles-gate',
    urgency: 'info',
    label: 'Lectura de patente permitida',
    description:
      'Se leyó la patente de un vehículo autorizado. Genera mucho ruido: viene apagado.',
    title: 'Patente leída: acceso permitido',
    recipients: ['gate-staff'],
    inApp: 'off',
    push: 'none',
    pushCopy: null,
    pushTtlSeconds: TTL_INFO,
    appliesTo: [NOTIFICATIONS_RECEIVE_GATE_PERMISSION],
    legacyType: NotificationType.VEHICLE_DETECTED,
    route: { template: '/traceability', fallback: '/traceability' },
  },
  'gate.manual-open': {
    key: 'gate.manual-open',
    topic: 'vehicles-gate',
    urgency: 'important',
    label: 'Portón abierto a mano',
    description:
      'Alguien abrió el portón o la puerta manualmente desde Vigilia.',
    title: 'Portón abierto a mano',
    recipients: ['administration'],
    inApp: 'on',
    push: 'optional',
    pushCopy: {
      title: 'Se abrió el portón a mano',
      body: 'Abre Vigilia para ver quién lo hizo.',
    },
    pushTtlSeconds: TTL_IMPORTANT,
    appliesTo: [NOTIFICATIONS_RECEIVE_ADMIN_PERMISSION],
    legacyType: NotificationType.SYSTEM_ALERT,
    route: { template: '/settings/audit', fallback: '/settings/audit' },
  },
  'gate.not-opened': {
    key: 'gate.not-opened',
    topic: 'vehicles-gate',
    urgency: 'important',
    label: 'El portón no se abrió',
    description:
      'Una visita o un vehículo autorizado debía entrar pero el portón no se abrió solo: hay que abrirlo a mano.',
    title: 'El portón no se abrió',
    recipients: ['gate-staff'],
    inApp: 'on',
    push: 'optional',
    pushCopy: {
      title: 'El portón no se abrió',
      body: 'Abre Vigilia para abrirlo a mano.',
    },
    pushTtlSeconds: TTL_IMPORTANT,
    appliesTo: [NOTIFICATIONS_RECEIVE_GATE_PERMISSION],
    legacyType: NotificationType.SYSTEM_ALERT,
    route: { template: '/traceability', fallback: '/traceability' },
  },

  // ---------------------------------------------------------------- Seguridad
  'guardian.alert': {
    key: 'guardian.alert',
    topic: 'security',
    urgency: 'important',
    label: 'Alerta del Guardián',
    description: 'El Guardián detectó algo sospechoso en una cámara.',
    title: 'Alerta del Guardián',
    recipients: ['gate-staff', 'administration'],
    inApp: 'always',
    push: 'on',
    pushCopy: {
      title: 'Alerta de seguridad',
      body: 'El Guardián detectó algo. Abre Vigilia para revisarlo.',
    },
    pushTtlSeconds: TTL_IMPORTANT,
    appliesTo: [
      NOTIFICATIONS_RECEIVE_GATE_PERMISSION,
      NOTIFICATIONS_RECEIVE_ADMIN_PERMISSION,
    ],
    legacyType: NotificationType.SYSTEM_ALERT,
    route: {
      template: '/traceability/anomalies/:anomalyId',
      fallback: '/traceability',
    },
  },
  'camera.down': {
    key: 'camera.down',
    topic: 'security',
    urgency: 'important',
    label: 'Cámara sin video o lector detenido',
    // Hoy solo se emite por el lector de patentes detenido (señal fiable). La
    // falta de video NO se detecta: MediaMTX conecta bajo demanda.
    description:
      'El lector de patentes de una cámara lleva varios minutos detenido.',
    title: 'Cámara sin video',
    recipients: ['administration'],
    inApp: 'on',
    push: 'on',
    pushCopy: {
      title: 'Una cámara dejó de transmitir',
      body: 'Abre Vigilia para revisarla.',
    },
    pushTtlSeconds: TTL_IMPORTANT,
    appliesTo: [NOTIFICATIONS_RECEIVE_ADMIN_PERMISSION],
    legacyType: NotificationType.SYSTEM_ALERT,
    route: { template: '/cameras', fallback: '/cameras' },
  },
  'gate-module.offline': {
    key: 'gate-module.offline',
    topic: 'security',
    urgency: 'important',
    label: 'Módulo del portón sin conexión',
    description: 'El módulo que abre el portón o la puerta perdió la conexión.',
    title: 'Módulo del portón sin conexión',
    recipients: ['administration'],
    inApp: 'on',
    push: 'on',
    pushCopy: {
      title: 'El módulo del portón perdió la conexión',
      body: 'Abre Vigilia para revisarlo.',
    },
    pushTtlSeconds: TTL_IMPORTANT,
    appliesTo: [NOTIFICATIONS_RECEIVE_ADMIN_PERMISSION],
    legacyType: NotificationType.SYSTEM_ALERT,
    route: { template: '/dashboard', fallback: '/dashboard' },
  },
  'kiosk.codes-blocked': {
    key: 'kiosk.codes-blocked',
    topic: 'security',
    urgency: 'important',
    label: 'Códigos fallidos en el kiosco',
    description:
      'Alguien probó varios códigos de visita inválidos seguidos en el kiosco y se pausó el ingreso por código.',
    title: 'Códigos fallidos en el kiosco',
    recipients: ['gate-staff'],
    inApp: 'on',
    push: 'optional',
    pushCopy: {
      title: 'Códigos fallidos en el kiosco',
      body: 'Abre Vigilia para revisarlo.',
    },
    pushTtlSeconds: TTL_IMPORTANT,
    appliesTo: [NOTIFICATIONS_RECEIVE_GATE_PERMISSION],
    legacyType: NotificationType.SYSTEM_ALERT,
    route: null,
  },
  'agent.action-pending': {
    key: 'agent.action-pending',
    topic: 'security',
    urgency: 'important',
    label: 'Acción del agente por aprobar',
    description: 'El agente de conserjería pide permiso para hacer algo.',
    title: 'Acción del agente por aprobar',
    recipients: ['gate-staff'],
    inApp: 'on',
    push: 'optional',
    pushCopy: {
      title: 'El agente pide tu aprobación',
      body: 'Abre Vigilia para revisarlo.',
    },
    pushTtlSeconds: TTL_IMPORTANT,
    appliesTo: [NOTIFICATIONS_RECEIVE_GATE_PERMISSION],
    legacyType: NotificationType.SYSTEM_ALERT,
    route: null,
  },
  'agent.action-resolved': {
    key: 'agent.action-resolved',
    topic: 'security',
    urgency: 'info',
    label: 'Acción del agente resuelta',
    description: 'Se aprobó, rechazó o venció una acción que pidió el agente.',
    title: 'Acción del agente resuelta',
    recipients: ['gate-staff'],
    inApp: 'on',
    push: 'none',
    pushCopy: null,
    pushTtlSeconds: TTL_INFO,
    appliesTo: [NOTIFICATIONS_RECEIVE_GATE_PERMISSION],
    legacyType: NotificationType.SYSTEM_ALERT,
    route: null,
  },

  // ------------------------------------------------------------------- Cuenta
  'account.changed': {
    key: 'account.changed',
    topic: 'account',
    urgency: 'info',
    label: 'Cambios en tu cuenta',
    description:
      'Cambió tu rol, tu familia o tu unidad, o volvieron a habilitar tu cuenta.',
    title: 'Cambios en tu cuenta',
    recipients: ['explicit'],
    inApp: 'on',
    push: 'optional',
    pushCopy: {
      title: 'Hubo un cambio en tu cuenta',
      body: 'Abre Vigilia para verlo.',
    },
    pushTtlSeconds: TTL_INFO,
    appliesTo: [],
    legacyType: NotificationType.FAMILY_UPDATE,
    route: { template: '/my-profile', fallback: '/my-profile' },
  },
  'family.member-changed': {
    key: 'family.member-changed',
    topic: 'account',
    urgency: 'info',
    label: 'Cambios en los miembros de tu familia',
    description: 'Alguien se sumó o dejó tu familia.',
    title: 'Cambios en tu familia',
    recipients: ['explicit'],
    inApp: 'on',
    push: 'none',
    pushCopy: null,
    pushTtlSeconds: TTL_INFO,
    appliesTo: ['families.read'],
    legacyType: NotificationType.FAMILY_UPDATE,
    route: { template: '/my-profile', fallback: '/my-profile' },
  },
  'household-invitation.requested': {
    key: 'household-invitation.requested',
    topic: 'account',
    urgency: 'important',
    label: 'Solicitudes para sumar a un familiar',
    description:
      'Un titular de hogar pide sumar a un familiar a su hogar y falta tu aprobación.',
    title: 'Nueva solicitud para sumar a un familiar',
    // Solo a quienes pueden actuar (`users.create`), no a todo el que recibe
    // avisos de administración.
    recipients: ['user-managers'],
    inApp: 'on',
    push: 'optional',
    pushCopy: {
      title: 'Hay una solicitud pendiente de aprobar',
      body: 'Abre Vigilia para revisarla.',
    },
    pushTtlSeconds: TTL_IMPORTANT,
    appliesTo: [USERS_CREATE_PERMISSION],
    legacyType: NotificationType.FAMILY_INVITATION,
    route: {
      template: '/settings/families?invitation=:invitationId',
      fallback: '/settings/families',
    },
  },
  'household-invitation.decided': {
    key: 'household-invitation.decided',
    topic: 'account',
    urgency: 'info',
    label: 'Respuesta a tus solicitudes de invitación',
    description:
      'Se aprobó, rechazó o venció una solicitud tuya para sumar a un familiar.',
    title: 'Respuesta a tu solicitud',
    recipients: ['explicit'],
    inApp: 'on',
    push: 'optional',
    pushCopy: {
      title: 'Hay novedades de tu solicitud',
      body: 'Abre Vigilia para verlas.',
    },
    pushTtlSeconds: TTL_INFO,
    appliesTo: ['families.invite-own-member'],
    legacyType: NotificationType.FAMILY_INVITATION,
    route: {
      template: '/resident?household=1',
      fallback: '/resident?household=1',
    },
  },

  // ------------------------------------------------------------------ Sistema
  'system.errors': {
    key: 'system.errors',
    topic: 'system',
    urgency: 'important',
    label: 'Errores del sistema',
    description: 'Un servicio de la plataforma falló y requiere revisión.',
    title: 'Error del sistema',
    recipients: ['super-admin'],
    inApp: 'on',
    push: 'on',
    pushCopy: {
      title: 'Error en el sistema',
      body: 'Abre Vigilia para revisar los registros.',
    },
    pushTtlSeconds: TTL_IMPORTANT,
    appliesTo: [SUPER_ADMIN_PERMISSION],
    legacyType: NotificationType.SYSTEM_ALERT,
    route: { template: '/settings/logs', fallback: '/settings/logs' },
  },
  'system.test': {
    key: 'system.test',
    topic: 'system',
    urgency: 'info',
    label: 'Aviso de prueba',
    description:
      'Aviso que el propio usuario se envía para probar el centro de avisos.',
    title: 'Aviso de prueba',
    recipients: ['explicit'],
    inApp: 'on',
    push: 'none',
    pushCopy: null,
    pushTtlSeconds: TTL_INFO,
    appliesTo: [],
    legacyType: NotificationType.SYSTEM_INFO,
    route: null,
    hidden: true,
  },
};

/** Definición de un evento; `null` si la clave no existe (datos viejos o de afuera). */
export function findEventDefinition(
  key: string | null | undefined,
): NotificationEventDefinition | null {
  if (
    !key ||
    !Object.prototype.hasOwnProperty.call(NOTIFICATION_CATALOG, key)
  ) {
    return null;
  }
  return NOTIFICATION_CATALOG[key as NotificationEventKey];
}

export function isNotificationEventKey(
  value: unknown,
): value is NotificationEventKey {
  return typeof value === 'string' && findEventDefinition(value) !== null;
}

/** Todas las definiciones, en el orden del catálogo. */
export function listEventDefinitions(): NotificationEventDefinition[] {
  return NOTIFICATION_EVENT_KEYS.map((key) => NOTIFICATION_CATALOG[key]);
}

/** Claves de los eventos de un tema (para filtrar por `topic` en SQL). */
export function eventKeysOfTopic(topic: NotificationTopic): string[] {
  return listEventDefinitions()
    .filter((definition) => definition.topic === topic)
    .map((definition) => definition.key);
}

/** Prioridad persistida que corresponde a una urgencia. */
export function priorityOfUrgency(
  urgency: NotificationUrgency,
): NotificationPriority {
  switch (urgency) {
    case 'needs-response':
      return NotificationPriority.URGENT;
    case 'important':
      return NotificationPriority.HIGH;
    default:
      return NotificationPriority.NORMAL;
  }
}

/** El aviso no se puede apagar dentro de Vigilia. */
export function isLockedEvent(
  definition: NotificationEventDefinition,
): boolean {
  return definition.inApp === 'always';
}

/**
 * Lo "urgente": lo que pide respuesta y lo que no se puede apagar (alertas de
 * seguridad). "No molestar" lo deja pasar mientras el usuario mantenga
 * activado "lo urgente suena igual".
 */
export function isUrgentEvent(
  definition: NotificationEventDefinition,
): boolean {
  return definition.urgency === 'needs-response' || isLockedEvent(definition);
}

/** El evento admite el canal "con la app cerrada". */
export function supportsPush(definition: NotificationEventDefinition): boolean {
  return definition.push !== 'none';
}

/** Quién es el usuario para decidir qué avisos le corresponden. */
export interface EventAudience {
  readonly permissionNames: ReadonlySet<string>;
  readonly isSuperAdmin: boolean;
}

/**
 * ¿El aviso le corresponde al usuario (lo ve en sus preferencias y puede
 * recibirlo)? El super administrador no tiene condominio: solo le
 * corresponden los avisos de la plataforma.
 */
export function isEventApplicable(
  definition: NotificationEventDefinition,
  audience: EventAudience,
): boolean {
  if (audience.isSuperAdmin) {
    return definition.recipients.includes('super-admin');
  }
  if (definition.appliesTo.length === 0) {
    return true;
  }
  return definition.appliesTo.some((permission) =>
    audience.permissionNames.has(permission),
  );
}

const ROUTE_PARAM = /:([A-Za-z]+)/g;

/**
 * Ruta de destino del aviso: reemplaza los `:param` por los valores (se
 * codifican); si falta alguno, usa la ruta de respaldo. Los valores salen de
 * identificadores nuestros, no del usuario.
 */
export function buildTargetPath(
  route: NotificationRoute | null,
  params: Readonly<Record<string, string | undefined>> = {},
): string | null {
  if (!route) {
    return null;
  }
  let missing = false;
  const path = route.template.replace(ROUTE_PARAM, (_match, name: string) => {
    const value = params[name];
    if (value === undefined || value === '') {
      missing = true;
      return '';
    }
    return encodeURIComponent(value);
  });
  return missing ? route.fallback : path;
}

/**
 * Evento que le corresponde a una fila ANTERIOR al rediseño (sin `eventKey`).
 * La migración rellena la columna con la misma regla (SQL equivalente).
 */
export function eventKeyForLegacyType(
  type: NotificationType,
): NotificationEventKey {
  switch (type) {
    case NotificationType.VISIT_CHECK_IN:
      return 'visit.arrived';
    case NotificationType.VISIT_CHECK_OUT:
      return 'visit.left';
    case NotificationType.VISIT_APPROVED:
      return 'visit.created';
    case NotificationType.VISIT_REJECTED:
      return 'visit.cancelled';
    case NotificationType.VISIT_EXPIRING_SOON:
      return 'visit.expiring';
    case NotificationType.VISIT_EXPIRED:
      return 'visit.expired';
    case NotificationType.VISIT_COMPLETED:
      return 'visit.completed';
    case NotificationType.VISITOR_ARRIVAL:
      return 'intercom.call';
    case NotificationType.ACCESS_DENIED:
    case NotificationType.UNKNOWN_VEHICLE:
      return 'vehicle.unauthorized';
    case NotificationType.VEHICLE_DETECTED:
      return 'plate.read-allowed';
    case NotificationType.VEHICLE_REGISTERED:
    case NotificationType.VEHICLE_UPDATED:
    case NotificationType.VEHICLE_REMOVED:
      return 'vehicle.changed';
    case NotificationType.FAMILY_UPDATE:
    case NotificationType.FAMILY_INVITATION:
    case NotificationType.FAMILY_MEMBER_ADDED:
    case NotificationType.FAMILY_MEMBER_REMOVED:
      return 'family.member-changed';
    case NotificationType.SYSTEM_ALERT:
      return 'system.errors';
    default:
      return 'system.test';
  }
}
