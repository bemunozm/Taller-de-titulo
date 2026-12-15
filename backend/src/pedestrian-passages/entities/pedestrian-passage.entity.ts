import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Camera } from '../../cameras/entities/camera.entity';
import type { PassageDirection } from '../pedestrian-passage.types';

/**
 * Un paso peatonal sobre la línea de paso de una cámara con Guardián
 * (bitácora peatonal). Tabla PROPIA, fuera del canal de anomalías: un paso no
 * es una alerta, no pasa por la IA, no consume su presupuesto ni emite por
 * WebSocket. No identifica personas (solo dirección, hora y el cuadro).
 *
 * Todas las marcas de tiempo son `timestamptz` (a propósito: `anomaly_events.
 * timestamp` es `timestamp` sin zona y desfasa horas contra `now()`).
 */
@Entity('pedestrian_passages')
// Índice parcial del barrido de imágenes (migración MediaRetentionIndexes).
@Index('IDX_pedestrian_passages_with_snapshot', { synchronize: false })
// Listado por condominio, del más nuevo al más viejo (Postgres recorre el
// índice hacia atrás).
@Index('IDX_pedestrian_passages_org_crossed_at', [
  'organizationId',
  'crossedAt',
])
// Filtro por cámara y el borrado en cascada al eliminar la cámara.
@Index('IDX_pedestrian_passages_camera_crossed_at', ['cameraId', 'crossedAt'])
export class PedestrianPassage {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  // Condominio de la cámara (resource-derived, igual que `AnomalyEvent`):
  // estampado en la ingesta, verificado contra el de la API key.
  @Column({ type: 'uuid' })
  organizationId: string;

  // Id REAL (UUID) de la cámara: la ingesta acepta UUID o mountPath y lo
  // normaliza acá, así el listado no depende de que el mountPath cambie
  // cuando se renombra la cámara.
  @Column({ type: 'uuid' })
  cameraId: string;

  // Solo para la FK (borrar la cámara borra su bitácora). Nunca se carga:
  // la entidad Camera trae la URL RTSP cifrada.
  @ManyToOne(() => Camera, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({
    name: 'cameraId',
    foreignKeyConstraintName: 'FK_pedestrian_passages_camera',
  })
  camera?: Camera;

  @Column({ type: 'varchar', length: 8 })
  direction: PassageDirection;

  // Instante del cruce según el worker (ms epoch en la ingesta).
  @Column({ type: 'timestamptz' })
  crossedAt: Date;

  @Column({ type: 'int', nullable: true })
  trackId: number | null;

  @Column({ type: 'float', nullable: true })
  confidence: number | null;

  // Clave del cuadro completo anotado en Cloudflare R2 (contracts/media-storage.json).
  // Nunca sale en una respuesta HTTP. La retención borra el objeto y vacía la
  // clave a RETENTION_IMAGES_DAYS (la fila sigue hasta RETENTION_ANOMALIES_DAYS).
  @Column({ type: 'varchar', length: 512, nullable: true })
  snapshotKey: string | null;

  // Clave del recorte del rostro en R2 (modulo de rostro, nivel `bestshot`),
  // distinta de `snapshotKey`. Nunca sale en una respuesta HTTP. La retencion la
  // borra junto con `snapshotKey` (RETENTION_IMAGES_DAYS).
  @Column({ type: 'varchar', length: 512, nullable: true })
  faceKey: string | null;

  // Calidad 0..1 del rostro elegido (metadato del recorte; null sin rostro).
  @Column({ type: 'float', nullable: true })
  faceQuality: number | null;

  /**
   * @deprecated LEGACY: JPEG en base64 sin prefijo `data:`. Ya no se escribe: el
   * traspaso (media-backfill) lo mueve a R2 y lo deja en null; las lecturas lo
   * siguen sirviendo mientras tanto. Se elimina en un PR posterior.
   */
  @Column({ type: 'text', nullable: true })
  snapshotJpegB64: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
