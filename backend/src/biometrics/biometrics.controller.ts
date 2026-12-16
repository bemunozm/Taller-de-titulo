import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
  UnprocessableEntityException,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { ParseUuidLowercasePipe } from '../common/validation/parse-uuid-lowercase.pipe';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Request as ExpressRequest, Response } from 'express';
import { AuditModule, AuditAction } from '../audit/entities/audit-log.entity';
import { Auditable } from '../audit/decorators/auditable.decorator';
import type { AuditCaptureRequest } from '../audit/audit-capture';
import {
  biometricConsentAuditSnapshot,
  faceEnrollmentAuditSnapshot,
} from '../audit/audit-snapshots';
import { AuthGuard } from '../auth/auth.guard';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import { AuthorizationGuard } from '../auth/guards/authorization.guard';
import {
  BIOMETRICS_MANAGE_OWN_PERMISSION,
  BIOMETRICS_MANAGE_PERMISSION,
} from '../common/constants/default-permissions.constant';
import { RateLimit } from '../common/rate-limit/rate-limit.decorator';
import { CurrentActor, type TenantActor } from '../common/tenant/tenant-actor';
import { imageResponse } from '../storage/send-image';
import { BiometricsService } from './biometrics.service';
import { parseClientAngles } from './face-pose-calibration';
import { FaceUploadInterceptor } from './face-upload.interceptor';
import {
  AdminRevokeBiometricConsentDto,
  AdminRevokeBiometricConsentQueryDto,
  EnrollFaceDto,
  GrantBiometricConsentDto,
  ListBiometricUsersQueryDto,
  RegenerateDerivedGalleryDto,
} from './dto/biometrics.dto';

/** User-agent de la request (primer valor si llegara repetido), o `null`. */
function userAgentOf(request: ExpressRequest): string | null {
  const header: string | string[] | undefined = request.headers['user-agent'];
  const value = typeof header === 'string' ? header : header?.[0];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * Consentimiento biométrico y enrolamiento del rostro del residente.
 *
 * Rutas `me/*`: el usuario y el condominio salen SIEMPRE de la sesión (nunca
 * del body ni de la URL); permiso `biometrics.manage-own`. Rutas `users/*`:
 * administración acotada al condominio del actor; permiso `biometrics.manage`.
 * Las rutas `me` van ANTES de las que llevan parámetro.
 */
@ApiTags('Biometría (enrolamiento facial)')
@UseGuards(AuthGuard, AuthorizationGuard)
@ApiBearerAuth('JWT-auth')
@ApiUnauthorizedResponse({ description: 'Sesión inválida o ausente' })
@ApiForbiddenResponse({ description: 'No tiene permisos suficientes' })
@Controller('biometrics')
export class BiometricsController {
  constructor(private readonly biometrics: BiometricsService) {}

  @Get('me')
  @RateLimit('biometrics-state')
  @RequirePermissions(BIOMETRICS_MANAGE_OWN_PERMISSION)
  @ApiOperation({
    summary: 'Estado del enrolamiento facial propio',
    description:
      'Devuelve { enabled, eligible, ineligibleReason, adultDeclarationRequired, consentTextVersion, consentText, consent: { grantedAt, textVersion, current } | null, enrollments: [{ id, pose, quality, createdAt }], poses, requiredPoses, minPoses, maxEnrollments, enrolled, learnedVectors: { cameraConfirmed: { count, lastAt }, derived: { count, lastAt } } }. Sin vectores, imágenes ni claves. Con el interruptor global apagado responde enabled:false. Requiere permiso "biometrics.manage-own".',
  })
  getState(@CurrentActor() actor: TenantActor) {
    return this.biometrics.getState(actor);
  }

  @Post('me/consent')
  @RateLimit('biometrics-state')
  @RequirePermissions(BIOMETRICS_MANAGE_OWN_PERMISSION)
  @Auditable({
    module: AuditModule.BIOMETRICS,
    action: AuditAction.CONSENT_GRANT,
    entityType: 'BiometricConsent',
    description: 'Residente dio su consentimiento biométrico',
    allowSkip: true,
  })
  @ApiOperation({
    summary: 'Dar el consentimiento biométrico',
    description:
      'Body { textVersion, adultDeclared }. 400 si textVersion no es la vigente o si adultDeclared no es true (SIEMPRE se exige); 403 si la cuenta es menor de 18; 503 { code: "FACE_UNAVAILABLE" } con el interruptor apagado. Idempotente: con uno vigente de esa versión responde el estado sin cambios. Requiere permiso "biometrics.manage-own".',
  })
  @ApiBody({ type: GrantBiometricConsentDto })
  async grantConsent(
    @Body() dto: GrantBiometricConsentDto,
    @CurrentActor() actor: TenantActor,
    @Req() request: ExpressRequest & AuditCaptureRequest,
  ) {
    const result = await this.biometrics.grantConsent(actor, dto, {
      ip: request.ip ?? request.socket?.remoteAddress ?? null,
      userAgent: userAgentOf(request),
    });
    if (!result.changed) {
      request.auditSkip = true;
    } else if (result.consent) {
      request.auditEntityId = result.consent.id;
      request.auditNewValue = biometricConsentAuditSnapshot(result.consent);
    }
    return result.state;
  }

  @Delete('me/consent')
  @RateLimit('biometrics-state')
  @RequirePermissions(BIOMETRICS_MANAGE_OWN_PERMISSION)
  @Auditable({
    module: AuditModule.BIOMETRICS,
    action: AuditAction.CONSENT_REVOKE,
    entityType: 'BiometricConsent',
    description: 'Residente revocó su consentimiento biométrico',
    allowSkip: true,
  })
  @ApiOperation({
    summary: 'Revocar el consentimiento biométrico',
    description:
      'Revoca el consentimiento y purga TODAS las poses en la misma operación (vectores y recortes). Idempotente. Funciona aunque el interruptor global esté apagado. Responde el estado. Requiere permiso "biometrics.manage-own".',
  })
  async revokeConsent(
    @CurrentActor() actor: TenantActor,
    @Req() request: AuditCaptureRequest,
  ) {
    const result = await this.biometrics.revokeOwnConsent(actor);
    if (!result.changed) {
      request.auditSkip = true;
    } else {
      if (result.consent) {
        request.auditEntityId = result.consent.id;
      }
      request.auditNewValue = {
        ...(biometricConsentAuditSnapshot(result.consent) ?? {}),
        purgedEnrollments: result.purgedEnrollments,
      };
    }
    return result.state;
  }

  @Post('me/enrollments')
  @RateLimit('biometrics-enroll')
  @RequirePermissions(BIOMETRICS_MANAGE_OWN_PERMISSION)
  @UseInterceptors(FaceUploadInterceptor)
  @Auditable({
    module: AuditModule.BIOMETRICS,
    action: AuditAction.FACE_ENROLL,
    entityType: 'FaceEnrollment',
    description: 'Residente registró una pose de su rostro',
    allowSkip: true,
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'pose'],
      properties: {
        file: {
          type: 'string',
          format: 'binary',
          description: 'Foto JPEG (hasta 2 MB; se valida por firma de bytes)',
        },
        pose: {
          type: 'string',
          enum: ['front', 'left', 'right', 'down', 'up'],
        },
        clientYaw: {
          type: 'string',
          description:
            'Opcional. Yaw medido por el navegador ([-99, 99], máx. 16 caracteres); inválido se ignora. Solo log técnico de calibración',
        },
        clientPitch: {
          type: 'string',
          description:
            'Opcional. Pitch medido por el navegador ([-99, 99], máx. 16 caracteres); inválido se ignora. Solo log técnico de calibración',
        },
      },
    },
  })
  @ApiOperation({
    summary: 'Registrar una pose del rostro',
    description:
      '201 { accepted: true, enrollment: { id, pose, quality, createdAt }, state } (subir de nuevo una pose reemplaza la anterior). 422 { accepted: false, reason, detectedPose, yaw, pitch } (yaw/pitch: número o null, 4 decimales, no se guardan) si el análisis rechaza la foto o el rostro no es el de la pose frontal ya registrada (reason "different_person"); no es un error del servidor y no se audita uno a uno. 409 { code: "CONSENT_REQUIRED" } sin consentimiento vigente de la versión actual; 409 { code: "FRONT_REQUIRED" } si falta la pose frontal; 400 archivo inválido (firma JPEG, tope 2 MiB, campos de más) o pose inválida; campos opcionales clientYaw/clientPitch (ángulos del navegador, solo para calibrar: no se guardan, inválidos se ignoran); 429 { code: "FACE_IN_PROGRESS" } si ya hay una foto tuya en análisis, 429 { code: "FACE_BUSY", retryAfterSeconds } si el servicio de rostro está saturado (reintentable); 503 { code: "FACE_UNAVAILABLE" } con el interruptor apagado o el servicio de rostro caído. La foto original NUNCA se guarda: solo el vector y el recorte alineado. Requiere permiso "biometrics.manage-own".',
  })
  @ApiResponse({ status: 201, description: 'Pose registrada' })
  @ApiResponse({
    status: 422,
    description: 'La foto fue rechazada por el análisis',
  })
  async enroll(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() dto: EnrollFaceDto,
    @CurrentActor() actor: TenantActor,
    @Req() request: AuditCaptureRequest,
  ) {
    const outcome = await this.biometrics.enroll(
      actor,
      file,
      dto.pose,
      parseClientAngles(dto.clientYaw, dto.clientPitch),
    );
    if (outcome.kind === 'rejected') {
      // Un rechazo es un resultado normal del análisis y frecuente: sin ruido en
      // la bitácora (el servicio cuenta los rechazos y audita una ráfaga).
      request.auditSkip = true;
      throw new UnprocessableEntityException({
        accepted: false,
        reason: outcome.reason,
        detectedPose: outcome.detectedPose,
        yaw: outcome.yaw,
        pitch: outcome.pitch,
      });
    }
    const { enrollment, state } = outcome;
    request.auditEntityId = enrollment.id;
    request.auditNewValue = faceEnrollmentAuditSnapshot(enrollment);
    return {
      accepted: true,
      enrollment: {
        id: enrollment.id,
        pose: enrollment.pose,
        quality: enrollment.quality,
        createdAt: enrollment.createdAt,
      },
      state,
    };
  }

  @Delete('me/enrollments/:id')
  @RateLimit('biometrics-state')
  @RequirePermissions(BIOMETRICS_MANAGE_OWN_PERMISSION)
  @Auditable({
    module: AuditModule.BIOMETRICS,
    action: AuditAction.FACE_DELETE,
    entityType: 'FaceEnrollment',
    description: 'Residente borró una pose de su rostro',
  })
  @ApiOperation({
    summary: 'Borrar una pose propia',
    description:
      'Purga el vector y el recorte de esa pose. Responde el estado. 404 si no es suya (o ya no está activa). Funciona aunque el interruptor global esté apagado. Requiere permiso "biometrics.manage-own".',
  })
  @ApiParam({ name: 'id', description: 'ID de la pose', type: String })
  @ApiNotFoundResponse({ description: 'La pose no existe o no es del usuario' })
  async deleteEnrollment(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @CurrentActor() actor: TenantActor,
    @Req() request: AuditCaptureRequest,
  ) {
    const { enrollment, state } = await this.biometrics.deleteEnrollment(
      actor,
      id,
    );
    request.auditNewValue = faceEnrollmentAuditSnapshot(enrollment);
    return state;
  }

  @Get('me/enrollments/:id/image')
  @RateLimit('biometrics-image-read')
  @RequirePermissions(BIOMETRICS_MANAGE_OWN_PERMISSION)
  @Auditable({
    module: AuditModule.BIOMETRICS,
    action: AuditAction.READ,
    entityType: 'FaceEnrollment',
    description: 'Consulta del recorte de una pose del rostro propio',
    captureResponse: false,
  })
  @ApiOperation({
    summary: 'Recorte alineado de una pose propia',
    description:
      'Bytes del recorte (image/jpeg, Cache-Control: private, no-store). Solo el titular; ajeno, purgado o inexistente: 404. Requiere permiso "biometrics.manage-own".',
  })
  @ApiParam({ name: 'id', description: 'ID de la pose', type: String })
  @ApiResponse({ status: 200, description: 'La imagen (image/jpeg)' })
  @ApiNotFoundResponse({
    description: 'La pose no existe, no es propia o está purgada',
  })
  async getImage(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @CurrentActor() actor: TenantActor,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const image = await this.biometrics.readOwnImage(actor, id);
    return imageResponse(res, image, 'Registro no encontrado');
  }

  // ---------------------------------------------------------------------
  // Administración (después de las rutas `me`)
  // ---------------------------------------------------------------------

  @Get('users')
  @RateLimit('biometrics-admin')
  @RequirePermissions(BIOMETRICS_MANAGE_PERMISSION)
  @Auditable({
    module: AuditModule.BIOMETRICS,
    action: AuditAction.READ,
    entityType: 'BiometricConsent',
    description:
      'Consulta del listado de personas con consentimiento biométrico',
    captureResponse: false,
  })
  @ApiOperation({
    summary: 'Personas con consentimiento biométrico vigente',
    description:
      'Paginado { items: [{ userId, name, organization: { id, name }, unit: { id, identifier } | null, family: { id, name } | null, consentGrantedAt, activePoses, enrolled }], total, page, limit }, acotado al condominio del actor (el super-administrador ve todos los condominios y cada fila dice cuál). Filtro opcional userId (UUID): solo esa persona, o lista vacía si no tiene consentimiento vigente en el alcance. Sin imágenes ni vectores. Requiere permiso "biometrics.manage".',
  })
  listUsers(
    @Query() query: ListBiometricUsersQueryDto,
    @CurrentActor() actor: TenantActor,
  ) {
    return this.biometrics.listConsentedUsers(actor, query);
  }

  // Va antes de las rutas con parámetro. Job de administración (galería degradada).
  @Post('derived/regenerate')
  @HttpCode(HttpStatus.OK)
  @RateLimit('biometrics-derived')
  @RequirePermissions(BIOMETRICS_MANAGE_PERMISSION)
  @Auditable({
    module: AuditModule.BIOMETRICS,
    action: AuditAction.FACE_DERIVED_GENERATE,
    entityType: 'BiometricConsent',
    description:
      'Administrador generó los vectores derivados (galería degradada) de personas registradas',
    captureResponse: false,
  })
  @ApiOperation({
    summary: 'Generar la galería degradada de personas registradas',
    description:
      'Body opcional { organizationId?, afterUserId?, limit? (1..50, default 20) }. Para cada persona REGISTRADA del condominio toma los recortes alineados de sus selfies, el manager los degrada (POST /face/embed-aligned con degrade: true) y guarda los vectores como source selfie_derived (reemplazando los anteriores). Responde { processed, generated, vectors, skipped, failed, nextAfterUserId } (nextAfterUserId != null: llamar de nuevo con ese afterUserId). 409 FACE_DERIVED_DISABLED si FACE_GALLERY_DERIVED_ENABLED está apagado (default). Sin imágenes ni vectores en la respuesta. Requiere permiso "biometrics.manage".',
  })
  @ApiBody({ type: RegenerateDerivedGalleryDto, required: false })
  async regenerateDerived(
    @Body() dto: RegenerateDerivedGalleryDto,
    @CurrentActor() actor: TenantActor,
    @Req() request: AuditCaptureRequest,
  ) {
    const { organizationId, result } =
      await this.biometrics.regenerateDerivedGallery(actor, dto ?? {});
    request.auditOrganizationId = organizationId;
    request.auditNewValue = {
      processed: result.processed,
      generated: result.generated,
      vectors: result.vectors,
      skipped: result.skipped,
      failed: result.failed,
    };
    return result;
  }

  @Delete('users/:userId/consent')
  @RateLimit('biometrics-admin')
  @RequirePermissions(BIOMETRICS_MANAGE_PERMISSION)
  @Auditable({
    module: AuditModule.BIOMETRICS,
    action: AuditAction.CONSENT_REVOKE,
    entityType: 'BiometricConsent',
    description:
      'Administrador revocó el consentimiento biométrico de una persona a pedido de ella',
    allowSkip: true,
  })
  @ApiOperation({
    summary: 'Revocar y purgar a pedido de la persona',
    description:
      'Body opcional { reason } (máx. 300). Revoca el consentimiento y purga todas las poses (admin_on_request) del condominio de la sesión; el super-administrador debe indicar organizationId (query o body, UUID; 400 si falta). 404 si la persona no tiene biometría en ese condominio. Idempotente. Requiere permiso "biometrics.manage".',
  })
  @ApiParam({ name: 'userId', description: 'ID de la persona', type: String })
  @ApiBody({ type: AdminRevokeBiometricConsentDto, required: false })
  @ApiResponse({
    status: HttpStatus.OK,
    description: '{ userId, revoked, purgedEnrollments }',
  })
  async revokeForUser(
    @Param('userId', ParseUuidLowercasePipe) userId: string,
    @Query() query: AdminRevokeBiometricConsentQueryDto,
    @Body() dto: AdminRevokeBiometricConsentDto,
    @CurrentActor() actor: TenantActor,
    @Req() request: AuditCaptureRequest,
  ) {
    const queryOrg = query?.organizationId;
    const bodyOrg = dto?.organizationId;
    if (
      queryOrg &&
      bodyOrg &&
      queryOrg.toLowerCase() !== bodyOrg.toLowerCase()
    ) {
      throw new BadRequestException(
        'organizationId del query y del body no coinciden',
      );
    }
    const result = await this.biometrics.revokeForAdmin(
      actor,
      userId,
      dto?.reason,
      queryOrg ?? bodyOrg,
    );
    if (!result.revoked && result.purgedEnrollments === 0) {
      request.auditSkip = true;
    } else {
      if (result.consent) {
        request.auditEntityId = result.consent.id;
        request.auditOrganizationId = result.consent.organizationId;
      }
      request.auditNewValue = {
        ...(biometricConsentAuditSnapshot(result.consent) ?? {}),
        purgedEnrollments: result.purgedEnrollments,
        ...(result.note ? { note: result.note } : {}),
      };
    }
    return {
      userId: result.userId,
      revoked: result.revoked,
      purgedEnrollments: result.purgedEnrollments,
    };
  }
}
