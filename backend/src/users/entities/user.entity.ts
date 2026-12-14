import { Role } from 'src/roles/entities/role.entity';
import { Token } from 'src/tokens/entities/token.entity';
import { Family } from 'src/families/entities/family.entity';
import {
  Column,
  DeleteDateColumn,
  Entity,
  JoinColumn,
  JoinTable,
  ManyToMany,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

/**
 * User canónico (Fase 0, tarea #16 — docs/modulos/auth-multitenant.md sección 4,
 * opción C). Esta es la ÚNICA tabla de usuario del sistema: la misma tabla física
 * `user` que lee/escribe better-auth (src/auth/better-auth.ts) para identidad y
 * sesión, extendida acá con los campos de dominio de la app.
 *
 * Quién es dueño de qué columna:
 * - Nativas de better-auth (id, name, email, emailVerified, image, createdAt,
 *   updatedAt): declaradas acá porque TypeORM (`synchronize: true`) es quien
 *   crea/migra físicamente esta tabla — better-auth las consume vía su config
 *   `user.additionalFields`/campos nativos, pero NO corre su propia migración
 *   sobre `user` (ver cabecera de better-auth.ts).
 * - Dominio (rut, phone, age, profilePicture): declaradas como
 *   `user.additionalFields` en la config de better-auth para que viajen en el
 *   payload de session/sign-up de better-auth también.
 * - Contraseña: NO vive en esta tabla. La única credencial es el hash de
 *   better-auth en `account.password` (cuenta `credential`); la columna legacy
 *   `user.password` se eliminó en la Fase 4 (P2, hallazgo A1).
 */
/** Largo de la columna y tope del DTO de `accept-privacy`. */
export const USER_PRIVACY_POLICY_VERSION_MAX_LENGTH = 10;

/** Largo de la columna `termsAcceptedVersion` y tope de `termsVersion` del DTO. */
export const USER_TERMS_VERSION_MAX_LENGTH = 10;

@Entity({ name: 'user' })
export class User {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  // --- Campos nativos de better-auth (BaseUser) ---
  @Column({ type: 'varchar', length: 100, nullable: false })
  name: string;

  @Column({
    type: 'varchar',
    nullable: false,
    unique: true,
    transformer: {
      to: (value: string) => value.toLowerCase(),
      from: (value: string) => value,
    },
  })
  email: string;

  // Reemplaza al antiguo `confirmed` propio: se reutiliza el campo nativo de
  // better-auth (mismo significado semántico — "el usuario verificó su
  // email"). El FLUJO que lo marca en true sigue siendo el propio (tokens de
  // 6 dígitos) hasta que la tarea #18 lo migre a `verification` de better-auth.
  @Column({ type: 'boolean', default: false })
  emailVerified: boolean;

  // No usado hoy por la app (el frontend sigue leyendo `profilePicture`);
  // existe porque better-auth lo espera como campo nativo (avatar de OAuth,
  // futuros flujos de social login, etc.).
  @Column({ type: 'varchar', length: 512, nullable: true })
  image: string | null;

  @Column({ type: 'timestamptz', default: () => 'CURRENT_TIMESTAMP' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz', default: () => 'CURRENT_TIMESTAMP' })
  updatedAt: Date;

  // --- Dominio (better-auth `user.additionalFields`) ---
  // Fase 4 · P7.R: nullable SOLO para la anonimización de una cuenta
  // deshabilitada (Ley 21.719). Toda cuenta activa los tiene: el alta los
  // exige (DTOs y `additionalFields` requeridos de better-auth). Siguen
  // únicos (dos NULL no chocan en Postgres).
  @Column({ type: 'varchar', length: 50, nullable: true, unique: true })
  rut: string | null;

  @Column({ type: 'varchar', length: 15, nullable: true, unique: true })
  phone: string | null;

  @Column({ type: 'int', nullable: true })
  age: number | null;

  // Clave de la foto de perfil en Cloudflare R2 (`users/{userId}/profile/...`).
  // Nunca sale en una respuesta: la foto se pide a `GET /users/:id/profile-picture`.
  @Column({ type: 'varchar', length: 512, nullable: true })
  profilePictureKey: string | null;

  /**
   * @deprecated LEGACY: URL de Cloudinary. Ya no se escribe; el traspaso la
   * descarga, la sube a R2 y la deja en null. Se elimina en un PR posterior.
   */
  @Column({ type: 'varchar', length: 512, nullable: true })
  profilePicture: string | null;

  @DeleteDateColumn({ type: 'timestamptz', nullable: true })
  deletedAt: Date;

  /**
   * Fase 4 · P7.R (Ley 21.719): cuándo se anonimizó la cuenta deshabilitada
   * (nombre "Usuario eliminado", email no entregable, RUT, teléfono, edad
   * y fotos a null, credenciales y sesiones borradas). Las FK quedan
   * intactas. Una cuenta anonimizada no se vuelve a habilitar.
   */
  @Column({ type: 'timestamptz', nullable: true })
  anonymizedAt: Date | null;

  /**
   * Quién deshabilitó la cuenta (`null` si está habilitada o si se deshabilitó
   * antes de esta columna). Sin FK: dato de trazabilidad que no debe impedir
   * borrar al usuario; se limpia al habilitarla de nuevo.
   */
  @Column({ type: 'uuid', nullable: true })
  deletedById: string | null;

  /**
   * Último correo de activación enviado a una cuenta creada por un
   * administrador (alta o reenvío). `null` si nunca se envió con éxito.
   */
  @Column({ type: 'timestamptz', nullable: true })
  activationEmailSentAt: Date | null;

  /**
   * Titular del hogar que originó la cuenta (aprobación de una solicitud de
   * invitación). FK a `user` con `ON DELETE SET NULL`. `null` en las cuentas
   * creadas por un administrador por su cuenta. Sirve para el texto del
   * correo de activación y para la trazabilidad.
   */
  @Column({ type: 'uuid', nullable: true })
  invitedByUserId: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'invitedByUserId',
    foreignKeyConstraintName: 'FK_user_invitedByUserId_user',
  })
  invitedBy?: User | null;

  /**
   * Reenvíos de activación que hizo el TITULAR del hogar a esta cuenta
   * (`POST /families/mine/members/:id/resend-activation`): total y
   * ventana de 24 h. Solo los lee y escribe `UsersService` con SQL atómico;
   * `select: false` los deja fuera de cualquier respuesta.
   */
  @Column({ type: 'smallint', default: 0, select: false })
  householdResendCount: number;

  @Column({ type: 'timestamptz', nullable: true, select: false })
  householdResendWindowStartedAt: Date | null;

  @Column({ type: 'smallint', default: 0, select: false })
  householdResendWindowCount: number;

  /**
   * Cuándo la persona definió su contraseña y activó la cuenta. `null` en las
   * cuentas activadas antes de existir esta columna (no se puede reconstruir).
   */
  @Column({ type: 'timestamptz', nullable: true })
  activatedAt: Date | null;

  /**
   * Cuándo la persona terminó el onboarding del residente (`POST
   * /auth/onboarding/complete`). `null` = aún no lo termina (todas las cuentas
   * anteriores a la columna: lo verán en su próximo ingreso).
   */
  @Column({ type: 'timestamptz', nullable: true })
  onboardingCompletedAt: Date | null;

  /** Versión de la política de privacidad que aceptó (`^\d+\.\d+$`, máx. 10). */
  @Column({
    type: 'varchar',
    length: USER_PRIVACY_POLICY_VERSION_MAX_LENGTH,
    nullable: true,
  })
  privacyPolicyAcceptedVersion: string | null;

  /** Cuándo aceptó esa versión de la política de privacidad. */
  @Column({ type: 'timestamptz', nullable: true })
  privacyPolicyAcceptedAt: Date | null;

  /** Versión de los términos y condiciones de uso que aceptó (junto con la política). */
  @Column({
    type: 'varchar',
    length: USER_TERMS_VERSION_MAX_LENGTH,
    nullable: true,
  })
  termsAcceptedVersion: string | null;

  /** Cuándo aceptó esa versión de los términos de uso. */
  @Column({ type: 'timestamptz', nullable: true })
  termsAcceptedAt: Date | null;

  @ManyToMany(() => Role, (role) => role.users, { eager: true })
  @JoinTable()
  roles: Role[];

  @OneToMany(() => Token, (token) => token.user)
  tokens: Token[];

  @ManyToOne(() => Family, (family) => family.members, { nullable: true })
  family: Family | null;

  /**
   * Serialización HTTP/JSON (contracts/media-storage.json -> read.profilePicture):
   * la clave de R2 y la URL legacy de la foto NUNCA salen. En su lugar va
   * `hasProfilePicture` (true solo con `profilePictureKey`: la foto se pide a
   * `GET /users/:id/profile-picture`, que solo sirve objetos de R2).
   */
  toJSON(): Record<string, unknown> {
    const { profilePictureKey, ...rest } = { ...(this as User) } as Record<
      string,
      unknown
    > & { profilePictureKey: string | null };
    delete rest.profilePicture;
    delete rest.image;
    const status = userStatusOf(this);
    return {
      ...rest,
      // Solo con la familia cargada (una carga parcial no debe afirmar nada):
      // `familyId` y si la persona es el titular de su hogar.
      ...householdFieldsOf(this),
      // Siempre presentes y con `null` explícito si no hay valor: el frontend
      // solo manda al onboarding con `null` (un campo ausente = backend antiguo).
      onboardingCompletedAt: this.onboardingCompletedAt ?? null,
      privacyPolicyAcceptedVersion: this.privacyPolicyAcceptedVersion ?? null,
      privacyPolicyAcceptedAt: this.privacyPolicyAcceptedAt ?? null,
      termsAcceptedVersion: this.termsAcceptedVersion ?? null,
      termsAcceptedAt: this.termsAcceptedAt ?? null,
      hasProfilePicture:
        typeof profilePictureKey === 'string' && profilePictureKey.length > 0,
      // Solo con los campos de los que se deriva cargados (una entidad
      // parcial no debe aparecer como `pending` por falta de `emailVerified`).
      ...(status === null ? {} : { status }),
    };
  }
}

/**
 * `familyId` / `isHouseholdHead` de una cuenta, derivados de la familia
 * cargada: `{}` si la relación no se cargó (o se cargó sin `headUserId`).
 */
export function householdFieldsOf(user: Pick<User, 'id' | 'family'>): {
  familyId?: string | null;
  isHouseholdHead?: boolean;
} {
  const family = user.family;
  if (family === undefined) {
    return {};
  }
  if (family === null) {
    return { familyId: null, isHouseholdHead: false };
  }
  if (family.headUserId === undefined) {
    return { familyId: family.id };
  }
  return {
    familyId: family.id,
    isHouseholdHead: family.headUserId === user.id,
  };
}

/**
 * Estado derivado de una cuenta (el que muestran el listado y el detalle):
 *  - `anonymized`: `anonymizedAt` (Ley 21.719; sin identidad, no se rehabilita);
 *  - `disabled`: `deletedAt` (baja lógica; se anonimiza tras el plazo de retención);
 *  - `active`: correo verificado (la persona ya definió su contraseña);
 *  - `pending`: creada por un administrador, aún sin activar.
 */
export type UserStatus = 'active' | 'pending' | 'disabled' | 'anonymized';

/** `null` si la entidad no trae `emailVerified` (carga parcial). */
export function userStatusOf(
  user: Pick<User, 'emailVerified' | 'deletedAt' | 'anonymizedAt'>,
): UserStatus | null {
  if (user.anonymizedAt) {
    return 'anonymized';
  }
  if (user.deletedAt) {
    return 'disabled';
  }
  if (typeof user.emailVerified !== 'boolean') {
    return null;
  }
  return user.emailVerified ? 'active' : 'pending';
}
