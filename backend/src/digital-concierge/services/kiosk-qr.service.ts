import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AuditService } from '../../audit/audit.service';
import {
  AuditAction,
  AuditModule,
} from '../../audit/entities/audit-log.entity';
import { HubGateway } from '../../hub/hub.gateway';
import { errorMessage } from '../../common/utils/error-message.util';
import { NotificationsService } from '../../notifications/notifications.service';
import { UsersService } from '../../users/users.service';
import {
  VisitStatus,
  VisitType,
  type Visit,
} from '../../visits/entities/visit.entity';
import { VisitEntryAlreadyRegisteredException } from '../../visits/visit-entry-already-registered.exception';
import { hasActiveVisitHost } from '../../visits/visit-host';
import { QR_VALID } from '../../visits/visit-state-machine';
import { isShortCode, normalizeShortCode } from '../../visits/visit-short-code';
import { VisitsService } from '../../visits/visits.service';
import {
  VirtualKioskLimiter,
  type VirtualRedeemThrottle,
} from '../virtual-access/virtual-kiosk-limiter';
import {
  KIOSK_TYPED_MAX_FAILURES,
  KioskTypedCodeLimiter,
} from './kiosk-typed-code-limiter';
import type {
  RedeemQrDenialReason,
  RedeemQrSource,
  RedeemQrResponse,
} from '../dto/redeem-qr.dto';

/**
 * Quien canjea: un hub (kiosko) ya autenticado y validado como `web-kiosk`, o,
 * con `virtual`, el celular de un visitante (hub `virtual-kiosk` + sesión de
 * visitante). Los celulares comparten el `hubId` del condominio, por eso los
 * límites de la vía virtual cuentan por IP y por condominio, no por hub.
 */
export interface KioskRedeemer {
  hubId: string;
  organizationId: string;
  virtual?: {
    /** Identifica la sesión de ESTE celular (para la fase de voz: una llamada activa por celular). */
    visitorId: string;
    /** IP del cliente (`req.ip`, respeta `TRUST_PROXY`). */
    clientIp: string | undefined;
  };
}

const DOOR_NOT_ORDERED_TITLE = 'Visita con QR sin apertura automática';
const DOOR_NOT_ORDERED_MESSAGE =
  'Una visita usó su código QR en el kiosco y su ingreso quedó registrado, pero el portón no recibió la orden de abrir. Ábrelo a mano.';

const TYPED_PAUSE_TITLE = 'Códigos fallidos en el kiosco';
const TYPED_PAUSE_MESSAGE = `Alguien probó ${KIOSK_TYPED_MAX_FAILURES} códigos de visita inválidos seguidos en el kiosco. Se pausó el ingreso por código escrito por un minuto (el código QR sigue funcionando). Revisa el kiosco.`;

const VIRTUAL_FAILURES_TITLE = 'Códigos fallidos en el acceso virtual';
const VIRTUAL_FAILURES_MESSAGE =
  'Se registraron muchos códigos de visita inválidos desde celulares en el acceso virtual (QR impreso) en los últimos minutos. Los celulares que fallan varias veces seguidas quedan en pausa por un minuto; los demás siguen pudiendo ingresar su código. Si no lo esperabas, revisa el acceso y considera rotar el QR.';

const VIRTUAL_FUSE_TITLE = 'Ingreso por código limitado en el acceso virtual';
const VIRTUAL_FUSE_MESSAGE =
  'Hubo tantos códigos de visita inválidos desde celulares en el acceso virtual (QR impreso) que el ingreso por código quedó limitado por momentos: algunos visitantes pueden recibir "demasiados intentos" durante un minuto. El kiosco y el citófono no cambian. Si no lo esperabas, revisa el acceso y considera rotar el QR.';

/** Pausa que se informa cuando el fusible por condominio rechaza un canje. */
const VIRTUAL_FUSE_RETRY_SECONDS = 60;

/** Contexto de un canje: el `source` es solo informativo (lo declara el cliente). */
interface RedeemAttempt {
  source: RedeemQrSource;
  /**
   * El valor tiene forma de código corto: la respuesta de rechazo es genérica
   * (`invalid`) para no servir de oráculo; el motivo real solo va a la auditoría.
   */
  concealReason: boolean;
}

/** Motivos de rechazo de un canje evaluado (sin la pausa del código escrito). */
type StandardDenialReason = Exclude<RedeemQrDenialReason, 'too_many_attempts'>;

/**
 * Canje del QR de una visita desde el kiosko (apertura DETERMINISTA, sin el
 * agente). Cadena: `validateAccess` → anfitrión activo → `checkIn` (único
 * escritor atómico) → `hub:door_open` SOLO si el check-in tuvo éxito.
 *
 * Aislamiento: `validateAccess`/`findByQRCode` ya filtran por el
 * `tenantContext` del hub; además se exige `visit.organizationId` igual al del
 * kiosko y se pasa el scope explícito a `checkIn` (defensa en profundidad).
 * Replay: un QR estático ya canjeado deja la visita ACTIVE, y `checkIn` lanza
 * `VisitEntryAlreadyRegisteredException` → `already_inside`.
 *
 * Nada de lo que devuelve incluye PII, y el `qrCode` nunca se registra.
 */
@Injectable()
export class KioskQrService {
  private readonly logger = new Logger(KioskQrService.name);

  constructor(
    private readonly visitsService: VisitsService,
    private readonly usersService: UsersService,
    private readonly hubGateway: HubGateway,
    private readonly notificationsService: NotificationsService,
    private readonly auditService: AuditService,
    private readonly typedCodeLimiter: KioskTypedCodeLimiter,
    private readonly virtualLimiter: VirtualKioskLimiter,
  ) {}

  /**
   * Canjea un código. La pausa por fallos seguidos (ver `KioskTypedCodeLimiter`)
   * la decide el SERVIDOR por la FORMA del valor: si, normalizado, parece un
   * código corto (8 símbolos), cuenta y respeta la pausa sin importar `source`
   * (el cliente lo controla). En el kiosko físico un QR real de 32 caracteres
   * nunca se pausa; por la vía virtual la pausa por IP cuenta cualquier forma. Con
   * forma de código corto el rechazo es siempre `invalid` (salvo
   * `already_inside` y `too_many_attempts`); el motivo real queda en la auditoría.
   */
  async redeem(
    kiosk: KioskRedeemer,
    qrCode: string,
    source: RedeemQrSource = 'camera',
  ): Promise<RedeemQrResponse> {
    const shortShape = isShortCode(normalizeShortCode(qrCode));
    const attempt: RedeemAttempt = { source, concealReason: shortShape };
    if (kiosk.virtual) {
      return this.redeemVirtual(kiosk, kiosk.virtual, qrCode, attempt);
    }
    if (!shortShape) {
      return this.attemptRedeem(kiosk, qrCode, attempt);
    }

    const remaining = this.typedCodeLimiter.retryAfterSeconds(kiosk.hubId);
    if (remaining > 0) {
      // En pausa: ni se mira el código (no se puede probar durante la pausa).
      this.logger.log(
        `Canje de QR en kiosko ${kiosk.hubId}: código corto en pausa (${remaining}s)`,
      );
      await this.audit(kiosk, undefined, 'denied', source, 'too_many_attempts');
      return {
        status: 'denied',
        reason: 'too_many_attempts',
        retryAfterSeconds: remaining,
      };
    }

    const result = await this.attemptRedeem(kiosk, qrCode, attempt);
    if (result.status === 'granted') {
      this.typedCodeLimiter.recordSuccess(kiosk.hubId);
      return result;
    }

    const outcome = this.typedCodeLimiter.recordFailure(kiosk.hubId);
    if (!outcome.paused) {
      return result;
    }
    this.logger.warn(
      `Kiosko ${kiosk.hubId}: ${KIOSK_TYPED_MAX_FAILURES} códigos cortos fallidos seguidos; pausa de ${outcome.retryAfterSeconds}s`,
    );
    // A lo más una alerta cada 15 min por kiosko (fatiga de alertas).
    if (this.typedCodeLimiter.claimPauseAlert(kiosk.hubId)) {
      await this.alertGateStaff(kiosk, 'kiosk.codes-blocked', {
        title: TYPED_PAUSE_TITLE,
        message: TYPED_PAUSE_MESSAGE,
        data: { hubId: kiosk.hubId },
      });
    }
    return {
      status: 'denied',
      reason: 'too_many_attempts',
      retryAfterSeconds: outcome.retryAfterSeconds,
    };
  }

  /**
   * Canje desde el celular de un visitante (kiosco virtual). Misma cadena que
   * el kiosko (`attemptRedeem`) con límites propios (`VirtualKioskLimiter`),
   * en este orden:
   *  1. Pausa por `hubId + IP` (5 fallos seguidos -> 60 s), para cualquier
   *     forma de código (corto o `qrCode` largo); nunca pausa a otras IP y una
   *     IP en pausa no consume el fusible.
   *  2. Fusible por condominio: cuenta solo canjes FALLIDOS; saturado, deja
   *     pasar a las IP sin fallos hasta una reserva por minuto.
   *  3. Un fallo cuenta para la alerta a portería POR CONDOMINIO (una por
   *     ventana).
   * Los rechazos de la pausa y del fusible no se auditan uno a uno: una fila
   * por ventana, condominio y tipo. Acepta código corto o `qrCode` (misma
   * credencial); las respuestas son las mismas genéricas de siempre (sin
   * oráculo).
   */
  private async redeemVirtual(
    kiosk: KioskRedeemer,
    visitor: NonNullable<KioskRedeemer['virtual']>,
    qrCode: string,
    attempt: RedeemAttempt,
  ): Promise<RedeemQrResponse> {
    const { hubId, organizationId } = kiosk;

    const remaining = this.virtualLimiter.typedRetryAfterSeconds(
      hubId,
      visitor.clientIp,
    );
    if (remaining > 0) {
      await this.noteVirtualThrottle(kiosk, 'pause', attempt);
      return {
        status: 'denied',
        reason: 'too_many_attempts',
        retryAfterSeconds: remaining,
      };
    }

    if (!this.virtualLimiter.allowRedeem(organizationId, visitor.clientIp)) {
      await this.noteVirtualThrottle(kiosk, 'fuse', attempt);
      return {
        status: 'denied',
        reason: 'too_many_attempts',
        retryAfterSeconds: VIRTUAL_FUSE_RETRY_SECONDS,
      };
    }

    const result = await this.attemptRedeem(kiosk, qrCode, attempt);
    if (result.status === 'granted') {
      this.virtualLimiter.recordTypedSuccess(hubId, visitor.clientIp);
      return result;
    }

    // `already_inside` es un reintento legítimo del mismo visitante, no un código inválido.
    if (result.reason === 'already_inside') {
      return result;
    }

    this.virtualLimiter.recordRedeemFailure(organizationId, visitor.clientIp);
    const { retryAfterSeconds } = this.virtualLimiter.recordTypedFailure(
      hubId,
      visitor.clientIp,
    );
    if (this.virtualLimiter.recordFailureAndShouldAlert(organizationId)) {
      this.logger.warn(
        `Condominio ${organizationId}: umbral de códigos fallidos por la vía virtual superado; se avisa a portería`,
      );
      await this.alertGateStaff(kiosk, 'kiosk.codes-blocked', {
        title: VIRTUAL_FAILURES_TITLE,
        message: VIRTUAL_FAILURES_MESSAGE,
        data: { hubId },
      });
    }
    if (retryAfterSeconds > 0) {
      return {
        status: 'denied',
        reason: 'too_many_attempts',
        retryAfterSeconds,
      };
    }
    return result;
  }

  /**
   * A virtual redeem refused by the pause or by the fuse, without looking at
   * the code. At most ONE log line and ONE audit row per window, condominium
   * and kind (plus one alert to the gate staff when it is the fuse): the audit
   * table must not grow on demand from the internet.
   */
  private async noteVirtualThrottle(
    kiosk: KioskRedeemer,
    kind: VirtualRedeemThrottle,
    attempt: RedeemAttempt,
  ): Promise<void> {
    if (!this.virtualLimiter.claimThrottleNotice(kiosk.organizationId, kind)) {
      return;
    }
    this.logger.warn(
      `Canje virtual del condominio ${kiosk.organizationId}: rechazos por ${kind === 'fuse' ? 'fusible por minuto' : 'pausa por IP'} (un registro por ventana)`,
    );
    await this.audit(
      kiosk,
      undefined,
      'denied',
      attempt.source,
      'too_many_attempts',
    );
    if (kind === 'fuse') {
      await this.alertGateStaff(kiosk, 'kiosk.codes-blocked', {
        title: VIRTUAL_FUSE_TITLE,
        message: VIRTUAL_FUSE_MESSAGE,
        data: { hubId: kiosk.hubId },
      });
    }
  }

  private async attemptRedeem(
    kiosk: KioskRedeemer,
    qrCode: string,
    attempt: RedeemAttempt,
  ): Promise<RedeemQrResponse> {
    const { organizationId } = kiosk;

    const validation = await this.visitsService.validateAccess(qrCode, 'qr');
    const visit = validation.visit;

    // Otro condominio se trata como inexistente (sin revelar que existe).
    if (visit && visit.organizationId !== organizationId) {
      return this.deny(kiosk, null, 'invalid', attempt);
    }
    if (!validation.valid || !visit) {
      return this.deny(kiosk, visit ?? null, this.reasonOf(visit), attempt);
    }

    if (!(await hasActiveVisitHost(visit, organizationId, this.usersService))) {
      return this.deny(kiosk, visit, 'host_inactive', attempt);
    }

    // Solo la PRIMERA entrada: un QR estático fotografiado no debe permitir
    // reingresar (ni abrir el portón vehicular a pie) cada vez que la visita
    // vuelve a READY_FOR_REENTRY tras una salida. Los reingresos los resuelve
    // el LPR o la llamada con aprobación del residente. Riesgo residual: un QR
    // fotografiado ANTES de la primera entrada; se mitiga con el aviso al
    // anfitrión (canal kiosco). QR rotativo = Fase 6. La visita peatonal queda
    // ACTIVE hasta un checkOut manual.
    if (visit.status !== VisitStatus.PENDING || visit.usedCount > 0) {
      return this.deny(kiosk, visit, 'no_uses_left', attempt);
    }

    try {
      // `onlyFromStatus` repite la guarda dentro de checkIn, sobre el mismo
      // estado que condiciona su UPDATE atómico (si cambió por carrera -> 409).
      await this.visitsService.checkIn(
        visit.id,
        { organizationId },
        {
          channel: kiosk.virtual ? 'virtual-kiosk' : 'kiosk',
          onlyFromStatus: VisitStatus.PENDING,
        },
      );
    } catch (error) {
      if (error instanceof VisitEntryAlreadyRegisteredException) {
        return this.deny(kiosk, visit, 'already_inside', attempt);
      }
      // Carrera con otra request que movió la visita (estado/ventana): se
      // deniega sin abrir. Cualquier otro error es un fallo real (500).
      if (
        error instanceof ConflictException ||
        error instanceof BadRequestException
      ) {
        return this.deny(kiosk, visit, 'invalid', attempt);
      }
      throw error;
    }

    const access =
      visit.type === VisitType.VEHICULAR ? 'vehicular' : 'pedestrian';
    const commandId = randomUUID();
    const doorOpened = this.openDoor(kiosk, visit, access, commandId);
    if (!doorOpened) {
      // Portería necesita saber a qué casa va el visitante (solo dentro de Vigilia).
      const unit = await this.visitsService.unitIdentifierOfUser(
        visit.host?.id ?? null,
      );
      await this.alertGateStaff(kiosk, 'gate.not-opened', {
        title: DOOR_NOT_ORDERED_TITLE,
        message: unit
          ? `${DOOR_NOT_ORDERED_MESSAGE} Unidad ${unit}.`
          : DOOR_NOT_ORDERED_MESSAGE,
        data: {
          visitId: visit.id,
          hubId: kiosk.hubId,
          ...(unit ? { unitIdentifier: unit } : {}),
        },
      });
    }

    this.logger.log(
      `Canje de QR en kiosko ${kiosk.hubId}: concedido (visita=${visit.id}, acceso=${access}, puerta=${doorOpened ? 'abierta' : 'NO abierta'})`,
    );
    await this.audit(
      kiosk,
      visit.id,
      'granted',
      attempt.source,
      undefined,
      doorOpened,
      commandId,
    );
    return { status: 'granted', access, doorOpened };
  }

  /**
   * Motivo de rechazo según el ESTADO de la visita, no según el texto de
   * `validateAccess` (que es un mensaje para humanos y puede cambiar).
   */
  private reasonOf(visit: Visit | undefined): StandardDenialReason {
    if (!visit) {
      return 'invalid';
    }
    if (visit.status === VisitStatus.EXPIRED) {
      return 'expired';
    }
    if (visit.status === VisitStatus.COMPLETED) {
      return 'no_uses_left';
    }
    if (!QR_VALID.includes(visit.status)) {
      return 'invalid';
    }
    const now = new Date();
    if (now < visit.validFrom) {
      return 'not_yet_valid';
    }
    if (now > visit.validUntil) {
      return 'expired';
    }
    return 'no_uses_left';
  }

  private openDoor(
    kiosk: KioskRedeemer,
    visit: Visit,
    access: 'pedestrian' | 'vehicular',
    commandId: string,
  ): boolean {
    try {
      // `hubId: null`: la orden va a los hubs físicos del condominio, nunca
      // al kiosko (que no tiene relés).
      return (
        this.hubGateway.sendDoorOpen(
          { hubId: null, organizationId: kiosk.organizationId },
          { type: access, visitId: visit.id, commandId },
        ) > 0
      );
    } catch (error) {
      this.logger.error(
        `No se pudo emitir la orden de apertura de la visita ${visit.id}: ${errorMessage(error)}`,
      );
      return false;
    }
  }

  /**
   * Alerta (best-effort) al personal de portería del condominio: ingreso
   * registrado sin apertura (`gate.not-opened`), o pausa del código escrito por
   * fallos seguidos (`kiosk.codes-blocked`).
   */
  private async alertGateStaff(
    kiosk: KioskRedeemer,
    eventKey: 'gate.not-opened' | 'kiosk.codes-blocked',
    alert: {
      title: string;
      message: string;
      data: Record<string, string>;
    },
  ): Promise<void> {
    try {
      await this.notificationsService.notify({
        eventKey,
        recipients: { organizationId: kiosk.organizationId },
        title: alert.title,
        message: alert.message,
        data: alert.data,
      });
    } catch (error) {
      this.logger.warn(
        `No se pudo avisar a portería (kiosco ${kiosk.hubId}): ${errorMessage(error)}`,
      );
    }
  }

  private async deny(
    kiosk: KioskRedeemer,
    visit: Visit | null,
    reason: StandardDenialReason,
    attempt: RedeemAttempt,
  ): Promise<RedeemQrResponse> {
    this.logger.log(
      `Canje de QR en kiosko ${kiosk.hubId}: denegado (visita=${visit?.id ?? 'n/a'}, motivo=${reason})`,
    );
    // El motivo REAL solo va a la auditoría y al log interno.
    await this.audit(kiosk, visit?.id, 'denied', attempt.source, reason);
    return {
      status: 'denied',
      reason:
        attempt.concealReason && reason !== 'already_inside'
          ? 'invalid'
          : reason,
    };
  }

  /**
   * Auditoría con actor de máquina: `AuditLog.userId` es nullable, así que el
   * kiosko queda identificado por `hubId` en `newValue` (no hay usuario). Sin
   * `qrCode`. Best-effort: un fallo de auditoría no cambia el resultado.
   */
  private async audit(
    kiosk: KioskRedeemer,
    visitId: string | undefined,
    result: 'granted' | 'denied',
    source: RedeemQrSource,
    reason?: RedeemQrDenialReason,
    doorOpened?: boolean,
    commandId?: string,
  ): Promise<void> {
    try {
      await this.auditService.log({
        module: AuditModule.DIGITAL_CONCIERGE,
        action: AuditAction.VISIT_QR_VALIDATE,
        organizationId: kiosk.organizationId,
        entityId: visitId,
        entityType: visitId ? 'Visit' : undefined,
        // Con la vía virtual, quién (sesión del celular) y desde dónde (IP; la
        // bitácora la enmascara para quien no es super administrador).
        ...(kiosk.virtual?.clientIp
          ? { metadata: { ip: kiosk.virtual.clientIp } }
          : {}),
        newValue: {
          source: kiosk.virtual ? 'virtual-kiosk' : 'kiosk',
          ...(kiosk.virtual ? { visitorId: kiosk.virtual.visitorId } : {}),
          hubId: kiosk.hubId,
          // Informativo: lo declara el cliente, no decide ninguna regla.
          redeemSource: source,
          result,
          reason,
          doorOpened,
          // Une esta fila con el `hub:door_open` que recibió el módulo.
          commandId,
        },
        description: `Canje de QR en ${kiosk.virtual ? 'kiosco virtual' : 'kiosko'}: ${result}`,
      });
    } catch (error) {
      this.logger.warn(
        `No se pudo auditar el canje de QR del kiosko ${kiosk.hubId}: ${errorMessage(error)}`,
      );
    }
  }
}
