import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  OneToMany,
  ManyToOne,
  JoinColumn,
  Index,
} from 'typeorm';
import { AccessAttempt } from '../../detections/entities/access-attempt.entity';
import { VehiclePassage } from './vehicle-passage.entity';
import type { PassageDirectionSource } from '../vehicle-passage-direction';

@Entity({ name: 'plate_detections' })
// Fase 4 · P7.R: índices parciales del barrido de retención (filas sin
// anonimizar y filas con imágenes). Los crea la migración PrivacyRetention;
// `synchronize: false` evita que `migration:check` los reporte o los borre.
@Index('IDX_plate_detections_retention_candidates', { synchronize: false })
@Index('IDX_plate_detections_with_images', { synchronize: false })
// Conteos y promedios por condominio y rango de fecha del dashboard (hoy/semana/mes,
// confianza 24 h, tendencia): sin él Postgres recorre todas las detecciones del
// condominio y filtra por `createdAt`.
@Index('IDX_plate_detections_org_created_at', ['organizationId', 'createdAt'])
export class PlateDetection {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  // Tarea #19 (docs/modulos/auth-multitenant.md §7) — resource-derived desde
  // la cámara asociada (`cameraId` de abajo), estampado en
  // DetectionsService.createDetection al recibir la detección del worker LPR
  // (sin sesión de usuario). Ver docstring de la misma columna en
  // access-attempt.entity.ts.
  @Index()
  @Column({ type: 'uuid', nullable: true })
  organizationId: string | null;

  @Column({ type: 'varchar', length: 128 })
  cameraId: string;

  @Column({ type: 'varchar', length: 64 })
  plate: string;

  @Column({ type: 'varchar', length: 64, nullable: true })
  plate_raw: string | null;

  @Column({ type: 'float', nullable: true })
  det_confidence: number | null;

  @Column({ type: 'float', nullable: true })
  ocr_confidence: number | null;

  // Claves en Cloudflare R2 (contracts/media-storage.json): recorte de la patente
  // y cuadro completo anotado. NUNCA salen en una respuesta HTTP (flags
  // `hasCrop`/`hasFrame`; las imágenes, en `GET /detections/plates/:id/crop|frame`).
  @Column({ type: 'varchar', length: 512, nullable: true })
  plateCropKey: string | null;

  @Column({ type: 'varchar', length: 512, nullable: true })
  fullFrameKey: string | null;

  /**
   * @deprecated LEGACY: ruta local del worker o URL de Cloudinary. Ya no se
   * acepta ni se escribe; el traspaso la limpia (sin archivo accesible). Se
   * elimina en un PR posterior.
   */
  @Column({ type: 'varchar', length: 1024, nullable: true })
  full_frame_path: string | null;

  // meta almacenará información opcional (bbox, snapshot, char confidences, etc.)
  @Column({ type: 'jsonb', nullable: true })
  meta: {
    bbox?: number[];
    /**
     * @deprecated LEGACY: el recorte vive en R2 (`plateCropKey`). Ya no se
     * escribe; el traspaso lo retira de `meta`.
     */
    snapshot_jpeg_b64?: string;
    char_confidences?: any;
    char_conf_min?: number | null;
    char_conf_mean?: number | null;
    confirmed_by?: string | null;
    direction?: 'entry' | 'exit' | 'unknown';
    /** De dónde salió `direction` (plan E5); ausente en workers anteriores. */
    direction_source?: PassageDirectionSource;
    /**
     * Lo que DECLARÓ el worker cuando difiere de la fuente verificada en el
     * servidor (`direction_source` guarda siempre la efectiva). Solo lo escribe
     * el backend.
     */
    direction_source_declared?: PassageDirectionSource;
    /**
     * Id de la pasada a la que se sumó esta lectura por ser una variante de OCR
     * (patente de igual largo con un carácter distinto). Solo lo escribe el
     * backend. Es un id y no la patente: así la retención/supresión no dejan una
     * patente en claro en `meta`.
     */
    plate_variant_of_passage?: string;
    /**
     * Motivo por el que una cámara de acceso con sentido fijo no decidió esta
     * lectura (el vehículo iba en el sentido contrario). Solo lo escribe el
     * backend.
     */
    access_skipped_reason?: string;
    /**
     * Instantes del vehículo que mandó el worker (epoch ms; contracts/plate-track-meta.json).
     * Las columnas de `access_attempts` guardan la versión validada.
     */
    timing?: {
      firstSeenAt: number;
      wokeAt?: number;
      firstPlateReadAt: number;
      crossedAt?: number;
    };
    track?: {
      id: number;
      /** Id del track del VEHÍCULO (ByteTrack) en el worker; opcional. */
      vehicle_id?: number;
      reads: number;
      votes: number;
      winner_share: number;
    };
  } | null;

  @Column({ type: 'bigint', nullable: true })
  detectionTimestamp: number | null; // Timestamp real de detección desde el LPR (ms desde epoch)

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date; // Timestamp de recepción en backend

  /**
   * Fase 4 · P7.R (Ley 21.719): cuándo se anonimizó la detección (`plate` =
   * "******", `plate_raw` e imágenes a null; en sus intentos, `reason` y el
   * residente a null), por retención (`RETENTION_ACCESS_LOG_DAYS`) o por
   * supresión. La fila sigue: el dashboard la cuenta. `null` = sin anonimizar.
   */
  @Column({ type: 'timestamptz', nullable: true })
  anonymizedAt: Date | null;

  /**
   * Pasada a la que pertenece la lectura (`VehiclePassage`). `null` en datos
   * previos a las pasadas o si la pasada se descartó (ON DELETE SET NULL).
   */
  @Index('IDX_plate_detections_passage')
  @Column({ type: 'uuid', nullable: true })
  passageId: string | null;

  @ManyToOne(() => VehiclePassage, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'passageId' })
  passage?: VehiclePassage | null;

  @OneToMany(() => AccessAttempt, (a) => a.detection, { cascade: true })
  accessAttempts: AccessAttempt[];
}
