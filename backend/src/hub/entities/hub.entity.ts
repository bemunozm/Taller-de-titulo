import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from 'typeorm';

/**
 * Tipo de dispositivo que provisiona/autentica este `Hub` (tarea "kiosko web
 * como device del condominio", 2026-07-12): hasta ahora todo `Hub` era
 * implícitamente un `physical-hub` (Raspberry Pi con teclado/relés GPIO).
 * `web-kiosk` modela el totem web de `/digital-concierge` como el MISMO tipo
 * de credencial de máquina (mismo `secretHash`/`HubAuthGuard`) pero SIN
 * control de GPIO/relés — ver `Hub.config`.
 *
 * `virtual-kiosk` NO es un dispositivo: es la identidad PÚBLICA de un
 * condominio para el QR impreso en el acceso (docs/modulos/kiosco-virtual.md).
 * No tiene `secretHash` utilizable: nunca se autentica por `X-Hub-Secret` ni
 * por el socket `/hub`, y no recibe `hub:door_open`. Solo se identifica por
 * `publicAccessToken` (y las sesiones de visitante que de él nacen).
 */
export enum HubType {
  PHYSICAL_HUB = 'physical-hub',
  WEB_KIOSK = 'web-kiosk',
  VIRTUAL_KIOSK = 'virtual-kiosk',
}

@Entity({ name: 'hubs' })
export class Hub {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  // Retrocompat (migración `AddTypeToHubs`): todo hub existente antes de esta
  // columna quedó como `physical-hub` (default de columna) — eran, de hecho,
  // Raspberry Pi físicas, así que el default no cambia su comportamiento real.
  @Column({ type: 'enum', enum: HubType, default: HubType.PHYSICAL_HUB })
  type: HubType;

  // Tarea #19 (docs/modulos/auth-multitenant.md §7). Se estampa en
  // `HubsService.provision` (Fase 1, Bloque A1.1, docs/modulos/agente-cerebro.md
  // §7/§11) — "un hub sirve a UN condominio" (decisión de la tarea), sin
  // multi-org por hub. Ver docstring en src/cameras/entities/camera.entity.ts
  // sobre el diseño general de esta columna en el resto de entidades.
  @Index()
  @Column({ type: 'uuid', nullable: true })
  organizationId: string | null;

  @Column({ type: 'varchar', length: 64, unique: true })
  hubId: string; // hub-001, hub-002, etc.

  // Fase 1, Bloque A1.1 (docs/modulos/agente-cerebro.md §7/§11 — H1): hash
  // bcrypt (mismo `hashPassword` de src/auth/utils/auth.util.ts) del secret
  // PROPIO de este hub — reemplaza el `HUB_SECRET` global compartido (todos
  // los hubs usaban el mismo valor, así que un hub de un condominio podía
  // mandar el `X-Hub-Id` de otro y suplantarlo). El secret en claro solo se
  // devuelve UNA VEZ, en la respuesta de `HubsService.provision`/
  // `rotateSecret` — nunca se persiste ni se loguea. Nullable porque un hub
  // creado sin CRUD (filas legacy previas a esta tarea) no tiene secret
  // propio todavía: `HubAuthGuard` lo rechaza explícitamente en vez de caer a
  // un fallback inseguro.
  @Column({ type: 'varchar', length: 255, nullable: true })
  secretHash: string | null;

  // Solo `virtual-kiosk`: identificador PÚBLICO del condominio (128 bits,
  // base64url) que va impreso en el QR de la entrada. Se guarda en claro a
  // propósito (el administrador debe poder volver a ver el afiche); no es un
  // secreto de dispositivo y no sirve en `HubAuthGuard`. `null` en el resto.
  @Index('IDX_hubs_public_access_token', { unique: true })
  @Column({ type: 'varchar', length: 64, nullable: true })
  publicAccessToken: string | null;

  /** Última generación/rotación de `publicAccessToken`. */
  @Column({ type: 'timestamptz', nullable: true })
  publicAccessTokenRotatedAt: Date | null;

  @Column({ type: 'varchar', length: 256 })
  location: string; // "Edificio A - Panel de Calle"

  @Column({ type: 'varchar', length: 128, nullable: true })
  description: string | null;

  @Column({ type: 'boolean', default: true })
  active: boolean;

  @Column({ type: 'varchar', length: 64, nullable: true })
  firmwareVersion: string | null; // 1.0.0

  @Column({ type: 'jsonb', nullable: true })
  config: any; // {relayPins: [17,27,22,23], audioDevice: "plughw:1,0"}

  /**
   * Kiosks only (`web-kiosk`, `virtual-kiosk`): ordered ids of the cameras of
   * the entrance this kiosk serves. During a direct call the resident who
   * answered may watch ONLY these, and only while the call lives
   * (docs/modulos/kiosco-voz-gpt-live.md §17, "Cámaras de la entrada"). The
   * condominium administrator chooses them (`EntranceCamerasService`). No FK
   * (Postgres arrays cannot have one): reads keep only the active cameras of
   * the same condominium, so a camera removed later simply disappears. Empty =
   * no video in the call.
   */
  @Column({ type: 'uuid', array: true, default: () => "'{}'" })
  entranceCameraIds: string[];

  @Column({ type: 'timestamptz', nullable: true })
  lastSeen: Date | null;

  @Column({ type: 'varchar', length: 45, nullable: true })
  ipAddress: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
