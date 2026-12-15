import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { User } from '../../users/entities/user.entity';
import {
  ENROLLMENT_SOURCES,
  FACE_MODEL_MAX_LENGTH,
  FACE_POSES,
  type EnrollmentSource,
  type FacePose,
} from '../biometrics.constants';
import { BiometricConsent } from './biometric-consent.entity';

/** UNIQUE parcial: una pose activa por persona, condominio y pose (lo crea la migración). */
export const ACTIVE_POSE_UNIQUE_INDEX = 'UQ_face_enrollments_active_pose';
/** Parcial: filas dadas de baja cuyo recorte sigue en el almacenamiento (barrido). */
export const PENDING_PURGE_INDEX = 'IDX_face_enrollments_pending_purge';

/**
 * Una pose del rostro de una persona: el vector (`embedding`, 512 float32 LE =
 * 2048 bytes) y el recorte alineado de 112x112 (`photoKey`, objeto en R2). La
 * foto original NUNCA se guarda.
 *
 * "Purgar" = `embedding` y `photoKey` en NULL, objeto borrado en R2 y
 * `deletedAt`/`purgedAt` fijados: la fila queda como rastro. `deletedAt` se
 * fija junto con la baja lógica (y el vector se anula en el acto); `purgedAt`,
 * recién cuando el objeto de R2 ya no existe. Mientras `photoKey` siga con
 * valor y `deletedAt` fijado, el barrido de retención reintenta el borrado.
 *
 * La base garantiza (trigger) que no exista una fila ACTIVA (`deletedAt IS
 * NULL`) sin un consentimiento vigente de la misma persona Y el mismo
 * condominio, y que toda fila activa tenga vector de 2048 bytes y recorte.
 * La FK al consentimiento es `ON DELETE RESTRICT`: un consentimiento con poses
 * (aun purgadas, que son el rastro) no se borra por accidente.
 */
@Entity({ name: 'face_enrollments' })
@Index('IDX_face_enrollments_user', ['userId'])
@Index('IDX_face_enrollments_consent', ['consentId'])
@Index(ACTIVE_POSE_UNIQUE_INDEX, { synchronize: false })
@Index(PENDING_PURGE_INDEX, { synchronize: false })
export class FaceEnrollment {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'PK_face_enrollments',
  })
  id: string;

  @Column({ type: 'uuid' })
  organizationId: string;

  @Column({ type: 'uuid' })
  userId: string;

  @ManyToOne(() => User, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'userId',
    foreignKeyConstraintName: 'FK_face_enrollments_user',
  })
  user?: User;

  @Column({ type: 'uuid' })
  consentId: string;

  @ManyToOne(() => BiometricConsent, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'consentId',
    foreignKeyConstraintName: 'FK_face_enrollments_consent',
  })
  consent?: BiometricConsent;

  @Column({ type: 'enum', enum: FACE_POSES })
  pose: FacePose;

  /** Vector del rostro. NUNCA sale en una respuesta ni se lee por defecto. */
  @Column({ type: 'bytea', nullable: true, select: false })
  embedding: Buffer | null;

  @Column({ type: 'varchar', length: FACE_MODEL_MAX_LENGTH })
  model: string;

  /** Clave del recorte alineado en R2. NUNCA sale en una respuesta HTTP. */
  @Column({ type: 'varchar', length: 512, nullable: true })
  photoKey: string | null;

  @Column({ type: 'double precision' })
  quality: number;

  @Column({ type: 'enum', enum: ENROLLMENT_SOURCES, default: 'selfie' })
  source: EnrollmentSource;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  /** Baja lógica (reemplazada, borrada por la persona o purgada por revocación). */
  @Column({ type: 'timestamptz', nullable: true })
  deletedAt: Date | null;

  /** Cuándo quedaron borrados el vector Y el objeto de R2. */
  @Column({ type: 'timestamptz', nullable: true })
  purgedAt: Date | null;
}
