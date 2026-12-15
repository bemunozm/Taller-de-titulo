import { Injectable, OnModuleDestroy } from '@nestjs/common';
import {
  clientIpKey,
  SlidingWindowCounter,
} from '../../hub/hub-auth-failure-limiter';
import {
  KioskTypedCodeLimiter,
  type TypedFailureOutcome,
} from '../services/kiosk-typed-code-limiter';

/** Canjes FALLIDOS por minuto que saturan el fusible de un condominio (vía virtual). */
export const VIRTUAL_REDEEM_MAX_PER_MINUTE_PER_ORG = 60;
export const VIRTUAL_REDEEM_FUSE_WINDOW_MS = 60_000;
/**
 * With the fuse saturated, redeems per minute still granted to client IPs with
 * NO failure in the current window (legitimate visitors).
 */
export const VIRTUAL_REDEEM_CLEAN_IP_RESERVE_PER_MINUTE = 20;
/** Client IPs with a recent failure kept in memory (all condominiums). */
export const VIRTUAL_REDEEM_MAX_TRACKED_IPS = 10_000;
/** One audit row / notice per condominium and kind inside this window. */
export const VIRTUAL_REDEEM_THROTTLE_NOTICE_WINDOW_MS = 10 * 60_000;

/** Why a virtual redeem was refused without looking at the code. */
export type VirtualRedeemThrottle = 'fuse' | 'pause';

/** Canjes fallidos (sumando todas las IP) que disparan la alerta a portería. */
export const VIRTUAL_FAILURE_ALERT_THRESHOLD = 30;
/** Ventana de esos fallos; también el mínimo entre dos alertas del mismo condominio. */
export const VIRTUAL_FAILURE_ALERT_WINDOW_MS = 10 * 60_000;

/** Tope de condominios con estado en memoria (cada contador). */
export const VIRTUAL_LIMITER_MAX_ORGS = 1_000;

const CLEANUP_INTERVAL_MS = 60_000;

/**
 * Límites propios del canje por la vía virtual (kiosco virtual). A diferencia
 * del kiosco físico (un dispositivo = una clave), aquí TODOS los celulares
 * comparten el `hubId` del condominio, así que:
 *
 *  - Pausa (5 fallos seguidos -> 60 s) por `hubId + IP`, para CUALQUIER forma
 *    de código (corto o `qrCode` largo): quien
 *    adivina no puede pausar el teclado de los demás. Reusa la lógica de
 *    `KioskTypedCodeLimiter` con una INSTANCIA PROPIA (así los estados por IP
 *    no desplazan a los kioscos físicos de su tope de claves).
 *  - Alerta a nivel condominio: `VIRTUAL_FAILURE_ALERT_THRESHOLD` fallos en
 *    `VIRTUAL_FAILURE_ALERT_WINDOW_MS` sumando todas las IP -> UNA alerta a
 *    portería por ventana. NO pausa a nadie (sería una palanca de denegación
 *    de servicio; el código de 31^8 ya hace inviable adivinarlo).
 *  - Fusible por condominio: `VIRTUAL_REDEEM_MAX_PER_MINUTE_PER_ORG` canjes
 *    FALLIDOS por minuto (un acierto no consume; una IP ya en pausa tampoco).
 *    Saturado, solo pasa una IP SIN fallos en la ventana, hasta
 *    `VIRTUAL_REDEEM_CLEAN_IP_RESERVE_PER_MINUTE` por minuto: para dejar sin
 *    canje a todo el condominio hacen falta IP nuevas cada minuto.
 *
 * Todo en memoria del proceso (una sola instancia del backend), con tope de
 * claves y expiración.
 */
@Injectable()
export class VirtualKioskLimiter implements OnModuleDestroy {
  private readonly typed = new KioskTypedCodeLimiter();
  private readonly fuse = new SlidingWindowCounter(
    VIRTUAL_REDEEM_FUSE_WINDOW_MS,
    VIRTUAL_REDEEM_MAX_PER_MINUTE_PER_ORG,
    VIRTUAL_LIMITER_MAX_ORGS,
  );
  private readonly failures = new SlidingWindowCounter(
    VIRTUAL_FAILURE_ALERT_WINDOW_MS,
    VIRTUAL_FAILURE_ALERT_THRESHOLD,
    VIRTUAL_LIMITER_MAX_ORGS,
  );
  /** Failed redeems per `organizationId|IP` in the fuse window. */
  private readonly ipFailures = new SlidingWindowCounter(
    VIRTUAL_REDEEM_FUSE_WINDOW_MS,
    VIRTUAL_REDEEM_MAX_PER_MINUTE_PER_ORG,
    VIRTUAL_REDEEM_MAX_TRACKED_IPS,
  );
  /** Redeems let through for clean IPs while the fuse is saturated. */
  private readonly reserve = new SlidingWindowCounter(
    VIRTUAL_REDEEM_FUSE_WINDOW_MS,
    VIRTUAL_REDEEM_CLEAN_IP_RESERVE_PER_MINUTE,
    VIRTUAL_LIMITER_MAX_ORGS,
  );
  private readonly lastThrottleNoticeAt = new Map<string, number>();
  private readonly lastAlertAt = new Map<string, number>();
  private readonly cleanupTimer: NodeJS.Timeout;

  constructor() {
    this.cleanupTimer = setInterval(() => {
      const now = Date.now();
      this.fuse.purge(now);
      this.ipFailures.purge(now);
      this.reserve.purge(now);
      this.purgeNotices(now);
      this.failures.purge(now);
      this.purgeAlerts(now);
    }, CLEANUP_INTERVAL_MS);
    this.cleanupTimer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.cleanupTimer);
  }

  /**
   * May this redeem be evaluated? Yes while the condominium is under its fuse
   * (failed redeems per minute). With the fuse saturated, only a client IP
   * with no failure in the window, and only while the per-minute reserve for
   * clean IPs lasts (each such attempt takes one).
   */
  allowRedeem(
    organizationId: string,
    ip: string | undefined,
    now: number = Date.now(),
  ): boolean {
    if (
      this.fuse.count(organizationId, now) <
      VIRTUAL_REDEEM_MAX_PER_MINUTE_PER_ORG
    ) {
      return true;
    }
    if (this.ipFailures.count(this.ipKey(organizationId, ip), now) > 0) {
      return false;
    }
    if (
      this.reserve.count(organizationId, now) >=
      VIRTUAL_REDEEM_CLEAN_IP_RESERVE_PER_MINUTE
    ) {
      return false;
    }
    this.reserve.add(organizationId, now);
    return true;
  }

  /** A redeem that was evaluated and failed: it counts for the fuse and marks the IP. */
  recordRedeemFailure(
    organizationId: string,
    ip: string | undefined,
    now: number = Date.now(),
  ): void {
    this.fuse.add(organizationId, now);
    this.ipFailures.add(this.ipKey(organizationId, ip), now);
  }

  /**
   * `true` ONCE per window, condominium and kind: the caller may write one
   * audit row (and alert) for redeems refused by the fuse or by the pause. The
   * rest stay silent, so nobody can grow the audit table from the internet.
   */
  claimThrottleNotice(
    organizationId: string,
    kind: VirtualRedeemThrottle,
    now: number = Date.now(),
  ): boolean {
    const key = `${organizationId}|${kind}`;
    const last = this.lastThrottleNoticeAt.get(key);
    if (
      last !== undefined &&
      now - last < VIRTUAL_REDEEM_THROTTLE_NOTICE_WINDOW_MS
    ) {
      return false;
    }
    this.lastThrottleNoticeAt.delete(key);
    this.lastThrottleNoticeAt.set(key, now);
    while (this.lastThrottleNoticeAt.size > 2 * VIRTUAL_LIMITER_MAX_ORGS) {
      const oldest = this.lastThrottleNoticeAt.keys().next();
      if (oldest.done) {
        break;
      }
      this.lastThrottleNoticeAt.delete(oldest.value);
    }
    return true;
  }

  /** Segundos de pausa del teclado para (hub, IP); 0 = puede teclear. */
  typedRetryAfterSeconds(
    hubId: string,
    ip: string | undefined,
    now: number = Date.now(),
  ): number {
    return this.typed.retryAfterSeconds(this.typedKey(hubId, ip), now);
  }

  recordTypedFailure(
    hubId: string,
    ip: string | undefined,
    now: number = Date.now(),
  ): TypedFailureOutcome {
    return this.typed.recordFailure(this.typedKey(hubId, ip), now);
  }

  recordTypedSuccess(hubId: string, ip: string | undefined): void {
    this.typed.recordSuccess(this.typedKey(hubId, ip));
  }

  /**
   * Cuenta un canje fallido del condominio (cualquier IP).
   * @returns `true` UNA sola vez por ventana, al alcanzar el umbral: el caller
   *   debe avisar a portería.
   */
  recordFailureAndShouldAlert(
    organizationId: string,
    now: number = Date.now(),
  ): boolean {
    this.failures.add(organizationId, now);
    if (
      this.failures.count(organizationId, now) < VIRTUAL_FAILURE_ALERT_THRESHOLD
    ) {
      return false;
    }
    const last = this.lastAlertAt.get(organizationId);
    if (last !== undefined && now - last < VIRTUAL_FAILURE_ALERT_WINDOW_MS) {
      return false;
    }
    this.lastAlertAt.delete(organizationId);
    this.lastAlertAt.set(organizationId, now);
    while (this.lastAlertAt.size > VIRTUAL_LIMITER_MAX_ORGS) {
      const oldest = this.lastAlertAt.keys().next();
      if (oldest.done) {
        break;
      }
      this.lastAlertAt.delete(oldest.value);
    }
    return true;
  }

  private ipKey(organizationId: string, ip: string | undefined): string {
    return `${organizationId}|${clientIpKey(ip)}`;
  }

  private purgeNotices(now: number): void {
    for (const [key, at] of [...this.lastThrottleNoticeAt]) {
      if (now - at >= VIRTUAL_REDEEM_THROTTLE_NOTICE_WINDOW_MS) {
        this.lastThrottleNoticeAt.delete(key);
      }
    }
  }

  private typedKey(hubId: string, ip: string | undefined): string {
    return `${hubId}|${clientIpKey(ip)}`;
  }

  private purgeAlerts(now: number): void {
    for (const [organizationId, at] of [...this.lastAlertAt]) {
      if (now - at >= VIRTUAL_FAILURE_ALERT_WINDOW_MS) {
        this.lastAlertAt.delete(organizationId);
      }
    }
  }
}
