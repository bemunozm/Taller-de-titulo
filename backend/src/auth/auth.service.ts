import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  InternalServerErrorException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository, InjectDataSource } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { AuthService as BetterAuthServiceBase } from '@thallesp/nestjs-better-auth';
import { APIError as BetterAuthAPIError } from 'better-auth/api';
import type { auth } from './better-auth';
import { UsersService } from 'src/users/users.service';
import { MailService } from '../mail/mail.service';
import { AccountAttemptsService } from './account-attempts.service';
import { WRONG_PASSWORD_ATTEMPTS } from './account-attempts.constants';
import { maskEmailForNotice } from '../mail/templates/format';
import { OWN_EMAIL_CHANGE_VIA_PROFILE_MESSAGE } from './email-change.constants';
import { StorageService } from '../storage/storage.service';
import { MediaService } from '../storage/media.service';
import { profilePictureKey } from '../storage/object-keys';
import { describe } from '../storage/storage.types';
import {
  declaredMimeMatches,
  detectImageType,
} from './utils/image-signature.util';
import { User } from 'src/users/entities/user.entity';
import {
  hasPlatformSuperAdminRole,
  resolveOrganizationIdForUser,
} from 'src/common/tenant/tenant-context.util';
import {
  evaluateTargetUser,
  managesOrganization,
  type PolicyActor,
} from 'src/roles/role-assignment.policy';
import { CURRENT_PRIVACY_POLICY_VERSION } from '../privacy/privacy-policy-version';
import { CURRENT_TERMS_VERSION } from '../privacy/terms-version';
import { ConfirmAccountDto } from './dto/confirm-account.dto';
import { RequestConfirmationCodeDto } from './dto/request-confirmation-code.dto';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { ValidateTokenDto } from './dto/validate-token.dto';
import { UpdatePasswordWithTokenDto } from './dto/update-password-with-token.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { UpdateCurrentUserPasswordDto } from './dto/update-current-user-password.dto';
import { CheckPasswordDto } from './dto/check-password.dto';
import {
  CreateServiceApiKeyDto,
  DEFAULT_SERVICE_API_KEY_DURATION,
  ServiceApiKeyDuration,
} from './dto/create-service-api-key.dto';
import {
  buildServiceKeyPermissions,
  extractServiceKeyOrganizationId,
} from './service-api-key.permissions';

/** Resultado de cambiar la contraseña: mensaje + cookies de la sesión nueva. */
export interface PasswordChangeResult {
  message: string;
  /**
   * `Set-Cookie` que emitió better-auth: `revokeOtherSessions` borra TODAS las
   * sesiones (también la actual) y abre una nueva. El controller debe
   * reenviarlas o el usuario queda deslogueado.
   */
  setCookieHeaders: string[];
}

/** Código de error de un `APIError` de better-auth (`body.code`). */
function betterAuthErrorCode(error: BetterAuthAPIError): string | undefined {
  return (error.body as { code?: string } | undefined)?.code;
}

// Duraciones de CreateServiceApiKeyDto en segundos (`expiresIn` de
// auth.api.createApiKey). Toda key expira: no hay opción sin vencimiento.
const SERVICE_API_KEY_DURATIONS: Record<ServiceApiKeyDuration, number> = {
  '30d': 30 * 24 * 60 * 60,
  '90d': 90 * 24 * 60 * 60,
  '180d': 180 * 24 * 60 * 60,
  '365d': 365 * 24 * 60 * 60,
};

/** Mismo mensaje para una key inexistente y para una de otro condominio. */
/** Tope de la foto de perfil (el mismo que el de multer en el controller). */
export const PROFILE_PICTURE_MAX_BYTES = 5 * 1024 * 1024;

const SERVICE_API_KEY_NOT_FOUND_MESSAGE = 'API key de servicio no encontrada';

/** Resultado de revocar una API key de servicio. */
export interface RevokedServiceApiKey {
  id: string;
  name: string | null;
  organizationId: string | null;
  enabled: boolean;
}

/** Columnas de la tabla `apikey` (plugin `apiKey`) que se leen para revocar. */
interface ServiceApiKeyRow {
  id: string;
  referenceId: string;
  permissions: unknown;
}

/** API key de servicio leída de la BD, con el condominio ya extraído. */
interface StoredServiceApiKey {
  id: string;
  ownerUserId: string;
  organizationId: string | null;
}

/**
 * `apikey.permissions` es JSON guardado como texto. Un valor ilegible cuenta
 * como "sin permisos" (y, por lo tanto, sin condominio).
 */
function parseStoredPermissions(raw: unknown): unknown {
  if (typeof raw !== 'string') {
    return raw ?? null;
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

/** Rol de plataforma: opera sobre todos los condominios. */
function isPlatformSuperAdmin(user: Pick<User, 'roles'>): boolean {
  return hasPlatformSuperAdminRole(user);
}

// Tipo del `.api` parametrizado con `typeof auth` (import type — no ejecuta
// el módulo better-auth.ts, solo aporta el tipo) para que incluya los
// endpoints de PLUGINS (createApiKey, del plugin apiKey) además de los
// endpoints core (requestPasswordReset, resetPassword, verifyEmail,
// sendVerificationEmail). NO se usa como tipo del campo inyectado: NestJS
// resuelve la DI por la clase `BetterAuthServiceBase` vía
// `design:paramtypes` — un alias de un tipo genérico ahí se serializa como
// `Object` y rompe la inyección (UnknownDependenciesException). Se castea
// puntualmente en `betterAuthApi` de abajo.
type BetterAuthApi = BetterAuthServiceBase<typeof auth>['api'];

/**
 * Piso de tiempo (ms) de `POST /auth/request-code`: el mismo que better-auth
 * aplica cuando la cuenta pendiente existe (`MINIMUM_MS` de su endpoint
 * `send-verification-email`). Una respuesta más rápida para "no existe" o
 * "ya confirmada" delataría qué correos tienen cuenta.
 */
const REQUEST_CODE_MIN_MS = 500;

/** Espera lo que falte para que hayan pasado `minMs` desde `startedAt`. */
async function waitUntilElapsed(
  startedAt: number,
  minMs: number,
): Promise<void> {
  const remaining = minMs - (Date.now() - startedAt);
  if (remaining > 0) {
    await new Promise<void>((resolve) => setTimeout(resolve, remaining));
  }
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly usersService: UsersService,
    private readonly storageService: StorageService,
    private readonly mediaService: MediaService,
    private readonly configService: ConfigService,
    // Tarea #18: llamadas server-side a better-auth (sin `headers`/sesión)
    // para requestPasswordReset/resetPassword/verifyEmail/sendVerificationEmail
    // /createApiKey. Disponible por DI porque BetterAuthModule.forRoot(...)
    // es global (app.module.ts) — mismo patrón que src/auth/auth.guard.ts.
    private readonly betterAuthService: BetterAuthServiceBase,
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    // Tarea #21: resuelve la organización del requester/target sin pasar
    // por TenantContextService (REQUEST-scoped) para no volver AuthService
    // entero request-scoped solo por este método — reusa el mismo helper
    // que ya usa el interceptor de tenant (tenant-context.util.ts).
    @InjectDataSource()
    private readonly dataSource: DataSource,
    // Avisos de seguridad por correo (contraseña cambiada, correo cambiado),
    // siempre DESPUÉS de confirmar la operación y sin lanzar.
    private readonly mailService: MailService,
    // Tope compartido de contraseñas incorrectas por cuenta (persistente).
    private readonly accountAttempts: AccountAttemptsService,
  ) {}

  /** `.api` tipado con los plugins de nuestro `auth` (ver `BetterAuthApi` arriba) — solo para llamadas plugin-specific (createApiKey, updateApiKey). */
  private get betterAuthApi(): BetterAuthApi {
    return this.betterAuthService.api as unknown as BetterAuthApi;
  }

  /** URL del frontend para construir los `redirectTo`/`callbackURL` de better-auth (rutas aún no migradas — #20). */
  private get frontendUrl(): string {
    return (
      this.configService.get<string>('FRONTEND_URL') || 'http://localhost:5173'
    );
  }

  /**
   * Tarea #18 (docs/modulos/auth-multitenant.md §11/§12): reemplaza los
   * códigos de 6 dígitos propios (tabla Token) por la verificación nativa de
   * better-auth (JWT firmado, `emailVerification` en better-auth.ts).
   * `user.emailVerified` es la MISMA columna que ya leía el login legacy
   * (doc §12) — no hace falta ningún bridge adicional acá. El email de
   * bienvenida se re-cableó al hook `emailVerification.afterEmailVerification`
   * (better-auth.ts), que sí tiene acceso al usuario recién verificado (esta
   * respuesta no lo trae en el caso normal — ver `verifyEmail` en el SDK).
   */
  async confirmAccount(confirmAccountDto: ConfirmAccountDto) {
    try {
      await this.betterAuthService.api.verifyEmail({
        query: { token: confirmAccountDto.token },
      });

      return '¡Cuenta confirmada exitosamente! Ahora puedes acceder a todas las funcionalidades de la plataforma.';
    } catch (error) {
      if (error instanceof BetterAuthAPIError) {
        throw new NotFoundException('Token no válido');
      }
      throw new InternalServerErrorException('Error al confirmar la cuenta');
    }
  }

  /**
   * Tarea #18: dispara `emailVerification.sendVerificationEmail` de better-auth
   * en vez del código propio de 6 dígitos.
   *
   * Responde SIEMPRE lo mismo (como `forgotPassword`): una cuenta inexistente,
   * ya confirmada o con baja lógica no se distingue de una pendiente de
   * confirmar, así que el endpoint público no sirve para averiguar si un
   * correo tiene cuenta ni si la confirmó. Solo la cuenta pendiente recibe el
   * enlace.
   */
  async requestConfirmationCode(
    requestConfirmationCodeDto: RequestConfirmationCodeDto,
  ) {
    const message =
      'Si existe una cuenta pendiente de confirmar con ese correo, te enviamos un enlace de confirmación. Revisa tu correo.';
    const startedAt = Date.now();
    try {
      const { email } = requestConfirmationCodeDto;

      const user = await this.usersService.findByEmail(email);
      if (!user || user.emailVerified) {
        // better-auth espera como mínimo REQUEST_CODE_MIN_MS cuando existe la
        // cuenta pendiente; acá se iguala para que no se distinga por el tiempo.
        await waitUntilElapsed(startedAt, REQUEST_CODE_MIN_MS);
        return message;
      }

      await this.betterAuthService.api.sendVerificationEmail({
        body: {
          email: user.email,
          callbackURL: `${this.frontendUrl}/auth/confirm-account`,
        },
      });

      return message;
    } catch (error) {
      this.logger.error(
        'Error al solicitar el enlace de confirmación',
        error instanceof Error ? error.stack : String(error),
      );
      throw new InternalServerErrorException(
        'Error al solicitar código de confirmación',
      );
    }
  }

  /**
   * Tarea #18: dispara `requestPasswordReset` de better-auth en vez del
   * token de 6 dígitos propio. Cambio de comportamiento DELIBERADO
   * (hardening, skill better-auth-security-best-practices "Account
   * Enumeration Prevention"): ya no revela si el email existe — better-auth
   * simula el trabajo y responde igual en ambos casos.
   */
  async forgotPassword(forgotPasswordDto: ForgotPasswordDto) {
    const message =
      'Si el correo existe en nuestro sistema, revisa tu email para restablecer tu contraseña de forma segura.';
    try {
      // Una cuenta deshabilitada o anonimizada no recibe el correo, pero la
      // respuesta es la MISMA (sin enumeración): better-auth no conoce la baja
      // lógica y le enviaría un enlace que no debe poder usar.
      if (await this.isDisabledAccountEmail(forgotPasswordDto.email)) {
        return message;
      }
      await this.invalidateLinksOfUnactivatedAccount(forgotPasswordDto.email);
      await this.betterAuthService.api.requestPasswordReset({
        body: {
          email: forgotPasswordDto.email,
          redirectTo: `${this.frontendUrl}/auth/new-password`,
        },
      });

      return message;
    } catch (error) {
      this.logger.error(
        'Error al solicitar el reset de contraseña',
        error instanceof Error ? error.stack : String(error),
      );
      throw new InternalServerErrorException(
        'Error al procesar recuperación de password',
      );
    }
  }

  /**
   * Una cuenta que aún NO se activó (sin credencial) recibe, con "olvidé mi
   * contraseña", un enlace nuevo con la vigencia de activación (7 días): los
   * anteriores se invalidan antes, para que no se acumulen varios enlaces
   * vivos. Una cuenta ya activada no se toca. De mejor esfuerzo y sin cambiar
   * la respuesta (no revela si el correo existe).
   */
  private async invalidateLinksOfUnactivatedAccount(
    email: string,
  ): Promise<void> {
    try {
      const rows: Array<{ id: string }> =
        await this.userRepository.manager.query(
          `SELECT u."id" FROM "user" u
            WHERE u."email" = $1 AND u."deletedAt" IS NULL
              AND NOT EXISTS (
                SELECT 1 FROM "account" a
                 WHERE a."userId" = u."id" AND a."providerId" = 'credential'
              )`,
          [email.trim().toLowerCase()],
        );
      for (const { id } of rows) {
        await this.usersService.invalidateResetLinks(id);
      }
    } catch (error) {
      this.logger.warn(
        `No se pudieron invalidar los enlaces anteriores: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** ¿El correo es el de una cuenta con baja lógica (deshabilitada o anonimizada)? */
  private async isDisabledAccountEmail(email: string): Promise<boolean> {
    const user = await this.userRepository.findOne({
      // better-auth guarda y busca el correo en minúsculas.
      where: { email: email.trim().toLowerCase() },
      withDeleted: true,
      loadEagerRelations: false,
      select: { id: true, deletedAt: true },
    });
    return Boolean(user?.deletedAt);
  }

  /**
   * Tarea #18: better-auth no expone un endpoint JSON para "validar sin
   * consumir" (su GET /reset-password/:token es un redirect de navegador).
   * Se valida contra la MISMA tabla `verification` que usa
   * `requestPasswordReset`/`resetPassword` (identifier `reset-password:<token>`).
   */
  async validateToken(validateTokenDto: ValidateTokenDto) {
    try {
      const rows: Array<{ exists: boolean }> =
        await this.userRepository.manager.query(
          `SELECT EXISTS(SELECT 1 FROM verification WHERE identifier = $1 AND "expiresAt" > now()) AS exists`,
          [`reset-password:${validateTokenDto.token}`],
        );

      if (!rows[0]?.exists) {
        throw new NotFoundException('Token no válido');
      }

      return 'Token verificado correctamente. Ahora puedes establecer tu nueva contraseña.';
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      throw new InternalServerErrorException('Error al validar el token');
    }
  }

  /**
   * Restablece la contraseña con el token del email vía `auth.api.resetPassword`
   * (token opaco de un solo uso, tabla `verification`). better-auth reescribe
   * la única credencial (`account.password`) y, por
   * `revokeSessionsOnPasswordReset`, cierra todas las sesiones del usuario
   * (better-auth.ts). Acá solo queda el side-effect histórico: auto-confirmar
   * la cuenta si no estaba verificada (el link llegó a su email).
   */
  async updatePasswordWithToken(
    updatePasswordWithTokenDto: UpdatePasswordWithTokenDto,
  ) {
    try {
      const { token, password } = updatePasswordWithTokenDto;
      const identifier = `reset-password:${token}`;

      // Resolvemos el userId ANTES de resetear porque better-auth
      // CONSUME (borra) el registro de `verification` al resetear —
      // después no habría forma de saber a quién auto-confirmar.
      const verificationRows: Array<{ value: string }> =
        await this.userRepository.manager.query(
          `SELECT value FROM verification WHERE identifier = $1 AND "expiresAt" > now() LIMIT 1`,
          [identifier],
        );
      if (verificationRows.length === 0) {
        throw new NotFoundException('Token no válido');
      }
      const userId = verificationRows[0].value;

      // Una cuenta deshabilitada (o anonimizada) no cambia su contraseña ni se
      // marca activada con un enlace anterior a la baja: se trata como un
      // token inválido (no revela el estado de la cuenta). Al deshabilitar se
      // borran estos tokens; esta guarda cubre uno emitido en medio.
      const owner = await this.userRepository.findOne({
        where: { id: userId },
        withDeleted: true,
        loadEagerRelations: false,
        select: { id: true, deletedAt: true, email: true, name: true },
      });
      if (!owner || owner.deletedAt) {
        throw new NotFoundException('Token no válido');
      }
      // Activar una cuenta nueva (primera contraseña) no es "cambiar" la
      // contraseña: solo un restablecimiento avisa por correo.
      const hadPassword = await this.hasCredentialAccount(userId);

      try {
        await this.betterAuthService.api.resetPassword({
          body: { newPassword: password, token },
        });
      } catch (error) {
        if (error instanceof BetterAuthAPIError) {
          const code = (error.body as { code?: string } | undefined)?.code;
          if (code === 'PASSWORD_TOO_SHORT' || code === 'PASSWORD_TOO_LONG') {
            throw new BadRequestException(error.message);
          }
          throw new NotFoundException('Token no válido');
        }
        throw error;
      }

      await this.userRepository.update(
        { id: userId, emailVerified: false },
        { emailVerified: true, activatedAt: new Date() },
      );
      // Un cambio de correo propio pendiente se cancela: quien restablece la
      // contraseña porque "no fue él" no debe dejar vivo el enlace de otro.
      await this.usersService.clearPendingEmailChange(userId);

      // Ya confirmado en la BD: aviso de seguridad sin demorar la respuesta
      // (no lanza; un fallo del correo solo se registra).
      if (hadPassword) {
        void this.mailService.passwordChanged({
          email: owner.email,
          name: owner.name,
        });
      }

      return '¡Contraseña actualizada exitosamente! Ya puedes iniciar sesión con tu nueva contraseña.';
    } catch (error) {
      if (
        error instanceof NotFoundException ||
        error instanceof BadRequestException
      ) {
        throw error;
      }
      this.logger.error(
        'Error al actualizar password con token',
        error instanceof Error ? error.stack : String(error),
      );
      throw new InternalServerErrorException(
        'Error al actualizar password con token',
      );
    }
  }

  /** ¿La cuenta ya tiene contraseña (cuenta `credential` de better-auth)? */
  private async hasCredentialAccount(userId: string): Promise<boolean> {
    const rows: Array<{ exists: boolean }> =
      await this.userRepository.manager.query(
        `SELECT EXISTS(SELECT 1 FROM "account" WHERE "userId" = $1 AND "providerId" = 'credential') AS exists`,
        [userId],
      );
    return rows[0]?.exists === true;
  }

  async getUser(userId: string) {
    try {
      const user = await this.usersService.findOne(userId);
      // Cambio de correo propio pendiente (dirección enmascarada y vencimiento;
      // nunca el token). Sin cambio pendiente, las claves no existen.
      const pending = await this.usersService.findPendingEmailChange(userId);
      // Versión vigente de la política: el frontend muestra esa (no una propia).
      return Object.assign(user, {
        currentPrivacyPolicyVersion: CURRENT_PRIVACY_POLICY_VERSION,
        currentTermsVersion: CURRENT_TERMS_VERSION,
        ...(pending
          ? {
              pendingEmail: maskEmailForNotice(pending.newEmail),
              pendingEmailExpiresAt: pending.expiresAt.toISOString(),
            }
          : {}),
      });
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      throw new InternalServerErrorException('Error al obtener el usuario');
    }
  }

  /** `POST /auth/onboarding/accept-privacy` (idempotente por versión). */
  async acceptPrivacyPolicy(
    userId: string,
    version: string,
    termsVersion: string,
  ) {
    return this.usersService.acceptPrivacyPolicy(userId, version, termsVersion);
  }

  /** `POST /auth/onboarding/complete` (409 sin política aceptada; idempotente). */
  async completeOnboarding(userId: string) {
    return this.usersService.completeOnboarding(userId);
  }

  /**
   * `POST /auth/profile`: nombre, teléfono y edad. El CORREO ya no se cambia por
   * acá (saltaría la contraseña y la confirmación de la dirección nueva): un
   * `email` distinto del actual responde 400 y no se guarda nada; el mismo
   * (otra capitalización incluida) es un no-op, para que el formulario del perfil
   * pueda seguir enviándolo. El cambio del correo propio es `POST /auth/email-change`
   * (`EmailChangeService`).
   */
  async updateProfile(userId: string, updateProfileDto: UpdateProfileDto) {
    try {
      const { name, email, phone, age } = updateProfileDto;

      const user = await this.usersService.findOne(userId);

      if (
        email !== undefined &&
        email.trim().toLowerCase() !== (user.email ?? '').toLowerCase()
      ) {
        throw new BadRequestException(OWN_EMAIL_CHANGE_VIA_PROFILE_MESSAGE);
      }

      // Actualizar solo los campos que estén presentes
      if (name !== undefined) user.name = name;
      if (phone !== undefined) user.phone = phone;
      if (age !== undefined) user.age = age;

      await this.usersService.save(user);
      return 'Perfil actualizado correctamente';
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }
      throw new InternalServerErrorException('Error al actualizar el perfil');
    }
  }

  /**
   * Cambio de contraseña con sesión activa (Fase 4 · P2, hallazgo A1). Delega
   * en `auth.api.changePassword` de better-auth: verifica y reescribe la
   * credencial que usa el login (`account.password`, cuenta `credential`), así
   * que este endpoint y el nativo `/api/auth/change-password` operan sobre la
   * MISMA credencial. `revokeOtherSessions: true` cierra todas las sesiones
   * (también la actual) y abre una nueva; sus `Set-Cookie` vuelven en el
   * resultado para que el controller las reenvíe.
   *
   * `headers` son los de la request del usuario (cookie de sesión), ver
   * `buildBetterAuthHeaders`.
   */
  async updateCurrentUserPassword(
    updateCurrentUserPasswordDto: UpdateCurrentUserPasswordDto,
    headers: Headers,
    userId: string,
  ): Promise<PasswordChangeResult> {
    const { current_password, password } = updateCurrentUserPasswordDto;

    // Misma contraseña: primero se informa si la actual es incorrecta (orden
    // histórico de los errores) y, si es correcta, que no puede repetirse.
    if (current_password === password) {
      const isCurrentCorrect = await this.verifyCurrentPassword(
        current_password,
        headers,
        userId,
      );
      throw new BadRequestException(
        isCurrentCorrect
          ? 'La nueva contraseña no puede ser igual a la actual'
          : 'El Password Actual es incorrecto',
      );
    }

    // Se reserva un intento ANTES de verificar (429 si la cuenta ya agotó sus
    // contraseñas incorrectas) y se devuelve salvo que la actual sea incorrecta.
    const attempt = await this.accountAttempts.reserve(
      userId,
      WRONG_PASSWORD_ATTEMPTS,
    );
    let wrongPassword = false;
    try {
      const { headers: responseHeaders } =
        await this.betterAuthService.api.changePassword({
          body: {
            currentPassword: current_password,
            newPassword: password,
            revokeOtherSessions: true,
          },
          headers,
          returnHeaders: true,
        });

      // Cambiar la contraseña cancela un cambio de correo pendiente (el aviso de
      // "se pidió cambiar tu correo" aconseja justamente esto).
      await this.usersService.clearPendingEmailChange(userId);
      // Ya cambiada: aviso de seguridad sin demorar la respuesta (no lanza).
      void this.mailService.passwordChanged({ userId });

      return {
        message: 'El password se modificó correctamente',
        setCookieHeaders: responseHeaders.getSetCookie(),
      };
    } catch (error) {
      if (error instanceof BetterAuthAPIError) {
        const code = betterAuthErrorCode(error);
        if (code === 'INVALID_PASSWORD') {
          wrongPassword = true;
          throw new BadRequestException('El Password Actual es incorrecto');
        }
        if (code === 'PASSWORD_TOO_SHORT' || code === 'PASSWORD_TOO_LONG') {
          throw new BadRequestException(
            'La nueva contraseña debe tener entre 8 y 128 caracteres',
          );
        }
        if (code === 'CREDENTIAL_ACCOUNT_NOT_FOUND') {
          throw new BadRequestException(
            'Tu cuenta aún no tiene contraseña. Usa "Olvidé mi contraseña" para definirla.',
          );
        }
        if (code === 'UNAUTHORIZED') {
          throw new UnauthorizedException();
        }
      }
      this.logger.error(
        'Error al cambiar la contraseña',
        error instanceof Error ? error.stack : String(error),
      );
      throw new InternalServerErrorException('Error al cambiar la contraseña');
    } finally {
      if (!wrongPassword) {
        await attempt.release();
      }
    }
  }

  /**
   * Verifica la contraseña del usuario de la sesión contra la credencial de
   * better-auth (`auth.api.verifyPassword`, que usa el verificador configurado
   * en better-auth.ts). No toca `user`: la única credencial es la de `account`.
   */
  async checkPassword(
    checkPasswordDto: CheckPasswordDto,
    headers: Headers,
    userId: string,
  ): Promise<string> {
    const isCorrect = await this.verifyCurrentPassword(
      checkPasswordDto.password,
      headers,
      userId,
    );
    if (!isCorrect) {
      throw new BadRequestException('Password Incorrecto');
    }
    return 'Password Correcto';
  }

  /**
   * `true`/`false` según better-auth; cualquier otro fallo es 401 o 500. Reserva
   * un intento del tope de contraseñas incorrectas (429 si está agotado) y solo
   * lo conserva cuando la contraseña es incorrecta.
   */
  private async verifyCurrentPassword(
    password: string,
    headers: Headers,
    userId: string,
  ): Promise<boolean> {
    const attempt = await this.accountAttempts.reserve(
      userId,
      WRONG_PASSWORD_ATTEMPTS,
    );
    let wrongPassword = false;
    try {
      await this.betterAuthService.api.verifyPassword({
        body: { password },
        headers,
      });
      return true;
    } catch (error) {
      if (error instanceof BetterAuthAPIError) {
        const code = betterAuthErrorCode(error);
        if (code === 'INVALID_PASSWORD') {
          wrongPassword = true;
          return false;
        }
        if (code === 'UNAUTHORIZED') {
          throw new UnauthorizedException();
        }
      }
      this.logger.error(
        'Error al verificar la contraseña',
        error instanceof Error ? error.stack : String(error),
      );
      throw new InternalServerErrorException(
        'Error al verificar la contraseña',
      );
    } finally {
      if (!wrongPassword) {
        await attempt.release();
      }
    }
  }

  /**
   * Sube la foto de perfil a Cloudflare R2 (`users/{userId}/profile/{uuid}.{ext}`).
   * Valida el tipo REAL por firma de bytes (JPEG, PNG o WebP) y que coincida
   * con el mimetype declarado. Es una acción del usuario: si R2 falla responde
   * 503 y no cambia nada (no pasa por la cola de respaldo). Al reemplazar,
   * borra el objeto anterior (best-effort: si falla se loguea y se conserva la
   * nueva). La respuesta no lleva clave ni URL: solo `hasProfilePicture`.
   */
  async uploadProfilePicture(userId: string, file: Express.Multer.File) {
    if (!file || !file.buffer) {
      throw new BadRequestException('No se proporcionó un archivo');
    }
    if (file.size > PROFILE_PICTURE_MAX_BYTES) {
      throw new BadRequestException('La imagen no puede exceder los 5MB');
    }
    const detected = detectImageType(file.buffer);
    if (!detected || !declaredMimeMatches(file.mimetype, detected)) {
      throw new BadRequestException(
        'Solo se permiten imágenes JPG, PNG o WEBP',
      );
    }

    try {
      const user = await this.usersService.findOne(userId);
      const previousKey = user.profilePictureKey;
      const newKey = profilePictureKey(userId, detected.extension);

      try {
        await this.storageService.put(
          newKey,
          file.buffer,
          detected.contentType,
        );
      } catch (error) {
        this.logger.error(
          `R2 no disponible al subir una foto de perfil: ${describe(error)}`,
        );
        throw new ServiceUnavailableException(
          'No se pudo guardar la imagen en este momento. Inténtalo de nuevo.',
        );
      }

      let swapped: boolean;
      try {
        // UPDATE condicionado a la clave LEÍDA (doble clic: dos subidas leen la
        // misma clave anterior y solo una gana). La URL legacy (Cloudinary) se
        // anula en el mismo UPDATE: no hay SDK para borrarla; su archivo queda
        // para limpieza manual.
        swapped = await this.usersService.replaceProfilePictureKey(
          userId,
          previousKey,
          newKey,
        );
      } catch (error) {
        await this.mediaService.deleteImage(newKey);
        throw error;
      }
      if (!swapped) {
        // Otra subida (o un borrado) ganó entretanto: este objeto nunca llegó a
        // referenciarse. Se borra y se responde con el estado actual.
        await this.mediaService.deleteImage(newKey);
        const current = await this.usersService.findOne(userId);
        return { hasProfilePicture: Boolean(current.profilePictureKey) };
      }

      if (previousKey) {
        const removed = await this.mediaService.deleteImage(previousKey);
        if (!removed) {
          this.logger.warn(
            'No se pudo borrar la foto de perfil anterior en R2 (queda huérfana)',
          );
        }
      }
      return { hasProfilePicture: true };
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }
      this.logger.error(
        'Error al subir la foto de perfil',
        error instanceof Error ? error.stack : String(error),
      );
      throw new InternalServerErrorException(
        'Error al subir la imagen de perfil',
      );
    }
  }

  /**
   * Borra la foto de perfil: el objeto en R2 y luego la referencia. Si el
   * borrado remoto falla responde 503 y CONSERVA la referencia (para
   * reintentar). Una foto legacy (URL de Cloudinary) solo se anula.
   */
  async deleteProfilePicture(userId: string) {
    try {
      const user = await this.usersService.findOne(userId);

      if (!user.profilePictureKey && !user.profilePicture) {
        throw new BadRequestException('No hay foto de perfil para eliminar');
      }

      if (user.profilePictureKey) {
        const removed = await this.mediaService.deleteImage(
          user.profilePictureKey,
        );
        if (!removed) {
          throw new ServiceUnavailableException(
            'No se pudo eliminar la imagen en este momento. Inténtalo de nuevo.',
          );
        }
      }

      // Solo si la clave sigue siendo la que se borró: si una subida la cambió
      // mientras tanto, esa foto nueva NO se toca.
      await this.usersService.replaceProfilePictureKey(
        userId,
        user.profilePictureKey,
        null,
      );

      return 'Foto de perfil eliminada exitosamente';
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }
      this.logger.error(
        'Error al eliminar imagen de perfil',
        error instanceof Error ? error.stack : String(error),
      );
      throw new InternalServerErrorException(
        'Error al eliminar la imagen de perfil',
      );
    }
  }

  /**
   * Tarea #18 (docs/modulos/auth-multitenant.md §10.3): genera una API key
   * de better-auth (plugin `apiKey`) para credenciales de máquina (worker
   * LPR y futuros servicios). Llamada SERVER-SIDE (sin `headers`) a
   * propósito: better-auth trata las llamadas sin `headers`/`request` como
   * privilegiadas y permite pasar `userId` explícito en el body — si se
   * pasaran los headers de la request entrante, better-auth la trataría
   * como "client request" y forzaría el key a pertenecer al usuario de la
   * sesión actual (no serviría para asignarla a una cuenta de servicio
   * distinta). El endpoint que llama a este método ya está protegido con
   * `@RequirePermissions('auth.manage-service-tokens')`.
   *
   * El worker consume la key enviándola en el header `x-api-key` (default
   * de better-auth, `apiKeyHeaders`) contra los endpoints de ingesta LPR,
   * protegidos por `ServiceApiKeyGuard` (tarea #21).
   *
   * RESTRICCIÓN `targetUserId` (tarea #21, hardening — hallazgo del
   * cybersecurity-engineer): sin esto, cualquier admin de condominio con el
   * permiso `auth.manage-service-tokens` podía mintear una API key para
   * OTRO usuario arbitrario vía `targetUserId` — incluyendo, en el peor
   * caso, un super-admin de la plataforma, obteniendo así una credencial de
   * máquina que actúa como esa cuenta. Ahora, si `targetUserId` difiere del
   * requester, se exige UNA de estas dos condiciones:
   *   1) El requester es "Super Administrador" (rol de plataforma,
   *      PLATFORM_SUPER_ADMIN_ROLE) — puede asignar keys cross-tenant.
   *   2) El target NO es super-admin Y pertenece a la MISMA organización
   *      (condominio) que el requester (resuelta vía membresía, igual que
   *      TenantContextService — ver tenant-context.util.ts).
   */
  async createServiceApiKey(requestingUser: User, dto: CreateServiceApiKeyDto) {
    try {
      const requestingUserId = requestingUser.id;
      const targetUserId = dto.targetUserId ?? requestingUserId;
      const targetUser = await this.usersService.findOne(targetUserId);

      if (targetUserId !== requestingUserId) {
        await this.assertCanAssignServiceApiKeyTo(requestingUser, targetUser);
      }

      if (dto.faceGallery === true && !isPlatformSuperAdmin(requestingUser)) {
        throw new ForbiddenException(
          'Solo el super-administrador puede emitir una API key con acceso a la galería de rostros',
        );
      }

      const expiresIn =
        SERVICE_API_KEY_DURATIONS[
          dto.duration ?? DEFAULT_SERVICE_API_KEY_DURATION
        ];
      const organizationId = await this.resolveServiceKeyOrganizationId(
        requestingUser,
        targetUser,
      );
      if (!organizationId) {
        // Una key sin condominio no sirve para nada (ServiceApiKeyGuard
        // la rechaza): se corta acá, antes de emitirla.
        throw new BadRequestException(
          'La API key de servicio debe quedar vinculada a un condominio y no hay uno para esta emisión: emítela desde (o para) un usuario que pertenezca al condominio',
        );
      }

      const result = await this.betterAuthApi.createApiKey({
        body: {
          userId: targetUserId,
          name: dto.name,
          expiresIn,
          // Server-only (un cliente no puede fijarlos): el condominio
          // va en `permissions`, que es lo que lee ServiceApiKeyGuard.
          permissions: buildServiceKeyPermissions(organizationId, {
            faceGallery: dto.faceGallery === true,
          }),
          // Decisión de Benjamin (2026-10-08): sin el límite por key del
          // plugin (10 verificaciones / 24 h por defecto, ventana medida
          // desde el último request) el LPR no se corta en el request 11.
          // Solo para estas keys; el plugin conserva su default. La
          // protección por origen llega en la fase P4.
          rateLimitEnabled: false,
          // Solo trazabilidad: `metadata` la puede escribir un cliente,
          // así que NUNCA se usa para autorizar.
          metadata: {
            description: dto.description ?? 'Service API key',
            createdBy: requestingUserId,
            createdAt: new Date().toISOString(),
          },
        },
      });

      return {
        id: result.id,
        key: result.key, // Solo se muestra UNA VEZ — better-auth guarda solo el hash
        name: result.name,
        prefix: result.prefix,
        start: result.start,
        ownerUserId: targetUserId,
        ownerEmail: targetUser.email,
        organizationId,
        faceGallery: dto.faceGallery === true,
        expiresAt: result.expiresAt,
        createdAt: result.createdAt,
      };
    } catch (error) {
      if (
        error instanceof NotFoundException ||
        error instanceof ForbiddenException ||
        error instanceof BadRequestException
      ) {
        throw error;
      }
      this.logger.error(
        'Error al crear la API key de servicio',
        error instanceof Error ? error.stack : String(error),
      );
      throw new InternalServerErrorException(
        'Error al crear la API key de servicio',
      );
    }
  }

  /**
   * Organización (condominio) a la que queda vinculada la key (en sus
   * `permissions`): la del solicitante. Un super-admin no tiene condominio
   * propio, así que se usa la del usuario dueño de la key (si tiene). `null`
   * = sin organización (la emisión responde 400).
   */
  private async resolveServiceKeyOrganizationId(
    requestingUser: User,
    targetUser: User,
  ): Promise<string | null> {
    const sourceUserId = isPlatformSuperAdmin(requestingUser)
      ? targetUser.id
      : requestingUser.id;
    return resolveOrganizationIdForUser(sourceUserId, this.dataSource);
  }

  /**
   * Revoca (deshabilita) una API key de servicio. Desde ese momento
   * `verifyApiKey` responde `KEY_DISABLED` y `ServiceApiKeyGuard` da 401. Es
   * la forma de cortar una key filtrada: las rutas de cliente
   * `/api/auth/api-key/*` están deshabilitadas. Idempotente: revocar una key
   * ya revocada responde igual.
   *
   * Autorización (misma base que la emisión, `managesOrganization`): el
   * condominio de la key (`permissions.org`) debe ser el del solicitante; un
   * super-admin revoca cualquiera. Si no, responde 404 igual que una key
   * inexistente, para no revelar que existe en otro condominio.
   *
   * `updateApiKey` se llama sin `headers` (llamada de servidor) y con
   * `userId` = dueño de la key: sin sesión, el plugin toma `body.userId` como
   * usuario y exige que coincida con el `referenceId` de la key.
   */
  async revokeServiceApiKey(
    requestingUser: User,
    keyId: string,
  ): Promise<RevokedServiceApiKey> {
    try {
      const key = await this.findServiceApiKey(keyId);
      if (
        !key ||
        !(await this.managesOrganization(requestingUser, key.organizationId))
      ) {
        throw new NotFoundException(SERVICE_API_KEY_NOT_FOUND_MESSAGE);
      }

      const updated = await this.betterAuthApi.updateApiKey({
        body: { keyId: key.id, userId: key.ownerUserId, enabled: false },
      });

      return {
        id: updated.id,
        name: updated.name ?? null,
        organizationId: key.organizationId,
        enabled: updated.enabled,
      };
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      // La key se borró entre la lectura y el update.
      if (
        error instanceof BetterAuthAPIError &&
        betterAuthErrorCode(error) === 'KEY_NOT_FOUND'
      ) {
        throw new NotFoundException(SERVICE_API_KEY_NOT_FOUND_MESSAGE);
      }
      this.logger.error(
        'Error al revocar la API key de servicio',
        error instanceof Error ? error.stack : String(error),
      );
      throw new InternalServerErrorException(
        'Error al revocar la API key de servicio',
      );
    }
  }

  /**
   * Lee una key por id directo de la tabla `apikey` (el plugin usa su
   * `storage` por defecto, `'database'`). `auth.api.getApiKey` no sirve acá:
   * exige la sesión del dueño de la key.
   */
  private async findServiceApiKey(
    keyId: string,
  ): Promise<StoredServiceApiKey | null> {
    const rows = await this.dataSource.query<ServiceApiKeyRow[]>(
      `SELECT id, "referenceId", permissions FROM apikey WHERE id = $1 LIMIT 1`,
      [keyId],
    );
    const row = rows[0];
    if (!row) {
      return null;
    }
    return {
      id: row.id,
      ownerUserId: row.referenceId,
      organizationId: extractServiceKeyOrganizationId(
        parseStoredPermissions(row.permissions),
      ),
    };
  }

  /**
   * Actor de la política de condominio (`RoleAssignmentPolicy`, P5) a partir
   * del usuario solicitante. El condominio solo se resuelve si no es
   * super-admin (un super-admin no lo necesita).
   */
  private async policyActorOf(
    requestingUser: User,
  ): Promise<Pick<PolicyActor, 'isSuperAdmin' | 'organizationId'>> {
    if (isPlatformSuperAdmin(requestingUser)) {
      return { isSuperAdmin: true, organizationId: null };
    }
    return {
      isSuperAdmin: false,
      organizationId: await resolveOrganizationIdForUser(
        requestingUser.id,
        this.dataSource,
      ),
    };
  }

  /**
   * `true` si el solicitante administra el condominio `organizationId`: un
   * super-admin, todos; el resto, solo el suyo (por membresía). Es la base de
   * la emisión (`assertCanAssignServiceApiKeyTo`) y de la revocación. La
   * regla vive en `RoleAssignmentPolicy.managesOrganization` (P5).
   */
  private async managesOrganization(
    requestingUser: User,
    organizationId: string | null,
  ): Promise<boolean> {
    if (!organizationId && !isPlatformSuperAdmin(requestingUser)) {
      return false;
    }
    return managesOrganization(
      await this.policyActorOf(requestingUser),
      organizationId,
    );
  }

  /**
   * Ver docstring de `createServiceApiKey` para el detalle de la política
   * (regla "mismo condominio" de `RoleAssignmentPolicy.evaluateTargetUser`).
   * Lanza `ForbiddenException` (403) si el requester NO tiene permiso para
   * asignar la key a `targetUser`.
   */
  private async assertCanAssignServiceApiKeyTo(
    requestingUser: User,
    targetUser: User,
  ): Promise<void> {
    const actor = await this.policyActorOf(requestingUser);
    if (actor.isSuperAdmin) {
      return;
    }

    const targetIsSuperAdmin = isPlatformSuperAdmin(targetUser);
    const decision = evaluateTargetUser(actor, {
      isSuperAdmin: targetIsSuperAdmin,
      organizationId: targetIsSuperAdmin
        ? null
        : await resolveOrganizationIdForUser(targetUser.id, this.dataSource),
    });
    if (decision.allowed) {
      return;
    }
    throw new ForbiddenException(
      decision.reason === 'target-is-super-admin'
        ? 'No tiene permisos de plataforma para asignar una API key de servicio a una cuenta de super-administrador'
        : 'Solo puede asignar la API key de servicio a un usuario de su misma organización',
    );
  }
}
