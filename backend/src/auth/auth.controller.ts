import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  Request,
  Res,
  UseGuards,
  UseInterceptors,
  UploadedFile,
} from '@nestjs/common';
import { ParseUuidLowercasePipe } from '../common/validation/parse-uuid-lowercase.pipe';
import type {
  Request as ExpressRequest,
  Response as ExpressResponse,
} from 'express';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBody,
  ApiBearerAuth,
  ApiUnauthorizedResponse,
  ApiBadRequestResponse,
  ApiNotFoundResponse,
  ApiForbiddenResponse,
  ApiConsumes,
  ApiParam,
} from '@nestjs/swagger';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { singleFileLimits } from '../common/upload/multipart-limits';
import { User } from '../users/entities/user.entity';
import { AuthService, type RevokedServiceApiKey } from './auth.service';
import { AuthGuard } from './auth.guard';
import { AuthorizationGuard } from './guards/authorization.guard';
import { RequirePermissions } from './decorators/permissions.decorator';
import { ConfirmAccountDto } from './dto/confirm-account.dto';
import { RequestConfirmationCodeDto } from './dto/request-confirmation-code.dto';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { ValidateTokenDto } from './dto/validate-token.dto';
import { UpdatePasswordWithTokenDto } from './dto/update-password-with-token.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { RequestEmailChangeDto } from './dto/request-email-change.dto';
import { ConfirmEmailChangeDto } from './dto/confirm-email-change.dto';
import {
  EmailChangeService,
  type CancelledEmailChange,
  type ConfirmedEmailChange,
  type RequestedEmailChange,
} from './email-change.service';
import { UpdateCurrentUserPasswordDto } from './dto/update-current-user-password.dto';
import { CheckPasswordDto } from './dto/check-password.dto';
import { CreateServiceApiKeyDto } from './dto/create-service-api-key.dto';
import { AcceptPrivacyDto } from './dto/accept-privacy.dto';
import { buildBetterAuthHeaders } from './middleware/client-ip.middleware';
import { Auditable } from '../audit/decorators/auditable.decorator';
import { AuditModule, AuditAction } from '../audit/entities/audit-log.entity';
import type { AuditCaptureRequest } from '../audit/audit-capture';
import { RateLimit } from '../common/rate-limit/rate-limit.decorator';
import { MailService } from '../mail/mail.service';
import {
  DataExportService,
  dataExportFileName,
  type PersonalDataExport,
} from '../privacy/data-export.service';

/** Request de una ruta con `AuthGuard`: `user` es el User de TypeORM con sus roles. */
type AuthenticatedRequest = ExpressRequest & { user: User };

@ApiTags('Autenticación')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly dataExportService: DataExportService,
    private readonly mailService: MailService,
    private readonly emailChangeService: EmailChangeService,
  ) {}

  @Post('confirm-account')
  @RateLimit('auth-public')
  @ApiOperation({
    summary: 'Confirmar cuenta de usuario',
    description:
      'Confirma la cuenta del usuario usando el token de 6 dígitos enviado por email.',
  })
  @ApiResponse({
    status: 200,
    description: 'Cuenta confirmada exitosamente',
    schema: {
      type: 'string',
      example:
        '¡Cuenta confirmada exitosamente! Ahora puedes acceder a todas las funcionalidades de la plataforma.',
    },
  })
  @ApiNotFoundResponse({
    description: 'Token no válido o expirado',
    schema: {
      type: 'object',
      properties: {
        message: { type: 'string', example: 'Token no válido' },
        error: { type: 'string', example: 'Not Found' },
        statusCode: { type: 'number', example: 404 },
      },
    },
  })
  @ApiBody({ type: ConfirmAccountDto })
  confirmAccount(@Body() confirmAccountDto: ConfirmAccountDto) {
    return this.authService.confirmAccount(confirmAccountDto);
  }

  @Post('request-code')
  @RateLimit('auth-public')
  @ApiOperation({
    summary: 'Solicitar enlace de confirmación',
    description:
      'Envía un enlace de confirmación al correo de una cuenta pendiente de confirmar. Responde lo mismo exista o no la cuenta y esté o no confirmada (no revela si un correo tiene cuenta).',
  })
  @ApiResponse({
    status: 200,
    description: 'Solicitud recibida (siempre la misma respuesta)',
    schema: {
      type: 'string',
      example:
        'Si existe una cuenta pendiente de confirmar con ese correo, te enviamos un enlace de confirmación. Revisa tu correo.',
    },
  })
  @ApiBody({ type: RequestConfirmationCodeDto })
  requestConfirmationCode(
    @Body() requestConfirmationCodeDto: RequestConfirmationCodeDto,
  ) {
    return this.authService.requestConfirmationCode(requestConfirmationCodeDto);
  }

  @Post('forgot-password')
  @RateLimit('auth-public')
  @ApiOperation({
    summary: 'Solicitar recuperación de contraseña',
    description:
      'Inicia el proceso de recuperación de contraseña vía better-auth (tarea #18). ' +
      'Por diseño (anti-enumeración) SIEMPRE responde 200 con un mensaje genérico, exista o no el email.',
  })
  @ApiResponse({
    status: 200,
    description: 'Respuesta genérica (no revela si el email existe)',
    schema: {
      type: 'string',
      example:
        'Si el correo existe en nuestro sistema, revisa tu email para restablecer tu contraseña de forma segura.',
    },
  })
  @ApiBody({ type: ForgotPasswordDto })
  forgotPassword(@Body() forgotPasswordDto: ForgotPasswordDto) {
    return this.authService.forgotPassword(forgotPasswordDto);
  }

  @Post('validate-token')
  @RateLimit('auth-token-validate')
  @ApiOperation({
    summary: 'Validar token de recuperación',
    description:
      'Valida un token de recuperación de contraseña antes de permitir el cambio.',
  })
  @ApiResponse({
    status: 200,
    description: 'Token válido',
    schema: {
      type: 'string',
      example:
        'Código verificado correctamente. Ahora puedes establecer tu nueva contraseña.',
    },
  })
  @ApiNotFoundResponse({
    description: 'Token inválido o expirado',
    schema: {
      type: 'object',
      properties: {
        message: { type: 'string', example: 'Token no válido' },
        error: { type: 'string', example: 'Not Found' },
        statusCode: { type: 'number', example: 404 },
      },
    },
  })
  @ApiBody({ type: ValidateTokenDto })
  validateToken(@Body() validateTokenDto: ValidateTokenDto) {
    return this.authService.validateToken(validateTokenDto);
  }

  @Post('reset-password')
  @RateLimit('auth-public')
  @Auditable({
    module: AuditModule.AUTH,
    action: AuditAction.PASSWORD_RESET,
    entityType: 'User',
    description: 'Contraseña restablecida mediante token de recuperación',
    captureResponse: false,
  })
  @ApiOperation({
    summary: 'Restablecer contraseña con token',
    description:
      'Establece una nueva contraseña usando un token de recuperación válido.',
  })
  @ApiResponse({
    status: 200,
    description: 'Contraseña actualizada exitosamente',
    schema: {
      type: 'string',
      example:
        '¡Contraseña actualizada exitosamente! Ya puedes iniciar sesión con tu nueva contraseña.',
    },
  })
  @ApiNotFoundResponse({
    description: 'Token inválido o expirado',
    schema: {
      type: 'object',
      properties: {
        message: { type: 'string', example: 'Token no válido' },
        error: { type: 'string', example: 'Not Found' },
        statusCode: { type: 'number', example: 404 },
      },
    },
  })
  @ApiBody({ type: UpdatePasswordWithTokenDto })
  updatePasswordWithToken(
    @Body() updatePasswordWithTokenDto: UpdatePasswordWithTokenDto,
  ) {
    return this.authService.updatePasswordWithToken(updatePasswordWithTokenDto);
  }

  @Get('user')
  @UseGuards(AuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary: 'Obtener información del usuario actual',
    description: 'Retorna la información del usuario autenticado actualmente.',
  })
  @ApiResponse({
    status: 200,
    description: 'Información del usuario',
    schema: {
      type: 'object',
      properties: {
        id: { type: 'string', example: 'uuid-123' },
        rut: { type: 'string', example: '12345678-9' },
        name: { type: 'string', example: 'Juan Pérez' },
        email: { type: 'string', example: 'juan@example.com' },
        phone: { type: 'string', example: '+56912345678' },
        age: { type: 'number', example: 25 },
        emailVerified: { type: 'boolean', example: true },
        roles: { type: 'array', items: { type: 'object' } },
      },
    },
  })
  @ApiUnauthorizedResponse({
    description: 'Token inválido o expirado',
    schema: {
      type: 'object',
      properties: {
        message: { type: 'string', example: 'Unauthorized' },
        statusCode: { type: 'number', example: 401 },
      },
    },
  })
  getUser(@Request() req: AuthenticatedRequest) {
    return this.authService.getUser(req.user.id);
  }

  @Post('onboarding/accept-privacy')
  @HttpCode(HttpStatus.OK)
  @RateLimit('auth-onboarding')
  @UseGuards(AuthGuard)
  @ApiBearerAuth('JWT-auth')
  @Auditable({
    module: AuditModule.PRIVACY,
    action: AuditAction.UPDATE,
    entityType: 'User',
    description: 'Usuario aceptó la política de privacidad',
    captureResponse: true,
  })
  @ApiOperation({
    summary: 'Aceptar la política de privacidad (onboarding)',
    description:
      'Guarda las versiones y fechas de aceptación de la política de privacidad Y de los términos de uso del usuario de la sesión (ambas son obligatorias en el cuerpo). SOLO acepta las versiones vigentes (las que GET /auth/user entrega como currentPrivacyPolicyVersion y currentTermsVersion): cualquier otra responde 400. Idempotente por par: repetir una versión ya aceptada devuelve su fecha original; si solo cambió una, solo esa se actualiza. La auditoría (módulo PRIVACY) guarda ambas versiones, la IP y el user-agent.',
  })
  @ApiBody({ type: AcceptPrivacyDto })
  @ApiResponse({
    status: 200,
    description: 'Política aceptada',
    schema: {
      type: 'object',
      properties: {
        version: { type: 'string', example: '6.0' },
        acceptedAt: { type: 'string', format: 'date-time' },
        termsVersion: { type: 'string', example: '1.0' },
        termsAcceptedAt: { type: 'string', format: 'date-time' },
      },
    },
  })
  @ApiBadRequestResponse({
    description:
      'Versión de la política o de los términos con formato inválido, ausente o distinta de la vigente',
  })
  acceptPrivacy(
    @Body() dto: AcceptPrivacyDto,
    @Request() req: AuthenticatedRequest & AuditCaptureRequest,
  ) {
    // La entidad auditada es la propia cuenta (la ruta no lleva `:id`).
    req.auditEntityId = req.user.id;
    return this.authService.acceptPrivacyPolicy(
      req.user.id,
      dto.version,
      dto.termsVersion,
    );
  }

  @Post('onboarding/complete')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard)
  @ApiBearerAuth('JWT-auth')
  @Auditable({
    module: AuditModule.AUTH,
    action: AuditAction.UPDATE,
    entityType: 'User',
    description: 'Usuario terminó el onboarding',
    captureResponse: true,
  })
  @ApiOperation({
    summary: 'Terminar el onboarding',
    description:
      'Exige la política de privacidad VIGENTE aceptada (409 si no la aceptó o aceptó otra versión) y fija `onboardingCompletedAt` si estaba vacío. Idempotente: no cambia la fecha original.',
  })
  @ApiResponse({
    status: 200,
    description: 'Onboarding completado',
    schema: {
      type: 'object',
      properties: {
        onboardingCompletedAt: { type: 'string', format: 'date-time' },
      },
    },
  })
  @ApiResponse({ status: 409, description: 'Falta aceptar la política' })
  completeOnboarding(@Request() req: AuthenticatedRequest) {
    return this.authService.completeOnboarding(req.user.id);
  }

  /**
   * Fase 4 · P7.R (Ley 21.719 arts. 5 y 9, acceso y portabilidad;
   * docs/modulos/privacidad-ley-21719.md §4): el titular descarga sus datos
   * como un archivo JSON. Solo sesión humana (`AuthGuard` no acepta API keys)
   * y solo los datos propios. Forma exacta: `PersonalDataExport`.
   */
  @Get('me/data-export')
  @RateLimit('privacy-data-export')
  @UseGuards(AuthGuard)
  @ApiBearerAuth('JWT-auth')
  @Auditable({
    module: AuditModule.PRIVACY,
    action: AuditAction.DATA_EXPORT,
    entityType: 'User',
    description: 'Titular descargó sus datos personales',
    captureResponse: false,
  })
  @ApiOperation({
    summary: 'Descargar mis datos (Ley 21.719)',
    description:
      'Devuelve un JSON descargable (Content-Disposition: attachment; filename="vigilia-mis-datos-<YYYY-MM-DD>.json") con el perfil, la familia, los vehículos propios, las visitas que el usuario creó (de los visitantes, solo el nombre) y sus notificaciones (sin el contenido, que copia datos de terceros). Límite: 5 por hora.',
  })
  @ApiResponse({
    status: 200,
    description: 'Archivo JSON con los datos del titular',
  })
  @ApiUnauthorizedResponse({ description: 'Sin sesión' })
  @ApiResponse({ status: 429, description: 'Demasiadas solicitudes' })
  async exportMyData(
    @Request() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ExpressResponse,
  ): Promise<PersonalDataExport> {
    const data = await this.dataExportService.exportForUser(req.user.id);
    // Aviso de seguridad por correo: no lanza ni demora la descarga.
    void this.mailService.dataExported({ userId: req.user.id });
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${dataExportFileName(data.generatedAt)}"`,
    );
    res.setHeader('Cache-Control', 'no-store');
    return data;
  }

  @Post('profile')
  @RateLimit('auth-profile-update')
  @UseGuards(AuthGuard)
  @ApiBearerAuth('JWT-auth')
  @Auditable({
    module: AuditModule.USERS,
    action: AuditAction.UPDATE,
    entityType: 'User',
    description: 'Usuario actualizó su perfil',
    captureResponse: false,
  })
  @ApiOperation({
    summary: 'Actualizar perfil del usuario',
    description:
      'Permite al usuario actualizar su nombre, teléfono y edad. El correo NO se cambia por acá: un `email` distinto del actual responde 400 (el mismo que el actual se acepta y no hace nada); el cambio del correo propio es POST /auth/email-change. Límite: 20 por hora por usuario.',
  })
  @ApiResponse({
    status: 200,
    description: 'Perfil actualizado exitosamente',
    schema: {
      type: 'string',
      example: 'Perfil actualizado correctamente',
    },
  })
  @ApiUnauthorizedResponse({
    description: 'Token inválido o expirado',
  })
  @ApiBadRequestResponse({
    description:
      'El correo enviado es distinto del actual (usa POST /auth/email-change) o algún campo no es válido',
  })
  @ApiResponse({ status: 429, description: 'Demasiadas solicitudes' })
  @ApiBody({ type: UpdateProfileDto })
  updateProfile(
    @Request() req: AuthenticatedRequest,
    @Body() updateProfileDto: UpdateProfileDto,
  ) {
    return this.authService.updateProfile(req.user.id, updateProfileDto);
  }

  /**
   * Cambio del correo PROPIO (contrato: contracts/account-email-change.json).
   * Pedir exige la contraseña actual; el correo de la cuenta NO cambia hasta que
   * se abra el enlace enviado a la dirección nueva. Mismo límite de intentos que
   * cambiar la contraseña (`auth-password`).
   */
  @Post('email-change')
  @HttpCode(HttpStatus.OK)
  @RateLimit('auth-password')
  @UseGuards(AuthGuard)
  @ApiBearerAuth('JWT-auth')
  @Auditable({
    module: AuditModule.AUTH,
    action: AuditAction.EMAIL_CHANGE_REQUEST,
    entityType: 'User',
    description: 'Usuario pidió cambiar su correo',
    captureResponse: false,
  })
  @ApiOperation({
    summary: 'Pedir el cambio del correo propio',
    description:
      'Exige la contraseña actual. NO cambia el correo: guarda un cambio pendiente (reemplaza al anterior) y envía un enlace de confirmación (válido 1 hora, de un solo uso) a la dirección nueva y un aviso a la actual. Responde lo mismo exista o no otra cuenta con esa dirección. Máximo 3 pedidos por hora por cuenta (contados en la base: sobreviven a reinicios y valen para todas las instancias). Las contraseñas incorrectas de la cuenta se cuentan en un único contador compartido con POST /auth/update-password y POST /auth/check-password: a la 5.a en 15 minutos las tres rutas responden 429 hasta que pase la ventana (un acierto no borra los fallos previos). Además cada ruta conserva su límite propio por usuario (5 por 15 minutos).',
  })
  @ApiBody({ type: RequestEmailChangeDto })
  @ApiResponse({
    status: 200,
    description: 'Cambio pendiente de confirmar',
    schema: {
      type: 'object',
      properties: {
        message: { type: 'string' },
        pendingEmail: { type: 'string', example: 'n•••@e•••.com' },
        pendingEmailExpiresAt: { type: 'string', format: 'date-time' },
      },
    },
  })
  @ApiBadRequestResponse({
    description:
      'Contraseña incorrecta, cuenta sin contraseña, dirección igual a la actual o formato inválido',
  })
  @ApiUnauthorizedResponse({ description: 'Sin sesión' })
  @ApiResponse({ status: 429, description: 'Demasiadas solicitudes' })
  async requestEmailChange(
    @Req() req: AuthenticatedRequest & AuditCaptureRequest,
    @Body() dto: RequestEmailChangeDto,
  ): Promise<RequestedEmailChange> {
    req.auditEntityId = req.user.id;
    const result = await this.emailChangeService.requestChange(
      req.user.id,
      dto,
      buildBetterAuthHeaders(req),
    );
    // Solo la dirección enmascarada y el vencimiento: nunca la dirección completa.
    req.auditNewValue = {
      pendingEmail: result.pendingEmail,
      pendingEmailExpiresAt: result.pendingEmailExpiresAt,
    };
    return result;
  }

  @Get('email-change')
  @RateLimit('auth-email-change-pending')
  @UseGuards(AuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary: 'Ver el cambio de correo pendiente',
    description:
      'Devuelve la dirección nueva enmascarada y el vencimiento del cambio pendiente de la cuenta, o ambos en null. Nunca devuelve el token. Un cambio vencido cuenta como inexistente.',
  })
  @ApiResponse({
    status: 200,
    schema: {
      type: 'object',
      properties: {
        pendingEmail: { type: 'string', nullable: true },
        pendingEmailExpiresAt: {
          type: 'string',
          format: 'date-time',
          nullable: true,
        },
      },
    },
  })
  @ApiUnauthorizedResponse({ description: 'Sin sesión' })
  async getPendingEmailChange(@Req() req: AuthenticatedRequest): Promise<{
    pendingEmail: string | null;
    pendingEmailExpiresAt: string | null;
  }> {
    const pending = await this.emailChangeService.findPending(req.user.id);
    return {
      pendingEmail: pending?.pendingEmail ?? null,
      pendingEmailExpiresAt: pending?.pendingEmailExpiresAt ?? null,
    };
  }

  @Delete('email-change')
  @HttpCode(HttpStatus.OK)
  @RateLimit('auth-email-change-pending')
  @UseGuards(AuthGuard)
  @ApiBearerAuth('JWT-auth')
  @Auditable({
    module: AuditModule.AUTH,
    action: AuditAction.EMAIL_CHANGE_CANCEL,
    entityType: 'User',
    description: 'Usuario canceló el cambio de su correo',
    captureResponse: false,
    allowSkip: true,
  })
  @ApiOperation({
    summary: 'Cancelar el cambio de correo pendiente',
    description:
      'Borra el cambio pendiente: el enlace enviado deja de servir. Idempotente: sin cambio pendiente responde 200 con cancelled=false y el mensaje "No había un cambio de correo pendiente." (no se audita).',
  })
  @ApiResponse({
    status: 200,
    schema: {
      type: 'object',
      properties: {
        message: { type: 'string' },
        cancelled: { type: 'boolean' },
      },
    },
  })
  @ApiUnauthorizedResponse({ description: 'Sin sesión' })
  async cancelEmailChange(
    @Req() req: AuthenticatedRequest & AuditCaptureRequest,
  ): Promise<CancelledEmailChange> {
    req.auditEntityId = req.user.id;
    const result = await this.emailChangeService.cancel(req.user.id);
    if (!result.cancelled) {
      req.auditSkip = true;
    }
    return result;
  }

  /**
   * Público (el enlace llega por correo): lo identifica el token de un solo uso,
   * no la sesión. Si la request trae la sesión de la misma cuenta, esa sesión se
   * conserva; las demás se cierran.
   */
  @Post('email-change/confirm')
  @HttpCode(HttpStatus.OK)
  @RateLimit('auth-email-change-confirm')
  @Auditable({
    module: AuditModule.AUTH,
    action: AuditAction.EMAIL_CHANGE_CONFIRM,
    entityType: 'User',
    description: 'Usuario confirmó el cambio de su correo',
    captureResponse: false,
  })
  @ApiOperation({
    summary: 'Confirmar el cambio de correo con el token del enlace',
    description:
      'Público. Cambia el correo de la cuenta a la dirección confirmada, invalida los enlaces de restablecimiento pendientes, cierra las demás sesiones (la de esta request se conserva solo si es de la misma cuenta) y avisa a la dirección anterior. El token es de un solo uso y vence a la hora. Token inexistente, usado, vencido o con la dirección ya tomada por otra cuenta: el mismo 400.',
  })
  @ApiBody({ type: ConfirmEmailChangeDto })
  @ApiResponse({
    status: 200,
    schema: {
      type: 'object',
      properties: {
        message: { type: 'string' },
        email: { type: 'string', example: 'n•••@e•••.com' },
        sessionKept: { type: 'boolean' },
        otherSessionsRevoked: { type: 'boolean' },
      },
    },
  })
  @ApiBadRequestResponse({ description: 'El enlace no es válido o ya venció' })
  @ApiResponse({ status: 429, description: 'Demasiadas solicitudes' })
  async confirmEmailChange(
    @Req() req: ExpressRequest & AuditCaptureRequest,
    @Body() dto: ConfirmEmailChangeDto,
  ): Promise<Omit<ConfirmedEmailChange, 'userId'>> {
    const { userId, ...response } = await this.emailChangeService.confirm(
      dto.token,
      buildBetterAuthHeaders(req),
    );
    // La ruta es pública: el autor sale del token ya validado, no de una sesión.
    req.auditActorId = userId;
    req.auditEntityId = userId;
    req.auditNewValue = { pendingEmail: response.email };
    return response;
  }

  @Post('update-password')
  @RateLimit('auth-password')
  @UseGuards(AuthGuard)
  @ApiBearerAuth('JWT-auth')
  @Auditable({
    module: AuditModule.AUTH,
    action: AuditAction.PASSWORD_CHANGE,
    entityType: 'User',
    description: 'Usuario cambió su contraseña',
    captureResponse: false,
  })
  @ApiOperation({
    summary: 'Cambiar contraseña del usuario actual',
    description:
      'Cambia la contraseña de login (credencial de better-auth) proporcionando la actual y la nueva. ' +
      'Cierra todas las demás sesiones; la sesión actual se renueva (nueva cookie en la respuesta). ' +
      'Las contraseñas actuales incorrectas cuentan en el contador por cuenta compartido con POST /auth/email-change y POST /auth/check-password (5 en 15 minutos; la 6.a responde 429).',
  })
  @ApiResponse({
    status: 200,
    description: 'Contraseña actualizada exitosamente',
    schema: {
      type: 'string',
      example: 'Password actualizado correctamente',
    },
  })
  @ApiUnauthorizedResponse({
    description:
      'Token inválido, contraseña actual incorrecta o contraseñas no coinciden',
  })
  @ApiBody({ type: UpdateCurrentUserPasswordDto })
  async updateCurrentUserPassword(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ExpressResponse,
    @Body() updateCurrentUserPasswordDto: UpdateCurrentUserPasswordDto,
  ): Promise<string> {
    const { message, setCookieHeaders } =
      await this.authService.updateCurrentUserPassword(
        updateCurrentUserPasswordDto,
        buildBetterAuthHeaders(req),
        req.user.id,
      );
    // better-auth revocó todas las sesiones y abrió una nueva: sin reenviar su
    // cookie, el usuario quedaría deslogueado en su próximo request.
    if (setCookieHeaders.length > 0) {
      res.append('Set-Cookie', setCookieHeaders);
    }
    return message;
  }

  @Post('check-password')
  @RateLimit('auth-password')
  @UseGuards(AuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary: 'Verificar contraseña actual',
    description:
      'Verifica si la contraseña proporcionada coincide con la contraseña actual del usuario. Una contraseña incorrecta cuenta en el contador por cuenta compartido con POST /auth/email-change y POST /auth/update-password (5 en 15 minutos; después responde 429).',
  })
  @ApiResponse({
    status: 200,
    description: 'Contraseña verificada exitosamente',
    schema: {
      type: 'string',
      example: 'Password correcto',
    },
  })
  @ApiUnauthorizedResponse({
    description: 'Token inválido o contraseña incorrecta',
  })
  @ApiBody({ type: CheckPasswordDto })
  checkPassword(
    @Req() req: AuthenticatedRequest,
    @Body() checkPasswordDto: CheckPasswordDto,
  ): Promise<string> {
    return this.authService.checkPassword(
      checkPasswordDto,
      buildBetterAuthHeaders(req),
      req.user.id,
    );
  }

  @Post('upload-profile-picture')
  @UseGuards(AuthGuard)
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      // Solo el campo `file`: ningún campo de texto, nombres planos.
      limits: singleFileLimits({
        fileSize: 5 * 1024 * 1024, // 5MB
        fields: 0,
        fieldSize: 1,
        fieldNameSize: 16,
      }),
    }),
  )
  @ApiBearerAuth('JWT-auth')
  @Auditable({
    module: AuditModule.USERS,
    action: AuditAction.UPDATE,
    entityType: 'User',
    description: 'Usuario actualizó su foto de perfil',
    captureResponse: false,
  })
  @ApiOperation({
    summary: 'Subir foto de perfil',
    description:
      'Permite al usuario subir o actualizar su foto de perfil (JPG, PNG o WEBP; el tipo real se valida por firma de bytes). La imagen se guarda en un bucket privado de Cloudflare R2 y se sirve por GET /users/:id/profile-picture. Reemplazar borra la anterior.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        file: {
          type: 'string',
          format: 'binary',
          description: 'Archivo de imagen (JPG, PNG, etc.)',
        },
      },
    },
  })
  @ApiResponse({
    status: 200,
    description: 'Foto de perfil actualizada exitosamente',
    schema: {
      type: 'object',
      properties: {
        hasProfilePicture: { type: 'boolean', example: true },
      },
    },
  })
  @ApiUnauthorizedResponse({
    description: 'Token inválido o expirado',
  })
  @ApiBadRequestResponse({
    description: 'No se proporcionó un archivo o el formato no es válido',
  })
  uploadProfilePicture(
    @Request() req: AuthenticatedRequest,
    @UploadedFile() file: Express.Multer.File,
  ) {
    return this.authService.uploadProfilePicture(req.user.id, file);
  }

  @Delete('delete-profile-picture')
  @UseGuards(AuthGuard)
  @ApiBearerAuth('JWT-auth')
  @Auditable({
    module: AuditModule.USERS,
    action: AuditAction.UPDATE,
    entityType: 'User',
    description: 'Usuario eliminó su foto de perfil',
    captureResponse: false,
  })
  @ApiOperation({
    summary: 'Eliminar foto de perfil',
    description:
      'Elimina la foto de perfil del usuario (objeto en R2 y referencia). Si el borrado remoto falla responde 503 y conserva la referencia.',
  })
  @ApiResponse({
    status: 200,
    description: 'Foto de perfil eliminada exitosamente',
    schema: {
      type: 'string',
      example: 'Foto de perfil eliminada exitosamente',
    },
  })
  @ApiUnauthorizedResponse({
    description: 'Token inválido o expirado',
  })
  deleteProfilePicture(@Request() req: AuthenticatedRequest) {
    return this.authService.deleteProfilePicture(req.user.id);
  }

  @Post('service-api-keys')
  @UseGuards(AuthGuard, AuthorizationGuard)
  @RequirePermissions('auth.manage-service-tokens')
  @ApiBearerAuth()
  @Auditable({
    module: AuditModule.AUTH,
    action: AuditAction.CREATE,
    entityType: 'ApiKey',
    description: 'API key de servicio creada (better-auth apiKey plugin)',
    captureResponse: false,
  })
  @ApiOperation({
    summary:
      'Crear API key de servicio para credenciales de máquina (Solo Admin)',
    description:
      'Tarea #18 (docs/modulos/auth-multitenant.md §10.3): genera una API key vía el plugin ' +
      '`apiKey` de better-auth, pensada para el worker LPR y otros servicios automatizados. ' +
      'El worker debe enviarla en el header `x-api-key` en cada request (default de better-auth). ' +
      'La key en texto plano SOLO se muestra en esta respuesta — better-auth solo guarda su hash. ' +
      'La key queda vinculada al condominio del solicitante (o del dueño, si emite un super-admin) y sin límite de requests por key. ' +
      'Con `faceGallery: true` la key incluye además el permiso `face:gallery` (descargar la galería de vectores de rostro): solo el super-administrador puede pedirlo (403 para los demás) y queda en la auditoría de emisión. ' +
      'Requiere el permiso "auth.manage-service-tokens".',
  })
  @ApiResponse({
    status: 201,
    description: 'API key creada exitosamente',
    schema: {
      type: 'object',
      properties: {
        id: { type: 'string', example: 'apikey-uuid-123' },
        key: {
          type: 'string',
          example: 'ta_live_abc123...',
          description: 'Copiar ahora — no se vuelve a mostrar',
        },
        name: { type: 'string', example: 'LPR Worker Manager' },
        prefix: { type: 'string', example: 'ta_live_', nullable: true },
        start: { type: 'string', example: 'ta_live_ab', nullable: true },
        ownerUserId: { type: 'string', format: 'uuid' },
        ownerEmail: { type: 'string', example: 'admin@example.com' },
        organizationId: {
          type: 'string',
          format: 'uuid',
          description: 'Condominio al que queda vinculada la key',
        },
        faceGallery: {
          type: 'boolean',
          description:
            'La key incluye el permiso face:gallery (galería de rostros)',
        },
        expiresAt: { type: 'string', format: 'date-time', nullable: true },
        createdAt: { type: 'string', format: 'date-time' },
      },
    },
  })
  @ApiUnauthorizedResponse({ description: 'Token inválido o expirado' })
  @ApiForbiddenResponse({
    description:
      'No tiene el permiso "auth.manage-service-tokens", intenta asignar la key a un usuario ' +
      'fuera de su organización o a una cuenta de super-administrador, o pide faceGallery sin ser super-administrador',
  })
  @ApiNotFoundResponse({
    description: 'El usuario dueño de la key (targetUserId) no existe',
  })
  @ApiBadRequestResponse({
    description:
      'No hay condominio para vincular la key: el solicitante (o, si es super-admin, el dueño) no pertenece a ninguno',
  })
  @ApiBody({ type: CreateServiceApiKeyDto })
  async createServiceApiKey(
    @Request() req: AuthenticatedRequest & AuditCaptureRequest,
    @Body() createServiceApiKeyDto: CreateServiceApiKeyDto,
  ) {
    const created = await this.authService.createServiceApiKey(
      req.user,
      createServiceApiKeyDto,
    );
    // La auditoría de emisión deja constancia de si la key incluye la galería
    // de rostros (la respuesta no se captura: lleva la key en claro).
    req.auditNewValue = { faceGallery: created.faceGallery };
    return created;
  }

  @Post('service-api-keys/:id/revoke')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard, AuthorizationGuard)
  @RequirePermissions('auth.manage-service-tokens')
  @ApiBearerAuth('JWT-auth')
  @Auditable({
    module: AuditModule.AUTH,
    action: AuditAction.UPDATE,
    entityType: 'ApiKey',
    description: 'API key de servicio revocada',
    captureResponse: false,
  })
  @ApiOperation({
    summary: 'Revocar una API key de servicio (Solo Admin)',
    description:
      'Deshabilita la key: desde ese momento los endpoints del worker LPR la rechazan con 401. ' +
      'No se puede reactivar; para seguir operando, emite una key nueva. ' +
      'Solo se pueden revocar keys del propio condominio (un super-admin puede revocar cualquiera). ' +
      'Requiere el permiso "auth.manage-service-tokens".',
  })
  @ApiParam({ name: 'id', description: 'ID de la API key', format: 'uuid' })
  @ApiResponse({
    status: 200,
    description: 'API key revocada (la operación es idempotente)',
    schema: {
      type: 'object',
      properties: {
        id: { type: 'string', format: 'uuid' },
        name: { type: 'string', example: 'LPR Worker Manager', nullable: true },
        organizationId: { type: 'string', format: 'uuid', nullable: true },
        enabled: { type: 'boolean', example: false },
      },
    },
  })
  @ApiUnauthorizedResponse({ description: 'Sesión inválida o expirada' })
  @ApiForbiddenResponse({
    description: 'No tiene el permiso "auth.manage-service-tokens"',
  })
  @ApiNotFoundResponse({
    description: 'La key no existe o pertenece a otro condominio',
  })
  @ApiBadRequestResponse({ description: 'El id no es un UUID' })
  revokeServiceApiKey(
    @Request() req: AuthenticatedRequest,
    @Param('id', ParseUuidLowercasePipe) id: string,
  ): Promise<RevokedServiceApiKey> {
    return this.authService.revokeServiceApiKey(req.user, id);
  }
}
