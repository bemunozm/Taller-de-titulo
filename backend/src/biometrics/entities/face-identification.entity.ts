import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { PedestrianPassage } from '../../pedestrian-passages/entities/pedestrian-passage.entity';
import { User } from '../../users/entities/user.entity';
import {
  FACE_AGGREGATION_MAX_LENGTH,
  GALLERY_VERSION_MAX_LENGTH,
  IDENTIFICATION_MODEL_MAX_LENGTH,
  IDENTIFICATION_REASON_MAX_LENGTH,
  IDENTIFICATION_REVIEW_OUTCOME_MAX_LENGTH,
  type FaceAggregation,
  type ReviewOutcome,
  type StoredFaceCrop,
  type StoredIdentificationReason,
} from '../face-identification.constants';

/**
 * Resultado de comparar a quien cruzó el acceso peatonal contra los rostros
 * registrados, EN SOMBRA (entrega 3.C). Tabla aparte del paso: las lecturas
 * normales de `pedestrian_passages` (que también ve el Conserje) no la tocan;
 * solo la revisión de la administración (`biometrics.review`) la lee.
 *
 * Una fila por paso (`passageId` único, `ON DELETE CASCADE`: sin paso no hay
 * identidad). Las filas donde una persona es `matchedUserId` o
 * `confirmedUserId` se BORRAN al revocar, deshabilitar, anonimizar o suprimir
 * a esa persona (`revokeAndPurgeBiometrics`, misma transacción); `reviewedById`
 * se pone en NULL al anonimizar al revisor (y por la FK `SET NULL` si se borra
 * la cuenta). Si quien se identificó ya no estaba registrado al llegar el
 * paso, no se inserta ninguna fila. Las filas se BORRAN a
 * `RETENTION_IMAGES_DAYS`, el mismo plazo de la foto del paso: sin foto no se
 * puede revisar.
 *
 * `score` y `margin` van crudos (sin interpretar) para poder recalcular cómo
 * habría salido con otro umbral. Los vectores nunca se guardan acá.
 */
@Entity('face_identifications')
@Index('UQ_face_identifications_passage', ['passageId'], { unique: true })
@Index('IDX_face_identifications_org_created', ['organizationId', 'createdAt'])
@Index('IDX_face_identifications_matched', ['matchedUserId'])
@Index('IDX_face_identifications_confirmed', ['confirmedUserId'])
@Index('IDX_face_identifications_reviewed_by', ['reviewedById'])
// Parcial (lo crea la migración): confirmadas de las que aún no se aprendió.
@Index('IDX_face_identifications_learn_pending', { synchronize: false })
export class FaceIdentification {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'PK_face_identifications',
  })
  id: string;

  @Column({ type: 'uuid' })
  organizationId: string;

  @Column({ type: 'uuid' })
  passageId: string;

  @ManyToOne(() => PedestrianPassage, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'passageId',
    foreignKeyConstraintName: 'FK_face_identifications_passage',
  })
  passage?: PedestrianPassage;

  /** Cámara del paso (copia para consultar sin unir; el paso la borra en cascada). */
  @Column({ type: 'uuid' })
  cameraId: string;

  /**
   * Persona que el worker identificó (aceptada con su umbral); NULL si no
   * identificó a nadie. MINIMIZACIÓN: de quien NO fue identificado no se guarda
   * a qué residente se pareció (no existe columna de "candidato"); solo quedan
   * los números (`score`, `margin`, ...).
   */
  @Column({ type: 'uuid', nullable: true })
  matchedUserId: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'matchedUserId',
    foreignKeyConstraintName: 'FK_face_identifications_matched_user',
  })
  matchedUser?: User | null;

  /** Similitud coseno cruda del mejor parecido (-1..1) o NULL. */
  @Column({ type: 'double precision', nullable: true })
  score: number | null;

  /** Diferencia cruda con el segundo mejor (-1..2) o NULL. */
  @Column({ type: 'double precision', nullable: true })
  margin: number | null;

  @Column({ type: 'int' })
  votes: number;

  @Column({ type: 'int' })
  frames: number;

  @Column({ type: 'varchar', length: IDENTIFICATION_REASON_MAX_LENGTH })
  reason: StoredIdentificationReason;

  @Column({ type: 'varchar', length: IDENTIFICATION_MODEL_MAX_LENGTH })
  model: string;

  @Column({ type: 'varchar', length: GALLERY_VERSION_MAX_LENGTH })
  galleryVersion: string;

  /** Cómo el worker juntó los cuadros (`vote` | `mean` | `topk`); NULL si no lo informó. */
  @Column({
    type: 'varchar',
    length: FACE_AGGREGATION_MAX_LENGTH,
    nullable: true,
  })
  aggregation: FaceAggregation | null;

  /**
   * Resultado por recorte (alineado con `pedestrian_passage_face_shots.position`):
   * a quién se parecía más cada uno y con qué puntaje. `top1UserId` es un dato
   * de MINIMIZACIÓN delicado (a quién se parecía alguien NO identificado): vive
   * lo que la fila (`RETENTION_IMAGES_DAYS`) y al revocar a esa persona se pone
   * en null. Solo lo lee la revisión tras revelar la propuesta.
   */
  @Column({ type: 'jsonb', nullable: true })
  crops: StoredFaceCrop[] | null;

  /**
   * Cuándo se aprendió de la confirmación (vectores `camera_confirmed`) o se
   * decidió que no había nada que aprender. NULL = pendiente (el barrido lo
   * reintenta mientras la revisión sea reciente).
   */
  @Column({ type: 'timestamptz', nullable: true })
  cameraLearnedAt: Date | null;

  /** Umbral de similitud con el que el worker decidió. */
  @Column({ type: 'double precision' })
  threshold: number;

  /** Margen mínimo con el que el worker decidió. */
  @Column({ type: 'double precision' })
  minMargin: number;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  /** NULL = sin revisar. */
  @Column({
    type: 'varchar',
    length: IDENTIFICATION_REVIEW_OUTCOME_MAX_LENGTH,
    nullable: true,
  })
  reviewOutcome: ReviewOutcome | null;

  /** Quién era según el revisor (solo con `reviewOutcome = 'confirmed'`). */
  @Column({ type: 'uuid', nullable: true })
  confirmedUserId: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'confirmedUserId',
    foreignKeyConstraintName: 'FK_face_identifications_confirmed_user',
  })
  confirmedUser?: User | null;

  @Column({ type: 'uuid', nullable: true })
  reviewedById: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'reviewedById',
    foreignKeyConstraintName: 'FK_face_identifications_reviewed_by',
  })
  reviewedBy?: User | null;

  @Column({ type: 'timestamptz', nullable: true })
  reviewedAt: Date | null;

  /**
   * Revisión a ciegas: cuándo se le mostró al revisor la propuesta del sistema
   * (`GET /biometrics/review/passages/:id/proposal`, solo la primera vez y solo
   * mientras el paso está pendiente). NULL = aún no vista.
   */
  @Column({ type: 'timestamptz', nullable: true })
  proposalSeenAt: Date | null;

  /**
   * Fijado al guardar la revisión: `proposalSeenAt IS NOT NULL` en la primera
   * revisión; `true` al corregir una decisión ya tomada. NULL = pendiente o
   * revisada antes de la migración (se trata como "vista").
   */
  @Column({ type: 'boolean', nullable: true })
  proposalSeen: boolean | null;
}
