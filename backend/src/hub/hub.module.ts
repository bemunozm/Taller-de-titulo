import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConfigModule } from '@nestjs/config';
import { HubGateway } from './hub.gateway';
import { Hub } from './entities/hub.entity';
import { HubAuthGuard } from './guards/hub-auth.guard';
import { HubAuthFailureLimiter } from './hub-auth-failure-limiter';
import { HubCredentialCache } from './hub-credential-cache';
import { HubController } from './hub.controller';
import { HubsService } from './hub.service';
import { AccessControlController } from './access-control.controller';
import { HubFirmwareController } from './hub-firmware.controller';
import { HubFirmwareService } from './hub-firmware.service';
import { DoorOpenAuditor } from './door-open-auditor';
import { HubEventAuditor } from './hub-event-auditor';
import { GateModuleMonitor } from './gate-module-monitor.service';
import { AccessPointStatusService } from './access-point-status.service';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { GateSafetyModule } from '../gate-safety/gate-safety.module';
import { UsersModule } from '../users/users.module';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([Hub]),
    ConfigModule,
    // Fase 1, Bloque A1.1 — provee AuthGuard/AuthorizationGuard para
    // HubController (`@UseGuards(AuthGuard, AuthorizationGuard)` por
    // referencia de clase, provisioning humano con RBAC — sin relación con
    // HubAuthGuard, que son credenciales de máquina del hub físico). Se
    // importa `UsersModule` explícitamente además de `AuthModule` porque
    // `AuthGuard` depende de `UserRepository`: mismo patrón exacto que
    // `OnboardingModule` (también usa `@UseGuards(AuthGuard,
    // AuthorizationGuard)` por clase) — sin este import directo, Nest no
    // resuelve `UserRepository` en el contexto de este módulo
    // (UnknownDependenciesException) aunque `AuthModule` ya la declare.
    UsersModule,
    AuthModule,
    // `DoorOpenAuditor`: auditoría de toda apertura física (`audit_logs`).
    AuditModule,
    // Estado del interlock para anotarlo en la apertura manual (no la retiene).
    GateSafetyModule,
    // Aviso de apertura manual y del módulo sin conexión (`gate.manual-open`, `gate-module.offline`).
    NotificationsModule,
  ],
  // `HubFirmwareController` (credenciales de máquina) aparte de `HubController`
  // (sesión humana + RBAC). Las rutas no se solapan (`hubs/firmware/:file`).
  controllers: [HubController, HubFirmwareController, AccessControlController],
  // Fase 4 · P4.B (D9, cyber N1): `HubAuthFailureLimiter` y
  // `HubCredentialCache` son UNA instancia compartida por `HubAuthGuard`
  // (HTTP) y el middleware de `HubGateway` (WebSocket); `disconnectHub`
  // invalida el caché que usan ambos.
  providers: [
    HubGateway,
    HubAuthGuard,
    HubsService,
    HubFirmwareService,
    HubAuthFailureLimiter,
    HubCredentialCache,
    DoorOpenAuditor,
    HubEventAuditor,
    GateModuleMonitor,
    AccessPointStatusService,
  ],
  // Re-exporta `TypeOrmModule` (no solo `HubAuthGuard`): otros módulos que
  // usan `@UseGuards(HubAuthGuard)` por referencia de clase (p.ej.
  // UnitsController en GET /units/ai-enabled) necesitan que `HubRepository`
  // (registrado acá vía `TypeOrmModule.forFeature([Hub])`) también sea
  // visible en su propio contexto — mismo motivo por el que HubModule mismo
  // necesitó importar `UsersModule` directamente para `AuthGuard`. Por la
  // misma razón se exportan `HubAuthFailureLimiter` y `HubCredentialCache`
  // (dependencias del guard).
  exports: [
    TypeOrmModule,
    HubGateway,
    HubAuthGuard,
    HubsService,
    HubAuthFailureLimiter,
    HubCredentialCache,
    DoorOpenAuditor,
    AccessPointStatusService,
  ],
})
export class HubModule {}
