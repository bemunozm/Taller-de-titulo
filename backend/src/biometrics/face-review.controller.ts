import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { AuditCaptureRequest } from '../audit/audit-capture';
import { Auditable } from '../audit/decorators/auditable.decorator';
import { AuditAction, AuditModule } from '../audit/entities/audit-log.entity';
import { AuthGuard } from '../auth/auth.guard';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import { AuthorizationGuard } from '../auth/guards/authorization.guard';
import { BIOMETRICS_REVIEW_PERMISSION } from '../common/constants/default-permissions.constant';
import { RateLimit } from '../common/rate-limit/rate-limit.decorator';
import { CurrentActor, type TenantActor } from '../common/tenant/tenant-actor';
import {
  ListReviewPassagesQueryDto,
  ReviewDuplicatesQueryDto,
  ReviewMetricsQueryDto,
  ReviewPassageDto,
  ReviewScopeDto,
} from './dto/face-review.dto';
import { FaceReviewService } from './face-review.service';

/**
 * Revisión de la identificación facial en sombra (contrato:
 * `contracts/biometrics.json` -> `shadow.review`). Permiso
 * `biometrics.review`, SOLO Administrador (el Conserje y el Residente reciben
 * 403). Acotado al condominio del actor; el super-administrador indica
 * `organizationId`. Las lecturas se auditan como `READ` (sin la respuesta) y
 * todas llevan rate limit. Ninguna devuelve vectores ni imágenes.
 */
@ApiTags('Biometría (revisión de la identificación en sombra)')
@UseGuards(AuthGuard, AuthorizationGuard)
@ApiBearerAuth('JWT-auth')
@ApiUnauthorizedResponse({ description: 'Sesión inválida o ausente' })
@ApiForbiddenResponse({ description: 'No tiene permisos suficientes' })
@Controller('biometrics/review')
export class FaceReviewController {
  constructor(private readonly review: FaceReviewService) {}

  @Get('passages')
  @RateLimit('biometrics-review')
  @RequirePermissions(BIOMETRICS_REVIEW_PERMISSION)
  @Auditable({
    module: AuditModule.BIOMETRICS,
    action: AuditAction.READ,
    entityType: 'FaceIdentification',
    description:
      'Consulta de la revisión de la identificación facial en sombra',
    captureResponse: false,
  })
  @ApiOperation({
    summary: 'Pasos con identificación en sombra, para revisar',
    description:
      'Paginado { items: [{ passageId, cameraId, cameraName, direction, crossedAt, hasFace, hasSnapshot, identification: { matched, score, margin, votes, frames, reason, model, threshold, minMargin, createdAt }, review: { outcome, confirmed, reviewedBy, reviewedAt } | null }], total, page, limit }, del más nuevo al más antiguo. Filtros: reviewed, reason, from, to. Una sola consulta. Requiere "biometrics.review".',
  })
  listPassages(
    @Query() query: ListReviewPassagesQueryDto,
    @CurrentActor() actor: TenantActor,
  ) {
    return this.review.listPassages(actor, query);
  }

  @Get('metrics')
  @RateLimit('biometrics-review')
  @RequirePermissions(BIOMETRICS_REVIEW_PERMISSION)
  @Auditable({
    module: AuditModule.BIOMETRICS,
    action: AuditAction.READ,
    entityType: 'FaceIdentification',
    description:
      'Consulta de las métricas de la identificación facial en sombra',
    captureResponse: false,
  })
  @ApiOperation({
    summary:
      'Métricas de la identificación en sombra sobre los pasos revisados',
    description:
      'Conteos de identificaciones correctas, incorrectas, falsas, omitidas, desconocidos bien dejados, inutilizables y excluidos, más un barrido de umbral (0,15 a 0,60). Definiciones exactas en docs/modulos/biometria.md. Requiere "biometrics.review".',
  })
  metrics(
    @Query() query: ReviewMetricsQueryDto,
    @CurrentActor() actor: TenantActor,
  ) {
    return this.review.metrics(actor, query);
  }

  @Get('duplicates')
  @RateLimit('biometrics-review-duplicates')
  @RequirePermissions(BIOMETRICS_REVIEW_PERMISSION)
  @Auditable({
    module: AuditModule.BIOMETRICS,
    action: AuditAction.READ,
    entityType: 'FaceIdentification',
    description: 'Consulta de rostros duplicados entre cuentas',
    captureResponse: false,
  })
  @ApiOperation({
    summary: 'Cuentas distintas con un rostro frontal muy parecido',
    description:
      'Pares de cuentas del condominio cuyas poses front (mismo modelo) superan `minSimilarity` (default 0,55, sin calibrar; mínimo 0,45, por debajo 400). Solo personas registradas (consentimiento vigente de la versión actual del texto y poses activas). Coste cuadrático: se comparan a lo sumo 400 personas por modelo y se devuelven a lo sumo 100 pares; la respuesta dice si hubo recorte. Los vectores no salen del servicio. Requiere "biometrics.review".',
  })
  duplicates(
    @Query() query: ReviewDuplicatesQueryDto,
    @CurrentActor() actor: TenantActor,
  ) {
    return this.review.duplicates(actor, query);
  }

  // Las rutas con parámetro van después de las fijas.
  @Put('passages/:passageId')
  @RateLimit('biometrics-review')
  @RequirePermissions(BIOMETRICS_REVIEW_PERMISSION)
  @Auditable({
    module: AuditModule.BIOMETRICS,
    action: AuditAction.FACE_IDENTIFICATION_REVIEW,
    entityType: 'FaceIdentification',
    description: 'Administrador revisó una identificación facial en sombra',
    captureResponse: false,
  })
  @ApiOperation({
    summary: 'Confirmar, descartar o marcar inutilizable una identificación',
    description:
      'Body { outcome: "confirmed" | "unknown" | "unusable", userId? }. userId es obligatorio con "confirmed" (debe ser una persona REGISTRADA: consentimiento vigente y poses activas del modelo de la identificación; si no, 400) y prohibido con los otros. "unknown" = no es nadie registrado (incluye residentes sin registro). Idempotente y corregible. 404 si el paso no tiene identificación en el condominio. La auditoría guarda solo { passageId, outcome }, no a la persona confirmada. Requiere "biometrics.review".',
  })
  @ApiParam({ name: 'passageId', description: 'ID del paso peatonal' })
  @ApiBody({ type: ReviewPassageDto })
  @ApiNotFoundResponse({ description: 'El paso no tiene identificación' })
  async reviewPassage(
    @Param('passageId', ParseUUIDPipe) passageId: string,
    @Body() dto: ReviewPassageDto,
    @Query() scope: ReviewScopeDto,
    @CurrentActor() actor: TenantActor,
    @Req() request: AuditCaptureRequest,
  ) {
    const result = await this.review.reviewPassage(
      actor,
      passageId,
      dto,
      scope?.organizationId,
    );
    request.auditEntityId = passageId;
    request.auditOrganizationId = result.audit.organizationId;
    request.auditNewValue = {
      passageId,
      previousOutcome: result.audit.previousOutcome,
      outcome: result.audit.outcome,
      changed: result.changed,
    };
    return result.item;
  }
}
