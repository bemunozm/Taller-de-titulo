import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from 'typeorm';
import { Visit } from '../../visits/entities/visit.entity';

/** Origin of a `ConciergeSession` (`source` column, varchar(16)). */
export const VIRTUAL_KIOSK_SESSION_SOURCE = 'virtual-kiosk';
export type ConciergeSessionSource =
  | 'web'
  | 'hub'
  | typeof VIRTUAL_KIOSK_SESSION_SOURCE;

export enum SessionStatus {
  ACTIVE = 'active',
  COMPLETED = 'completed',
  CANCELLED = 'cancelled',
  TIMEOUT = 'timeout',
}

/**
 * Residente notificado de una solicitud del conserje digital. Fase 4 · P7.R:
 * `name` queda en `null` cuando la sesión se anonimiza (se conserva el `id`).
 */
export interface NotifiedResident {
  id: string;
  name: string | null;
}

@Entity({ name: 'concierge_sessions' })
// Fase 4 · P7.R: índice parcial del barrido de retención (fecha de cierre,
// solo filas sin anonimizar). Lo crea la migración PrivacyRetention;
// `synchronize: false` evita que `migration:check` lo reporte o lo borre.
@Index('IDX_concierge_sessions_retention_candidates', { synchronize: false })
// Virtual kiosk calls: partial index behind the per-condominium daily cap and
// the per-house cap (migration ConciergeSessionVisitorCalls).
@Index('IDX_concierge_sessions_virtual_calls', { synchronize: false })
export class ConciergeSession {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 64, unique: true })
  sessionId: string; // ID de sesión para OpenAI

  @Column({ type: 'enum', enum: SessionStatus, default: SessionStatus.ACTIVE })
  status: SessionStatus;

  // Datos del visitante recolectados
  @Column({ type: 'varchar', length: 128, nullable: true })
  visitorName: string | null;

  @Column({ type: 'varchar', length: 32, nullable: true })
  visitorRut: string | null;

  @Column({ type: 'varchar', length: 15, nullable: true })
  visitorPhone: string | null;

  @Column({ type: 'varchar', length: 10, nullable: true })
  vehiclePlate: string | null;

  /**
   * What the visitor answered to "¿Vienes en vehículo?" (`null` = not asked or
   * not answered). `true` also when the plate they gave was rejected by format:
   * they still said they came by vehicle. Together with `vehiclePlate` it
   * decides which access opens on approval (`conciergeAccessType`).
   */
  @Column({ type: 'boolean', nullable: true })
  arrivesByVehicle: boolean | null;

  @Column({ type: 'varchar', length: 256, nullable: true })
  visitReason: string | null;

  @Column({ type: 'varchar', length: 50, nullable: true })
  destinationHouse: string | null;

  // Residentes contactados (todos los miembros de la familia). Fase 4 · P4:
  // sin el campo `responded` (nunca se actualizaba; quién respondió vive en
  // `visits.respondedById`). Las filas viejas que lo traen son inocuas.
  @Column({ type: 'jsonb', nullable: true })
  residentsNotified: NotifiedResident[] | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  residentResponse: 'approved' | 'denied' | 'pending' | null;

  /**
   * Fase 4 · P4: resultado EFECTIVO de una respuesta aprobada: `true` solo si
   * el ingreso quedó registrado por esta respuesta Y un hub físico recibió la
   * orden de apertura. `null` mientras no hay respuesta aprobada o mientras
   * se procesa (lo lee `/status`, el respaldo por polling del kiosko). Se
   * escribe junto con `residentResponse`, después de decidir la apertura.
   */
  @Column({ type: 'boolean', nullable: true })
  entryRegistered: boolean | null;

  /**
   * Solicitudes al residente enviadas en esta llamada (máximo 2: la original y
   * UNA extra, sea reenvío tras "sin respuesta" o insistencia tras un rechazo;
   * `MAX_RESIDENT_REQUESTS_PER_SESSION`). Lo reservan `notifyResident` y
   * `resendNotification` con un UPDATE condicionado (compare-and-set).
   */
  @Column({ type: 'integer', default: 0 })
  residentRequestCount: number;

  /**
   * La solicitud vigente es la insistencia tras un rechazo (segunda y
   * última): el detalle la muestra como "La visita insiste" con el mensaje
   * de la visita. Un recordatorio de la misma solicitud NO la marca.
   */
  @Column({ type: 'boolean', default: false })
  residentRequestInsisted: boolean;

  // Socket del visitante/agente para notificaciones en tiempo real
  @Column({ type: 'varchar', length: 64, nullable: true })
  visitorSocketId: string | null;

  // Hub físico que inició la sesión (si aplica)
  @Column({ type: 'varchar', length: 64, nullable: true })
  hubId: string | null;

  // Session origin: 'web' (frontend), 'hub' (a device: Raspberry Pi or web
  // kiosk) or 'virtual-kiosk' (a visitor's phone, printed QR).
  @Column({ type: 'varchar', length: 16, default: 'web' })
  source: ConciergeSessionSource;

  /**
   * Virtual kiosk: visitor session (phone) that owns the call
   * (`VisitorSessionClaims.visitorId`, random, does not identify a person).
   * `null` for device sessions. Together with `hubId` it is the ownership key:
   * a visitor only operates THEIR session, and a fixed kiosk never a visitor's.
   */
  @Column({ type: 'varchar', length: 22, nullable: true })
  visitorId: string | null;

  /**
   * Virtual kiosk: family (house) being called, pinned by the backend when the
   * call is created or on the first notice. It stops `notificar_residente` from
   * reaching another house and backs the per-house call cap. No FK: it is a
   * control reference and the family may be removed later.
   */
  @Column({ type: 'uuid', nullable: true })
  targetFamilyId: string | null;

  /**
   * Virtual kiosk: a call created with an AMBIGUOUS house number (several
   * houses share it) is not pinned yet; these are the families that matched
   * the number. On its first notice the call can be pinned only to one of
   * them, never to any other house of the condominium.
   */
  @Column({ type: 'jsonb', nullable: true })
  targetFamilyCandidates: string[] | null;

  /**
   * Virtual kiosk: when the voice of the call was actually established (the
   * provider created the session and the sideband attached). `null` for a
   * request that failed before that. Only established calls count for the
   * daily cap of the condominium and for the per-house cap.
   */
  @Column({ type: 'timestamptz', nullable: true })
  voiceEstablishedAt: Date | null;

  /**
   * Direct visitor-resident call (docs/modulos/kiosco-voz-gpt-live.md,
   * "Llamada directa con el residente"): when a resident took it. At most one
   * per session; the conditional UPDATE on `IS NULL` is the claim that
   * survives restarts. The live state lives in memory (`DirectCallRegistry`).
   */
  @Column({ type: 'timestamptz', nullable: true })
  directCallStartedAt: Date | null;

  /** When the direct call ended (any cause; the cause goes to the audit). */
  @Column({ type: 'timestamptz', nullable: true })
  directCallEndedAt: Date | null;

  /** Resident who took the direct call. No FK: a traceability reference. */
  @Column({ type: 'uuid', nullable: true })
  directCallAnsweredByUserId: string | null;

  /**
   * The visitor asked Sofía to talk with the resident
   * (`pedir_hablar_con_residente`): the resident sees "La visita pide hablar
   * contigo". It never connects anything by itself.
   */
  @Column({ type: 'boolean', default: false })
  visitorWantsToTalk: boolean;

  // Fase 1, Bloque A1 (docs/modulos/agente-cerebro.md §7): tenant de la
  // sesión, derivado del Hub físico (`Hub.organizationId`, ver
  // ConciergeAuthGuard/HubAuthGuard) o de la sesión de usuario humano
  // (better-auth/JWT legacy). Mismo patrón que el resto de columnas
  // `organizationId` de Fase 0 — ver docstring en
  // src/cameras/entities/camera.entity.ts: nullable porque sesiones sin
  // tenant resuelto (hub aún no asociado a un condominio) caen en el "cajón
  // nulo" en vez de romper (stampOrganizationId).
  @Index()
  @Column({ type: 'uuid', nullable: true })
  organizationId: string | null;

  // Visita creada (si fue aprobada)
  @ManyToOne(() => Visit, { nullable: true })
  createdVisit: Visit | null;

  // Metadata
  @Column({ type: 'jsonb', nullable: true })
  transcript: any; // Array de mensajes

  @Column({ type: 'jsonb', nullable: true })
  functionCalls: any; // Log de llamadas a funciones

  @Column({ type: 'timestamptz', nullable: true })
  startTime: Date;

  @Column({ type: 'timestamptz', nullable: true })
  endTime: Date | null;

  /**
   * Fase 4 · P7.R (Ley 21.719): cuándo se anonimizó la sesión terminal (datos
   * del visitante a null, nombres de `residentsNotified` a null conservando
   * los ids, `transcript`/`functionCalls` = []), por retención
   * (`RETENTION_VISITS_DAYS`) o por supresión. `null` = sin anonimizar.
   */
  @Column({ type: 'timestamptz', nullable: true })
  anonymizedAt: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
