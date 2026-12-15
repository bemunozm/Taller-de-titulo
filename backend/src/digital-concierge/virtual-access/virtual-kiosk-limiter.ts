import { Injectable, OnModuleDestroy } from '@nestjs/common';
import {
  clientIpKey,
  SlidingWindowCounter,
} from '../../hub/hub-auth-failure-limiter';
import {
  KioskTypedCodeLimiter,
  type TypedFailureOutcome,
} from '../services/kiosk-typed-code-limiter';

/** Canjes por minuto admitidos en TODO un condominio por la vía virtual (fusible). */
export const VIRTUAL_REDEEM_MAX_PER_MINUTE_PER_ORG = 60;
export const VIRTUAL_REDEEM_FUSE_WINDOW_MS = 60_000;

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
 *  - Pausa del teclado (5 fallos seguidos -> 60 s) por `hubId + IP`: quien
 *    adivina no puede pausar el teclado de los demás. Reusa la lógica de
 *    `KioskTypedCodeLimiter` con una INSTANCIA PROPIA (así los estados por IP
 *    no desplazan a los kioscos físicos de su tope de claves).
 *  - Alerta a nivel condominio: `VIRTUAL_FAILURE_ALERT_THRESHOLD` fallos en
 *    `VIRTUAL_FAILURE_ALERT_WINDOW_MS` sumando todas las IP -> UNA alerta a
 *    portería por ventana. NO pausa a nadie (sería una palanca de denegación
 *    de servicio; el código de 31^8 ya hace inviable adivinarlo).
 *  - Fusible duro por condominio: `VIRTUAL_REDEEM_MAX_PER_MINUTE_PER_ORG`
 *    canjes por minuto, aciertos o no.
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
  private readonly lastAlertAt = new Map<string, number>();
  private readonly cleanupTimer: NodeJS.Timeout;

  constructor() {
    this.cleanupTimer = setInterval(() => {
      const now = Date.now();
      this.fuse.purge(now);
      this.failures.purge(now);
      this.purgeAlerts(now);
    }, CLEANUP_INTERVAL_MS);
    this.cleanupTimer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.cleanupTimer);
  }

  /**
   * Reserva un canje del condominio en la ventana del fusible.
   * @returns `true` si hay cupo; `false` si el condominio superó el tope.
   */
  tryConsumeRedeem(organizationId: string, now: number = Date.now()): boolean {
    if (
      this.fuse.count(organizationId, now) >=
      VIRTUAL_REDEEM_MAX_PER_MINUTE_PER_ORG
    ) {
      return false;
    }
    this.fuse.add(organizationId, now);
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
