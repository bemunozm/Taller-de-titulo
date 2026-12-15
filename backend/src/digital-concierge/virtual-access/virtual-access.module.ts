import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditModule } from '../../audit/audit.module';
import { AuthModule } from '../../auth/auth.module';
import { Hub } from '../../hub/entities/hub.entity';
import { HubModule } from '../../hub/hub.module';
import { UsersModule } from '../../users/users.module';
import { ConciergeEventRouter } from './concierge-event-router';
import { VirtualAccessController } from './virtual-access.controller';
import { VirtualAccessService } from './virtual-access.service';
import { VirtualHubStateCache } from './virtual-hub-state-cache';
import { VirtualCallLimiter } from './virtual-call-limiter';
import { VirtualKioskLimiter } from './virtual-kiosk-limiter';
import { VisitorGateway } from './visitor.gateway';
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
 *
 * Voice calls from a visitor's phone: `VisitorGateway` (socket namespace
 * `/visitor`), `ConciergeEventRouter` (delivers call events to the owner, a
 * device on `/hub` or a phone on `/visitor`) and `VirtualCallLimiter` live here.
 * `HubModule` provides `HubGateway` and the client IP resolution; it imports
 * nothing from the concierge, so there is no cycle.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([Hub]),
    HubModule,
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
    VirtualCallLimiter,
    VisitorSessionService,
    VisitorSessionGuard,
    VirtualAccessService,
    VisitorGateway,
    ConciergeEventRouter,
  ],
  exports: [
    TypeOrmModule,
    VisitorSessionGuard,
    VisitorSessionTokens,
    VirtualHubStateCache,
    VirtualKioskLimiter,
    VirtualCallLimiter,
    VisitorGateway,
    ConciergeEventRouter,
  ],
})
export class VirtualAccessModule {}
