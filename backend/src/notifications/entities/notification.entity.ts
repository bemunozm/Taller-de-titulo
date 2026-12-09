import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  DeleteDateColumn,
  ManyToOne,
  JoinColumn,
  Index,
} from 'typeorm';
import { User } from '../../users/entities/user.entity';

/**
 * Tipos de notificaciones soportadas (columna `type`, enum nativo de
 * Postgres).
 *
 * Es el vocabulario LEGADO: la clave estable de cada aviso es `eventKey`
 * (`catalog/notification-catalog.ts`) y `type` se conserva para el frontend
 * actual (`notificationTypeSchema`) y porque quitar un valor de un enum de
 * Postgres exige una migración destructiva. Cada evento del catálogo declara
 * su `type` legado.
 *
 * Valores MUERTOS (sin emisor hoy; se conservan porque quitar un valor de
 * un enum de Postgres exige una migración destructiva):
 *  - `ACCESS_DENIED`: solo lo usaba un helper sin llamadores, ya retirado
 *    (un acceso denegado se avisa como `vehicle.unauthorized`, tipo
 *    `UNKNOWN_VEHICLE`);
 *  - `FAMILY_INVITATION`, `FAMILY_MEMBER_ADDED`, `FAMILY_MEMBER_REMOVED`:
 *    nunca se emitieron (los cambios de familia salen como `FAMILY_UPDATE`);
 *  - `SYSTEM_INFO`: solo el aviso de prueba (`system.test`).
 * `VISIT_REJECTED` es el tipo de `visit.cancelled` (visita cancelada o
 * rechazada), cuyo emisor está pendiente.
 */
export enum NotificationType {
  // Visitas
  VISIT_CHECK_IN = 'VISIT_CHECK_IN',
  VISIT_CHECK_OUT = 'VISIT_CHECK_OUT',
  VISIT_APPROVED = 'VISIT_APPROVED',
  VISIT_REJECTED = 'VISIT_REJECTED',
  VISIT_EXPIRING_SOON = 'VISIT_EXPIRING_SOON',
  VISIT_EXPIRED = 'VISIT_EXPIRED',
  VISIT_COMPLETED = 'VISIT_COMPLETED',

  // Conserje Digital
  VISITOR_ARRIVAL = 'VISITOR_ARRIVAL',

  // Acceso y Seguridad
  ACCESS_DENIED = 'ACCESS_DENIED',
  VEHICLE_DETECTED = 'VEHICLE_DETECTED',
  UNKNOWN_VEHICLE = 'UNKNOWN_VEHICLE',

  // Vehículos
  VEHICLE_REGISTERED = 'VEHICLE_REGISTERED',
  VEHICLE_UPDATED = 'VEHICLE_UPDATED',
  VEHICLE_REMOVED = 'VEHICLE_REMOVED',

  // Sistema
  SYSTEM_ALERT = 'SYSTEM_ALERT',
  SYSTEM_INFO = 'SYSTEM_INFO',

  // Familia
  FAMILY_UPDATE = 'FAMILY_UPDATE',
  FAMILY_INVITATION = 'FAMILY_INVITATION',
  FAMILY_MEMBER_ADDED = 'FAMILY_MEMBER_ADDED',
  FAMILY_MEMBER_REMOVED = 'FAMILY_MEMBER_REMOVED',
}

/**
 * Prioridad de la notificación. Sale de la urgencia del evento
 * (`needs-response` -> urgent, `important` -> high, `info` -> normal); `low`
 * no la emite nadie hoy.
 */
export enum NotificationPriority {
  LOW = 'low',
  NORMAL = 'normal',
  HIGH = 'high',
  URGENT = 'urgent',
}

/** Qué se responde en un aviso que pide respuesta (columna `responseRefType`). */
export const RESPONSE_REF_TYPES = [
  'detection-attempt',
  'concierge-request',
] as const;
export type ResponseRefType = (typeof RESPONSE_REF_TYPES)[number];

/** Cómo terminó un aviso que pide respuesta (columna `resolution`). */
export const NOTIFICATION_RESOLUTIONS = [
  'approved',
  'rejected',
  'expired',
  'cancelled',
] as const;
export type NotificationResolution = (typeof NOTIFICATION_RESOLUTIONS)[number];

/** Valor JSON que se guarda en `data` (sin `any`, sin funciones). */
export type NotificationDataValue =
  | string
  | number
  | boolean
  | null
  | NotificationDataValue[]
  | { [key: string]: NotificationDataValue };

/** `data` de un aviso: identificadores y datos mínimos, nunca RUT ni teléfono. */
export type NotificationData = { [key: string]: NotificationDataValue };

/** Nombres de los índices con `where` (la migración los crea a mano igual). */
export const NOTIFICATION_PENDING_RESPONSE_INDEX =
  'IDX_notifications_pending_response';
export const NOTIFICATION_RESPONSE_REF_INDEX = 'IDX_notifications_response_ref';
export const NOTIFICATION_DEDUPE_INDEX = 'IDX_notifications_dedupe';
export const NOTIFICATION_GROUP_INDEX = 'IDX_notifications_group';

/**
 * Entidad de Notificación persistente: una fila por destinatario.
 *
 * Aviso que pide respuesta (`needsResponse`): una sola fuente de verdad en
 * columnas. Está vigente mientras `resolvedAt` es nulo y `expiresAt` no
 * pasó; cuando UNA persona responde, `resolveByRef` resuelve la fila de TODOS
 * los destinatarios (`resolvedById`/`resolution`). Al vencer, queda como
 * vencida (derivado al leer y persistido por el barrido de
 * `ExpirationService`).
 */
@Entity({ name: 'notifications' })
@Index(['recipient', 'read'])
@Index(['recipient', 'createdAt'])
@Index(['type', 'read'])
@Index(NOTIFICATION_PENDING_RESPONSE_INDEX, ['recipientId'], {
  where:
    '"needsResponse" = true AND "resolvedAt" IS NULL AND "deletedAt" IS NULL',
})
@Index(NOTIFICATION_RESPONSE_REF_INDEX, ['responseRefType', 'responseRefId'], {
  where: '"responseRefType" IS NOT NULL',
})
@Index(NOTIFICATION_DEDUPE_INDEX, ['recipientId', 'dedupeKey', 'createdAt'], {
  where: '"dedupeKey" IS NOT NULL',
})
@Index(NOTIFICATION_GROUP_INDEX, ['groupId'], {
  where: '"groupId" IS NOT NULL',
})
export class Notification {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  // Resource-derived desde la organización del `recipient`: NotificationsService
  // se invoca desde muchos servicios y no siempre hay un request HTTP activo.
  @Index()
  @Column({ type: 'uuid', nullable: true })
  organizationId: string | null;

  /** Tipo legado (enum de Postgres); la clave estable del aviso es `eventKey`. */
  @Column({ type: 'enum', enum: NotificationType })
  type: NotificationType;

  /**
   * Clave estable del evento (`catalog/notification-catalog.ts`, p. ej.
   * `visit.arrived`). Las filas anteriores al rediseño se rellenan en la
   * migración a partir de `type`.
   */
  @Column({ type: 'varchar', length: 64, nullable: true })
  eventKey: string | null;

  @Column({ type: 'varchar', length: 255 })
  title: string;

  @Column({ type: 'text' })
  message: string;

  @Column({
    type: 'enum',
    enum: NotificationPriority,
    default: NotificationPriority.NORMAL,
  })
  priority: NotificationPriority;

  @Column({ type: 'boolean', default: false })
  read: boolean;

  @Column({ type: 'timestamptz', nullable: true })
  readAt: Date | null;

  /** Identificadores y datos mínimos del hecho (sin RUT ni teléfono; patente enmascarada). */
  @Column({ type: 'jsonb', nullable: true })
  data: NotificationData | null;

  @ManyToOne(() => User, { eager: false, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'recipientId' })
  recipient: User;

  @Column({ type: 'uuid' })
  recipientId: string;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @DeleteDateColumn({ type: 'timestamptz', nullable: true })
  deletedAt: Date | null;

  /**
   * Hasta cuándo sirve el aviso: en los que piden respuesta, cuándo vence la
   * espera. Ya NO oculta ni borra la fila (antes un cron la eliminaba).
   */
  @Column({ type: 'timestamptz', nullable: true })
  expiresAt: Date | null;

  /** El aviso pide una decisión (aprobar/rechazar). */
  @Column({ type: 'boolean', default: false })
  needsResponse: boolean;

  /** Cuándo se resolvió (alguien respondió, o venció la espera). */
  @Column({ type: 'timestamptz', nullable: true })
  resolvedAt: Date | null;

  /** Quién respondió (sin FK: trazabilidad; null si venció o la migración no lo sabe). */
  @Column({ type: 'uuid', nullable: true })
  resolvedById: string | null;

  @Column({ type: 'varchar', length: 24, nullable: true })
  resolution: NotificationResolution | null;

  /** Qué se responde: junto con `responseRefId`, identifica la detección o solicitud. */
  @Column({ type: 'varchar', length: 32, nullable: true })
  responseRefType: ResponseRefType | null;

  @Column({ type: 'varchar', length: 64, nullable: true })
  responseRefId: string | null;

  /** Ruta interna de la app a la que lleva el aviso (`/traceability/<id>`). */
  @Column({ type: 'varchar', length: 255, nullable: true })
  targetPath: string | null;

  /** Un mismo hecho no genera avisos repetidos dentro de la ventana de deduplicación. */
  @Column({ type: 'varchar', length: 128, nullable: true })
  dedupeKey: string | null;

  /** Mismo valor en la fila de todos los destinatarios de UN mismo hecho. */
  @Column({ type: 'uuid', nullable: true })
  groupId: string | null;
}
