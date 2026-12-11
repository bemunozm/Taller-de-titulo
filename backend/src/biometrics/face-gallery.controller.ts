import { Controller, Get, Header, Query, Req, UseGuards } from '@nestjs/common';
import {
  ApiForbiddenResponse,
  ApiOperation,
  ApiResponse,
  ApiSecurity,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { AuditCaptureRequest } from '../audit/audit-capture';
import { Auditable } from '../audit/decorators/auditable.decorator';
import { AuditAction, AuditModule } from '../audit/entities/audit-log.entity';
import {
  ServiceApiKeyGuard,
  requireServiceKeyFaceGallery,
  requireServiceKeyOrganizationId,
  type ServiceKeyRequest,
} from '../auth/guards/service-api-key.guard';
import { RateLimit } from '../common/rate-limit/rate-limit.decorator';
import { FaceGalleryQueryDto } from './dto/face-gallery-query.dto';
import { FaceGalleryService } from './face-gallery.service';

/**
 * Galería de rostros del worker Guardián. Misma guarda que el resto de las
 * rutas de máquina (`ServiceApiKeyGuard` + condominio de la llave) y además exige
 * el permiso propio `face:gallery` en la llave (403 sin él). ES EL ÚNICO
 * ENDPOINT QUE ENTREGA VECTORES: nunca se registra la respuesta; cada entrega
 * COMPLETA se audita solo con metadatos (id de la llave, cantidad de personas y
 * versión; sin vectores ni ids de personas) y las respuestas `unchanged` no
 * se auditan. Va `Cache-Control: no-store`.
 */
@ApiTags('Workers')
@Controller('workers')
export class FaceGalleryController {
  constructor(private readonly gallery: FaceGalleryService) {}

  @Get('face-gallery')
  // `@RateLimit` ARRIBA de `@UseGuards`: el throttler corre DESPUÉS de
  // `ServiceApiKeyGuard` y cuenta por API key (no por IP).
  @RateLimit('face-gallery-read')
  @UseGuards(ServiceApiKeyGuard)
  @Auditable({
    module: AuditModule.BIOMETRICS,
    action: AuditAction.READ,
    entityType: 'ApiKey',
    description: 'Entrega de la galería de rostros al worker Guardián',
    captureResponse: false,
    allowSkip: true,
  })
  @Header('Cache-Control', 'no-store')
  @ApiSecurity('x-api-key')
  @ApiOperation({
    summary: 'Galería de rostros registrados del condominio de la API key',
    description:
      'Para el worker Guardián (identificación en sombra). Exige que la API key tenga el permiso `face:gallery` (403 sin él). { version, model, people: [{ userId, vectors: [base64 de 2048 bytes] }] } o { version, model, unchanged: true } si `version` coincide con la vigente. Solo personas registradas (consentimiento vigente de la versión actual del texto, pose front y al menos 3 poses activas del `model` pedido). Con FACE_ENROLLMENT_ENABLED apagado: galería vacía. Galería vacía también si ninguna cámara del condominio está en `shadow`. Tope de 2000 personas. 403 si la llave no tiene condominio o no tiene el permiso `face:gallery`. Cada entrega completa se audita (solo metadatos). Cache-Control: no-store.',
  })
  @ApiResponse({ status: 200, description: 'Galería o { unchanged: true }' })
  @ApiUnauthorizedResponse({ description: 'API key ausente o inválida' })
  @ApiForbiddenResponse({
    description:
      'La API key no está vinculada a un condominio o no tiene el permiso face:gallery',
  })
  @ApiTooManyRequestsResponse({
    description: 'Límite de consultas por API key',
  })
  async getFaceGallery(
    @Req() req: ServiceKeyRequest & AuditCaptureRequest,
    @Query() query: FaceGalleryQueryDto,
  ) {
    const organizationId = requireServiceKeyOrganizationId(req);
    // Un intento DENEGADO (la llave no tiene face:gallery) también queda
    // auditado, con la llave y el condominio.
    req.auditEntityId = req.serviceKey?.keyId;
    req.auditOrganizationId = organizationId;
    requireServiceKeyFaceGallery(req);
    const result = await this.gallery.getGallery(
      organizationId,
      query.model,
      query.version,
    );
    if ('people' in result) {
      req.auditNewValue = {
        peopleCount: result.people.length,
        galleryVersion: result.version,
      };
    } else {
      req.auditSkip = true;
    }
    return result;
  }
}
