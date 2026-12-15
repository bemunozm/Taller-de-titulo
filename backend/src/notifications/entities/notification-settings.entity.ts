import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  OneToOne,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import { User } from '../../users/entities/user.entity';

/** Horario de "No molestar" de fábrica (hora de Chile, `America/Santiago`). */
export const DEFAULT_DND_FROM = '22:00';
export const DEFAULT_DND_TO = '07:00';

/**
 * Ajustes de avisos de UN usuario: "No molestar". Una fila por usuario, que se
 * crea al primer cambio; sin fila valen los valores de fábrica (apagado).
 *
 * "No molestar" silencia SOLO el canal con la app cerrada y solo lo no
 * urgente; dentro de Vigilia los avisos se guardan igual. Las horas son
 * `HH:mm` en horario de Chile y el tramo puede cruzar la medianoche.
 */
@Entity({ name: 'notification_settings' })
export class NotificationSettings {
  @PrimaryColumn({ type: 'uuid' })
  userId: string;

  @OneToOne(() => User, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'userId' })
  user: User;

  @Column({ type: 'boolean', default: false })
  dndEnabled: boolean;

  @Column({ type: 'varchar', length: 5, default: DEFAULT_DND_FROM })
  dndFrom: string;

  @Column({ type: 'varchar', length: 5, default: DEFAULT_DND_TO })
  dndTo: string;

  /** "Lo urgente suena igual": lo que pide respuesta y las alertas de seguridad pasan. */
  @Column({ type: 'boolean', default: true })
  dndAllowUrgent: boolean;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
