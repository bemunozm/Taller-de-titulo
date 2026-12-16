import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Put,
  Query,
  Req,
  Res,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { ParseUuidLowercasePipe } from '../common/validation/parse-uuid-lowercase.pipe';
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
import { MAX_FACE_SHOTS } from '../pedestrian-passages/pedestrian-passage.types';
import { imageResponse } from '../storage/send-image';
import {
  ListReviewPassagesQueryDto,
  ReviewDuplicatesQueryDto,
  ReviewMetricsQueryDto,
  ReviewPassageDto,
  ReviewPeopleQueryDto,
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
      'Paginado { items: [{ passageId, cameraId, cameraName, direction, crossedAt, hasFace, hasSnapshot, identification: { matched, score, margin, votes, frames, reason, proposalHidden, model, threshold, minMargin, createdAt }, review: { outcome, confirmed: { id, name, unit, family } | null, reviewedBy, reviewedAt, proposalSeen } | null }], total, page, limit, pendingCount }, del más nuevo al más antiguo. Revisión a ciegas: en un paso PENDIENTE cuya propuesta no se ha visto, matched/score/margin/votes/frames/reason van en null y proposalHidden es true (se revela con GET .../passages/:passageId/proposal). Filtros: reviewed, reason (solo con reviewed=true; si no, 400), cameraId, from, to. Requiere "biometrics.review".',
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
      'Query opcional blind=true: solo cuenta las revisiones hechas a ciegas (proposalSeen = false); responde blind y totals.blindReviewed. Conteos de identificaciones correctas, incorrectas, falsas, omitidas, desconocidos bien dejados, inutilizables y excluidos, más un barrido de umbral (0,15 a 0,60). Definiciones exactas en docs/modulos/biometria.md. Requiere "biometrics.review".',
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

  @Get('people')
  @RateLimit('biometrics-review-people')
  @RequirePermissions(BIOMETRICS_REVIEW_PERMISSION)
  @Auditable({
    module: AuditModule.BIOMETRICS,
    action: AuditAction.READ,
    entityType: 'FaceIdentification',
    description:
      'Búsqueda de personas para confirmar una identificación facial',
    captureResponse: false,
    // El término buscado es un nombre: no debe quedar en la bitácora.
    omitQueryString: true,
  })
  @ApiOperation({
    summary: 'Buscar personas que se pueden confirmar en la revisión',
    description:
      'Query: search (2..80 caracteres, nombre o identificador de unidad, sin distinguir mayúsculas ni tildes; con menos de 2 responde items: []), limit (1..20, default 10). Devuelve { items: [{ userId, name, unit: { id, identifier } | null, family: { id, name } | null }] } solo de personas REGISTRADAS (con algún modelo; la validación final es la del PUT, que exige el modelo de la identificación), orden por nombre. Requiere "biometrics.review".',
  })
  async people(
    @Query() query: ReviewPeopleQueryDto,
    @CurrentActor() actor: TenantActor,
    @Req() request: AuditCaptureRequest,
  ) {
    const result = await this.review.people(actor, query);
    // Solo la longitud del término y cuántos resultados hubo: NUNCA el término.
    request.auditNewValue = {
      termLength: (query.search ?? '').trim().length,
      resultCount: result.items.length,
    };
    return result;
  }

  // Las rutas con parámetro van después de las fijas.
  @Get('passages/:passageId/proposal')
  @RateLimit('biometrics-review-proposal')
  @RequirePermissions(BIOMETRICS_REVIEW_PERMISSION)
  @Auditable({
    module: AuditModule.BIOMETRICS,
    action: AuditAction.READ,
    entityType: 'FaceIdentification',
    description: 'Revelación de la propuesta de una identificación facial',
    captureResponse: false,
  })
  @ApiOperation({
    summary: 'Ver la propuesta del sistema para un paso (revisión a ciegas)',
    description:
      'Devuelve { passageId, matched: { id, name } | null, score, margin, votes, frames, reason, proposalSeenAt }. La primera lectura de un paso PENDIENTE fija proposalSeenAt (el paso deja de contar como revisado a ciegas); repetirla devuelve lo mismo sin cambiar nada, y en un paso ya revisado no marca nada. 404 si el paso no tiene identificación en el condominio. La auditoría guarda solo { passageId }, no la identidad propuesta. Requiere "biometrics.review".',
  })
  @ApiParam({ name: 'passageId', description: 'ID del paso peatonal' })
  @ApiNotFoundResponse({ description: 'El paso no tiene identificación' })
  async proposal(
    @Param('passageId', ParseUuidLowercasePipe) passageId: string,
    @Query() scope: ReviewScopeDto,
    @CurrentActor() actor: TenantActor,
    @Req() request: AuditCaptureRequest,
  ) {
    const result = await this.review.proposal(
      actor,
      passageId,
      scope?.organizationId,
    );
    request.auditEntityId = passageId;
    request.auditOrganizationId = result.organizationId;
    request.auditNewValue = { passageId };
    return result.proposal;
  }

  // Recorte de auditoría de un paso (`face_shots`). Dato biométrico: cada lectura
  // queda en la bitácora (sin la respuesta ni la clave) y el ritmo se acota por usuario.
  @Get('passages/:passageId/shots/:position')
  @RateLimit('biometrics-review-shot')
  @RequirePermissions(BIOMETRICS_REVIEW_PERMISSION)
  @Auditable({
    module: AuditModule.BIOMETRICS,
    action: AuditAction.READ,
    entityType: 'FaceIdentification',
    description: 'Consulta de un recorte de auditoría de un paso',
    captureResponse: false,
  })
  @ApiOperation({
    summary: 'Recorte alineado (112x112) con el que se auditó un paso',
    description:
      'Bytes del recorte (image/jpeg, Cache-Control: private, no-store). position 0..4 (la de faceShots[].position de GET .../passages). Mismos permisos que revelar la propuesta: biometrics.review más detections.read y condominium.view-all (403 si faltan). 404 si el paso no tiene identificación en el condominio, el recorte no existe o venció (a RETENTION_IMAGES_DAYS) o se borró al revocar a la persona; position fuera de 0..4: 400. Requiere "biometrics.review".',
  })
  @ApiParam({ name: 'passageId', description: 'ID del paso peatonal' })
  @ApiParam({ name: 'position', description: 'Posición del recorte (0..4)' })
  @ApiNotFoundResponse({
    description: 'El recorte no existe o no es de este condominio',
  })
  async shot(
    @Param('passageId', ParseUuidLowercasePipe) passageId: string,
    @Param('position', ParseIntPipe) position: number,
    @Query() scope: ReviewScopeDto,
    @CurrentActor() actor: TenantActor,
    @Req() request: AuditCaptureRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    if (position < 0 || position >= MAX_FACE_SHOTS) {
      throw new BadRequestException(
        `position debe estar entre 0 y ${MAX_FACE_SHOTS - 1}`,
      );
    }
    const result = await this.review.shotImage(
      actor,
      passageId,
      position,
      scope?.organizationId,
    );
    request.auditEntityId = passageId;
    request.auditOrganizationId = result.organizationId;
    request.auditNewValue = { passageId, position };
    return imageResponse(res, result.image, 'Recorte no encontrado');
  }

  // Retiro de vectores aprendidos de la cámara: no depende de face_identifications.
  @Get('people/:userId/camera-vectors')
  @RateLimit('biometrics-review-people')
  @RequirePermissions(BIOMETRICS_REVIEW_PERMISSION)
  @Auditable({
    module: AuditModule.BIOMETRICS,
    action: AuditAction.READ,
    entityType: 'FaceEnrollment',
    description: 'Consulta de los vectores de cámara de una persona',
    captureResponse: false,
  })
  @ApiOperation({
    summary:
      'Vectores aprendidos de la cámara de una persona (para retirarlos)',
    description:
      'Devuelve { items: [{ id, createdAt, quality, sourcePassageId }] } de los vectores camera_confirmed ACTIVOS de la persona en el condominio, el más nuevo primero. Sin vectores ni imágenes. Requiere "biometrics.review".',
  })
  @ApiParam({ name: 'userId', description: 'ID de la persona' })
  async listCameraVectors(
    @Param('userId', ParseUuidLowercasePipe) userId: string,
    @Query() scope: ReviewScopeDto,
    @CurrentActor() actor: TenantActor,
    @Req() request: AuditCaptureRequest,
  ) {
    const result = await this.review.listCameraVectors(
      actor,
      userId,
      scope?.organizationId,
    );
    request.auditEntityId = userId;
    request.auditOrganizationId = result.organizationId;
    request.auditNewValue = { resultCount: result.items.length };
    return { items: result.items };
  }

  @Delete('people/:userId/camera-vectors')
  @RateLimit('biometrics-review')
  @RequirePermissions(BIOMETRICS_REVIEW_PERMISSION)
  @Auditable({
    module: AuditModule.BIOMETRICS,
    action: AuditAction.FACE_CAMERA_RETRACT,
    entityType: 'FaceEnrollment',
    description:
      'Administrador retiró todos los vectores de cámara de una persona',
    captureResponse: false,
  })
  @ApiOperation({
    summary: 'Retirar TODOS los vectores de cámara de una persona',
    description:
      'Da de baja (vector anulado, recorte borrado) todos los vectores camera_confirmed de la persona en el condominio del actor. Idempotente: sin vectores responde { removed: 0 }. La auditoría guarda solo { removed, scope }. Requiere "biometrics.review".',
  })
  @ApiParam({ name: 'userId', description: 'ID de la persona' })
  async retractAllCameraVectors(
    @Param('userId', ParseUuidLowercasePipe) userId: string,
    @Query() scope: ReviewScopeDto,
    @CurrentActor() actor: TenantActor,
    @Req() request: AuditCaptureRequest,
  ) {
    const result = await this.review.retractCameraVectors(
      actor,
      userId,
      null,
      scope?.organizationId,
    );
    request.auditEntityId = userId;
    request.auditOrganizationId = result.organizationId;
    request.auditNewValue = { removed: result.removed, scope: 'all' };
    return { removed: result.removed };
  }

  @Delete('people/:userId/camera-vectors/:enrollmentId')
  @RateLimit('biometrics-review')
  @RequirePermissions(BIOMETRICS_REVIEW_PERMISSION)
  @Auditable({
    module: AuditModule.BIOMETRICS,
    action: AuditAction.FACE_CAMERA_RETRACT,
    entityType: 'FaceEnrollment',
    description: 'Administrador retiró un vector de cámara de una persona',
    captureResponse: false,
  })
  @ApiOperation({
    summary: 'Retirar UN vector de cámara de una persona',
    description:
      'Da de baja el vector camera_confirmed indicado (debe ser de esa persona y condominio y estar activo; si no, 404). La auditoría guarda solo { removed, scope }. Requiere "biometrics.review".',
  })
  @ApiParam({ name: 'userId', description: 'ID de la persona' })
  @ApiParam({ name: 'enrollmentId', description: 'ID del vector' })
  @ApiNotFoundResponse({ description: 'El vector no existe o ya está de baja' })
  async retractOneCameraVector(
    @Param('userId', ParseUuidLowercasePipe) userId: string,
    @Param('enrollmentId', ParseUuidLowercasePipe) enrollmentId: string,
    @Query() scope: ReviewScopeDto,
    @CurrentActor() actor: TenantActor,
    @Req() request: AuditCaptureRequest,
  ) {
    const result = await this.review.retractCameraVectors(
      actor,
      userId,
      enrollmentId,
      scope?.organizationId,
    );
    request.auditEntityId = userId;
    request.auditOrganizationId = result.organizationId;
    request.auditNewValue = { removed: result.removed, scope: 'one' };
    return { removed: result.removed };
  }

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
    @Param('passageId', ParseUuidLowercasePipe) passageId: string,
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
