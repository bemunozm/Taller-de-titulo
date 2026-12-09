import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BetterAuthSessionResolver } from '../auth/better-auth-session.resolver';
import { User } from '../users/entities/user.entity';
import { NotificationPreference } from './entities/notification-preference.entity';
import { NotificationSettings } from './entities/notification-settings.entity';
import { Notification } from './entities/notification.entity';
import { PushDevice } from './entities/push-device.entity';
import { NotificationsController } from './notifications.controller';
import { NotificationsGateway } from './notifications.gateway';
import { NotificationsQueryService } from './notifications-query.service';
import { NotificationsService } from './notifications.service';
import { NotificationPreferencesService } from './preferences/notification-preferences.service';
import { PushConfigService } from './push/push-config.service';
import { PushDevicesService } from './push/push-devices.service';
import { PushDispatcher } from './push/push-dispatcher.service';
import { PushController, PushReleaseController } from './push/push.controller';
import { LibWebPushClient, WebPushClient } from './push/web-push.client';
import { RecipientResolver } from './recipients/recipient-resolver.service';
import { UserNamesLookup } from './user-names.lookup';

/**
 * Avisos de Vigilia: tubería única de entrega (`NotificationsService.notify`),
 * preferencias por usuario, centro de avisos y avisos con la app cerrada (Web
 * Push). Ver `README.md` de esta carpeta.
 *
 * Todos los proveedores son SINGLETON (en particular `PushDevicesService`, que
 * tiene un `@Cron`: un provider con dependencias request-scoped lo perdería en
 * silencio).
 */
@Module({
  imports: [
    // User: repositorio de `BetterAuthSessionResolver` (identidad del socket) y
    // de `AuthGuard`/`AuthorizationGuard` de los controllers.
    TypeOrmModule.forFeature([
      Notification,
      NotificationPreference,
      NotificationSettings,
      PushDevice,
      User,
    ]),
  ],
  controllers: [NotificationsController, PushController, PushReleaseController],
  providers: [
    NotificationsGateway,
    NotificationsService,
    NotificationsQueryService,
    NotificationPreferencesService,
    RecipientResolver,
    UserNamesLookup,
    PushConfigService,
    PushDevicesService,
    PushDispatcher,
    LibWebPushClient,
    { provide: WebPushClient, useExisting: LibWebPushClient },
    BetterAuthSessionResolver,
  ],
  exports: [NotificationsGateway, NotificationsService],
})
export class NotificationsModule {}
