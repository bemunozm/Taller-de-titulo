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
  ENROLLMENT_POSES,
  ENROLLMENT_SOURCES,
  FACE_MODEL_MAX_LENGTH,
  type EnrollmentPose,
  type EnrollmentSource,
} from '../biometrics.constants';
import { BiometricConsent } from './biometric-consent.entity';

/**
 * UNIQUE parcial: una pose activa `selfie` por persona, condominio y pose (lo
 * crea la migración). Las filas de cámara y los derivados quedan fuera: una
 * persona puede tener muchos recortes de cámara y derivados.
 */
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
@Index('IDX_face_enrollments_source_passage', { synchronize: false })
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

  @Column({ type: 'enum', enum: ENROLLMENT_POSES })
  pose: EnrollmentPose;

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

  /**
   * Paso peatonal de donde salió un vector `camera_confirmed` (sin FK: el paso
   * se borra a los 90 días y el vector sigue). Sirve para retirarlo si el
   * revisor corrige su decisión. NULL en selfies y derivados.
   */
  @Column({ type: 'uuid', nullable: true })
  sourcePassageId: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  /** Baja lógica (reemplazada, borrada por la persona o purgada por revocación). */
  @Column({ type: 'timestamptz', nullable: true })
  deletedAt: Date | null;

  /** Cuándo quedaron borrados el vector Y el objeto de R2. */
  @Column({ type: 'timestamptz', nullable: true })
  purgedAt: Date | null;
}
