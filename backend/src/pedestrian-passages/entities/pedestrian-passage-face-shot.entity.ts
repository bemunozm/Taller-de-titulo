import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { PedestrianPassage } from './pedestrian-passage.entity';

/** Parcial: recortes marcados para borrar (revocación) cuyo objeto sigue en R2. Lo crea la migración. */
export const FACE_SHOT_PURGE_INDEX = 'IDX_passage_face_shots_purge_pending';

/**
 * Un recorte alineado (112x112) que el worker adjuntó a un paso para AUDITARLO
 * (campo `face_shots`, hasta 5 por paso). Tabla aparte del paso: las lecturas
 * normales de `pedestrian_passages` no la tocan; solo la revisión de la
 * administración (`biometrics.review`) la lee, por rutas propias.
 *
 * Misma política que `faceKey`: el objeto va a R2 bajo el prefijo del paso
 * (`org/{org}/pedestrian-passages/...-shot.jpg`), la FILA y el objeto se
 * borran a `RETENTION_IMAGES_DAYS` (barrido `pedestrianPassageFaceShots`) y,
 * si la cámara no captura rostro, nada de esto se guarda. Además, revocar a
 * la persona identificada o confirmada en el paso marca sus recortes con
 * `purgeAt` y se borran en el acto (`releasePurgedPhotos`) o, si falla, por el
 * barrido técnico `pedestrianPassageFaceShotsPurge`.
 *
 * `quality`, `detScore`, `norm` y `dt` son metadatos numéricos del cuadro
 * (calidad del rostro, confianza del detector, norma del vector sin
 * normalizar, segundos respecto del cruce). Los puntajes contra la galería
 * NO van acá sino en la identificación en sombra del paso (campo `crops`,
 * módulo de biometría; se borran con ella).
 */
@Entity('pedestrian_passage_face_shots')
@Index('UQ_passage_face_shots_passage_position', ['passageId', 'position'], {
  unique: true,
})
@Index('IDX_passage_face_shots_created', ['createdAt'])
@Index(FACE_SHOT_PURGE_INDEX, { synchronize: false })
export class PedestrianPassageFaceShot {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'PK_passage_face_shots',
  })
  id: string;

  @Column({ type: 'uuid' })
  organizationId: string;

  @Column({ type: 'uuid' })
  passageId: string;

  @ManyToOne(() => PedestrianPassage, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'passageId',
    foreignKeyConstraintName: 'FK_passage_face_shots_passage',
  })
  passage?: PedestrianPassage;

  /** Orden del recorte en el paso (0..4): el que enlaza con `crops[position]`. */
  @Column({ type: 'smallint' })
  position: number;

  /** Clave del objeto en R2. NUNCA sale en una respuesta HTTP ni en un log. */
  @Column({ type: 'varchar', length: 512 })
  key: string;

  @Column({ type: 'double precision' })
  quality: number;

  @Column({ type: 'double precision', nullable: true })
  detScore: number | null;

  @Column({ type: 'double precision', nullable: true })
  norm: number | null;

  @Column({ type: 'double precision', nullable: true })
  dt: number | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  /** Fijado al revocar a la persona del paso: el objeto y la fila se borran ya. */
  @Column({ type: 'timestamptz', nullable: true })
  purgeAt: Date | null;
}
