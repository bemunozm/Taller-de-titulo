import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { VehiclePassage } from './vehicle-passage.entity';

/** Cómo se leyó la patente de un cruce (`contracts/vehicle-crossings.json`). */
export const CROSSING_READ_BY = ['self', 'other_camera', 'none'] as const;
export type CrossingReadBy = (typeof CROSSING_READ_BY)[number];

/** Sentido medido de un cruce (siempre cruce de línea: no existe `unknown`). */
export const CROSSING_DIRECTIONS = ['entry', 'exit'] as const;
export type CrossingDirection = (typeof CROSSING_DIRECTIONS)[number];

/**
 * Cruce de un VEHÍCULO por la línea de dirección de una cámara LPR, con o sin
 * patente leída (`contracts/vehicle-crossings.json`). Es el denominador de la
 * métrica de lectura de patentes: cada fila con `counted = true` es un
 * vehículo que entró o salió del condominio.
 *
 * `plate_detections` y `vehicle_passages` siguen exigiendo patente (no se
 * relajan): los vehículos sin patente leída viven solo aquí.
 *
 * Retención igual a la de `plate_detections`: las fotos vencen con
 * `RETENTION_IMAGES_DAYS`, la patente se enmascara con
 * `RETENTION_ACCESS_LOG_DAYS` (o por supresión) y la fila sigue para que las
 * métricas cuenten.
 */
@Entity({ name: 'vehicle_crossings' })
// Listados y métricas por condominio y rango de fecha del cruce.
@Index('IDX_vehicle_crossings_org_crossed_at', ['organizationId', 'crossedAt'])
// Reenvío idempotente del worker (un reintento no duplica el cruce).
@Index(
  'UQ_vehicle_crossings_ingest',
  ['organizationId', 'cameraId', 'vehicleUid', 'crossedAt'],
  { unique: true },
)
// Una pasada se enlaza a lo sumo a UN cruce: lo garantiza la BD.
@Index('UQ_vehicle_crossings_passage', ['passageId'], {
  unique: true,
  where: '"passageId" IS NOT NULL',
})
export class VehicleCrossing {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  organizationId: string;

  /** Id (UUID) de la cámara que midió el cruce. */
  @Column({ type: 'uuid' })
  cameraId: string;

  /** Id canónico del vehículo en el worker (no es global: solo desambigua). */
  @Column({ type: 'int' })
  vehicleUid: number;

  @Column({ type: 'varchar', length: 16 })
  direction: CrossingDirection;

  @Column({ type: 'timestamptz' })
  crossedAt: Date;

  @Column({ type: 'timestamptz' })
  firstSeenAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  wokeAt: Date | null;

  /** Patente normalizada que el worker ya había emitido para el vehículo (se enmascara con la retención). */
  @Column({ type: 'varchar', length: 64, nullable: true })
  plate: string | null;

  @Column({ type: 'uuid', nullable: true })
  passageId: string | null;

  @ManyToOne(() => VehiclePassage, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'passageId' })
  passage?: VehiclePassage | null;

  @Column({ type: 'varchar', length: 16, default: 'none' })
  readBy: CrossingReadBy;

  /** `true` si la cámara contaba al llegar el cruce, o lo recalculó `CrossingRecountService`. */
  @Column({ type: 'boolean', default: false })
  counted: boolean;

  /** Claves en R2 (nunca salen en una respuesta HTTP). */
  @Column({ type: 'varchar', length: 512, nullable: true })
  snapshotKey: string | null;

  @Column({ type: 'varchar', length: 512, nullable: true })
  frameKey: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  anonymizedAt: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
