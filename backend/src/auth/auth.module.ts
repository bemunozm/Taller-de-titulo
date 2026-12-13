import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConfigModule } from '@nestjs/config';
import { ThrottlerModule } from '@nestjs/throttler';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { EmailChangeService } from './email-change.service';
import { AccountAttemptsService } from './account-attempts.service';
import { UsersModule } from 'src/users/users.module';
import { User } from 'src/users/entities/user.entity';
import { AuthorizationGuard } from './guards/authorization.guard';
import { AuthGuard } from './auth.guard';
import { MailModule } from '../mail/mail.module';
import { THROTTLER_MODULE_OPTIONS } from '../common/rate-limit/rate-limit.policies';
import { DataExportService } from '../privacy/data-export.service';
import { Vehicle } from '../vehicles/entities/vehicle.entity';
import { Visit } from '../visits/entities/visit.entity';
import { Notification } from '../notifications/entities/notification.entity';

@Module({
  imports: [
    forwardRef(() => UsersModule),
    ConfigModule,
    // Vehicle/Visit/Notification: exportación del titular (Fase 4 · P7.R,
    // `GET /auth/me/data-export`, DataExportService).
    TypeOrmModule.forFeature([User, Vehicle, Visit, Notification]),
    // Fase 4 · P4.B (D9): UN solo throttler (`default`). Cada ruta elige su
    // límite con `@RateLimit('<política>')` (common/rate-limit/), que aplica
    // `VigiliaThrottlerGuard` (contador por hub, usuario o IP) a nivel de
    // método. Antes había dos throttlers nombrados y `ThrottlerGuard` aplicaba
    // ambos a cada ruta: `execute-tool` quedaba en 20/min en vez de 60.
    // `ThrottlerModule` es `@Global()`: registrarlo acá alcanza para todos los
    // módulos. Sin `APP_GUARD`: un guard global correría antes de la
    // autenticación. better-auth limita su `/sign-in/email` aparte
    // (`rateLimit.customRules`, better-auth.ts).
    ThrottlerModule.forRoot(THROTTLER_MODULE_OPTIONS),
    // Correo: avisos de seguridad (contraseña cambiada, descarga de datos).
    MailModule,
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    EmailChangeService,
    AccountAttemptsService,
    AuthorizationGuard,
    AuthGuard,
    DataExportService,
  ],
  // AuthGuard: Fase 1, Bloque A1 — se exporta explícitamente para que
  // `ConciergeAuthGuard` (digital-concierge) pueda inyectarlo por
  // constructor y componerlo con `HubAuthGuard` (OR de transporte: hub O
  // sesión humana). Antes solo se usaba vía `@UseGuards(AuthGuard)` (21
  // usos, instanciación ad-hoc de Nest para guards referenciados por clase);
  // exportarlo no cambia ese comportamiento existente, solo lo formaliza
  // como provider inyectable para consumidores nuevos.
  exports: [AuthorizationGuard, AuthGuard],
})
export class AuthModule {}
