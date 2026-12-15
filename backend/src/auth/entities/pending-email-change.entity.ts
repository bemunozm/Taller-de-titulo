import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  OneToOne,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import { User } from '../../users/entities/user.entity';

/** Largo de la dirección (RFC 5321); el mismo tope que el DTO. */
export const PENDING_EMAIL_MAX_LENGTH = 254;

/** Nombre de la tabla (lo usan las consultas SQL de otros módulos). */
export const PENDING_EMAIL_CHANGES_TABLE = 'pending_email_changes';

/**
 * Cambio de correo PROPIO que espera la confirmación de la dirección nueva.
 *
 * Una persona tiene, como máximo, UN cambio pendiente (`userId` único): pedir
 * otro reemplaza al anterior. El correo de la cuenta (`user.email`) no cambia
 * hasta que se abre el enlace enviado a `newEmail`.
 *
 * El token del enlace NUNCA se guarda: solo su SHA-256 (`tokenHash`), así que
 * una lectura de la tabla no permite confirmar un cambio. Es de un solo uso
 * (la fila se borra al confirmar) y vence (`expiresAt`).
 *
 * `newEmail` es un dato personal: la fila se borra al confirmar, cancelar,
 * cambiar la contraseña, deshabilitar o anonimizar la cuenta, y el barrido de
 * retención borra las vencidas. `ON DELETE CASCADE`: sin cuenta no hay cambio.
 */
@Entity({ name: PENDING_EMAIL_CHANGES_TABLE })
@Unique('UQ_pending_email_changes_userId', ['userId'])
@Unique('UQ_pending_email_changes_tokenHash', ['tokenHash'])
@Index('IDX_pending_email_changes_expiresAt', ['expiresAt'])
export class PendingEmailChange {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'PK_pending_email_changes',
  })
  id: string;

  @Column({ type: 'uuid' })
  userId: string;

  @OneToOne(() => User, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'userId',
    foreignKeyConstraintName: 'FK_pending_email_changes_userId_user',
  })
  user?: User;

  /** Dirección nueva, en minúsculas. */
  @Column({ type: 'varchar', length: PENDING_EMAIL_MAX_LENGTH })
  newEmail: string;

  /** SHA-256 (hex) del token del enlace. Nunca el token. */
  @Column({ type: 'varchar', length: 64 })
  tokenHash: string;

  @Column({ type: 'timestamptz' })
  expiresAt: Date;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
