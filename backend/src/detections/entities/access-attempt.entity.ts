import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  CreateDateColumn,
  UpdateDateColumn,
  JoinColumn,
  Index,
} from 'typeorm';
import { PlateDetection } from './plate-detection.entity';
import { User } from '../../users/entities/user.entity';
import { VehiclePassage } from './vehicle-passage.entity';

@Entity({ name: 'access_attempts' })
// Tiempo de respuesta de apertura (`gateResponse`): intentos con la apertura confirmada por el ESP32.
@Index(
  'IDX_access_attempts_org_open_confirmed',
  ['organizationId', 'openConfirmedAt'],
  {
    where: '"openConfirmedAt" IS NOT NULL',
  },
)
// Listados por condominio y fecha (trazabilidad). La migración lo crea con
// `createdAt DESC`; TypeORM no modela el orden del índice y no lo compara.
@Index('IDX_access_attempts_org_created_at', ['organizationId', 'createdAt'])
// Una pasada tiene a lo sumo UN intento: lo garantiza la BD, no solo el código.
@Index('UQ_access_attempts_passage', ['passageId'], {
  unique: true,
  where: '"passageId" IS NOT NULL',
})
export class AccessAttempt {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  // Tarea #19 (docs/modulos/auth-multitenant.md §7) — resource-derived: se
  // copia desde `detection.organizationId` (a su vez derivado de la cámara,
  // ver DetectionsService.createDetection). NO viene de TenantContext: estos
  // registros los crea el worker LPR sin sesión de usuario (endpoint sin
  // AuthGuard, ver DetectionsController). Filtrado por tenant en los
  // endpoints de lectura (listAttempts/listPendingDetections) queda
  // PENDIENTE — ver reporte de la tarea #19.
  @Index()
  @Column({ type: 'uuid', nullable: true })
  organizationId: string | null;

  // patente, reconocimiento facial, visitante, manual, app.
  @Column({ type: 'varchar', length: 128, nullable: true })
  method: string | null;

  @Column({ type: 'varchar', length: 64 })
  decision: string; // "Permitido", "Denegado", "Pendiente"

  @Column({ type: 'text', nullable: true })
  reason: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;

  // Relacion con tabla de users: si se conoce el residente/propietario
  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'residente_id' })
  residente: User | null;

  @ManyToOne(() => PlateDetection, (d) => d.accessAttempts, {
    onDelete: 'CASCADE',
  })
  detection: PlateDetection;

  /** Pasada (`VehiclePassage`) de la que este intento es el único con efectos. */
  @Column({ type: 'uuid', nullable: true })
  passageId: string | null;

  @ManyToOne(() => VehiclePassage, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'passageId' })
  passage?: VehiclePassage | null;

  // Campos para decisiones pendientes que requieren aprobación del conserje
  @Column({ type: 'timestamptz', nullable: true })
  expiresAt: Date | null; // Solo para decisiones "Pendiente"

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'responded_by_id' })
  respondedBy: User | null; // Conserje que tomó la decisión

  @Column({ type: 'timestamptz', nullable: true })
  respondedAt: Date | null; // Cuándo se tomó la decisión

  @Column({ type: 'uuid', nullable: true })
  notificationId: string | null; // ID de la notificación enviada al conserje

  /**
   * Referencia (id o mountPath, como `PlateDetection.cameraId`) de la cámara
   * cuya lectura pidió la aprobación del conserje. Distinta de
   * `detection.cameraId` cuando una cámara de acceso promueve una pasada
   * iniciada por una de solo registro. `null` si el intento no pidió
   * aprobación (o es anterior a esta columna).
   */
  @Column({ type: 'varchar', length: 128, nullable: true })
  requestedByCameraId: string | null;

  // Métrica de rendimiento: tiempo entre detección y decisión
  @Column({ type: 'int', nullable: true })
  responseTimeMs: number | null; // Tiempo de respuesta en milisegundos (T2 - T1)

  // Instantes del camino de apertura AUTOMÁTICA por patente (contracts/metrics-lpr.json ->
  // gateResponse). Solo los llena la decisión automática (no las aprobaciones del conserje).
  // vehicleFirstSeenAt / wokeAt / firstPlateReadAt / crossedAt vienen del worker (`meta.timing`);
  // emittedAt = `detectionTimestamp`; decidedAt, openOrderedAt y openConfirmedAt los fija el backend
  // (esta última al recibir `relay_pulsed` del hub con el commandId de la orden).
  @Column({ type: 'timestamptz', nullable: true })
  vehicleFirstSeenAt: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  wokeAt: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  firstPlateReadAt: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  crossedAt: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  emittedAt: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  decidedAt: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  openOrderedAt: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  openConfirmedAt: Date | null;
}
