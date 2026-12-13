import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { User } from '../../users/entities/user.entity';

/** Nombre de la tabla (lo usan las consultas SQL del servicio). */
export const ACCOUNT_ATTEMPTS_TABLE = 'account_attempts';

/**
 * Un intento que cuenta contra un tope por CUENTA y por clase (`kind`).
 *
 * Reemplaza los contadores en memoria del proceso: estos sobreviven a un
 * reinicio y valen para todas las instancias. Hoy sirve a dos topes:
 *  - `wrong-password`: contraseñas incorrectas en `POST /auth/email-change`,
 *    `POST /auth/update-password` y `POST /auth/check-password` (una fila por
 *    intento fallido; las tres rutas suman en el mismo contador).
 *  - `email-change-request`: cambios de correo pedidos con la contraseña
 *    correcta (`POST /auth/email-change`).
 *
 * Una fila no lleva ningún dato personal (solo cuenta, clase y hora) y se
 * borra con la cuenta (`ON DELETE CASCADE`). Las de más de un día se limpian
 * solas al reservar un intento (`AccountAttemptsService`).
 */
@Entity({ name: ACCOUNT_ATTEMPTS_TABLE })
@Index('IDX_account_attempts_userId_kind_createdAt', [
  'userId',
  'kind',
  'createdAt',
])
export class AccountAttempt {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'PK_account_attempts',
  })
  id: string;

  @Column({ type: 'uuid' })
  userId: string;

  @ManyToOne(() => User, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'userId',
    foreignKeyConstraintName: 'FK_account_attempts_userId_user',
  })
  user?: User;

  @Column({ type: 'varchar', length: 40 })
  kind: string;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
