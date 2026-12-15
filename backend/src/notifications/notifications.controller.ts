import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ParseUuidLowercasePipe } from '../common/validation/parse-uuid-lowercase.pipe';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Auditable } from '../audit/decorators/auditable.decorator';
import {
  captureOldValue,
  type AuditCaptureRequest,
} from '../audit/audit-capture';
import { notificationPreferencesAuditSnapshot } from '../audit/audit-snapshots';
import { AuditAction, AuditModule } from '../audit/entities/audit-log.entity';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import { AuthGuard } from '../auth/auth.guard';
import { AuthorizationGuard } from '../auth/guards/authorization.guard';
import { NOTIFICATION_RECIPIENTS_VIEW_PERMISSION } from '../common/constants/default-permissions.constant';
import { RateLimit } from '../common/rate-limit/rate-limit.decorator';
import { CurrentActor, type TenantActor } from '../common/tenant/tenant-actor';
import { GetNotificationsDto } from './dto/get-notifications.dto';
import { MarkAsReadDto } from './dto/mark-as-read.dto';
import {
  DELETE_OLD_DEFAULT_DAYS,
  DeleteOldNotificationsDto,
  SendTestNotificationDto,
} from './dto/notification-actions.dto';
import { UpdateNotificationPreferencesDto } from './dto/update-notification-preferences.dto';
import { NotificationsQueryService } from './notifications-query.service';
import { NotificationsService } from './notifications.service';
import { NotificationPreferencesService } from './preferences/notification-preferences.service';
import { NotificationType } from './entities/notification.entity';

/** Mensajes de los avisos de prueba, por tipo legado (el resto usa el genérico). */
const TEST_MESSAGES: Readonly<
  Partial<Record<NotificationType, { title: string; message: string }>>
> = {
  [NotificationType.VISITOR_ARRIVAL]: {
    title: 'Visitante en portería',
    message: 'Hay un visitante de prueba esperando en la entrada.',
  },
  [NotificationType.VISIT_CHECK_IN]: {
    title: 'Llegó la visita',
    message: 'Una visita de prueba llegó al condominio.',
  },
  [NotificationType.UNKNOWN_VEHICLE]: {
    title: 'Vehículo no autorizado',
    message: 'Un vehículo de prueba intentó entrar.',
  },
  [NotificationType.SYSTEM_ALERT]: {
    title: 'Alerta de prueba',
    message: 'Esta es una alerta de prueba del sistema.',
  },
};
const DEFAULT_TEST_MESSAGE = {
  title: 'Aviso de prueba',
  message: 'Esta es una notificación de prueba del sistema.',
};
/** Un aviso de prueba que "pide respuesta" vence a los 5 minutos (nadie lo resuelve). */
const TEST_RESPONSE_MINUTES = 5;

/** `AuditSnapshotter` no admite instantáneas ya armadas: se pasan tal cual. */
const asSnapshot = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : null;

/**
 * Avisos del usuario autenticado. Todo se acota a SUS avisos (nunca hay un
 * parámetro de destinatario). La bandeja propia (listar, resumen, detalle,
 * leer, eliminar, restaurar, preferencias y equipos) solo exige SESIÓN: un
 * rol personalizado creado a futuro también tiene su campana sin que nadie le
 * dé permisos. Los permisos quedan para lo administrativo: `create` para el
 * aviso de prueba y `delete` para el borrado masivo por antigüedad.
 *
 * Las rutas fijas (`summary`, `preferences`...) van ANTES de `:id`.
 */
@ApiTags('Gestión de Notificaciones')
@ApiBearerAuth('JWT-auth')
@UseGuards(AuthGuard, AuthorizationGuard)
@ApiUnauthorizedResponse({ description: 'Sesión inválida o ausente' })
@ApiForbiddenResponse({ description: 'Falta el permiso de la ruta' })
@Controller('notifications')
export class NotificationsController {
  constructor(
    private readonly query: NotificationsQueryService,
    private readonly notifications: NotificationsService,
    private readonly preferences: NotificationPreferencesService,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Listar mis avisos',
    description:
      'Avisos del usuario autenticado, del más nuevo al más antiguo. Filtros: `unread`, `needsResponse` (pendientes vigentes), `topic`, `q`. Paginación por `cursor` (recomendada) o `page`. Incluye los contadores REALES (`unreadCount`, `pendingResponseCount`).',
  })
  @ApiResponse({
    status: 200,
    description:
      '{ notifications, total, unreadCount, pendingResponseCount, nextCursor, hasMore }',
  })
  list(@CurrentActor() actor: TenantActor, @Query() dto: GetNotificationsDto) {
    return this.query.list(actor.userId, dto);
  }

  @Get('summary')
  @ApiOperation({
    summary: 'Contadores reales de mis avisos',
    description:
      'No leídos y avisos que piden respuesta y siguen pendientes (vigentes), contados en la base de datos.',
  })
  @ApiResponse({ status: 200, description: '{ unread, pendingResponses }' })
  summary(@CurrentActor() actor: TenantActor) {
    return this.query.summary(actor.userId);
  }

  @Get('preferences')
  @ApiOperation({
    summary: 'Mis preferencias de avisos',
    description:
      'Catálogo de avisos que le corresponden al usuario según sus permisos, con el valor efectivo de cada canal (dentro de Vigilia y con la app cerrada), los bloqueados marcados y los ajustes de "No molestar".',
  })
  getPreferences(@CurrentActor() actor: TenantActor) {
    return this.preferences.getView(actor);
  }

  @Put('preferences')
  @Auditable({
    module: AuditModule.NOTIFICATIONS,
    action: AuditAction.UPDATE,
    entityType: 'NotificationPreferences',
    description: 'Cambio de preferencias de avisos',
    captureOldValue: true,
    // La respuesta es el catálogo completo: se audita la instantánea acotada.
    captureResponse: false,
  })
  @ApiOperation({
    summary: 'Cambiar mis preferencias de avisos',
    description:
      'Fija el canal dentro de Vigilia y/o con la app cerrada de cada aviso (`null` = valor de fábrica) y el horario de "No molestar". 400 si el aviso no existe o no le corresponde al usuario, si se intenta apagar uno bloqueado o si se pide el canal con la app cerrada en un aviso que no lo admite.',
  })
  @ApiResponse({ status: 200, description: 'Las preferencias ya actualizadas' })
  async updatePreferences(
    @CurrentActor() actor: TenantActor,
    @Body() dto: UpdateNotificationPreferencesDto,
    @Req() request: AuditCaptureRequest,
  ) {
    await captureOldValue(
      request,
      () => this.preferences.snapshot(actor.userId),
      asSnapshot,
    );
    const view = await this.preferences.update(actor, dto);
    request.auditNewValue = notificationPreferencesAuditSnapshot(
      await this.preferences.snapshot(actor.userId),
    );
    return view;
  }

  @Post('mark-as-read')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Marcar avisos como leídos',
    description:
      'Marca como leídos los avisos propios indicados (hasta 100). Los ids ajenos se ignoran.',
  })
  async markAsRead(
    @CurrentActor() actor: TenantActor,
    @Body() dto: MarkAsReadDto,
  ) {
    const updated = await this.query.markAsRead(
      actor.userId,
      dto.notificationIds,
    );
    return {
      success: true,
      updated,
      message: `${updated} avisos marcados como leídos`,
    };
  }

  @Post('mark-all-as-read')
  @HttpCode(200)
  @ApiOperation({ summary: 'Marcar todos mis avisos como leídos' })
  async markAllAsRead(@CurrentActor() actor: TenantActor) {
    const updated = await this.query.markAllAsRead(actor.userId);
    return {
      success: true,
      updated,
      message: 'Todos los avisos marcados como leídos',
    };
  }

  @Post('delete-all')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Eliminar todos mis avisos',
    description:
      'Borrado lógico de todos los avisos, salvo los que piden respuesta y siguen pendientes.',
  })
  async deleteAll(@CurrentActor() actor: TenantActor) {
    const deleted = await this.query.removeAll(actor.userId);
    return { success: true, deleted, message: 'Avisos eliminados' };
  }

  @Post('delete-old')
  @HttpCode(200)
  @RequirePermissions('notifications.delete')
  @ApiOperation({
    summary: 'Eliminar mis avisos leídos antiguos (administrativo)',
    description: `Requiere el permiso notifications.delete. Borrado lógico de los avisos leídos con más de \`daysOld\` días (entero entre 7 y 365; por defecto ${DELETE_OLD_DEFAULT_DAYS}).`,
  })
  async deleteOld(
    @CurrentActor() actor: TenantActor,
    @Body() dto: DeleteOldNotificationsDto,
  ) {
    const daysOld = dto.daysOld ?? DELETE_OLD_DEFAULT_DAYS;
    const deleted = await this.query.removeOld(actor.userId, daysOld);
    return {
      success: true,
      deleted,
      message: `Avisos leídos de más de ${daysOld} días eliminados`,
    };
  }

  @Post('test')
  @HttpCode(200)
  @RateLimit('notifications-test')
  @RequirePermissions('notifications.create')
  @ApiOperation({
    summary: 'Enviarme un aviso de prueba',
    description:
      'Crea un aviso de prueba para el propio usuario (no para otros). Requiere `notifications.create`; 10 por minuto. El tipo y la prioridad se validan (un valor inválido responde 400).',
  })
  async sendTest(
    @CurrentActor() actor: TenantActor,
    @Body() dto: SendTestNotificationDto,
  ) {
    const type = dto.type ?? NotificationType.SYSTEM_INFO;
    const copy = TEST_MESSAGES[type] ?? DEFAULT_TEST_MESSAGE;
    const created = await this.notifications.notify({
      eventKey: 'system.test',
      recipients: {
        organizationId: actor.organizationId,
        userIds: [actor.userId],
      },
      title: copy.title,
      message: copy.message,
      legacyType: type,
      priority: dto.priority,
      data: { test: true },
      response: dto.requiresAction
        ? {
            expiresAt: new Date(Date.now() + TEST_RESPONSE_MINUTES * 60_000),
          }
        : undefined,
    });
    return {
      success: true,
      message: 'Notificación de prueba enviada',
      created: created.length,
      notification: copy,
    };
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Detalle de un aviso',
    description:
      'Un aviso propio, con cuántas otras personas lo recibieron (`alsoReceivedBy.count`). Los nombres (`people`) solo los ve quien puede ver a los usuarios del condominio (`users.read`).',
  })
  @ApiNotFoundResponse({
    description: 'El aviso no existe o no es del usuario',
  })
  detail(
    @CurrentActor() actor: TenantActor,
    @Param('id', ParseUuidLowercasePipe) id: string,
  ) {
    return this.query.detail(
      actor.userId,
      id,
      actor.permissionNames.has(NOTIFICATION_RECIPIENTS_VIEW_PERMISSION),
    );
  }

  @Delete(':id')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Eliminar un aviso',
    description:
      'Borrado lógico de un aviso propio. Se puede deshacer con `POST /notifications/:id/restore` durante 15 minutos.',
  })
  @ApiNotFoundResponse({
    description: 'El aviso no existe o no es del usuario',
  })
  async remove(
    @CurrentActor() actor: TenantActor,
    @Param('id', ParseUuidLowercasePipe) id: string,
  ) {
    await this.query.remove(actor.userId, id);
    return { success: true };
  }

  @Post(':id/restore')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Deshacer la eliminación de un aviso',
    description:
      'Restaura un aviso propio borrado hace menos de 15 minutos y lo devuelve.',
  })
  @ApiNotFoundResponse({
    description: 'El aviso no existe, no es del usuario o no está eliminado',
  })
  restore(
    @CurrentActor() actor: TenantActor,
    @Param('id', ParseUuidLowercasePipe) id: string,
  ) {
    return this.query.restore(actor.userId, id);
  }
}
