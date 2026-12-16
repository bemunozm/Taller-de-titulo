import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  ManyToOne,
  JoinColumn,
  Index,
} from 'typeorm';
import { User } from '../../users/entities/user.entity';

export enum AuditAction {
  // CRUD Operations
  CREATE = 'CREATE',
  READ = 'READ',
  UPDATE = 'UPDATE',
  DELETE = 'DELETE',

  // Auth Operations
  LOGIN = 'LOGIN',
  LOGOUT = 'LOGOUT',
  LOGIN_FAILED = 'LOGIN_FAILED',
  PASSWORD_CHANGE = 'PASSWORD_CHANGE',
  PASSWORD_RESET = 'PASSWORD_RESET',
  ACCOUNT_CONFIRM = 'ACCOUNT_CONFIRM',

  // Permission Operations
  PERMISSION_GRANT = 'PERMISSION_GRANT',
  PERMISSION_REVOKE = 'PERMISSION_REVOKE',
  ROLE_ASSIGN = 'ROLE_ASSIGN',
  ROLE_UNASSIGN = 'ROLE_UNASSIGN',

  // Camera Operations
  CAMERA_REGISTER = 'CAMERA_REGISTER',
  CAMERA_LPR_ENABLE = 'CAMERA_LPR_ENABLE',
  CAMERA_LPR_DISABLE = 'CAMERA_LPR_DISABLE',
  CAMERA_ACTIVATE = 'CAMERA_ACTIVATE',
  CAMERA_DEACTIVATE = 'CAMERA_DEACTIVATE',

  // Visit Operations
  VISIT_APPROVE = 'VISIT_APPROVE',
  VISIT_REJECT = 'VISIT_REJECT',
  VISIT_CHECK_IN = 'VISIT_CHECK_IN',
  VISIT_CHECK_OUT = 'VISIT_CHECK_OUT',
  VISIT_QR_VALIDATE = 'VISIT_QR_VALIDATE',

  // Detection Operations
  DETECTION_CREATED = 'DETECTION_CREATED',
  DETECTION_MATCHED = 'DETECTION_MATCHED',

  // Vehicle Operations
  VEHICLE_REGISTER = 'VEHICLE_REGISTER',
  VEHICLE_AUTHORIZE = 'VEHICLE_AUTHORIZE',
  VEHICLE_REVOKE = 'VEHICLE_REVOKE',

  // Family Operations
  FAMILY_MEMBER_ADD = 'FAMILY_MEMBER_ADD',
  FAMILY_MEMBER_REMOVE = 'FAMILY_MEMBER_REMOVE',

  // Privacy Operations (Fase 4 · P7.R, Ley 21.719). Van al final: el tipo
  // Postgres los agrega con ADD VALUE (migración PrivacyRetention).
  DATA_EXPORT = 'DATA_EXPORT',
  DATA_ERASURE = 'DATA_ERASURE',
  RETENTION_SWEEP = 'RETENTION_SWEEP',

  // Solicitudes de invitación del titular del hogar (aprobadas por un
  // administrador). Al final, como los de privacidad: la migración
  // ResidentOnboarding los agrega con ADD VALUE.
  INVITATION_REQUEST = 'INVITATION_REQUEST',
  INVITATION_APPROVE = 'INVITATION_APPROVE',
  INVITATION_REJECT = 'INVITATION_REJECT',
  INVITATION_CANCEL = 'INVITATION_CANCEL',
  INVITATION_EXPIRE = 'INVITATION_EXPIRE',
  // El titular del hogar reenvía el correo de activación de un familiar.
  ACTIVATION_RESEND = 'ACTIVATION_RESEND',

  // Enrolamiento facial del residente (módulo BIOMETRICS). Al final: la
  // migración Biometrics los agrega con ADD VALUE.
  CONSENT_GRANT = 'CONSENT_GRANT',
  CONSENT_REVOKE = 'CONSENT_REVOKE',
  FACE_ENROLL = 'FACE_ENROLL',
  FACE_DELETE = 'FACE_DELETE',
  /** Una persona superó el umbral de fotos rechazadas en la ventana (un solo registro por ventana). */
  FACE_ENROLL_REJECTED_BURST = 'FACE_ENROLL_REJECTED_BURST',
  /** Un administrador revisó (confirmó, descartó o marcó inutilizable) una identificación facial en sombra. */
  FACE_IDENTIFICATION_REVIEW = 'FACE_IDENTIFICATION_REVIEW',
  /** Una confirmación del revisor agregó vectores "de cámara" a la galería de una persona (precisión facial). */
  FACE_CAMERA_LEARN = 'FACE_CAMERA_LEARN',
  /** El revisor corrigió una confirmación y se retiraron los vectores "de cámara" que había aportado. */
  FACE_CAMERA_RETRACT = 'FACE_CAMERA_RETRACT',
  /** Un administrador regeneró la galería degradada (vectores derivados de las selfies). */
  FACE_DERIVED_GENERATE = 'FACE_DERIVED_GENERATE',

  // Cambio del correo PROPIO con confirmación de la dirección nueva. Al final:
  // la migración PendingEmailChange los agrega con ADD VALUE.
  /** La persona pidió cambiar el correo de su cuenta (con su contraseña). */
  EMAIL_CHANGE_REQUEST = 'EMAIL_CHANGE_REQUEST',
  /** Se abrió el enlace de la dirección nueva y el correo de la cuenta cambió. */
  EMAIL_CHANGE_CONFIRM = 'EMAIL_CHANGE_CONFIRM',
  /** La persona canceló el cambio de correo pendiente. */
  EMAIL_CHANGE_CANCEL = 'EMAIL_CHANGE_CANCEL',
}

export enum AuditModule {
  AUTH = 'AUTH',
  USERS = 'USERS',
  ROLES = 'ROLES',
  PERMISSIONS = 'PERMISSIONS',
  FAMILIES = 'FAMILIES',
  CAMERAS = 'CAMERAS',
  STREAMS = 'STREAMS',
  VISITS = 'VISITS',
  VEHICLES = 'VEHICLES',
  DETECTIONS = 'DETECTIONS',
  NOTIFICATIONS = 'NOTIFICATIONS',
  DIGITAL_CONCIERGE = 'DIGITAL_CONCIERGE',
  MEDIAMTX = 'MEDIAMTX',
  // Fase 4 · P7.R: exportación, supresión y retención de datos personales.
  PRIVACY = 'PRIVACY',
  // Rediseño de Unidades: alta, edición, desactivación, eliminación lógica y restauración.
  UNITS = 'UNITS',
  // Consentimiento biométrico y enrolamiento facial del residente.
  BIOMETRICS = 'BIOMETRICS',
}

@Entity('audit_logs')
@Index(['module', 'createdAt'])
@Index(['userId', 'createdAt'])
@Index(['action', 'createdAt'])
@Index(['entityType', 'entityId'])
@Index(['organizationId', 'createdAt'])
export class AuditLog {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /**
   * Condominio del evento (Fase 4 · P5). Lo estampan `AuditInterceptor` (desde
   * `request.tenantContext` o la membresía del usuario) y el sink de login
   * (membresía del usuario). `null` = sin condominio (p. ej. `LOGIN_FAILED` o
   * acciones de un super-admin): esas filas las lee solo el super-admin.
   */
  @Column({ type: 'uuid', nullable: true })
  organizationId: string | null;

  @Column({ type: 'enum', enum: AuditModule })
  module: AuditModule;

  @Column({ type: 'enum', enum: AuditAction })
  action: AuditAction;

  @Column({ nullable: true })
  userId: string;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'userId' })
  user: User;

  @Column({ nullable: true })
  entityId: string; // ID del registro afectado

  @Column({ nullable: true })
  entityType: string; // Tipo de entidad (User, Camera, Visit, etc.)

  /**
   * Texto corto y legible de la entidad afectada, fijado al escribir (nombre
   * de cámara, rol o permiso; identificador de unidad; patente ENMASCARADA;
   * ubicación del hub). Nunca nombres de personas: en User, Visit, Family y
   * PersonalData queda nulo o un texto no personal (la unidad).
   */
  @Column({ type: 'varchar', length: 200, nullable: true })
  entityLabel: string | null;

  /** Estado anterior (instantánea acotada y redactada; UPDATE/DELETE). */
  @Column({ type: 'jsonb', nullable: true })
  oldValue: unknown;

  /** Estado nuevo (instantánea acotada y redactada; CREATE/UPDATE). */
  @Column({ type: 'jsonb', nullable: true })
  newValue: unknown;

  @Column({ type: 'jsonb', nullable: true })
  metadata: {
    ip?: string;
    userAgent?: string;
    requestId?: string;
    endpoint?: string;
    method?: string;
    statusCode?: number;
    duration?: number;
  };

  @Column({ type: 'text', nullable: true })
  description: string; // Descripción legible

  @CreateDateColumn()
  createdAt: Date;
}
