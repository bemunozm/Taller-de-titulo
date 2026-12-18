import { forwardRef, Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DigitalConciergeController } from './digital-concierge.controller';
import { ConciergeResponseController } from './concierge-response.controller';
import { ConciergeDeviceController } from './concierge-device.controller';
import { KioskQrController } from './kiosk-qr.controller';
import { LiveVoiceController } from './live-voice.controller';
import { LiveVoiceConfig } from './live-voice.config';
import { LiveVoiceSessionService } from './services/live-voice-session.service';
import { LiveSessionCloser } from './services/live-session-closer';
import { LiveSidebandService } from './services/live-sideband.service';
import { LiveCallRegistry } from './services/live-call.registry';
import { VirtualCallAdmissionService } from './services/virtual-call-admission.service';
import { ResidentDecisionBus } from './services/resident-decision.bus';
import {
  createWsSidebandConnection,
  SIDEBAND_CONNECTION_FACTORY,
} from './services/sideband-connection';
import { DigitalConciergeService } from './services/digital-concierge.service';
import { RealtimeVoiceTokenService } from './services/realtime-voice-token.service';
import { KioskQrService } from './services/kiosk-qr.service';
import { KioskTypedCodeLimiter } from './services/kiosk-typed-code-limiter';
import { ConciergeSession } from './entities/concierge-session.entity';
import { UsersModule } from '../users/users.module';
import { FamiliesModule } from '../families/families.module';
import { VisitsModule } from '../visits/visits.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { SmsService } from '../common/services/sms.service';
import { QRCodeService } from '../common/services/qrcode.service';
import { MailModule } from '../mail/mail.module';
import { HubModule } from '../hub/hub.module';
import { AuthModule } from '../auth/auth.module';
import { AgentModule } from '../agent/agent.module';
import { AuditModule } from '../audit/audit.module';
import { ConciergeAuthGuard } from './guards/concierge-auth.guard';
import { VirtualAccessModule } from './virtual-access/virtual-access.module';
import { DirectCallController } from './direct-call/direct-call.controller';
import { DirectCallService } from './direct-call/direct-call.service';
import { DirectCallSignalingService } from './direct-call/direct-call-signaling.service';
import { DirectCallStateModule } from './direct-call/direct-call-state.module';
import { EntranceCamerasController } from './entrance-cameras/entrance-cameras.controller';
import { EntranceCamerasService } from './entrance-cameras/entrance-cameras.service';
import { Hub } from '../hub/entities/hub.entity';
import { Camera } from '../cameras/entities/camera.entity';
import { StreamsModule } from '../streams/streams.module';

/**
 * `forwardRef(() => AgentModule)` (Fase 1, Bloque A2b —
 * docs/modulos/agente-cerebro.md §10.2 paso 4): `DigitalConciergeController`
 * ahora despacha `execute-tool` por el catálogo (`ToolDispatcherService` +
 * `ToolRegistryService` + `AuthorizedContextFactory`, exportados por
 * `AgentModule`) en vez del `switch` legacy. `AgentModule`, a su vez, importa
 * ESTE módulo (también con `forwardRef`) porque sus tools nuevas
 * (guardar_datos_visitante, notificar_residente, reenviar_notificacion,
 * finalizar_llamada) inyectan `DigitalConciergeService`. Ver el docstring de
 * `AgentModule` para el detalle de por qué `forwardRef` es seguro acá (ciclo
 * de MÓDULOS, no de providers).
 */
@Module({
  imports: [
    // Hub + Camera: entrance cameras of a kiosk (direct call video).
    TypeOrmModule.forFeature([ConciergeSession, Hub, Camera]),
    UsersModule,
    FamiliesModule,
    VisitsModule,
    NotificationsModule,
    MailModule, // Necesario para SmsService (correo del QR de visita)
    HubModule, // Añadido HubModule — también provee HubAuthGuard
    AuditModule, // Canje de QR del kiosko: auditoría con actor de máquina
    AuthModule, // Fase 1, Bloque A1 — provee AuthGuard para ConciergeAuthGuard
    VirtualAccessModule, // Kiosco virtual: VisitorSessionGuard, límites, socket `/visitor` y router de eventos
    HttpModule, // Direct call: WHIP/WHEP forward to MediaMTX
    DirectCallStateModule, // Direct call: in-memory registry (also read by MediaMTX auth)
    StreamsModule, // Direct call: entrance cameras over the same WHEP forward as the camera wall
    forwardRef(() => AgentModule),
  ],
  // Fase 4 · P4: `/respond` (solo humano, AuthGuard) y `/device` (solo
  // HubAuthGuard) viven en controladores propios bajo el mismo prefijo.
  controllers: [
    DigitalConciergeController,
    ConciergeResponseController,
    ConciergeDeviceController,
    KioskQrController, // canje de QR: kiosko (HubAuthGuard) o visitante (VisitorSessionGuard)
    LiveVoiceController, // voz Live del kiosko (SDP + sideband)
    DirectCallController, // llamada directa visitante-residente (MediaMTX)
    EntranceCamerasController, // cámaras de la entrada de cada kiosco (administrador)
  ],
  providers: [
    DigitalConciergeService,
    EntranceCamerasService,
    RealtimeVoiceTokenService,
    KioskQrService,
    KioskTypedCodeLimiter,
    SmsService,
    QRCodeService,
    ConciergeAuthGuard,
    // Voz Live del kiosko (docs/modulos/kiosco-voz-gpt-live.md)
    LiveVoiceConfig,
    LiveVoiceSessionService,
    LiveSidebandService,
    LiveSessionCloser,
    // Visitor calls (virtual kiosk): database caps, house pinning, audit and alerts.
    VirtualCallAdmissionService,
    // SINGLETONS (sin deps request-scoped): estado y suscripciones compartidos
    // entre las instancias por-request de DigitalConciergeService y
    // LiveSidebandService. Ver sus docstrings.
    ResidentDecisionBus,
    LiveCallRegistry,
    // Direct visitor-resident call: lifecycle (timers, decisions, revocations)
    // and the WHIP/WHEP forward. Singletons too.
    DirectCallService,
    DirectCallSignalingService,
    {
      provide: SIDEBAND_CONNECTION_FACTORY,
      useValue: createWsSidebandConnection,
    },
  ],
  exports: [DigitalConciergeService, RealtimeVoiceTokenService],
})
export class DigitalConciergeModule {}
