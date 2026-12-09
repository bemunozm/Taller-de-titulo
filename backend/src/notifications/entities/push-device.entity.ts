import {
  Column,
  CreateDateColumn,
  DeleteDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { User } from '../../users/entities/user.entity';

/** Nombre del UNIQUE del endpoint: lo crea la migración. */
export const PUSH_DEVICE_ENDPOINT_UNIQUE = 'UQ_push_devices_endpoint';

/** Largo máximo del endpoint de una suscripción (los de FCM, Mozilla y Apple miden < 600). */
export const PUSH_ENDPOINT_MAX_LENGTH = 1024;

/**
 * Equipo (navegador o app instalada) suscrito a los avisos con la app
 * cerrada (Web Push). Una fila por suscripción.
 *
 * SENSIBLE: `endpoint`, `p256dh` y `auth` son la capacidad de enviarle avisos
 * a ese equipo. Nunca se devuelven por la API ni se escriben en logs o en la
 * auditoría (ver `PushDeviceView`).
 *
 * Borrado lógico: `deletedAt` marca el equipo dado de baja (el usuario lo
 * quitó, el servicio de push respondió 404/410, falló demasiadas veces o pasó
 * mucho tiempo sin actividad). Volver a registrar el mismo endpoint lo
 * reactiva.
 */
@Entity({ name: 'push_devices' })
@Index(PUSH_DEVICE_ENDPOINT_UNIQUE, ['endpoint'], { unique: true })
@Index('IDX_push_devices_user', ['userId'])
export class PushDevice {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'userId' })
  user: User;

  @Column({ type: 'uuid' })
  userId: string;

  /** Condominio del usuario al registrar el equipo (`null`: super administrador). */
  @Column({ type: 'uuid', nullable: true })
  organizationId: string | null;

  @Column({ type: 'varchar', length: PUSH_ENDPOINT_MAX_LENGTH })
  endpoint: string;

  @Column({ type: 'varchar', length: 255 })
  p256dh: string;

  @Column({ type: 'varchar', length: 255 })
  auth: string;

  /** Etiqueta legible derivada del user agent ("Chrome en Windows"). */
  @Column({ type: 'varchar', length: 80 })
  label: string;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  /** Última vez que el equipo se registró o confirmó que sigue activo. */
  @Column({ type: 'timestamptz' })
  lastSeenAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  lastSuccessAt: Date | null;

  @Column({ type: 'int', default: 0 })
  consecutiveFailures: number;

  @DeleteDateColumn({ type: 'timestamptz', nullable: true })
  deletedAt: Date | null;
}
