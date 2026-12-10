import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { User } from '../../users/entities/user.entity';
import { Family } from './family.entity';

/** Estados de una solicitud de invitación del titular del hogar. */
export enum HouseholdInvitationStatus {
  PENDING = 'pending',
  APPROVED = 'approved',
  REJECTED = 'rejected',
  CANCELLED = 'cancelled',
  EXPIRED = 'expired',
}

/** Largos de columna = largos de los DTO. */
export const INVITATION_REJECTION_REASON_MAX_LENGTH = 300;
export const INVITATION_NAME_MAX_LENGTH = 100;
export const INVITATION_EMAIL_MAX_LENGTH = 254;
export const INVITATION_RUT_MAX_LENGTH = 12;
export const INVITATION_PHONE_MAX_LENGTH = 20;

/** Índices UNIQUE parciales de las solicitudes pendientes de una familia. */
export const PENDING_EMAIL_UNIQUE_INDEX =
  'UQ_household_invitations_pending_email';
export const PENDING_RUT_UNIQUE_INDEX = 'UQ_household_invitations_pending_rut';

/** Texto que reemplaza a los datos personales de una solicitud depurada. */
export const PURGED_INVITATION_LABEL = 'Dato eliminado';

/**
 * Solicitud del titular del hogar para sumar a un familiar. NO crea ninguna
 * cuenta: la crea el administrador al aprobarla (`createdUserId`). Por eso una
 * solicitud pendiente no ocupa el RUT ni el correo de nadie.
 *
 * Nunca se borra físicamente: al anonimizar o suprimir los datos del titular o
 * del invitado (módulo `privacy`) la fila conserva su rastro (quién, cuándo,
 * qué se decidió) pero pierde `rut`, `name`, `email`, `phone` y `age`
 * (por eso los datos personales son NULL-ables). Las FK a `user` son
 * `ON DELETE SET NULL` por la misma razón.
 */
// Los UNIQUE parciales (solicitudes pendientes por familia: correo y RUT, estos
// por expresión) los crea la migración; `synchronize: false` evita que
// `migration:check` los reporte o los borre.
@Entity({ name: 'household_invitations' })
@Index('IDX_household_invitations_org_status', ['organizationId', 'status'])
@Index('IDX_household_invitations_family', ['familyId'])
@Index(PENDING_EMAIL_UNIQUE_INDEX, { synchronize: false })
@Index(PENDING_RUT_UNIQUE_INDEX, { synchronize: false })
export class HouseholdInvitation {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'PK_0cdfc7104136992d26e6fe584d9',
  })
  id: string;

  @Column({ type: 'uuid' })
  organizationId: string;

  @Column({ type: 'uuid' })
  familyId: string;

  @ManyToOne(() => Family, { nullable: false })
  @JoinColumn({
    name: 'familyId',
    foreignKeyConstraintName: 'FK_household_invitations_family',
  })
  family?: Family;

  /** Titular que pidió la invitación. `null` solo si su cuenta se eliminó. */
  @Column({ type: 'uuid', nullable: true })
  requestedById: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'requestedById',
    foreignKeyConstraintName: 'FK_household_invitations_requestedBy',
  })
  requestedBy?: User | null;

  @Column({
    type: 'varchar',
    length: INVITATION_RUT_MAX_LENGTH,
    nullable: true,
  })
  rut: string | null;

  @Column({
    type: 'varchar',
    length: INVITATION_NAME_MAX_LENGTH,
    nullable: true,
  })
  name: string | null;

  @Column({
    type: 'varchar',
    length: INVITATION_EMAIL_MAX_LENGTH,
    nullable: true,
  })
  email: string | null;

  @Column({
    type: 'varchar',
    length: INVITATION_PHONE_MAX_LENGTH,
    nullable: true,
  })
  phone: string | null;

  @Column({ type: 'int', nullable: true })
  age: number | null;

  @Column({
    type: 'enum',
    enum: HouseholdInvitationStatus,
    default: HouseholdInvitationStatus.PENDING,
  })
  status: HouseholdInvitationStatus;

  /** Administrador que aprobó o rechazó. `null` si está pendiente, la canceló el titular o venció. */
  @Column({ type: 'uuid', nullable: true })
  decidedById: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'decidedById',
    foreignKeyConstraintName: 'FK_household_invitations_decidedBy',
  })
  decidedBy?: User | null;

  /** Cuándo se aprobó, rechazó, canceló o venció. */
  @Column({ type: 'timestamptz', nullable: true })
  decidedAt: Date | null;

  @Column({
    type: 'varchar',
    length: INVITATION_REJECTION_REASON_MAX_LENGTH,
    nullable: true,
  })
  rejectionReason: string | null;

  /** Cuenta creada al aprobar. */
  @Column({ type: 'uuid', nullable: true })
  createdUserId: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'createdUserId',
    foreignKeyConstraintName: 'FK_household_invitations_createdUser',
  })
  createdUser?: User | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
