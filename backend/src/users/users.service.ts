import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  InternalServerErrorException,
  ServiceUnavailableException,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthService as BetterAuthService } from '@thallesp/nestjs-better-auth';
import { UpdateUserDto } from './dto/update-user.dto';
import { CreateAccountByAdminDto } from './dto/create-account-by-admin.dto';
import { InjectRepository } from '@nestjs/typeorm';
import { User } from './entities/user.entity';
import { Role } from '../roles/entities/role.entity';
import { Family } from '../families/entities/family.entity';
import { EntityManager, In, IsNull, Raw, Repository } from 'typeorm';
import { OrganizationMembershipService } from '../organization-membership/organization-membership.service';
import { MediaService } from '../storage/media.service';
import { MailService } from '../mail/mail.service';
import { scrubPiiInText } from '../common/privacy/pii-mask';
import { runWithVerificationPurpose } from '../auth/verification-email-context';
import { OWN_EMAIL_CHANGE_VIA_PROFILE_MESSAGE } from '../auth/email-change.constants';
import { NotificationsService } from '../notifications/notifications.service';
import {
  canViewWholeCondominium,
  type TenantActor,
} from '../common/tenant/tenant-actor';
import { hasPlatformSuperAdminRole } from '../common/tenant/tenant-context.util';
import { PLATFORM_SUPER_ADMIN_ROLE } from '../common/tenant/tenant-context.types';
import {
  assertPolicyAllowed,
  assertRoleAssignmentAllowed,
  evaluateTargetHierarchy,
  evaluateTargetUser,
  type AssignableRole,
  type PolicyTarget,
} from '../roles/role-assignment.policy';
import { canSeeUserDetail } from './user-summary';
import {
  userFieldConflict,
  userUniqueConflictFrom,
} from './user-unique-conflict';
import {
  DELETED_USER_NAME,
  deletedUserEmail,
} from '../privacy/privacy-identifiers';
import { rowsOf } from '../privacy/sql-rows';
import {
  CONDOMINIUM_VIEW_ALL_PERMISSION,
  isPlatformPermission,
} from '../common/constants/default-permissions.constant';
import { activationRedirectUrl } from '../auth/activation-link';
import { getUserPermissionNames } from '../auth/utils/permissions.util';
import { isSameId } from '../common/utils/same-id.util';
import {
  USER_SESSION_LOAD,
  USER_WITH_ROLE_PERMISSIONS,
} from './user-find-options';
import {
  runWithActivationEmail,
  type ActivationInviter,
} from '../auth/activation-email-context';
import { clearHeadOfUser, setFamilyHead } from '../families/family-head';
import { purgeInvitationPersonalData } from '../families/household-invitation-privacy';
import { CURRENT_PRIVACY_POLICY_VERSION } from '../privacy/privacy-policy-version';
import {
  CURRENT_TERMS_VERSION,
  LEGAL_VERSION_OUTDATED_CODE,
} from '../privacy/terms-version';
import {
  lockBiometricConsents,
  releasePurgedPhotos,
  revokeAndPurgeBiometrics,
  type BiometricPurgeOutcome,
} from '../biometrics/biometric-purge';
import { MIN_ENROLLMENT_AGE } from '../biometrics/biometrics.constants';

export { canSeeUserDetail, USERS_DETAIL_PERMISSION } from './user-summary';

/**
 * Proyección mínima de un usuario para quien no tiene
 * `USERS_DETAIL_PERMISSION` (Fase 4 · P5.C): lo justo para elegir un
 * anfitrión o un propietario. Sin email, RUT, teléfono ni roles.
 */
export interface UserDirectoryEntry {
  id: string;
  name: string;
  family: { id: string; name: string } | null;
}

/**
 * Estado de una cuenta para anonimizarla (Fase 4 · P7.R): si está
 * deshabilitada, si ya se anonimizó y sus fotos (URL de Cloudinary o null).
 */
export interface AnonymizationTarget {
  id: string;
  disabled: boolean;
  anonymizedAt: Date | null;
  /** Clave de la foto en Cloudflare R2 (nunca sale en una respuesta). */
  profilePictureKey: string | null;
  /** LEGACY: URL de Cloudinary (solo se limpia; ya no se borra en remoto). */
  profilePicture: string | null;
  image: string | null;
}

/**
 * Lo que `update` acepta internamente: el DTO HTTP más la foto de perfil, que
 * solo escribe el endpoint dedicado de subida (`AuthService`). Corrección P7
 * (cyber B1): `profilePicture` salió de `UpdateUserDto`; una URL cualquiera
 * en la foto de otro usuario terminaba borrándose en Cloudinary al
 * anonimizarlo.
 */
export interface UserUpdateInput extends UpdateUserDto {
  /** Clave de la foto en R2 (solo la escribe `AuthService`; nunca el cliente). */
  profilePictureKey?: string | null;
  /** LEGACY (URL de Cloudinary): solo se anula, ya no se escribe una URL. */
  profilePicture?: null;
}

/**
 * Permisos de una cuenta de PERSONAL del condominio (Conserje, Seguridad,
 * Administrador...). Anonimizarla borra el rastro de quién operó: solo la
 * plataforma (super-admin) puede hacerlo (corrección P7, cyber M1).
 */
export const STAFF_ACCOUNT_PERMISSIONS: readonly string[] = Object.freeze([
  CONDOMINIUM_VIEW_ALL_PERMISSION,
  'users.update',
]);

export const STAFF_ACCOUNT_ANONYMIZATION_FORBIDDEN =
  'Solo la plataforma (super-admin) puede anonimizar una cuenta de personal del condominio';

/** Tablas con columnas `idempotency*` (creación idempotente de visitas y vehículos). */
const IDEMPOTENCY_TABLES = ['visits', 'vehicles'] as const;

export const ONLY_DISABLED_USERS_CAN_BE_ANONYMIZED =
  'Solo se anonimiza una cuenta deshabilitada: deshabilítala primero (PATCH /users/:id/disable)';

export const ANONYMIZED_USER_CANNOT_BE_ENABLED =
  'La cuenta fue anonimizada (Ley 21.719) y no se puede volver a habilitar: crea una cuenta nueva';

/** Espera mínima entre dos correos de activación a la misma cuenta. */
export const ACTIVATION_RESEND_COOLDOWN_MS = 60_000;

/** Topes de los reenvíos que hace el TITULAR a una cuenta de su hogar. */
export const HOUSEHOLD_RESEND_WINDOW_LIMIT = 3;
export const HOUSEHOLD_RESEND_WINDOW_HOURS = 24;
export const HOUSEHOLD_RESEND_TOTAL_LIMIT = 5;

/** Nombre del rol de sistema que reciben las cuentas de las invitaciones aprobadas del hogar. */
export const RESIDENT_ROLE_NAME = 'Residente';

/** Cuenta recién creada y lo que pasó con su correo y su titularidad. */
export interface CreatedAccount {
  user: User;
  activationEmailSent: boolean;
  /**
   * Presente solo si la cuenta quedó como titular del hogar: la familia y el
   * titular al que reemplazó (`null` si no había), para la auditoría.
   */
  householdHead: {
    familyId: string;
    previousHeadUserId: string | null;
  } | null;
}

export const FAMILY_FULL_MESSAGE =
  'La familia alcanzó el máximo de miembros. Pide a un administrador que amplíe el cupo o libera un lugar.';

/** Usuario completo o su proyección mínima, según el actor. */
export type UserView = User | UserDirectoryEntry;

export function toUserDirectoryEntry(user: User): UserDirectoryEntry {
  return {
    id: user.id,
    name: user.name,
    family: user.family ? { id: user.family.id, name: user.family.name } : null,
  };
}

/** Datos propios de una cuenta nueva (roles, familia y condominio van aparte). */
export type NewAccountData = Pick<
  CreateAccountByAdminDto,
  'rut' | 'name' | 'email' | 'phone' | 'age'
>;

/** Rol con sus permisos, en la forma que usa `RoleAssignmentPolicy`. */
function toAssignableRole(role: Role): AssignableRole {
  return {
    id: role.id,
    name: role.name,
    permissionNames: (role.permissions ?? []).map(
      (permission) => permission.name,
    ),
    platformPermissionNames: (role.permissions ?? [])
      .filter((permission) => isPlatformPermission(permission))
      .map((permission) => permission.name),
  };
}

function userNotFound(id: string): NotFoundException {
  return new NotFoundException(`Usuario con ID ${id} no encontrado`);
}

function sameIdSet(
  current: readonly string[],
  next: readonly string[],
): boolean {
  const currentIds = new Set(current);
  const nextIds = new Set(next);
  return (
    currentIds.size === nextIds.size &&
    [...nextIds].every((id) => currentIds.has(id))
  );
}

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  //CONSTRUCTOR
  constructor(
    @InjectRepository(User) private userRepository: Repository<User>,
    @InjectRepository(Role) private roleRepository: Repository<Role>,
    @InjectRepository(Family) private familyRepository: Repository<Family>,
    private readonly configService: ConfigService,
    // Tarea #18 (docs/modulos/auth-multitenant.md §7b/§18): la activación de
    // cuentas creadas por admin reusa el flujo nativo de password-reset de
    // better-auth (ver sendActivationEmail). Disponible por DI porque
    // BetterAuthModule.forRoot(...) es global (app.module.ts) — mismo patrón
    // que src/auth/auth.guard.ts.
    private readonly betterAuthService: BetterAuthService,
    // Fase 4 · P5 (D11): membresías de condominio (`member` de better-auth).
    private readonly membershipService: OrganizationMembershipService,
    // Cloudflare R2: borra la foto de perfil al eliminar la cuenta.
    private readonly media: MediaService,
    // Avisos de cambios de cuenta (`account.changed`): rol, familia y habilitación.
    private readonly notificationsService: NotificationsService,
    // Avisos por correo de cambios de cuenta (siempre después de confirmar y sin lanzar).
    private readonly mailService: MailService,
  ) {}

  //METODOS

  /**
   * Alta de una cuenta por un administrador (`POST /users/create-by-admin` y
   * `POST /onboarding/members`). Fase 4 · P5 (D10/D11):
   *  1. Condominio de la cuenta: el del actor. Solo el super-admin indica uno
   *     explícito (`organizationId`, validado); sin él, solo crea cuentas de
   *     plataforma (rol "Super Administrador", sin condominio).
   *  2. `RoleAssignmentPolicy` sobre los roles que se otorgan.
   *  3. La familia, si viene, debe ser de ese condominio (si no → 403).
   *  4. Crea el usuario y su membresía; si la membresía falla, COMPENSA
   *     (borra el usuario recién creado) y responde 500.
   *  5. Recién entonces envía el email de activación.
   */
  async createAccountByAdmin(
    createAccountByAdminDto: CreateAccountByAdminDto,
    actor: TenantActor,
  ): Promise<User> {
    const { user } = await this.createAccountByAdminWithStatus(
      createAccountByAdminDto,
      actor,
    );
    return user;
  }

  /**
   * Igual que `createAccountByAdmin`, pero dice si el correo de activación
   * salió: la cuenta se crea aunque el envío falle (`activationEmailSent:
   * false`; se reenvía con `POST /users/:id/resend-activation`).
   *
   * Con `options.sendActivationEmail === false` NO envía el correo (devuelve
   * `activationEmailSent: false`): el llamador lo envía después con
   * `sendActivationEmail` cuando lo que debía quedar guardado junto con la
   * cuenta ya se confirmó (aprobación de una invitación), y descarta la cuenta
   * con `discardProvisionedAccount` si no se confirmó.
   */
  async createAccountByAdminWithStatus(
    createAccountByAdminDto: CreateAccountByAdminDto,
    actor: TenantActor,
    invitedBy: (ActivationInviter & { userId: string }) | null = null,
    options: { sendActivationEmail?: boolean } = {},
  ): Promise<CreatedAccount> {
    try {
      const {
        organizationId: requestedOrganizationId,
        roleIds,
        familyId,
        isHouseholdHead,
        ...accountData
      } = createAccountByAdminDto;

      if (isHouseholdHead === true && !familyId) {
        throw new BadRequestException(
          'Para dejar a la persona como titular del hogar indica su familia (familyId)',
        );
      }
      const roles = await this.findRolesWithPermissions(roleIds ?? []);
      const organizationId = await this.resolveNewAccountOrganization(
        requestedOrganizationId,
        actor,
        roles,
      );
      assertRoleAssignmentAllowed({
        actor,
        target: { userId: null, organizationId, isSuperAdmin: false },
        rolesToGrant: roles.map(toAssignableRole),
        changesRoles: true,
      });
      const family = familyId
        ? await this.findFamilyInOrganization(familyId, organizationId)
        : null;

      return await this.finishAccountCreation({
        accountData,
        roles,
        organizationId,
        family,
        makeHead: isHouseholdHead === true,
        sendEmail: options.sendActivationEmail !== false,
        // Invitación aprobada: el correo nombra al titular y la cuenta guarda
        // quién la originó (`invitedByUserId`).
        inviter: invitedBy
          ? { name: invitedBy.name, condominiumName: invitedBy.condominiumName }
          : null,
        invitedByUserId: invitedBy?.userId ?? null,
      });
    } catch (error) {
      throw this.accountCreationFailure(
        error,
        'Error al crear cuenta por admin',
      );
    }
  }

  /**
   * Rol de sistema "Residente" (500 de configuración si falta) sin permisos de
   * plataforma. Lo usa la aprobación de una invitación del hogar.
   */
  async findResidentRole(): Promise<Role> {
    const role = await this.roleRepository.findOne({
      where: { name: RESIDENT_ROLE_NAME },
      relations: ['permissions'],
    });
    if (!role || toAssignableRole(role).platformPermissionNames?.length !== 0) {
      this.logger.error(
        `El rol de sistema "${RESIDENT_ROLE_NAME}" no existe o tiene permisos de plataforma`,
      );
      throw new InternalServerErrorException(
        'El rol de residente no está disponible. Contacta a un administrador.',
      );
    }
    return role;
  }

  /** Nombre del condominio (para el correo); `null` si no se pudo leer. */
  async findOrganizationName(organizationId: string): Promise<string | null> {
    try {
      const rows = rowsOf(
        await this.userRepository.manager.query(
          'SELECT "name" FROM "organization" WHERE "id" = $1',
          [organizationId],
        ),
      );
      const name = rows[0]?.name;
      return typeof name === 'string' && name.length > 0 ? name : null;
    } catch (error) {
      this.logger.warn(
        `No se pudo leer el nombre del condominio ${organizationId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  /**
   * Núcleo común del alta: usuario, membresía (con compensación), titularidad
   * (si se pide) y, al final, el correo de activación. Cualquier paso que falle después de crear la cuenta la revierte.
   */
  private async finishAccountCreation(input: {
    accountData: NewAccountData;
    roles: Role[];
    organizationId: string | null;
    family: Family | null;
    makeHead: boolean;
    /** `false`: no envía el correo (lo hará el llamador tras confirmar lo suyo). */
    sendEmail: boolean;
    inviter: ActivationInviter | null;
    invitedByUserId: string | null;
  }): Promise<CreatedAccount> {
    const { organizationId, family } = input;
    const savedUser = await this.provisionAccount(
      input.accountData,
      input.roles,
      family,
      input.invitedByUserId,
    );
    if (organizationId) {
      await this.addMembershipOrDiscard(savedUser, organizationId);
    }
    let householdHead: CreatedAccount['householdHead'] = null;
    if (input.makeHead && family) {
      householdHead = await this.makeHeadOrDiscard(savedUser, family.id);
    }
    const activationEmailSent = input.sendEmail
      ? await this.sendActivationEmail(savedUser, input.inviter)
      : false;
    return { user: savedUser, activationEmailSent, householdHead };
  }

  /** Deja a la cuenta nueva como titular; si falla, borra la cuenta y responde 500. */
  private async makeHeadOrDiscard(
    user: User,
    familyId: string,
  ): Promise<NonNullable<CreatedAccount['householdHead']>> {
    try {
      const { previousHeadUserId } =
        await this.userRepository.manager.transaction((manager) =>
          setFamilyHead(manager, familyId, user.id),
        );
      return { familyId, previousHeadUserId };
    } catch (error) {
      this.logger.error(
        `No se pudo dejar a la cuenta ${user.id} como titular de la familia ${familyId}; se revierte la cuenta`,
        error instanceof Error ? error.stack : String(error),
      );
      await this.discardProvisionedAccount(user.id);
      throw new InternalServerErrorException(
        'No fue posible dejar a la persona como titular del hogar. La cuenta no se creó; inténtalo de nuevo.',
      );
    }
  }

  /** Traduce un fallo del alta: errores HTTP y conflictos pasan; el resto, 500 sin detalle. */
  private accountCreationFailure(error: unknown, logMessage: string): Error {
    if (error instanceof HttpException) {
      return error;
    }
    const conflict = userUniqueConflictFrom(error);
    if (conflict) {
      return conflict;
    }
    this.logger.error(
      logMessage,
      error instanceof Error ? error.stack : String(error),
    );
    return new InternalServerErrorException('Error al crear la cuenta');
  }

  /**
   * Crea el usuario (sin contraseña ni membresía) con sus roles y familia ya
   * resueltos. Lo usan `createAccountByAdmin` y el onboarding de un
   * condominio nuevo, que después crean la membresía y, si falla, llaman a
   * `discardProvisionedAccount`.
   */
  async provisionAccount(
    accountData: NewAccountData,
    roles: Role[],
    family: Family | null,
    invitedByUserId: string | null = null,
  ): Promise<User> {
    const existingUser = await this.findByEmail(accountData.email);
    if (existingUser) {
      throw userFieldConflict('email');
    }

    // Sin contraseña: el usuario la define al activar la cuenta con el link
    // de better-auth (`resetPassword` crea su cuenta `credential`).
    const newUser = this.userRepository.create({
      rut: accountData.rut,
      name: accountData.name,
      email: accountData.email,
      phone: accountData.phone,
      age: accountData.age,
      emailVerified: false, // El usuario debe confirmar su cuenta
    });
    newUser.roles = roles;
    newUser.family = family;
    newUser.invitedByUserId = invitedByUserId;

    try {
      return await this.userRepository.save(newUser);
    } catch (error) {
      // Corrección P5 (QA): 409 con el campo exacto (email, RUT o teléfono).
      throw userUniqueConflictFrom(error) ?? error;
    }
  }

  /**
   * Compensación: borra una cuenta recién creada cuya membresía no se pudo
   * crear. Nunca lanza (el llamador ya está respondiendo un error); si falla,
   * queda en el log con el id para limpiarla a mano.
   */
  async discardProvisionedAccount(userId: string): Promise<void> {
    try {
      await this.userRepository.delete(userId);
    } catch (error) {
      this.logger.error(
        `No se pudo revertir la cuenta ${userId}: quedó sin membresía de condominio`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  /**
   * Tarea #18: activar la cuenta = establecer contraseña por primera vez,
   * vía el flujo nativo de better-auth (reemplaza el token de 6 dígitos +
   * sendAccountCreatedByAdminEmail). Dispara el hook `sendResetPassword` de
   * better-auth.ts, que detecta "cuenta nueva" (sin `account` credential
   * todavía) y manda el copy de bienvenida. No lanza: un fallo de envío no
   * aborta el alta (el usuario puede usar "olvidé mi contraseña").
   */
  async sendActivationEmail(
    user: Pick<User, 'email'> & { id?: string },
    inviter: ActivationInviter | null = null,
  ): Promise<boolean> {
    try {
      // Un enlace nuevo invalida los anteriores de la cuenta (un reenvío no
      // deja vivos correos viejos). Si no se puede invalidar, no se envía.
      if (user.id) {
        await this.invalidateResetLinks(user.id);
      }
      const frontendUrl =
        this.configService.get<string>('FRONTEND_URL') ||
        'http://localhost:5173';
      // `inviter` viaja al hook de correo de better-auth (que solo recibe
      // `{ user, url, token }`) por AsyncLocalStorage: ver activation-email-context.
      // El hook también avisa por ahí si el correo NO salió (better-auth
      // descarta los errores del hook, no los propaga a `requestPasswordReset`).
      const { delivered } = await runWithActivationEmail(inviter, () =>
        this.betterAuthService.api.requestPasswordReset({
          body: {
            email: user.email,
            redirectTo: activationRedirectUrl(frontendUrl),
          },
        }),
      );
      if (!delivered) {
        this.logger.error(
          'El correo de activación no salió (falló la extensión del enlace o el envío)',
        );
        return false;
      }
    } catch (error) {
      this.logger.error(
        'Error al enviar email de activación de cuenta (better-auth)',
        error instanceof Error ? error.stack : String(error),
      );
      return false;
    }
    if (user.id) {
      await this.userRepository.update(
        { id: user.id },
        { activationEmailSentAt: new Date() },
      );
    }
    return true;
  }

  /** Roles por id con sus permisos; 400 si alguno no existe. */
  async findRolesWithPermissions(roleIds: readonly string[]): Promise<Role[]> {
    const uniqueIds = [...new Set(roleIds)];
    if (uniqueIds.length === 0) {
      return [];
    }
    const roles = await this.roleRepository.find({
      where: { id: In(uniqueIds) },
      relations: ['permissions'],
    });
    if (roles.length !== uniqueIds.length) {
      throw new BadRequestException('Uno o más roles no son válidos');
    }
    return roles;
  }

  /** Condominio donde se crea la membresía de una cuenta nueva (`null` = cuenta de plataforma). */
  private async resolveNewAccountOrganization(
    requestedOrganizationId: string | undefined,
    actor: TenantActor,
    roles: readonly Role[],
  ): Promise<string | null> {
    if (!actor.isSuperAdmin) {
      if (requestedOrganizationId !== undefined) {
        throw new ForbiddenException(
          'Solo la plataforma (super-admin) puede indicar el condominio de la cuenta',
        );
      }
      if (!actor.organizationId) {
        throw new ForbiddenException(
          'Tu cuenta no pertenece a ningún condominio',
        );
      }
      return actor.organizationId;
    }

    const isPlatformAccount = roles.some(
      (role) => role.name === PLATFORM_SUPER_ADMIN_ROLE,
    );
    if (!requestedOrganizationId) {
      if (isPlatformAccount) {
        return null;
      }
      throw new BadRequestException(
        'Indica el condominio (organizationId) de la cuenta',
      );
    }
    if (isPlatformAccount) {
      throw new BadRequestException(
        'Una cuenta de la plataforma (super-administrador) no pertenece a un condominio',
      );
    }
    if (
      !(await this.membershipService.organizationExists(
        requestedOrganizationId,
      ))
    ) {
      throw new BadRequestException('El condominio indicado no existe');
    }
    return requestedOrganizationId;
  }

  /** Familia por id que debe pertenecer al condominio `organizationId` (si no → 403). */
  private async findFamilyInOrganization(
    familyId: string,
    organizationId: string | null,
  ): Promise<Family> {
    const family = await this.familyRepository.findOne({
      where: { id: familyId },
    });
    if (!family) {
      throw new BadRequestException('La familia especificada no existe');
    }
    if ((family.organizationId ?? null) !== organizationId) {
      throw new ForbiddenException(
        'La familia no pertenece al condominio del usuario',
      );
    }
    return family;
  }

  /** Crea la membresía; si falla, borra la cuenta recién creada y responde 500. */
  private async addMembershipOrDiscard(
    user: User,
    organizationId: string,
  ): Promise<void> {
    try {
      await this.membershipService.addMember(user.id, organizationId);
    } catch (error) {
      this.logger.error(
        `No se pudo crear la membresía de la cuenta ${user.id} en el condominio ${organizationId}; se revierte la cuenta`,
        error instanceof Error ? error.stack : String(error),
      );
      await this.discardProvisionedAccount(user.id);
      throw new InternalServerErrorException(
        'No fue posible asociar la cuenta al condominio. La cuenta no se creó; inténtalo de nuevo.',
      );
    }
  }

  async findAll(userId?: string) {
    try {
      // Con userId (actor sin `condominium.view-all`, ver findAllForActor),
      // devolver solo ese usuario
      if (userId) {
        const user = await this.userRepository.findOne({
          where: { id: userId },
          relations: ['roles', 'family'],
          withDeleted: true,
        });
        return user ? [user] : [];
      }

      // Sin userId: todos los usuarios de la plataforma (solo super-admin
      // desde la API, ver findAllForActor)
      return await this.userRepository.find({
        relations: ['roles', 'family'],
        withDeleted: true,
      });
    } catch {
      throw new InternalServerErrorException(
        'Error al obtener todos los usuarios',
      );
    }
  }

  async findOne(id: string) {
    try {
      const user = await this.userRepository.findOne({
        where: { id },
        ...USER_SESSION_LOAD,
      });
      if (!user) {
        throw new NotFoundException(`Usuario con ID ${id} no encontrado`);
      }
      return user;
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      throw new InternalServerErrorException('Error al buscar el usuario');
    }
  }

  async findByEmail(email: string) {
    try {
      return await this.userRepository.findOne({
        where: { email: email.toLowerCase() },
      });
    } catch {
      throw new InternalServerErrorException(
        'Error al buscar usuario por email',
      );
    }
  }

  /**
   * Recortes del rostro en R2 y objetos huérfanos del prefijo de la persona
   * (nunca lanza; si falla, la retención reintenta).
   */
  private async releaseBiometrics(
    outcome: BiometricPurgeOutcome | null,
  ): Promise<void> {
    if (!outcome) {
      return;
    }
    await releasePurgedPhotos(
      this.media,
      (sql, params) => this.userRepository.manager.query(sql, params),
      outcome.photos,
      outcome.userIds,
    );
  }

  /**
   * Guarda al usuario. Si la edad que queda registrada es menor de 18, en la
   * MISMA transacción se revoca el consentimiento biométrico y se purgan las
   * poses (motivo `underage`); los recortes en R2 se borran después.
   * `afterSave` corre dentro de la transacción (p. ej. la titularidad del hogar).
   */
  private async saveWithAgePolicy(
    user: User,
    afterSave?: (manager: EntityManager, saved: User) => Promise<void>,
  ): Promise<User> {
    const underage =
      typeof user.age === 'number' && user.age < MIN_ENROLLMENT_AGE;
    if (!underage && !afterSave) {
      return this.userRepository.save(user);
    }
    let biometrics: BiometricPurgeOutcome | null = null;
    const saved = await this.userRepository.manager.transaction(
      async (manager) => {
        const persisted = await manager.getRepository(User).save(user);
        if (afterSave) {
          await afterSave(manager, persisted);
        }
        if (underage) {
          biometrics = await revokeAndPurgeBiometrics(
            (sql, params) => manager.query(sql, params),
            [user.id],
            'underage',
            null,
          );
        }
        return persisted;
      },
    );
    await this.releaseBiometrics(biometrics);
    return saved;
  }

  /**
   * Actualiza el usuario. `options.resetEmailVerification` (corrección P5,
   * cyber B2): si otro actor le cambió el email, queda sin verificar.
   */
  async update(
    id: string,
    updateUserDto: UserUpdateInput,
    options: { resetEmailVerification?: boolean } = {},
  ) {
    try {
      // Buscar el usuario primero
      const user = await this.userRepository.findOne({
        where: { id },
        relations: ['roles', 'family'],
      });

      if (!user) {
        throw new NotFoundException(`Usuario con ID ${id} no encontrado`);
      }

      const emailBeforeUpdate = user.email;

      // Actualizar roles si se proporcionaron
      if (updateUserDto.roleIds !== undefined) {
        if (updateUserDto.roleIds && updateUserDto.roleIds.length > 0) {
          const roles = await this.roleRepository.findBy({
            id: In(updateUserDto.roleIds),
          });
          if (roles.length !== updateUserDto.roleIds.length) {
            throw new BadRequestException('Uno o más roles no son válidos');
          }
          user.roles = roles;
        } else {
          user.roles = [];
        }
      }

      // Actualizar familia si se proporcionó
      if (updateUserDto.familyId !== undefined) {
        if (updateUserDto.familyId) {
          const family = await this.familyRepository.findOne({
            where: { id: updateUserDto.familyId },
          });
          if (!family) {
            throw new BadRequestException('La familia especificada no existe');
          }
          user.family = family;
        } else {
          user.family = null;
        }
      }

      // Actualizar otros campos (roles y familia ya se resolvieron arriba)
      const otherFields: Partial<UserUpdateInput> = { ...updateUserDto };
      delete otherFields.roleIds;
      delete otherFields.familyId;
      Object.assign(user, otherFields);
      if (options.resetEmailVerification) {
        user.emailVerified = false;
      }

      // Guardar usuario actualizado
      const updatedUser =
        updateUserDto.familyId !== undefined
          ? // Si cambió de familia (o quedó sin ella), deja de ser titular de la
            // anterior: el cambio y la limpieza van en la MISMA transacción
            // (nunca queda una familia con un titular que ya no es de ella).
            await this.saveWithAgePolicy(user, (manager, saved) =>
              clearHeadOfUser(manager, id, saved.family?.id ?? null),
            )
          : await this.saveWithAgePolicy(user);
      if (
        updateUserDto.email !== undefined &&
        updateUserDto.email.toLowerCase() !==
          (emailBeforeUpdate ?? '').toLowerCase()
      ) {
        // Los enlaces emitidos al correo anterior dejan de servir, y un cambio
        // de correo propio pendiente (con otra dirección) ya no aplica.
        await this.purgePendingResetTokens(id);
        await this.clearPendingEmailChange(id);
      }
      return updatedUser;
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }
      const conflict = userUniqueConflictFrom(error);
      if (conflict) {
        throw conflict;
      }
      throw new InternalServerErrorException('Error al actualizar el usuario');
    }
  }

  async save(user: User) {
    try {
      return await this.saveWithAgePolicy(user);
    } catch (error) {
      const conflict = userUniqueConflictFrom(error);
      if (conflict) {
        throw conflict;
      }
      throw new InternalServerErrorException('Error al guardar el usuario');
    }
  }

  /**
   * Cierra TODAS las sesiones del usuario (corrección P5, cyber B2). Usa la
   * API server-side de better-auth (`internalAdapter.deleteUserSessions`,
   * que también limpia el secondary storage y corre los hooks de sesión); si
   * no está disponible, borra las filas de `session`. Si las dos fallan, 500
   * con `failureMessage`: el cambio ya quedó guardado, pero las sesiones
   * siguen abiertas.
   *
   * Por better-auth corre `session.delete.after` por cada sesión, que corta
   * al instante los sockets de tiempo real con `session:ended { revoked }`
   * (Fase 4 · P6.R). El respaldo por SQL no dispara el hook: esos sockets
   * caen en la revalidación del gateway (≤5 min).
   */
  private async revokeUserSessions(
    userId: string,
    failureMessage = 'El usuario se actualizó, pero no se pudieron cerrar sus sesiones. Vuelve a intentarlo o deshabilítalo.',
  ): Promise<void> {
    try {
      const context = await this.betterAuthService.instance.$context;
      await context.internalAdapter.deleteUserSessions(userId);
      return;
    } catch (error) {
      this.logger.warn(
        `No se pudieron cerrar las sesiones de ${userId} con better-auth; se borran de la tabla session: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    try {
      await this.userRepository.manager.query(
        'DELETE FROM "session" WHERE "userId" = $1',
        [userId],
      );
    } catch (error) {
      this.logger.error(
        `No se pudieron cerrar las sesiones del usuario ${userId}`,
        error instanceof Error ? error.stack : String(error),
      );
      throw new InternalServerErrorException(failureMessage);
    }
  }

  /**
   * Cierra las sesiones de la cuenta SALVO la de `keepSessionToken` (la que
   * confirma el cambio de correo, si la hay). Sin token a conservar cierra todas.
   * Mismo camino que `revokeUserSessions`: la API server-side de better-auth
   * (corre los hooks de sesión: corta los sockets al instante) y, si falla, el
   * borrado directo de `session`. Si las dos fallan, 500 con `failureMessage`.
   */
  async revokeSessionsExcept(
    userId: string,
    keepSessionToken: string | null,
    failureMessage: string,
  ): Promise<void> {
    if (keepSessionToken === null) {
      await this.revokeUserSessions(userId, failureMessage);
      return;
    }
    try {
      const context = await this.betterAuthService.instance.$context;
      const sessions = await context.internalAdapter.listSessions(userId);
      const tokens = sessions
        .map((session) => session.token)
        .filter((token) => token !== keepSessionToken);
      if (tokens.length > 0) {
        await context.internalAdapter.deleteSessions(tokens);
      }
      return;
    } catch (error) {
      this.logger.warn(
        `No se pudieron cerrar las demás sesiones de ${userId} con better-auth; se borran de la tabla session: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    try {
      await this.userRepository.manager.query(
        'DELETE FROM "session" WHERE "userId" = $1 AND "token" <> $2',
        [userId, keepSessionToken],
      );
    } catch (error) {
      this.logger.error(
        `No se pudieron cerrar las demás sesiones del usuario ${userId}`,
        error instanceof Error ? error.stack : String(error),
      );
      throw new InternalServerErrorException(failureMessage);
    }
  }

  /**
   * Cambio de correo PROPIO pendiente y vigente de la cuenta (dirección nueva SIN
   * enmascarar: quien la muestra la enmascara). `null` si no hay o venció. No
   * lanza: lo lee `GET /auth/user`, que no debe caerse por esto.
   */
  async findPendingEmailChange(
    userId: string,
  ): Promise<{ newEmail: string; expiresAt: Date } | null> {
    try {
      const [row] = rowsOf(
        await this.userRepository.manager.query(
          'SELECT "newEmail", "expiresAt" FROM "pending_email_changes" WHERE "userId" = $1 AND "expiresAt" > now()',
          [userId],
        ),
      );
      if (
        !row ||
        typeof row.newEmail !== 'string' ||
        !(row.expiresAt instanceof Date)
      ) {
        return null;
      }
      return { newEmail: row.newEmail, expiresAt: row.expiresAt };
    } catch (error) {
      this.logger.error(
        `No se pudo leer el cambio de correo pendiente de ${userId}`,
        error instanceof Error ? error.stack : String(error),
      );
      return null;
    }
  }

  /**
   * Borra el cambio de correo PROPIO pendiente de la cuenta (`pending_email_changes`).
   * No lanza: lo llaman flujos que ya confirmaron su operación (cambio de correo
   * por la plataforma, baja de la cuenta). Si falla, el cambio pendiente igual
   * queda inofensivo (confirmar revalida la cuenta y el barrido de retención lo
   * borra al vencer), así que solo se registra.
   */
  async clearPendingEmailChange(userId: string): Promise<void> {
    try {
      await this.userRepository.manager.query(
        'DELETE FROM "pending_email_changes" WHERE "userId" = $1',
        [userId],
      );
    } catch (error) {
      this.logger.error(
        `No se pudo borrar el cambio de correo pendiente de ${userId}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  async findOneWithFamily(id: string) {
    try {
      const user = await this.userRepository.findOne({
        where: { id },
        relations: ['family', 'family.members'],
      });
      if (!user) {
        throw new NotFoundException(`Usuario con ID ${id} no encontrado`);
      }
      return user;
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      throw new InternalServerErrorException(
        'Error al buscar usuario con familia',
      );
    }
  }

  /**
   * `POST /auth/onboarding/accept-privacy`: guarda la versión de la política
   * de privacidad Y la de los términos de uso, cada una con su fecha. SOLO
   * acepta las versiones vigentes (`CURRENT_PRIVACY_POLICY_VERSION` y
   * `CURRENT_TERMS_VERSION`; 400 con cualquier otra: el cliente no decide qué
   * se acepta). Idempotente por par: una versión ya aceptada conserva su fecha
   * original; si solo una cambió, solo esa se actualiza.
   */
  async acceptPrivacyPolicy(
    userId: string,
    version: string,
    termsVersion: string,
  ): Promise<{
    version: string;
    acceptedAt: Date;
    termsVersion: string;
    termsAcceptedAt: Date;
  }> {
    if (version !== CURRENT_PRIVACY_POLICY_VERSION) {
      throw new BadRequestException({
        statusCode: 400,
        code: LEGAL_VERSION_OUTDATED_CODE,
        message: `La versión vigente de la política de privacidad es la ${CURRENT_PRIVACY_POLICY_VERSION}`,
        document: 'privacy',
      });
    }
    if (termsVersion !== CURRENT_TERMS_VERSION) {
      throw new BadRequestException({
        statusCode: 400,
        code: LEGAL_VERSION_OUTDATED_CODE,
        message: `La versión vigente de los términos de uso es la ${CURRENT_TERMS_VERSION}`,
        document: 'terms',
      });
    }
    const user = await this.findOnboardingState(userId);
    const now = new Date();
    const policyAcceptedAt =
      user.privacyPolicyAcceptedVersion === version
        ? user.privacyPolicyAcceptedAt
        : null;
    const termsAcceptedAtBefore =
      user.termsAcceptedVersion === termsVersion ? user.termsAcceptedAt : null;
    const acceptedAt = policyAcceptedAt ?? now;
    const termsAcceptedAt = termsAcceptedAtBefore ?? now;
    const changes: Partial<
      Pick<
        User,
        | 'privacyPolicyAcceptedVersion'
        | 'privacyPolicyAcceptedAt'
        | 'termsAcceptedVersion'
        | 'termsAcceptedAt'
      >
    > = {
      ...(policyAcceptedAt
        ? {}
        : {
            privacyPolicyAcceptedVersion: version,
            privacyPolicyAcceptedAt: acceptedAt,
          }),
      ...(termsAcceptedAtBefore
        ? {}
        : {
            termsAcceptedVersion: termsVersion,
            termsAcceptedAt,
          }),
    };
    if (Object.keys(changes).length > 0) {
      await this.userRepository.update({ id: userId }, changes);
    }
    return { version, acceptedAt, termsVersion, termsAcceptedAt };
  }

  /**
   * `POST /auth/onboarding/complete`: exige la política VIGENTE aceptada (409 si no) y
   * fija `onboardingCompletedAt` solo si estaba vacío (idempotente: la fecha
   * original no se pisa).
   */
  async completeOnboarding(
    userId: string,
  ): Promise<{ onboardingCompletedAt: Date }> {
    const user = await this.findOnboardingState(userId);
    if (!user.privacyPolicyAcceptedAt) {
      throw new ConflictException(
        'Acepta la política de privacidad antes de terminar el onboarding',
      );
    }
    if (user.privacyPolicyAcceptedVersion !== CURRENT_PRIVACY_POLICY_VERSION) {
      throw new ConflictException(
        `Acepta la versión vigente de la política de privacidad (${CURRENT_PRIVACY_POLICY_VERSION}) antes de terminar el onboarding`,
      );
    }
    if (
      !user.termsAcceptedAt ||
      user.termsAcceptedVersion !== CURRENT_TERMS_VERSION
    ) {
      throw new ConflictException(
        `Acepta la versión vigente de los términos de uso (${CURRENT_TERMS_VERSION}) antes de terminar el onboarding`,
      );
    }
    if (user.onboardingCompletedAt) {
      return { onboardingCompletedAt: user.onboardingCompletedAt };
    }
    const completedAt = new Date();
    // Condicionado a que siga vacío: dos llamadas simultáneas dejan una sola fecha.
    await this.userRepository.update(
      { id: userId, onboardingCompletedAt: IsNull() },
      { onboardingCompletedAt: completedAt },
    );
    const fresh = await this.findOnboardingState(userId);
    return {
      onboardingCompletedAt: fresh.onboardingCompletedAt ?? completedAt,
    };
  }

  private async findOnboardingState(
    userId: string,
  ): Promise<
    Pick<
      User,
      | 'id'
      | 'onboardingCompletedAt'
      | 'privacyPolicyAcceptedVersion'
      | 'privacyPolicyAcceptedAt'
      | 'termsAcceptedVersion'
      | 'termsAcceptedAt'
    >
  > {
    const user = await this.userRepository.findOne({
      where: { id: userId },
      loadEagerRelations: false,
      select: {
        id: true,
        onboardingCompletedAt: true,
        privacyPolicyAcceptedVersion: true,
        privacyPolicyAcceptedAt: true,
        termsAcceptedVersion: true,
        termsAcceptedAt: true,
      },
    });
    if (!user) {
      throw userNotFound(userId);
    }
    return user;
  }

  async findByRole(roleName: string) {
    try {
      return await this.userRepository
        .createQueryBuilder('user')
        .leftJoinAndSelect('user.roles', 'role')
        .where('role.name = :roleName', { roleName })
        .getMany();
    } catch {
      throw new InternalServerErrorException(
        'Error al buscar usuarios por rol',
      );
    }
  }

  async findByFamily(familyId: string) {
    try {
      return await this.userRepository.find({
        where: { family: { id: familyId } },
        relations: ['roles'],
      });
    } catch {
      throw new InternalServerErrorException(
        'Error al buscar usuarios por familia',
      );
    }
  }

  /**
   * Deshabilita la cuenta (soft-delete) y cierra TODAS sus sesiones.
   *
   * Corrección P6 (cyber+QA): antes solo hacía el soft-delete; el socket de
   * un conserje deshabilitado seguía recibiendo el feed de seguridad hasta la
   * revalidación (≤5 min) y sus filas de `session` seguían vivas. Ahora el
   * hook de borrado de sesión corta sus sockets al instante (`revoked`).
   * Primero el soft-delete: una sesión que se cree entre medio ya no sirve
   * (la API y el WebSocket rechazan al usuario deshabilitado) y `enable` la
   * cierra igual.
   */
  async disable(id: string, actorId: string | null = null) {
    let affected: number | undefined;
    let biometricOutcome: BiometricPurgeOutcome | null = null;
    // Dirección y nombre de la cuenta, leídos ANTES de la baja lógica (después
    // ya no se resuelve por id): destinatario del aviso de deshabilitación. Solo
    // si la cuenta alguna vez se activó: una invitación que nunca se aceptó no
    // recibe "tu cuenta fue deshabilitada".
    let noticeRecipient: { email: string; name: string } | null = null;
    try {
      const user = await this.userRepository.findOne({ where: { id } });
      if (!user) {
        throw new NotFoundException(`Usuario con ID ${id} no encontrado`);
      }
      noticeRecipient = (await this.isAccountActivated(id).catch(() => false))
        ? { email: user.email, name: user.name }
        : null;

      // La baja, quién la hizo ("Deshabilitada el … por …"; se limpia al
      // habilitar), la titularidad del hogar y la biometría (consentimiento
      // revocado y poses purgadas) van en UNA transacción: la cuenta nunca
      // queda deshabilitada y todavía como titular de su hogar o con su rostro
      // registrado.
      affected = await this.userRepository.manager.transaction(
        async (manager) => {
          const users = manager.getRepository(User);
          const result = await users.softDelete(id);
          if (result.affected === 0) {
            throw new NotFoundException(`Usuario con ID ${id} no encontrado`);
          }
          await users.update({ id }, { deletedById: actorId });
          await clearHeadOfUser(manager, id);
          const biometrics = await revokeAndPurgeBiometrics(
            (sql, params) => manager.query(sql, params),
            [id],
            'account_disabled',
            actorId,
          );
          biometricOutcome = biometrics;
          return result.affected;
        },
      );
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      throw new InternalServerErrorException(
        'Error al deshabilitar el usuario',
      );
    }

    // Recortes del rostro en R2 (nunca lanza; si falla, la retención reintenta).
    await this.releaseBiometrics(biometricOutcome);

    // Baja ya confirmada en la BD: aviso a la persona (neutro, sin motivo).
    // No lanza ni demora la respuesta.
    if (noticeRecipient) {
      void this.mailService.accountDisabled(noticeRecipient);
    }

    try {
      await this.revokeUserSessions(
        id,
        'El usuario quedó deshabilitado, pero no se pudieron cerrar sus sesiones abiertas. No puede usarlas mientras esté deshabilitado y se cerrarán al volver a habilitarlo.',
      );
    } finally {
      // Aunque falle el cierre de sesiones, los enlaces pendientes se invalidan
      // (y un cambio de correo propio a medio confirmar deja de existir).
      await this.purgePendingResetTokens(id);
      await this.clearPendingEmailChange(id);
    }
    return {
      message: 'Usuario deshabilitado exitosamente',
      affected,
    };
  }

  /**
   * Borra los enlaces pendientes de restablecimiento/activación de contraseña
   * (`verification`, identifier `reset-password:<token>`, `value` = id del
   * usuario). Lanza si la BD falla: lo usa `sendActivationEmail` (no enviar un
   * enlace nuevo si no se pudieron invalidar los anteriores).
   */
  async invalidateResetLinks(userId: string): Promise<void> {
    await this.userRepository.manager.query(
      `DELETE FROM "verification" WHERE "value" = $1 AND "identifier" LIKE 'reset-password:%'`,
      [userId],
    );
  }

  /**
   * Igual que `invalidateResetLinks` pero sin lanzar (se registra): una cuenta
   * deshabilitada no debe poder activarse ni cambiar su clave con un enlace
   * enviado antes de la baja, y quien cambia su correo no debe dejar vivo un
   * enlace emitido al correo anterior. La baja o el cambio ya están hechos;
   * `updatePasswordWithToken` rechaza además el token de una cuenta con baja.
   * Al habilitarla se pide uno nuevo (`resend-activation` / "olvidé mi
   * contraseña").
   */
  async purgePendingResetTokens(userId: string): Promise<void> {
    try {
      await this.invalidateResetLinks(userId);
    } catch (error) {
      this.logger.error(
        `No se pudieron borrar los tokens de restablecimiento pendientes de ${userId}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  async enable(id: string) {
    try {
      const user = await this.userRepository.findOne({
        where: { id },
        withDeleted: true,
      });

      if (!user) {
        throw new NotFoundException(`Usuario con ID ${id} no encontrado`);
      }

      if (!user.deletedAt) {
        throw new BadRequestException('El usuario ya está habilitado');
      }

      // Fase 4 · P7.R: una cuenta anonimizada ya no tiene identidad (nombre,
      // email, RUT ni credencial): habilitarla dejaría una cuenta fantasma.
      if (user.anonymizedAt) {
        throw new ConflictException(ANONYMIZED_USER_CANNOT_BE_ENABLED);
      }

      // Corrección P6 (cyber+QA): ninguna sesión anterior a la habilitación
      // vuelve a servir (las que quedaron si falló el cierre al deshabilitar,
      // o las que better-auth abrió con un login mientras estaba
      // deshabilitado). Antes de restaurar: si falla, la cuenta sigue
      // deshabilitada y se puede reintentar.
      await this.revokeUserSessions(
        id,
        'No se pudieron cerrar las sesiones anteriores del usuario; sigue deshabilitado. Vuelve a intentarlo.',
      );

      const result = await this.userRepository.restore(id);
      if (result.affected === 0) {
        throw new NotFoundException(`Usuario con ID ${id} no encontrado`);
      }
      await this.userRepository.update({ id }, { deletedById: null });
      return {
        message: 'Usuario habilitado exitosamente',
        affected: result.affected,
      };
    } catch (error) {
      if (
        error instanceof NotFoundException ||
        error instanceof BadRequestException ||
        error instanceof ConflictException ||
        error instanceof InternalServerErrorException
      ) {
        throw error;
      }
      throw new InternalServerErrorException('Error al habilitar el usuario');
    }
  }

  // ===========================================================================
  // Anonimización de cuentas deshabilitadas (Fase 4 · P7.R, Ley 21.719,
  // docs/modulos/privacidad-ley-21719.md §3/§4). La orquesta privacy/
  // (`DisabledUserAnonymizer`): la retención a los RETENTION_DISABLED_USERS_DAYS
  // de la baja y la supresión inmediata (`POST /privacy/erasure` con userId).
  // ===========================================================================

  /**
   * Cambia la clave de la foto de perfil SOLO si sigue siendo `expectedKey`
   * (la que el llamador leyó): `UPDATE ... WHERE profilePictureKey IS NOT
   * DISTINCT FROM expectedKey`. Así dos subidas simultáneas (doble clic) o una
   * subida y un borrado no se pisan dejando un objeto huérfano en R2. La URL
   * legacy (Cloudinary) se anula en el mismo UPDATE. `false` si la fila cambió
   * (el llamador borra el objeto que no llegó a referenciarse).
   */
  async replaceProfilePictureKey(
    id: string,
    expectedKey: string | null,
    newKey: string | null,
  ): Promise<boolean> {
    const result = await this.userRepository.update(
      { id, profilePictureKey: expectedKey ?? IsNull() },
      { profilePictureKey: newKey, profilePicture: null },
    );
    return (result.affected ?? 0) > 0;
  }

  /** Estado de la cuenta para decidir si se anonimiza (incluye deshabilitadas). */
  async findAnonymizationTarget(id: string): Promise<AnonymizationTarget> {
    const user = await this.userRepository.findOne({
      where: { id },
      withDeleted: true,
      loadEagerRelations: false,
      select: {
        id: true,
        deletedAt: true,
        anonymizedAt: true,
        profilePictureKey: true,
        profilePicture: true,
        image: true,
      },
    });
    if (!user) {
      throw userNotFound(id);
    }
    return {
      id: user.id,
      disabled: Boolean(user.deletedAt),
      anonymizedAt: user.anonymizedAt ?? null,
      profilePictureKey: user.profilePictureKey ?? null,
      profilePicture: user.profilePicture ?? null,
      image: user.image ?? null,
    };
  }

  /**
   * Dirección y nombre de una cuenta (también deshabilitada) que todavía no
   * está anonimizada, para avisarle que sus datos se eliminan. `null` si no
   * existe o ya se anonimizó. El llamador la usa en memoria y NO la guarda: es
   * la dirección que la anonimización borra.
   */
  async findErasureNoticeRecipient(
    id: string,
  ): Promise<{ email: string; name: string } | null> {
    const user = await this.userRepository.findOne({
      where: { id },
      withDeleted: true,
      loadEagerRelations: false,
      select: { id: true, email: true, name: true, anonymizedAt: true },
    });
    if (!user || user.anonymizedAt) {
      return null;
    }
    return { email: user.email, name: user.name };
  }

  /**
   * Anonimiza una cuenta DESHABILITADA (409 si está activa): nombre "Usuario
   * eliminado", email no entregable y único, RUT, teléfono y edad a null; las
   * fotos (clave de R2 y legacy) a null salvo `keepPictures` (su objeto en R2
   * no se pudo borrar y se reintenta). Borra sus credenciales (`account`), sesiones,
   * tokens de 6 dígitos, verificaciones y notificaciones (copian datos de
   * visitantes) y sus VEHÍCULOS (la patente lo identifica; corrección P7, QA
   * B1): antes suelta `vehicleId` en las visitas que los usan. Las demás FK
   * (visitas como anfitrión, auditoría, membresía) quedan intactas.
   * Idempotente: repetirla deja lo mismo y conserva el `anonymizedAt`
   * original.
   *
   * Las sesiones se cierran primero con better-auth (corta sus sockets, ver
   * `revokeUserSessions`); si eso falla, no se anonimiza (500, se reintenta).
   */
  async anonymizeDisabledUser(
    id: string,
    options: {
      keepPictures: boolean;
      /**
       * Clave de la foto que el llamador LEYÓ y borró en R2. Bajo el lock de la
       * fila se comprueba que siga siendo esa: si el traspaso (u otra subida) la
       * cambió, NO se anonimiza (vaciarla dejaría huérfano el objeto nuevo) y
       * devuelve `'key-changed'` para que el llamador relea y borre ese objeto.
       */
      expectedKey?: string | null;
    },
  ): Promise<'anonymized' | 'already-anonymized' | 'key-changed'> {
    const target = await this.findAnonymizationTarget(id);
    if (!target.disabled) {
      throw new ConflictException(ONLY_DISABLED_USERS_CAN_BE_ANONYMIZED);
    }
    await this.revokeUserSessions(
      id,
      'No se pudieron cerrar las sesiones del usuario; no se anonimizó. Vuelve a intentarlo.',
    );

    let biometricOutcome: BiometricPurgeOutcome | null = null;
    const outcome = await this.userRepository.manager.transaction(
      async (manager) => {
        // Orden de bloqueo del módulo de biometría: consentimiento ANTES que la
        // fila de la persona (una subida bloquea el consentimiento y luego toma
        // un KEY SHARE sobre `user`: al revés, las dos transacciones se
        // interbloquean).
        await lockBiometricConsents(
          (sql, params) => manager.query(sql, params),
          [id],
        );
        const [locked] = rowsOf(
          await manager.query(
            'SELECT "deletedAt", "anonymizedAt", "email", "profilePictureKey" FROM "user" WHERE "id" = $1 FOR UPDATE',
            [id],
          ),
        );
        if (!locked) {
          throw userNotFound(id);
        }
        // Revalidación bajo el lock: un `enable` concurrente gana.
        if (locked.deletedAt === null || locked.deletedAt === undefined) {
          throw new ConflictException(ONLY_DISABLED_USERS_CAN_BE_ANONYMIZED);
        }
        // Bajo el lock: solo QUIEN HACE la transición de "no anonimizada" a
        // "anonimizada" avisa a la persona (dos llamadas simultáneas, p. ej. la
        // retención y una supresión manual, no mandan dos correos).
        const alreadyAnonymized =
          locked.anonymizedAt !== null && locked.anonymizedAt !== undefined;
        const previousEmail =
          typeof locked.email === 'string' ? locked.email : null;
        if (options.expectedKey !== undefined) {
          const lockedKey =
            typeof locked.profilePictureKey === 'string'
              ? locked.profilePictureKey
              : null;
          if (lockedKey !== options.expectedKey) {
            return 'key-changed' as const;
          }
        }

        await manager.update(
          User,
          { id },
          {
            name: DELETED_USER_NAME,
            email: deletedUserEmail(id),
            emailVerified: false,
            rut: null,
            phone: null,
            age: null,
            ...(options.keepPictures
              ? {}
              : {
                  image: null,
                  profilePicture: null,
                  profilePictureKey: null,
                }),
            // El avance del onboarding y la aceptación de la política son datos
            // de la persona: se borran junto con su identidad.
            onboardingCompletedAt: null,
            privacyPolicyAcceptedVersion: null,
            privacyPolicyAcceptedAt: null,
            termsAcceptedVersion: null,
            termsAcceptedAt: null,
            anonymizedAt: () => 'COALESCE("anonymizedAt", now())',
          },
        );
        await clearHeadOfUser(manager, id);
        // Los datos de terceros (o del propio invitado) de sus solicitudes de invitación.
        await purgeInvitationPersonalData(manager, id);
        // Biometría: al deshabilitar ya se purgó; esto la barre de nuevo por si
        // algo quedó (idempotente, mismo orden de bloqueos que el servicio).
        const biometrics = await revokeAndPurgeBiometrics(
          (sql, params) => manager.query(sql, params),
          [id],
          'erasure',
          null,
        );
        biometricOutcome = biometrics;
        await manager.query('DELETE FROM "account" WHERE "userId" = $1', [id]);
        await manager.query('DELETE FROM "session" WHERE "userId" = $1', [id]);
        await manager.query('DELETE FROM "token" WHERE "userId" = $1', [id]);
        // Un cambio de correo propio a medio confirmar guarda una dirección
        // personal: se borra junto con la identidad.
        await manager.query(
          'DELETE FROM "pending_email_changes" WHERE "userId" = $1',
          [id],
        );
        await manager.query(
          'DELETE FROM "verification" WHERE "value" = $1 OR "identifier" = $2',
          [id, previousEmail ?? deletedUserEmail(id)],
        );
        await manager.query(
          'DELETE FROM "notifications" WHERE "recipientId" = $1',
          [id],
        );
        await manager.query(
          'UPDATE "visits" SET "vehicleId" = NULL WHERE "vehicleId" IN (SELECT "id" FROM "vehicles" WHERE "ownerId" = $1)',
          [id],
        );
        await manager.query('DELETE FROM "vehicles" WHERE "ownerId" = $1', [
          id,
        ]);
        // Claves de idempotencia que esta persona envió al crear visitas o
        // vehículos (autor y huella del cuerpo): son datos suyos y ya no sirven.
        for (const table of IDEMPOTENCY_TABLES) {
          await manager.query(
            `UPDATE "${table}" SET "idempotencyKey" = NULL, "idempotencyActorId" = NULL, "idempotencyBodyHash" = NULL WHERE "idempotencyActorId" = $1`,
            [id],
          );
        }
        return alreadyAnonymized
          ? ('already-anonymized' as const)
          : ('anonymized' as const);
      },
    );
    // Recortes del rostro en R2 (nunca lanza; si falla, la retención reintenta).
    await this.releaseBiometrics(biometricOutcome);
    return outcome;
  }

  /**
   * ¿El actor puede anonimizar a este usuario? (supresión por la
   * administración). Mismas reglas que deshabilitar: dentro de su alcance
   * (404 si no), nunca a sí mismo, solo el super-admin a otro super-admin y
   * con jerarquía de permisos (403). Además, una cuenta de personal
   * (`STAFF_ACCOUNT_PERMISSIONS`) solo la anonimiza el super-admin (403).
   */
  async assertCanAnonymizeForActor(
    id: string,
    actor: TenantActor,
  ): Promise<void> {
    await this.assertVisibleToActor(id, actor);
    await this.assertCanDeactivate(id, actor, 'anonimizar');
    if (actor.isSuperAdmin) {
      return;
    }
    const target = await this.userRepository.findOne({
      where: { id },
      ...USER_WITH_ROLE_PERMISSIONS,
      withDeleted: true,
    });
    const permissions = new Set(getUserPermissionNames(target));
    if (STAFF_ACCOUNT_PERMISSIONS.some((name) => permissions.has(name))) {
      throw new ForbiddenException(STAFF_ACCOUNT_ANONYMIZATION_FORBIDDEN);
    }
  }

  // ===========================================================================
  // Variantes por actor (Fase 4 · P5, D12). Las usa UsersController; los
  // métodos de arriba siguen siendo los internos (visits, digital-concierge,
  // detections, auth, ...) y no cambian.
  //
  // Alcance de un actor sobre los usuarios:
  //  - super-admin: todos;
  //  - con `condominium.view-all`: los usuarios con membresía en SU condominio
  //    (sin condominio: ninguno);
  //  - sin ese permiso: solo él mismo.
  // Un usuario fuera del alcance responde 404 (no se revela que existe).
  // ===========================================================================

  /**
   * Usuario tal como lo ve el actor (Fase 4 · P5.C): el detalle completo si
   * tiene `USERS_DETAIL_PERMISSION` (o es super-admin) o si es él mismo; si
   * no, `UserDirectoryEntry`.
   */
  private viewForActor(user: User, actor: TenantActor): UserView {
    return canSeeUserDetail(actor) || isSameId(user.id, actor.userId)
      ? user
      : toUserDirectoryEntry(user);
  }

  /**
   * `GET /users`. Alcance: ver arriba. Fase 4 · P5.C: cada usuario va con el
   * detalle o la proyección mínima según `viewForActor`.
   */
  async findAllForActor(actor: TenantActor): Promise<UserView[]> {
    const users = await this.findUsersInActorScope(actor);
    const seesDetail = canSeeUserDetail(actor);
    return (
      users
        // Corrección P5 (QA): la vista proyectada (para elegir anfitrión o
        // propietario) no lista usuarios deshabilitados; la completa sí,
        // con `deletedAt`, para poder habilitarlos.
        .filter((user) => seesDetail || !user.deletedAt)
        .map((user) => this.viewForActor(user, actor))
    );
  }

  private async findUsersInActorScope(actor: TenantActor): Promise<User[]> {
    if (actor.isSuperAdmin) {
      return this.findAll();
    }
    if (!canViewWholeCondominium(actor)) {
      return this.findAll(actor.userId);
    }
    if (!actor.organizationId) {
      return [];
    }
    try {
      return await this.userRepository.find({
        where: {
          id: Raw(
            (alias) =>
              `${alias} IN (SELECT m."userId" FROM member m WHERE m."organizationId" = :memberOrganizationId)`,
            { memberOrganizationId: actor.organizationId },
          ),
        },
        relations: ['roles', 'family'],
        withDeleted: true,
      });
    } catch (error) {
      this.logger.error(
        'Error al obtener los usuarios del condominio',
        error instanceof Error ? error.stack : String(error),
      );
      throw new InternalServerErrorException(
        'Error al obtener todos los usuarios',
      );
    }
  }

  /**
   * Clave de R2 de la foto de perfil de `id`, para `GET /users/:id/profile-picture`.
   * MISMO alcance que `GET /users/:id` (`assertVisibleToActor`: el propio
   * usuario, o quien ve el condominio completo y comparte condominio con él;
   * super-admin: todos). Fuera de alcance, inexistente o sin foto en R2: el
   * MISMO 404 (no revela cuál). La clave no sale del backend.
   */
  async findProfilePictureKeyForActor(
    id: string,
    actor: TenantActor,
  ): Promise<string> {
    // La foto de OTRO usuario exige `users.read` (como `GET /users/:id`): un rol
    // con `condominium.view-all` pero sin `users.read` no la ve. 404, no 403:
    // no revela si existe.
    if (
      !isSameId(id, actor.userId) &&
      !actor.isSuperAdmin &&
      !actor.permissionNames.has('users.read')
    ) {
      throw userNotFound(id);
    }
    await this.assertVisibleToActor(id, actor);
    const user = await this.userRepository.findOne({
      where: { id },
      select: { id: true, profilePictureKey: true },
      loadEagerRelations: false,
    });
    if (!user?.profilePictureKey) {
      throw userNotFound(id);
    }
    return user.profilePictureKey;
  }

  /**
   * La cuenta tal como está, solo si está dentro del alcance del actor (404 si
   * no). Sin proyección: es para que la auditoría capture el estado anterior
   * (la instantánea ya enmascara y omite lo personal). Con `includeDisabled`
   * también lee las cuentas deshabilitadas.
   */
  async findOneInActorScope(
    id: string,
    actor: TenantActor,
    options: { includeDisabled?: boolean } = {},
  ): Promise<User> {
    await this.assertVisibleToActor(id, actor);
    if (options.includeDisabled) {
      const [account] = await this.findAll(id);
      if (!account) {
        throw userNotFound(id);
      }
      return account;
    }
    return this.findOne(id);
  }

  /** `GET /users/:id` (detalle o proyección mínima, ver `viewForActor`). */
  async findOneForActor(id: string, actor: TenantActor): Promise<UserView> {
    await this.assertVisibleToActor(id, actor);
    return this.viewForActor(await this.findOne(id), actor);
  }

  /**
   * `PATCH /users/:id`. Si cambian los roles aplica `RoleAssignmentPolicy`
   * (sobre los roles que se agregan); la familia, si viene, debe ser del
   * condominio del usuario. Un actor que no es super-admin no modifica a un
   * super-admin ni a usuarios de otro condominio.
   */
  async updateForActor(
    id: string,
    updateUserDto: UpdateUserDto,
    actor: TenantActor,
  ) {
    await this.assertVisibleToActor(id, actor);
    const target = await this.userRepository.findOne({
      where: { id },
      ...USER_WITH_ROLE_PERMISSIONS,
    });
    if (!target) {
      throw userNotFound(id);
    }

    // Desde acá la identidad del destino es la de la FILA leída (siempre en
    // minúsculas), no el parámetro crudo de la URL.
    const targetRef: PolicyTarget = {
      userId: target.id,
      organizationId: await this.membershipService.getOrganizationIdForUser(id),
      isSuperAdmin: hasPlatformSuperAdminRole(target),
    };
    assertPolicyAllowed(evaluateTargetUser(actor, targetRef));
    // Corrección P5 (cyber N1): jerarquía sobre los roles ACTUALES del destino.
    this.assertActorOutranks(target, actor);
    // Corrección P5 (residual de B2): el email de OTRO usuario solo lo cambia
    // la plataforma (el propio, desde el perfil). Cierra la toma de cuenta
    // entre pares (p. ej. dos Administradores: cambio de email + reset).
    const changesEmail =
      updateUserDto.email !== undefined &&
      updateUserDto.email.toLowerCase() !== (target.email ?? '').toLowerCase();
    // El correo PROPIO no se cambia por acá: saltaría la contraseña y la
    // confirmación de la dirección nueva (cambio con sesión robada + "olvidé mi
    // contraseña"). Se usa `POST /auth/email-change` (Mi perfil). Si el correo
    // enviado es el mismo que el actual, no es un cambio y pasa.
    if (changesEmail && isSameId(target.id, actor.userId)) {
      throw new BadRequestException(OWN_EMAIL_CHANGE_VIA_PROFILE_MESSAGE);
    }
    if (changesEmail && !actor.isSuperAdmin) {
      throw new ForbiddenException(
        'Solo la plataforma (super-admin) puede cambiar el email de otro usuario',
      );
    }

    const nextRoleIds = updateUserDto.roleIds;
    const currentRoleIds = (target.roles ?? []).map((role) => role.id);
    if (nextRoleIds !== undefined && !sameIdSet(currentRoleIds, nextRoleIds)) {
      const grantedRoles = await this.findRolesWithPermissions(
        nextRoleIds.filter((roleId) => !currentRoleIds.includes(roleId)),
      );
      assertRoleAssignmentAllowed({
        actor,
        target: targetRef,
        rolesToGrant: grantedRoles.map(toAssignableRole),
        changesRoles: true,
      });
    }

    if (updateUserDto.familyId) {
      await this.findFamilyInOrganization(
        updateUserDto.familyId,
        targetRef.organizationId,
      );
    }

    // Familia actual, solo si la petición la toca (el aviso dice si cambió).
    const previousFamilyId =
      updateUserDto.familyId !== undefined
        ? ((
            await this.userRepository.findOne({
              where: { id },
              relations: ['family'],
            })
          )?.family?.id ?? null)
        : null;

    // Corrección P5 (cyber B2, toma de cuentas): si el super-admin cambia el
    // email de OTRO usuario, el email nuevo queda sin verificar y se cierran
    // todas las sesiones del usuario (el email es la identidad de login).
    const previousEmail = target.email;
    const previousWasConfirmed =
      target.emailVerified === true || target.activatedAt != null;
    const updated = await this.update(id, updateUserDto, {
      resetEmailVerification: changesEmail,
    });
    // Cambio de correo de la plataforma (ya guardado): avisos y confirmación de
    // la dirección nueva (ver `notifyEmailChanged`).
    const newEmail = updated.email;
    if (
      updateUserDto.email !== undefined &&
      newEmail.toLowerCase() !== (previousEmail ?? '').toLowerCase()
    ) {
      void this.notifyEmailChanged({
        userId: target.id,
        previousEmail,
        newEmail,
        name: updated.name,
        previousWasConfirmed: previousWasConfirmed,
      });
    }
    if (changesEmail) {
      await this.revokeUserSessions(id);
    }

    // Aviso a la persona afectada (después de guardar; no puede revertir nada).
    const changes: string[] = [];
    if (nextRoleIds !== undefined && !sameIdSet(currentRoleIds, nextRoleIds)) {
      const roleNames = (updated.roles ?? []).map((role) => role.name);
      changes.push(
        roleNames.length > 0
          ? `Tu rol ahora es: ${roleNames.join(', ')}.`
          : 'Te quitaron tu rol.',
      );
    }
    if (
      updateUserDto.familyId !== undefined &&
      (updateUserDto.familyId ?? null) !== previousFamilyId
    ) {
      changes.push(
        updated.family
          ? `Ahora perteneces a la familia "${updated.family.name}".`
          : 'Ya no perteneces a una familia.',
      );
    }
    if (changes.length > 0) {
      await this.notifyAccountChange({
        userId: target.id,
        organizationId: targetRef.organizationId,
        actorId: actor.userId,
        message: changes.join(' '),
        data: {
          ...(updated.family ? { familyId: updated.family.id } : {}),
        },
      });
    }
    return updated;
  }

  /**
   * ¿La cuenta alguna vez se activó? Tiene `activatedAt`, el correo confirmado o
   * ya definió su contraseña (una cuenta activada antes de existir
   * `activatedAt` lo tiene en `NULL`). Una invitación que nunca se aceptó no.
   */
  private async isAccountActivated(userId: string): Promise<boolean> {
    const rows = rowsOf(
      await this.userRepository.manager.query(
        `SELECT ("emailVerified" OR "activatedAt" IS NOT NULL OR EXISTS (
            SELECT 1 FROM "account" a WHERE a."userId" = u."id" AND a."providerId" = 'credential'
          )) AS "activated"
          FROM "user" u WHERE u."id" = $1`,
        [userId],
      ),
    );
    return rows[0]?.activated === true;
  }

  /** Aviso de cuenta habilitada de nuevo (nunca lanza; solo cuentas que alguna vez se activaron). */
  private async noticeAccountEnabled(id: string): Promise<void> {
    try {
      const user = await this.userRepository.findOne({
        where: { id },
        loadEagerRelations: false,
        select: { id: true, email: true, name: true },
      });
      if (user && (await this.isAccountActivated(id))) {
        await this.mailService.accountEnabled({
          email: user.email,
          name: user.name,
        });
      }
    } catch (error) {
      this.logger.warn(
        `No se pudo preparar el aviso de cuenta habilitada: ${scrubPiiInText(error instanceof Error ? error.message : String(error))}`,
      );
    }
  }

  /**
   * Correos de un cambio de correo YA GUARDADO. Nunca lanza (el cambio ya
   * está hecho; un fallo solo se registra) y se llama con `void`.
   *
   *  - Al correo ANTERIOR: aviso, solo si estaba confirmado o la cuenta ya
   *    estaba activada (`previousWasConfirmed`), con la dirección nueva
   *    enmascarada.
   *  - A la dirección NUEVA: si la cuenta estaba PENDIENTE de activar (el cambio
   *    borró su enlace de activación) se reenvía la ACTIVACIÓN a la dirección
   *    nueva; si ya estaba en uso, la confirmación "La administración actualizó
   *    el correo de tu cuenta".
   *
   * Solo lo usa el cambio de la PLATAFORMA sobre otra cuenta: el cambio del
   * correo propio tiene su flujo (`EmailChangeService`).
   */
  async notifyEmailChanged(input: {
    userId: string;
    previousEmail: string;
    newEmail: string;
    name: string;
    previousWasConfirmed: boolean;
  }): Promise<void> {
    try {
      void this.mailService.emailChangedPrevious({
        userId: input.userId,
        previousEmail: input.previousEmail,
        newEmail: input.newEmail,
        name: input.name,
        previousWasConfirmed: input.previousWasConfirmed,
      });
      const frontendUrl =
        this.configService.get<string>('FRONTEND_URL') ||
        'http://localhost:5173';
      const callbackURL = `${frontendUrl}/auth/confirm-account`;
      if (!(await this.isAccountActivated(input.userId))) {
        await this.sendActivationEmail({
          id: input.userId,
          email: input.newEmail,
        });
        return;
      }
      await runWithVerificationPurpose('administration', () =>
        this.betterAuthService.api.sendVerificationEmail({
          body: { email: input.newEmail, callbackURL },
        }),
      );
    } catch (error) {
      this.logger.warn(
        `No se pudo enviar la confirmación tras el cambio de correo: ${scrubPiiInText(error instanceof Error ? error.message : String(error))}`,
      );
    }
  }

  /**
   * Avisa `account.changed` a la persona afectada por un cambio que hizo OTRA
   * persona. Si se lo hizo ella misma (`actorId === userId`) no avisa. De
   * mejor esfuerzo: el cambio ya está guardado y un fallo solo se registra.
   */
  private async notifyAccountChange(input: {
    userId: string;
    organizationId: string | null;
    actorId: string;
    title?: string;
    message: string;
    data?: Record<string, string>;
  }): Promise<void> {
    if (isSameId(input.userId, input.actorId)) {
      return;
    }
    try {
      await this.notificationsService.notify({
        eventKey: 'account.changed',
        recipients: {
          organizationId: input.organizationId,
          userIds: [input.userId],
          excludeUserIds: [input.actorId],
        },
        title: input.title,
        message: input.message,
        data: input.data ?? {},
      });
    } catch (error) {
      this.logger.warn(
        `No se pudo avisar el cambio de cuenta de ${input.userId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * `DELETE /users/:id`: ya NO borra la fila. Es la misma baja lógica que
   * `PATCH /users/:id/disable` (una sola implementación): la cuenta queda
   * deshabilitada, sin sesiones, y se puede habilitar de nuevo hasta que la
   * retención la anonimice (RETENTION_DISABLED_USERS_DAYS).
   */
  async removeForActor(id: string, actor: TenantActor) {
    return this.disableForActor(id, actor);
  }

  /** `PATCH /users/:id/disable`. */
  async disableForActor(id: string, actor: TenantActor) {
    await this.assertVisibleToActor(id, actor);
    await this.assertCanDeactivate(id, actor, 'deshabilitar');
    return this.disable(id, actor.userId);
  }

  /**
   * `POST /users/:id/resend-activation`: reenvía el correo de activación de
   * una cuenta `pending` (creada por un administrador y sin activar). Mismo
   * alcance y jerarquía que habilitar. 409 si la cuenta ya está activa o está
   * deshabilitada; 429 si el último envío fue hace menos de 60 s; 503 si
   * better-auth no pudo enviarlo. Guarda `activationEmailSentAt`.
   */
  async resendActivationForActor(
    id: string,
    actor: TenantActor,
  ): Promise<{
    message: string;
    activationEmailSent: true;
    activationEmailSentAt: Date;
  }> {
    await this.assertVisibleToActor(id, actor);
    await this.assertNotPlatformAccount(id, actor, 'reenviar la activación de');
    const user = await this.userRepository.findOne({
      where: { id },
      withDeleted: true,
    });
    if (!user) {
      throw userNotFound(id);
    }
    return this.resendActivationTo(user, null);
  }

  /**
   * `POST /families/mine/members/:id/resend-activation`: el titular reenvía
   * la activación a un miembro PENDIENTE de SU familia. Un usuario que no es de
   * esa familia responde 404 igual que uno inexistente (no se revela si existe).
   *
   * Topes (429): 60 s entre envíos, `HOUSEHOLD_RESEND_WINDOW_LIMIT` por 24 h y
   * `HOUSEHOLD_RESEND_TOTAL_LIMIT` en total por cuenta. El cupo se RESERVA con
   * un UPDATE atómico antes de enviar (dos reenvíos simultáneos no lo superan)
   * y se devuelve si el envío falla.
   */
  async resendHouseholdActivation(input: {
    familyId: string;
    organizationId: string | null;
    userId: string;
    head: { id: string; name: string };
  }): Promise<{
    message: string;
    activationEmailSent: true;
    activationEmailSentAt: Date;
  }> {
    const user = await this.userRepository.findOne({
      where: { id: input.userId, family: { id: input.familyId } },
      withDeleted: true,
      loadEagerRelations: false,
    });
    if (!user) {
      throw userNotFound(input.userId);
    }
    this.assertResendable(user);
    await this.reserveHouseholdResend(user.id);
    const condominiumName = input.organizationId
      ? await this.findOrganizationName(input.organizationId)
      : null;
    try {
      return await this.resendActivationTo(user, {
        name: input.head.name,
        condominiumName,
      });
    } catch (error) {
      await this.releaseHouseholdResend(user.id);
      throw error;
    }
  }

  /** Reserva un cupo de reenvío del titular o responde 429 con el motivo. */
  private async reserveHouseholdResend(userId: string): Promise<void> {
    const windowInterval = `${HOUSEHOLD_RESEND_WINDOW_HOURS} hours`;
    const rows = rowsOf(
      await this.userRepository.manager.query(
        `UPDATE "user" SET
            "householdResendCount" = "householdResendCount" + 1,
            "householdResendWindowCount" = CASE
              WHEN "householdResendWindowStartedAt" IS NULL
                OR "householdResendWindowStartedAt" <= now() - $2::interval
              THEN 1 ELSE "householdResendWindowCount" + 1 END,
            "householdResendWindowStartedAt" = CASE
              WHEN "householdResendWindowStartedAt" IS NULL
                OR "householdResendWindowStartedAt" <= now() - $2::interval
              THEN now() ELSE "householdResendWindowStartedAt" END
          WHERE "id" = $1
            AND "householdResendCount" < $3
            AND ("householdResendWindowStartedAt" IS NULL
                 OR "householdResendWindowStartedAt" <= now() - $2::interval
                 OR "householdResendWindowCount" < $4)
            AND ("activationEmailSentAt" IS NULL
                 OR "activationEmailSentAt" <= now() - make_interval(secs => $5))
          RETURNING "id"`,
        [
          userId,
          windowInterval,
          HOUSEHOLD_RESEND_TOTAL_LIMIT,
          HOUSEHOLD_RESEND_WINDOW_LIMIT,
          ACTIVATION_RESEND_COOLDOWN_MS / 1000,
        ],
      ),
    );
    if (rows.length > 0) {
      return;
    }
    const [state] = rowsOf(
      await this.userRepository.manager.query(
        `SELECT "householdResendCount" AS "total",
                 ("householdResendWindowStartedAt" > now() - $2::interval) AS "inWindow",
                 "householdResendWindowCount" AS "windowCount"
            FROM "user" WHERE "id" = $1`,
        [userId, windowInterval],
      ),
    );
    if (Number(state?.total ?? 0) >= HOUSEHOLD_RESEND_TOTAL_LIMIT) {
      throw new HttpException(
        'Esta cuenta ya alcanzó el máximo de reenvíos de activación. Pide a un administrador que la reenvíe.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (
      state?.inWindow === true &&
      Number(state.windowCount ?? 0) >= HOUSEHOLD_RESEND_WINDOW_LIMIT
    ) {
      throw new HttpException(
        `Ya reenviaste la activación ${HOUSEHOLD_RESEND_WINDOW_LIMIT} veces en las últimas ${HOUSEHOLD_RESEND_WINDOW_HOURS} horas. Inténtalo más tarde.`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    throw new HttpException(
      'Ya se envió un correo de activación hace instantes. Espera un minuto antes de reenviarlo.',
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  /** Devuelve el cupo reservado cuando el envío no salió (no consume el tope de la persona). */
  private async releaseHouseholdResend(userId: string): Promise<void> {
    try {
      await this.userRepository.manager.query(
        `UPDATE "user" SET
            "householdResendCount" = GREATEST("householdResendCount" - 1, 0),
            "householdResendWindowCount" = GREATEST("householdResendWindowCount" - 1, 0)
          WHERE "id" = $1`,
        [userId],
      );
    } catch (error) {
      this.logger.warn(
        `No se pudo devolver el cupo de reenvío de ${userId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Solo cuentas pendientes: ni deshabilitadas ni activas. */
  private assertResendable(user: User): void {
    if (user.anonymizedAt || user.deletedAt) {
      throw new ConflictException(
        'La cuenta está deshabilitada: habilítala antes de reenviar la activación',
      );
    }
    if (user.emailVerified) {
      throw new ConflictException('La cuenta ya está activa');
    }
  }

  /** Núcleo del reenvío: solo cuentas pendientes, con espera mínima entre envíos. */
  private async resendActivationTo(
    user: User,
    inviter: ActivationInviter | null,
  ): Promise<{
    message: string;
    activationEmailSent: true;
    activationEmailSentAt: Date;
  }> {
    this.assertResendable(user);
    const lastSent = user.activationEmailSentAt?.getTime() ?? 0;
    if (Date.now() - lastSent < ACTIVATION_RESEND_COOLDOWN_MS) {
      throw new HttpException(
        'Ya se envió un correo de activación hace instantes. Espera un minuto antes de reenviarlo.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (!(await this.sendActivationEmail(user, inviter))) {
      throw new ServiceUnavailableException(
        'No se pudo enviar el correo de activación. Inténtalo de nuevo en unos minutos.',
      );
    }
    return {
      message: 'Correo de activación enviado',
      activationEmailSent: true,
      activationEmailSentAt: new Date(),
    };
  }

  /** `PATCH /users/:id/enable`. */
  async enableForActor(id: string, actor: TenantActor) {
    await this.assertVisibleToActor(id, actor);
    await this.assertNotPlatformAccount(id, actor, 'habilitar');
    const result = await this.enable(id);
    // Habilitada de nuevo: aviso por correo (no lanza ni demora la respuesta),
    // solo si la cuenta alguna vez se activó.
    void this.noticeAccountEnabled(id);
    // Una cuenta deshabilitada no puede recibir avisos, así que solo se avisa
    // la habilitación (la verá al volver a entrar).
    await this.notifyAccountChange({
      userId: id,
      organizationId: await this.membershipService.getOrganizationIdForUser(id),
      actorId: actor.userId,
      title: 'Tu cuenta fue habilitada',
      message: 'Un administrador volvió a habilitar tu cuenta.',
    });
    return result;
  }

  /**
   * Corrección P5 (cyber N1): 403 si el destino (OTRO usuario) tiene en sus
   * roles actuales algún permiso que el actor no tiene (ver
   * `evaluateTargetHierarchy`). `target.roles` debe venir con sus permisos.
   */
  private assertActorOutranks(target: User, actor: TenantActor): void {
    assertPolicyAllowed(
      evaluateTargetHierarchy(actor, {
        userId: target.id,
        roles: (target.roles ?? []).map(toAssignableRole),
      }),
    );
  }

  /**
   * ¿El usuario está entre los miembros activos del condominio? (cuenta no
   * deshabilitada). Lo usa el conserje digital para autorizar al residente
   * notificado en `/respond` y `/status` (P5 · D11).
   */
  async isActiveMemberOfOrganization(
    userId: string,
    organizationId: string,
  ): Promise<boolean> {
    return this.membershipService.isActiveMember(userId, organizationId);
  }

  /** 404 si el usuario está fuera del alcance del actor (ver arriba). */
  private async assertVisibleToActor(
    id: string,
    actor: TenantActor,
  ): Promise<void> {
    if (actor.isSuperAdmin) {
      return;
    }
    if (!canViewWholeCondominium(actor)) {
      if (isSameId(id, actor.userId)) {
        return;
      }
      throw userNotFound(id);
    }
    if (
      actor.organizationId &&
      (await this.membershipService.isMemberOfOrganization(
        id,
        actor.organizationId,
      ))
    ) {
      return;
    }
    throw userNotFound(id);
  }

  /**
   * Nadie se borra ni se deshabilita a sí mismo; solo el super-admin toca a
   * otro super-admin; y (corrección P5, N1) nadie toca a quien tiene permisos
   * que él no tiene.
   */
  private async assertCanDeactivate(
    id: string,
    actor: TenantActor,
    verb: string,
  ): Promise<void> {
    if (isSameId(id, actor.userId)) {
      throw new ForbiddenException(`No puedes ${verb} tu propia cuenta`);
    }
    await this.assertNotPlatformAccount(id, actor, verb);
  }

  private async assertNotPlatformAccount(
    id: string,
    actor: TenantActor,
    verb: string,
  ): Promise<void> {
    if (actor.isSuperAdmin) {
      return;
    }
    const target = await this.userRepository.findOne({
      where: { id },
      ...USER_WITH_ROLE_PERMISSIONS,
      withDeleted: true,
    });
    if (!target) {
      throw userNotFound(id);
    }
    if (hasPlatformSuperAdminRole(target)) {
      throw new ForbiddenException(
        `No puedes ${verb} una cuenta de la plataforma (super-administrador)`,
      );
    }
    // Corrección P5 (cyber N1): jerarquía también al borrar, deshabilitar y
    // habilitar (un Desarrollador no deshabilita al Administrador).
    this.assertActorOutranks(target, actor);
  }
}
