import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditModule } from '../../audit/audit.module';
import { AuthModule } from '../../auth/auth.module';
import { Hub } from '../../hub/entities/hub.entity';
import { UsersModule } from '../../users/users.module';
import { VirtualAccessController } from './virtual-access.controller';
import { VirtualAccessService } from './virtual-access.service';
import { VirtualHubStateCache } from './virtual-hub-state-cache';
import { VirtualKioskLimiter } from './virtual-kiosk-limiter';
import { VisitorSessionController } from './visitor-session.controller';
import { VisitorSessionFailureLimiter } from './visitor-session-failure-limiter';
import { VisitorSessionGuard } from './visitor-session.guard';
import { VisitorSessionService } from './visitor-session.service';
import { VisitorSessionTokens } from './visitor-session-tokens';

/**
 * Kiosco virtual (docs/modulos/kiosco-virtual.md): identidad pública por
 * condominio + sesión corta por celular. Lo importan `DigitalConciergeModule`
 * y `AgentModule` (ambos usan `ConciergeAuthGuard`, que ahora delega en
 * `VisitorSessionGuard`); no importa a ninguno de los dos, así que no hay ciclo.
 * `UsersModule` + `AuthModule` los pide `@UseGuards(AuthGuard,
 * AuthorizationGuard)` del controlador de gestión (mismo motivo que en
 * `HubModule`).
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([Hub]),
    UsersModule,
    AuthModule,
    AuditModule,
  ],
  controllers: [VirtualAccessController, VisitorSessionController],
  providers: [
    VisitorSessionTokens,
    VirtualHubStateCache,
    VisitorSessionFailureLimiter,
    VirtualKioskLimiter,
    VisitorSessionService,
    VisitorSessionGuard,
    VirtualAccessService,
  ],
  exports: [
    TypeOrmModule,
    VisitorSessionGuard,
    VisitorSessionTokens,
    VirtualHubStateCache,
    VirtualKioskLimiter,
  ],
})
export class VirtualAccessModule {}
