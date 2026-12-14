import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { AuthGuard } from '../auth/auth.guard';
import { RateLimit } from '../common/rate-limit/rate-limit.decorator';
import { CurrentTenant } from '../common/tenant/tenant-actor';
import type { TenantContext } from '../common/tenant/tenant-context.types';
import { User } from '../users/entities/user.entity';
import { CreateFeedbackDto } from './dto/create-feedback.dto';
import {
  FEEDBACK_RATE_LIMIT_MESSAGE,
  FeedbackService,
} from './feedback.service';

export { FEEDBACK_RATE_LIMIT_MESSAGE };

type AuthenticatedRequest = Request & { user: User };

/**
 * "Enviar comentarios" (contrato: contracts/feedback.json). Cualquier usuario
 * con sesión: no exige permisos. Quién envía sale SIEMPRE de la sesión, nunca
 * del cuerpo.
 */
@ApiTags('Comentarios')
@ApiBearerAuth('JWT-auth')
@UseGuards(AuthGuard)
@ApiUnauthorizedResponse({ description: 'Sin sesión' })
@Controller('feedback')
export class FeedbackController {
  constructor(private readonly feedback: FeedbackService) {}

  @Get('availability')
  @ApiOperation({
    summary: 'Ver si el envío de comentarios está disponible',
    description:
      'Responde `{ enabled }`: `false` si el servidor no tiene una dirección de destino configurada (la opción no debe aparecer).',
  })
  @ApiResponse({ status: 200, description: '{ enabled: boolean }' })
  availability(): { enabled: boolean } {
    return { enabled: this.feedback.isEnabled() };
  }

  @Post()
  @RateLimit('feedback-send', { message: FEEDBACK_RATE_LIMIT_MESSAGE })
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Enviar un comentario al equipo de Vigilia',
    description:
      'Envía el comentario por correo al equipo de la plataforma. No se guarda en la base de datos. Límite: 5 por hora por persona y un tope total por hora para todo el sistema.',
  })
  @ApiResponse({ status: 202, description: '{ received: true }' })
  @ApiBadRequestResponse({
    description: 'Datos inválidos (mensajes en español)',
  })
  @ApiResponse({ status: 429, description: 'Demasiados comentarios seguidos' })
  @ApiResponse({ status: 502, description: 'El correo no se pudo enviar' })
  @ApiResponse({ status: 503, description: 'Función apagada' })
  async send(
    @Req() req: AuthenticatedRequest,
    @CurrentTenant() tenant: TenantContext,
    @Body() dto: CreateFeedbackDto,
  ): Promise<{ received: true }> {
    const { user } = req;
    await this.feedback.send(
      {
        id: user.id,
        name: user.name,
        email: user.email,
        roles: (user.roles ?? []).map((role) => role.name),
        organizationId: tenant.organizationId,
      },
      {
        category: dto.category,
        message: dto.message,
        ...(dto.context ? { context: { ...dto.context } } : {}),
      },
    );
    return { received: true };
  }
}
