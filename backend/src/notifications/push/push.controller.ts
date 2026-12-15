import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  GoneException,
  Headers,
  HttpCode,
  HttpException,
  HttpStatus,
  Logger,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ParseUuidLowercasePipe } from '../../common/validation/parse-uuid-lowercase.pipe';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
  captureOldValue,
  type AuditCaptureRequest,
} from '../../audit/audit-capture';
import { pushDeviceAuditSnapshot } from '../../audit/audit-snapshots';
import { Auditable } from '../../audit/decorators/auditable.decorator';
import {
  AuditAction,
  AuditModule,
} from '../../audit/entities/audit-log.entity';
import { AuthGuard } from '../../auth/auth.guard';
import { AuthorizationGuard } from '../../auth/guards/authorization.guard';
import { RateLimit } from '../../common/rate-limit/rate-limit.decorator';
import {
  CurrentActor,
  type TenantActor,
} from '../../common/tenant/tenant-actor';
import {
  CurrentPushDeviceDto,
  RegisterPushDeviceDto,
} from '../dto/push-device.dto';
import { PushConfigService } from './push-config.service';
import { PushDispatcher } from './push-dispatcher.service';
import { PushDevicesService } from './push-devices.service';

const PUSH_DISABLED_MESSAGE =
  'Los avisos con la app cerrada no están disponibles en este servidor';

/**
 * Equipos suscritos a los avisos con la app cerrada (Web Push). Todo es del
 * usuario autenticado sobre SUS equipos y solo exige sesión (como el resto de
 * la bandeja propia: un rol personalizado también tiene su campana). Nunca se
 * devuelve ni se registra el endpoint ni las claves de una suscripción, y el
 * endpoint nunca viaja en la URL.
 */
@ApiTags('Avisos con la app cerrada (Web Push)')
@ApiBearerAuth('JWT-auth')
@UseGuards(AuthGuard, AuthorizationGuard)
@ApiUnauthorizedResponse({ description: 'Sesión inválida o ausente' })
@ApiForbiddenResponse({ description: 'No autorizado' })
@Controller('notifications/push')
export class PushController {
  constructor(
    private readonly config: PushConfigService,
    private readonly devices: PushDevicesService,
    private readonly dispatcher: PushDispatcher,
  ) {}

  @Get('config')
  @ApiOperation({
    summary: 'Configuración de los avisos con la app cerrada',
    description:
      '`enabled: false` si el servidor no tiene claves VAPID. `publicKey` es la clave que el navegador usa como `applicationServerKey` al suscribirse.',
  })
  @ApiResponse({ status: 200, description: '{ enabled, publicKey }' })
  getConfig(): { enabled: boolean; publicKey: string | null } {
    return { enabled: this.config.enabled, publicKey: this.config.publicKey };
  }

  @Post('devices')
  @RateLimit('notifications-push-register')
  @Auditable({
    module: AuditModule.NOTIFICATIONS,
    action: AuditAction.CREATE,
    entityType: 'PushDevice',
    description: 'Alta de un equipo para avisos con la app cerrada',
    captureResponse: true,
    snapshot: pushDeviceAuditSnapshot,
  })
  @ApiOperation({
    summary: 'Registrar este equipo',
    description:
      'Alta o actualización IDEMPOTENTE por endpoint. Un endpoint que ya es de OTRO usuario solo se traspasa si `p256dh` y `auth` coinciden con lo guardado (misma suscripción: equipo compartido); si no, 409 sin decir de quién es. El endpoint debe ser https y de un servicio de push conocido (FCM, Mozilla, Apple, Windows). Máximo 10 equipos por usuario.',
  })
  async register(
    @CurrentActor() actor: TenantActor,
    @Body() dto: RegisterPushDeviceDto,
    @Headers('user-agent') userAgent: string | undefined,
  ) {
    if (!this.config.enabled) {
      throw new ConflictException(PUSH_DISABLED_MESSAGE);
    }
    return this.devices.register(
      { id: actor.userId, organizationId: actor.organizationId },
      {
        endpoint: dto.endpoint,
        p256dh: dto.keys.p256dh,
        auth: dto.keys.auth,
      },
      userAgent,
    );
  }

  @Get('devices')
  @ApiOperation({
    summary: 'Mis equipos con avisos activados',
    description:
      'Lista de equipos con su etiqueta y última actividad. No marca cuál es el de este navegador: para eso `POST /notifications/push/devices/current`.',
  })
  list(@CurrentActor() actor: TenantActor) {
    return this.devices.list(actor.userId);
  }

  @Post('devices/current')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Identificar el equipo de este navegador',
    description:
      'Recibe en el CUERPO el endpoint de este navegador (nunca en la URL) y devuelve su equipo (`current: true`) para usar su `id` en `DELETE /devices/:id`. 404 si no está registrado a nombre del usuario.',
  })
  current(
    @CurrentActor() actor: TenantActor,
    @Body() dto: CurrentPushDeviceDto,
  ) {
    return this.devices.findCurrent(actor.userId, dto.endpoint);
  }

  @Delete('devices/:id')
  @HttpCode(204)
  @Auditable({
    module: AuditModule.NOTIFICATIONS,
    action: AuditAction.DELETE,
    entityType: 'PushDevice',
    description: 'Baja de un equipo de avisos con la app cerrada',
    captureOldValue: true,
    captureResponse: false,
  })
  @ApiOperation({
    summary: 'Quitar un equipo',
    description:
      'Baja lógica de un equipo propio. 404 si no existe o no es del usuario.',
  })
  async remove(
    @CurrentActor() actor: TenantActor,
    @Param('id', ParseUuidLowercasePipe) id: string,
    @Req() request: AuditCaptureRequest,
  ): Promise<void> {
    await captureOldValue(
      request,
      () => this.devices.findOwned(actor.userId, id),
      pushDeviceAuditSnapshot,
    );
    await this.devices.remove(actor.userId, id);
  }

  @Post('devices/:id/test')
  @HttpCode(200)
  @RateLimit('notifications-push-test')
  @ApiOperation({
    summary: 'Enviar un aviso de prueba a un equipo',
    description:
      'Envía un aviso de prueba (contenido fijo) a un equipo propio. 409 si el canal está desactivado, 410 si el servicio de push dice que la suscripción ya no existe (el equipo se da de baja), 429 por exceso de pruebas y 502 si el servicio de push falló.',
  })
  async test(
    @CurrentActor() actor: TenantActor,
    @Param('id', ParseUuidLowercasePipe) id: string,
  ): Promise<{ sent: true }> {
    if (!this.config.enabled) {
      throw new ConflictException(PUSH_DISABLED_MESSAGE);
    }
    await this.devices.findOwned(actor.userId, id);
    // `findDeliverableDevices` aplica la regla de usuario activo (sin acotar
    // por condominio: la prueba es del equipo, no de un hecho).
    const deliverable = (
      await this.devices.findDeliverableDevices(actor.userId, null)
    ).find((device) => device.id === id);
    if (!deliverable) {
      throw new GoneException(
        'Este equipo ya no puede recibir avisos. Vuelve a activarlos desde él.',
      );
    }
    const outcome = await this.dispatcher.sendTest(actor.userId, deliverable);
    switch (outcome) {
      case 'sent':
        return { sent: true };
      case 'device-expired':
        throw new GoneException(
          'El equipo ya no está suscrito. Vuelve a activar los avisos desde él.',
        );
      case 'rate-limited':
        throw new HttpException(
          'Demasiados avisos en el último minuto. Espera un momento.',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      case 'disabled':
        throw new ConflictException(PUSH_DISABLED_MESSAGE);
      case 'failed':
        throw new HttpException(
          'El servicio de avisos del navegador no respondió. Inténtalo de nuevo.',
          HttpStatus.BAD_GATEWAY,
        );
    }
  }
}

/**
 * Baja de un equipo SIN sesión (`POST /notifications/push/devices/release`),
 * por prueba de posesión: solo da de baja si `p256dh` y `auth` coinciden con lo
 * guardado para ese endpoint. Existe para el equipo compartido cuya sesión
 * venció: el navegador igual debe soltar su suscripción para que la persona
 * siguiente no reciba los avisos de la anterior. Va en su propio controlador
 * porque NO exige sesión; la protege el límite de tasa por IP y la prueba de
 * posesión. Responde siempre 204 (no revela si el equipo existía).
 */
@ApiTags('Avisos con la app cerrada (Web Push)')
@Controller('notifications/push')
export class PushReleaseController {
  private readonly logger = new Logger(PushReleaseController.name);

  constructor(private readonly devices: PushDevicesService) {}

  @Post('devices/release')
  @HttpCode(204)
  @RateLimit('notifications-push-release')
  @ApiOperation({
    summary: 'Dar de baja un equipo sin sesión (prueba de posesión)',
    description:
      'Cuerpo = `PushSubscription.toJSON()`. Da de baja el equipo solo si las claves coinciden; en cualquier otro caso no hace nada y responde igual (204). 400 si el cuerpo no es una suscripción válida; 429 por exceso.',
  })
  async release(@Body() dto: RegisterPushDeviceDto): Promise<void> {
    const released = await this.devices.releaseByPossession({
      endpoint: dto.endpoint,
      p256dh: dto.keys.p256dh,
      auth: dto.keys.auth,
    });
    if (released) {
      this.logger.log(
        'Equipo de avisos dado de baja por prueba de posesión (sin sesión)',
      );
    }
  }
}
