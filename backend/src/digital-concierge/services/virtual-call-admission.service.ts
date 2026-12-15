import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { AuditService } from '../../audit/audit.service';
import {
  AuditAction,
  AuditModule,
} from '../../audit/entities/audit-log.entity';
import { errorMessage } from '../../common/utils/error-message.util';
import { startOfZonedDay } from '../../dashboard/metrics/metrics-time';
import { FamiliesService } from '../../families/families.service';
import { NotificationsService } from '../../notifications/notifications.service';
import {
  LIVE_VOICE_ERROR_CODES,
  type LiveVoiceErrorCode,
  type LiveVoiceErrorResponseDto,
} from '../dto/live-voice.dto';
import { VIRTUAL_KIOSK_SESSION_SOURCE } from '../entities/concierge-session.entity';
import { VirtualCallLimiter } from '../virtual-access/virtual-call-limiter';
import {
  VIRTUAL_CALL_DAILY_CAP_PER_ORG,
  VIRTUAL_CALL_DAILY_LIMIT_MESSAGE,
  VIRTUAL_CALL_DAY_TIME_ZONE,
  VIRTUAL_CALL_DEVICE_BUSY_MESSAGE,
  VIRTUAL_CALL_HOUSE_UNAVAILABLE_MESSAGE,
  VIRTUAL_CALL_HOUSE_WINDOW_MS,
  VIRTUAL_CALL_LINE_BUSY_MESSAGE,
  VIRTUAL_CALL_MAX_PER_HOUSE,
  VIRTUAL_CALL_TOO_MANY_MESSAGE,
} from '../virtual-access/virtual-call-limits';
import { DigitalConciergeService } from './digital-concierge.service';

/** A visitor's phone asking to start a voice call (identity from `VisitorSessionGuard`). */
export interface VirtualCallRequest {
  hubId: string;
  organizationId: string;
  visitorId: string;
  /** House number from the validated body. */
  houseNumber: string;
  clientIp: string | undefined;
}

/**
 * What an admitted call is pinned to. With an ambiguous house number
 * `targetFamilyId` and `destinationHouse` are `null` and
 * `targetFamilyCandidates` lists the families the call may be pinned to later.
 */
export interface VirtualCallAdmission {
  targetFamilyId: string | null;
  destinationHouse: string | null;
  targetFamilyCandidates: string[] | null;
}

/** Why a visitor call was rejected (internal: audit and log only). */
export type VirtualCallRejection =
  | 'device_busy'
  | 'too_many_calls'
  | 'line_busy'
  | 'daily_limit'
  | 'house_unknown'
  | 'house_without_residents'
  | 'house_call_cap';

interface RejectionResponse {
  status: HttpStatus;
  code: LiveVoiceErrorCode;
  message: string;
}

const HOUSE_UNAVAILABLE: RejectionResponse = {
  status: HttpStatus.CONFLICT,
  code: LIVE_VOICE_ERROR_CODES.HOUSE_UNAVAILABLE,
  message: VIRTUAL_CALL_HOUSE_UNAVAILABLE_MESSAGE,
};

/**
 * What the client sees for each rejection. The three house reasons share ONE
 * response (same status, code and message): the answer cannot be used to tell
 * which houses exist.
 */
const REJECTION_RESPONSES: Record<VirtualCallRejection, RejectionResponse> = {
  device_busy: {
    status: HttpStatus.CONFLICT,
    code: LIVE_VOICE_ERROR_CODES.CALL_ALREADY_ACTIVE,
    message: VIRTUAL_CALL_DEVICE_BUSY_MESSAGE,
  },
  too_many_calls: {
    status: HttpStatus.TOO_MANY_REQUESTS,
    code: LIVE_VOICE_ERROR_CODES.TOO_MANY_CALLS,
    message: VIRTUAL_CALL_TOO_MANY_MESSAGE,
  },
  line_busy: {
    status: HttpStatus.CONFLICT,
    code: LIVE_VOICE_ERROR_CODES.LINE_BUSY,
    message: VIRTUAL_CALL_LINE_BUSY_MESSAGE,
  },
  daily_limit: {
    status: HttpStatus.TOO_MANY_REQUESTS,
    code: LIVE_VOICE_ERROR_CODES.DAILY_LIMIT_REACHED,
    message: VIRTUAL_CALL_DAILY_LIMIT_MESSAGE,
  },
  house_unknown: HOUSE_UNAVAILABLE,
  house_without_residents: HOUSE_UNAVAILABLE,
  house_call_cap: HOUSE_UNAVAILABLE,
};

/** Matches no family: keeps the per-house query running for an unknown house. */
const NO_FAMILY_ID = '00000000-0000-0000-0000-000000000000';

const DAILY_CAP_ALERT_TITLE = 'Tope diario de llamadas del acceso virtual';
const DAILY_CAP_ALERT_MESSAGE = `Se alcanzó el máximo de ${VIRTUAL_CALL_DAILY_CAP_PER_ORG} llamadas diarias desde celulares en el acceso virtual (QR impreso). Hasta mañana no se aceptan más llamadas por esa vía; el canje de códigos y el kiosco no cambian. Si no lo esperabas, considera rotar el QR.`;
const REJECTIONS_ALERT_TITLE = 'Llamadas rechazadas en el acceso virtual';
const REJECTIONS_ALERT_MESSAGE =
  'Se rechazaron muchas llamadas desde celulares en el acceso virtual (QR impreso) en los últimos minutos (línea ocupada, casas no disponibles o tope diario). Las conexiones que insisten quedan sin poder llamar por unos minutos; el resto sigue pudiendo hacerlo. Si no lo esperabas, revisa el acceso y considera rotar el QR.';

export function virtualCallRejectionError(
  reason: VirtualCallRejection,
): HttpException {
  const { status, code, message } = REJECTION_RESPONSES[reason];
  const body: LiveVoiceErrorResponseDto = { statusCode: status, message, code };
  return new HttpException(body, status);
}

/**
 * Admission of a voice call placed from a visitor's phone (virtual kiosk,
 * docs/modulos/kiosco-virtual.md): the caps that need the database and the
 * house the call is pinned to, plus the per-IP limits (`VirtualCallLimiter`).
 * The concurrency slots live in `LiveCallRegistry`.
 *
 *  - Per client IP, two separate counters: calls actually started and rejected
 *    attempts. A rejected attempt (e.g. a mistyped house) does NOT use up a
 *    call start; an IP over either limit gets `too_many_calls` before any
 *    house is looked up.

 *  - Daily cap per condominium, counted on `ConciergeSession` (survives
 *    restarts). Only ESTABLISHED calls count (`voiceEstablishedAt`): requests
 *    that fail before reaching the provider cannot use it up.
 *  - The house must exist, have residents and be under its cap of calls
 *    through the virtual kiosk; otherwise ONE generic answer.
 *  - Every rejection and every started call is audited (channel, `visitorId`
 *    and IP, like the virtual code redeem); the gate staff is alerted at most
 *    once per window.
 */
@Injectable()
export class VirtualCallAdmissionService {
  private readonly logger = new Logger(VirtualCallAdmissionService.name);

  constructor(
    private readonly conciergeService: DigitalConciergeService,
    private readonly familiesService: FamiliesService,
    private readonly limiter: VirtualCallLimiter,
    private readonly notificationsService: NotificationsService,
    private readonly auditService: AuditService,
  ) {}

  /**
   * First check of a call attempt, before any slot or house lookup: an IP over
   * its started calls or its rejected attempts gets `too_many_calls`.
   *
   * @throws HttpException (429, `code: 'too_many_calls'`).
   */
  async assertIpAllowed(request: VirtualCallRequest): Promise<void> {
    if (this.limiter.isIpBlocked(request.clientIp)) {
      throw await this.reject(request, 'too_many_calls');
    }
  }

  /**
   * Checks the database caps, resolves the house and, if everything passes,
   * takes one of the IP's call starts (the call is about to be created).
   *
   * @throws HttpException (with `code`) if the call is not admitted; the
   *   rejection is already audited and counted.
   */
  async admit(request: VirtualCallRequest): Promise<VirtualCallAdmission> {
    const now = new Date();

    const today = await this.conciergeService.countVirtualCallsSince(
      request.organizationId,
      startOfZonedDay(now, VIRTUAL_CALL_DAY_TIME_ZONE),
    );
    if (today >= VIRTUAL_CALL_DAILY_CAP_PER_ORG) {
      throw await this.reject(request, 'daily_limit');
    }

    const resolution = await this.familiesService.resolveHouse(
      request.houseNumber,
    );
    if (resolution.status === 'ambiguous') {
      // Several houses share that number: the agent asks which one, and the
      // call is pinned (and its cap checked) on the first resident notice,
      // only to one of the houses that matched.
      const candidates = await this.familyCandidates(resolution.options);
      if (candidates.length === 0) {
        throw await this.reject(request, 'house_without_residents');
      }
      await this.consumeStart(request);
      return {
        targetFamilyId: null,
        destinationHouse: null,
        targetFamilyCandidates: candidates,
      };
    }

    const family = resolution.status === 'found' ? resolution.family : null;
    // Always counted, also for an unknown house: same work, same answer.
    const calls = await this.conciergeService.countVirtualCallsToFamilySince(
      request.organizationId,
      family?.id ?? NO_FAMILY_ID,
      new Date(now.getTime() - VIRTUAL_CALL_HOUSE_WINDOW_MS),
    );
    if (!family) {
      throw await this.reject(request, 'house_unknown');
    }
    if (!family.members || family.members.length === 0) {
      throw await this.reject(request, 'house_without_residents');
    }
    if (calls >= VIRTUAL_CALL_MAX_PER_HOUSE) {
      throw await this.reject(request, 'house_call_cap');
    }
    await this.consumeStart(request);
    return {
      targetFamilyId: family.id,
      destinationHouse: family.unit?.identifier ?? null,
      targetFamilyCandidates: null,
    };
  }

  /** Families (with residents) behind the house codes of an ambiguous number. */
  private async familyCandidates(
    options: readonly string[],
  ): Promise<string[]> {
    const ids = new Set<string>();
    for (const option of options) {
      const resolved = await this.familiesService.resolveHouse(option);
      if (
        resolved.status === 'found' &&
        resolved.family.members &&
        resolved.family.members.length > 0
      ) {
        ids.add(resolved.family.id);
      }
    }
    return [...ids];
  }

  /** The call is admitted and about to be created: it counts as a start of the IP. */
  private async consumeStart(request: VirtualCallRequest): Promise<void> {
    if (!this.limiter.tryConsumeStart(request.clientIp)) {
      throw await this.reject(request, 'too_many_calls');
    }
  }

  /**
   * Registers a rejection (audit, counters, alert to the gate staff once per
   * window) and returns the error to throw. Never throws itself.
   */
  async reject(
    request: VirtualCallRequest,
    reason: VirtualCallRejection,
  ): Promise<HttpException> {
    if (reason === 'too_many_calls') {
      // A blocked IP that keeps trying: ONE log line and ONE audit row per
      // window and IP (the audit table must not grow on demand from the
      // internet), no new rejection (the block does not extend itself) and it
      // does not feed the condominium alert.
      if (this.limiter.claimBlockedNotice(request.clientIp)) {
        this.logger.warn(
          `Llamada por la vía virtual rechazada (hubId=${request.hubId}, motivo=${reason})`,
        );
        await this.audit(request, 'rejected', { reason });
      }
      return virtualCallRejectionError(reason);
    }
    this.logger.warn(
      `Llamada por la vía virtual rechazada (hubId=${request.hubId}, motivo=${reason})`,
    );
    // The same phone pressing "call" twice is not abuse: no audit, no counter.
    if (reason !== 'device_busy') {
      await this.audit(request, 'rejected', { reason });
      this.limiter.recordIpRejection(request.clientIp);
      if (
        reason === 'daily_limit' &&
        this.limiter.shouldAlertDailyCap(request.organizationId)
      ) {
        await this.alertGateStaff(request, {
          title: DAILY_CAP_ALERT_TITLE,
          message: DAILY_CAP_ALERT_MESSAGE,
          kind: 'virtual-call-daily-cap',
        });
      }
      if (this.limiter.recordRejectionAndShouldAlert(request.organizationId)) {
        await this.alertGateStaff(request, {
          title: REJECTIONS_ALERT_TITLE,
          message: REJECTIONS_ALERT_MESSAGE,
          kind: 'virtual-call-rejections',
        });
      }
    }
    return virtualCallRejectionError(reason);
  }

  /**
   * The call started (provider session created and sideband attached): from
   * now on it counts for the daily and per-house caps, and it is audited.
   * Never throws: the call is already live.
   */
  async recordStarted(
    request: VirtualCallRequest,
    sessionId: string,
  ): Promise<void> {
    try {
      await this.conciergeService.markVoiceEstablished(sessionId);
    } catch (error) {
      this.logger.error(
        `No se pudo marcar como establecida la llamada ${sessionId.slice(0, 8)}: ${errorMessage(error)}`,
      );
    }
    await this.audit(request, 'started', { sessionId });
  }

  /**
   * Machine actor (no user): channel, `visitorId`, hub and IP (the audit view
   * masks the IP for anyone but a super administrator). Never the SDP, audio,
   * transcripts or tokens. Best-effort: an audit failure does not change the
   * outcome of the call.
   */
  private async audit(
    request: VirtualCallRequest,
    result: 'started' | 'rejected',
    extra: { reason?: VirtualCallRejection; sessionId?: string },
  ): Promise<void> {
    try {
      await this.auditService.log({
        module: AuditModule.DIGITAL_CONCIERGE,
        action: AuditAction.CREATE,
        organizationId: request.organizationId,
        entityType: 'ConciergeSession',
        entityLabel: 'Llamada desde el acceso virtual',
        ...(request.clientIp ? { metadata: { ip: request.clientIp } } : {}),
        newValue: {
          source: VIRTUAL_KIOSK_SESSION_SOURCE,
          channel: VIRTUAL_KIOSK_SESSION_SOURCE,
          visitorId: request.visitorId,
          hubId: request.hubId,
          houseNumber: request.houseNumber,
          result,
          ...extra,
        },
        description: `Llamada de voz desde el kiosco virtual: ${result}`,
      });
    } catch (error) {
      this.logger.warn(
        `No se pudo auditar la llamada por la vía virtual (hub ${request.hubId}): ${errorMessage(error)}`,
      );
    }
  }

  /** Same mechanism and audience as the virtual code redeem alerts (`kiosk.codes-blocked`). */
  private async alertGateStaff(
    request: VirtualCallRequest,
    alert: { title: string; message: string; kind: string },
  ): Promise<void> {
    try {
      await this.notificationsService.notify({
        eventKey: 'kiosk.codes-blocked',
        recipients: { organizationId: request.organizationId },
        title: alert.title,
        message: alert.message,
        data: {
          hubId: request.hubId,
          channel: VIRTUAL_KIOSK_SESSION_SOURCE,
          kind: alert.kind,
        },
      });
    } catch (error) {
      this.logger.warn(
        `No se pudo avisar a portería (acceso virtual ${request.hubId}): ${errorMessage(error)}`,
      );
    }
  }
}
