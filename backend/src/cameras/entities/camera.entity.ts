import { Role } from 'src/roles/entities/role.entity';
import type { LprSettings } from '../lpr-settings';
import type { GuardianPassageLine } from '../guardian-passage-line';
import {
	DEFAULT_GUARDIAN_FACE_MODE,
	type GuardianFaceMode,
} from '../guardian-face-mode';
import {
	guardianZonesTransformer,
	type GuardianZoneConfig,
} from '../guardian-zones';
import { Column, Entity, Index, JoinTable, ManyToMany, PrimaryGeneratedColumn } from 'typeorm';

/** Vértice de una zona del Guardián, normalizado al cuadro (0 a 1). */
export interface GuardianZonePoint {
	x: number;
	y: number;
}

/** Zona del Guardián: un polígono (al menos 3 vértices). */
export type GuardianZone = GuardianZonePoint[];

@Entity()
export class Camera {
	@PrimaryGeneratedColumn('uuid')
	id: string;

	// Tarea #19 (docs/modulos/auth-multitenant.md §7): tenant = condominio.
	// `null` = cámara legacy sin condominio asignado (pre-#19) o creada por
	// super-admin sin especificarlo. Sin FK gestionada por TypeORM a propósito:
	// `organization` es una tabla de better-auth (no una entidad TypeORM), mismo
	// criterio que la relación `user` <-> `session`/`account` (ver
	// src/auth/better-auth.ts). Scoping real vía TenantContextService
	// (src/common/tenant/).
	@Index()
	@Column({ type: 'uuid', nullable: true })
	organizationId: string | null;

	@Column({ type: 'varchar', length: 150 })
	name: string;

	@Column({ type: 'varchar', length: 200, nullable: true })
	location: string;

	// Encrypted RTSP URL or source identifier
	@Column({ type: 'text', nullable: true })
	encryptedSourceUrl: string;

	// Optional mount path / stream id to expose in MediaMTX (e.g. live/cam1)
	@Column({ type: 'varchar', length: 150, nullable: true, unique: true })
	mountPath: string;

	@Column({ type: 'boolean', default: false })
	registeredInMediamtx: boolean;

	@Column({ type: 'boolean', default: false })
	enableLpr: boolean;

	@Column({ type: 'boolean', default: false })
	enableGuardian: boolean;

	// Polígonos del Guardián Visual en coordenadas normalizadas (0 a 1). Fase
	// 4 · P9: los valida `UpdateGuardianZonesDto`; los lee el LPR. Siempre en
	// formato nuevo `{ points, type, loiterSeconds? }`: el transformer convierte
	// las filas legacy (`[[{x,y}]]`) al leer.
	@Column({
		type: 'jsonb',
		nullable: true,
		default: [],
		transformer: guardianZonesTransformer,
	})
	guardianZones: GuardianZoneConfig[] | null;

	// Línea de paso de la bitácora peatonal del Guardián (coordenadas
	// normalizadas 0 a 1). `null` = la cámara no lleva bitácora. La valida
	// `UpdateGuardianPassageLineDto` y la lee el worker en
	// `GET /anomalies/cameras/:id/zones` (clave `passageLine`).
	@Column({ type: 'jsonb', nullable: true })
	guardianPassageLine: GuardianPassageLine | null;

	// Nivel del modulo de rostro del Guardian (`off` | `bestshot`; ver
	// `guardian-face-mode.ts`). Lo valida `UpdateGuardianFaceDto` y lo lee el
	// worker en `GET /anomalies/cameras/:id/zones` (clave `faceMode`).
	@Column({ type: 'varchar', length: 16, default: DEFAULT_GUARDIAN_FACE_MODE })
	guardianFaceMode: GuardianFaceMode;

	// Configuración de visión LPR por cámara (acción, dirección, zona, recorte,
	// etc.). `null` = defaults del worker. La valida `UpdateLprSettingsDto` y la
	// lee el worker por pull (`GET /workers/cameras/:id/lpr-settings`).
	@Column({ type: 'jsonb', nullable: true })
	lprSettings: LprSettings | null;

	@Column({ type: 'boolean', default: true })
	active: boolean;

	@ManyToMany(() => Role, (role) => role.cameras, { eager: false })
	@JoinTable({ name: 'camera_roles' })
	roles: Role[];
}

/**
 * `encryptedSourceUrl` es una credencial (RTSP con usuario y contraseña del
 * NVR, cifrada) y NUNCA debe salir hacia un cliente. Toda serialización JSON de
 * una `Camera` (respuestas HTTP, WebSocket, relaciones anidadas como
 * `Role.cameras` o `PedestrianPassage.camera`, captura de auditoría) pasa por
 * este `toJSON` y la omite. Las lecturas internas (`camera.encryptedSourceUrl`:
 * descifrado para MediaMTX, workers, `source`, `has-source`) no cambian porque
 * es una propiedad normal de la instancia. Las rutas que SI exponen la URL
 * descifrada (`GET /cameras/:id/source`, workers) arman su propio objeto.
 *
 * Se instala en el prototipo y no como método de la clase para no cambiar el
 * tipo `Camera` (los literales parciales de los specs seguirían compilando).
 */
Object.defineProperty(Camera.prototype, 'toJSON', {
	value: function toJSON(this: Camera): Omit<Camera, 'encryptedSourceUrl'> {
		const { encryptedSourceUrl, ...safe } = this;
		void encryptedSourceUrl;
		return safe;
	},
	enumerable: false,
	writable: true,
	configurable: true,
});
