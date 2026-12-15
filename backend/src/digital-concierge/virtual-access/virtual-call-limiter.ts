import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { SlidingWindowCounter } from '../../hub/hub-auth-failure-limiter';
import {
  VIRTUAL_CALL_DAILY_ALERT_WINDOW_MS,
  VIRTUAL_CALL_LIMITER_MAX_ORGS,
  VIRTUAL_CALL_REJECTION_ALERT_THRESHOLD,
  VIRTUAL_CALL_REJECTION_ALERT_WINDOW_MS,
} from './virtual-call-limits';

const CLEANUP_INTERVAL_MS = 60_000;

/**
 * Alert bookkeeping of the visitor voice calls (virtual kiosk). It decides
 * WHEN the gate staff is told, at most once per window; it never blocks
 * anyone (the caps that do block are the registry slots and the database
 * counts, see `VirtualCallAdmissionService`).
 *
 * Singleton with no request-scoped dependencies: the services that use it are
 * instantiated per request. In memory of this process (one backend instance),
 * with a cap on tracked condominiums and periodic purge.
 */
@Injectable()
export class VirtualCallLimiter implements OnModuleDestroy {
  private readonly rejections = new SlidingWindowCounter(
    VIRTUAL_CALL_REJECTION_ALERT_WINDOW_MS,
    VIRTUAL_CALL_REJECTION_ALERT_THRESHOLD,
    VIRTUAL_CALL_LIMITER_MAX_ORGS,
  );
  private readonly lastRejectionAlertAt = new Map<string, number>();
  private readonly lastDailyAlertAt = new Map<string, number>();
  private readonly cleanupTimer: NodeJS.Timeout;

  constructor() {
    this.cleanupTimer = setInterval(() => {
      this.purge(Date.now());
    }, CLEANUP_INTERVAL_MS);
    this.cleanupTimer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.cleanupTimer);
  }

  /**
   * Counts a rejected call attempt of the condominium (any phone, any reason).
   * @returns `true` ONCE per window, when the threshold is reached: the caller
   *   must alert the gate staff.
   */
  recordRejectionAndShouldAlert(
    organizationId: string,
    now: number = Date.now(),
  ): boolean {
    this.rejections.add(organizationId, now);
    if (
      this.rejections.count(organizationId, now) <
      VIRTUAL_CALL_REJECTION_ALERT_THRESHOLD
    ) {
      return false;
    }
    return this.claimAlert(
      this.lastRejectionAlertAt,
      organizationId,
      VIRTUAL_CALL_REJECTION_ALERT_WINDOW_MS,
      now,
    );
  }

  /** `true` ONCE per window when the daily cap of the condominium is hit. */
  shouldAlertDailyCap(
    organizationId: string,
    now: number = Date.now(),
  ): boolean {
    return this.claimAlert(
      this.lastDailyAlertAt,
      organizationId,
      VIRTUAL_CALL_DAILY_ALERT_WINDOW_MS,
      now,
    );
  }

  /** Keys in memory (diagnostics and tests). */
  size(): number {
    return (
      this.rejections.size() +
      this.lastRejectionAlertAt.size +
      this.lastDailyAlertAt.size
    );
  }

  purge(now: number): void {
    this.rejections.purge(now);
    purgeOlderThan(
      this.lastRejectionAlertAt,
      VIRTUAL_CALL_REJECTION_ALERT_WINDOW_MS,
      now,
    );
    purgeOlderThan(
      this.lastDailyAlertAt,
      VIRTUAL_CALL_DAILY_ALERT_WINDOW_MS,
      now,
    );
  }

  private claimAlert(
    lastAlertAt: Map<string, number>,
    organizationId: string,
    windowMs: number,
    now: number,
  ): boolean {
    const last = lastAlertAt.get(organizationId);
    if (last !== undefined && now - last < windowMs) {
      return false;
    }
    lastAlertAt.delete(organizationId);
    lastAlertAt.set(organizationId, now);
    while (lastAlertAt.size > VIRTUAL_CALL_LIMITER_MAX_ORGS) {
      const oldest = lastAlertAt.keys().next();
      if (oldest.done) {
        break;
      }
      lastAlertAt.delete(oldest.value);
    }
    return true;
  }
}

function purgeOlderThan(
  map: Map<string, number>,
  windowMs: number,
  now: number,
): void {
  for (const [key, at] of [...map]) {
    if (now - at >= windowMs) {
      map.delete(key);
    }
  }
}
