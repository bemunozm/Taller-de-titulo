import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { User } from '../../users/entities/user.entity';

/** Nombre del UNIQUE (usuario + evento): lo crea la migración. */
export const NOTIFICATION_PREFERENCE_UNIQUE =
  'UQ_notification_preferences_user_event';

/**
 * Preferencia de UN usuario sobre UN aviso del catálogo. Solo guarda lo que
 * el usuario cambió: `null` en un canal = "el valor de fábrica del catálogo"
 * (así un cambio del catálogo llega solo a quien no tocó nada).
 *
 * No hay borrado: restablecer un aviso deja ambos canales en `null`.
 */
@Entity({ name: 'notification_preferences' })
@Index(NOTIFICATION_PREFERENCE_UNIQUE, ['userId', 'eventKey'], { unique: true })
export class NotificationPreference {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'userId' })
  user: User;

  @Column({ type: 'uuid' })
  userId: string;

  /** Clave del catálogo (`notification-catalog.ts`). */
  @Column({ type: 'varchar', length: 64 })
  eventKey: string;

  /** Canal "dentro de Vigilia": `null` = valor de fábrica. */
  @Column({ type: 'boolean', nullable: true })
  inApp: boolean | null;

  /** Canal "con la app cerrada": `null` = valor de fábrica. */
  @Column({ type: 'boolean', nullable: true })
  push: boolean | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
