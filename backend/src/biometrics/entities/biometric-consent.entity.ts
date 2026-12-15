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
import {
  CONSENT_IP_MAX_LENGTH,
  CONSENT_TEXT_VERSION_MAX_LENGTH,
  CONSENT_USER_AGENT_MAX_LENGTH,
  REVOKE_REASONS,
  type RevokeReason,
} from '../biometrics.constants';

/**
 * UNIQUE parcial: un solo consentimiento vigente por persona Y condominio (lo
 * crea la migración).
 */
export const ACTIVE_CONSENT_UNIQUE_INDEX =
  'UQ_biometric_consents_active_user_org';

/**
 * Consentimiento biométrico de una persona, en un condominio, para registrar
 * su rostro. Un solo consentimiento VIGENTE por persona y condominio
 * (`revokedAt IS NULL`; índice único parcial): una cuenta que opera en dos
 * condominios consiente (y revoca) por separado en cada uno. Las filas nunca
 * se borran: una revocación solo fija `revokedAt`, quién y por qué; dar el
 * consentimiento de nuevo crea una fila nueva.
 *
 * Guarda además la evidencia de lo que se aceptó: el hash del texto
 * (`textSha256`), la edad registrada al otorgar (`ageAtGrant`), la IP y el
 * user-agent (estos dos se borran al anonimizar la cuenta o suprimir sus datos).
 *
 * Las FK a `user` son `ON DELETE CASCADE` (`userId`) y `SET NULL`
 * (`revokedById`): la aplicación nunca borra usuarios (los deshabilita y
 * anonimiza), así que solo una baja manual de la fila arrastra su biometría.
 */
// El UNIQUE parcial lo crea la migración; `synchronize: false` evita que
// `migration:check` lo reporte o lo borre.
@Entity({ name: 'biometric_consents' })
@Index('IDX_biometric_consents_org_user', ['organizationId', 'userId'])
@Index(ACTIVE_CONSENT_UNIQUE_INDEX, { synchronize: false })
export class BiometricConsent {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'PK_biometric_consents',
  })
  id: string;

  @Column({ type: 'uuid' })
  organizationId: string;

  @Column({ type: 'uuid' })
  userId: string;

  @ManyToOne(() => User, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'userId',
    foreignKeyConstraintName: 'FK_biometric_consents_user',
  })
  user?: User;

  /** Versión del texto que aceptó la persona. */
  @Column({ type: 'varchar', length: CONSENT_TEXT_VERSION_MAX_LENGTH })
  textVersion: string;

  /** SHA-256 (hex) del texto exacto que se mostró y aceptó. */
  @Column({ type: 'varchar', length: 64 })
  textSha256: string;

  /** Declaró ser mayor de 18 años (siempre `true`: se exige al otorgar). */
  @Column({ type: 'boolean', default: false })
  adultDeclared: boolean;

  /** Edad que registraba la cuenta al otorgar; `null` si no registraba edad. */
  @Column({ type: 'int', nullable: true })
  ageAtGrant: number | null;

  /** IP desde la que se otorgó (evidencia; se borra al anonimizar). */
  @Column({ type: 'varchar', length: CONSENT_IP_MAX_LENGTH, nullable: true })
  ip: string | null;

  /** User-agent con el que se otorgó, truncado (evidencia; se borra al anonimizar). */
  @Column({
    type: 'varchar',
    length: CONSENT_USER_AGENT_MAX_LENGTH,
    nullable: true,
  })
  userAgent: string | null;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  grantedAt: Date;

  /** `null` = vigente. */
  @Column({ type: 'timestamptz', nullable: true })
  revokedAt: Date | null;

  /** Quién revocó; `null` si lo hizo la propia persona o el sistema. */
  @Column({ type: 'uuid', nullable: true })
  revokedById: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'revokedById',
    foreignKeyConstraintName: 'FK_biometric_consents_revokedBy',
  })
  revokedBy?: User | null;

  @Column({ type: 'enum', enum: REVOKE_REASONS, nullable: true })
  revokeReason: RevokeReason | null;

  /** Fotos rechazadas en la ventana en curso (solo un contador: nada de la imagen). */
  @Column({ type: 'int', default: 0 })
  rejectedCount: number;

  /** Inicio de la ventana del contador de rechazos. */
  @Column({ type: 'timestamptz', nullable: true })
  rejectedWindowStartedAt: Date | null;

  /** Último rechazo. */
  @Column({ type: 'timestamptz', nullable: true })
  lastRejectedAt: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
