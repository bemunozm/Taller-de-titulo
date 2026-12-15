import { Injectable, OnModuleDestroy } from '@nestjs/common';
import {
  clientIpKey,
  SlidingWindowCounter,
} from '../../hub/hub-auth-failure-limiter';
import {
  VIRTUAL_CALL_DAILY_ALERT_WINDOW_MS,
  VIRTUAL_CALL_IP_WINDOW_MS,
  VIRTUAL_CALL_MAX_REJECTIONS_PER_IP,
  VIRTUAL_CALL_MAX_STARTS_PER_IP,
  VIRTUAL_CALL_MAX_TRACKED_IPS,
  VIRTUAL_CALL_LIMITER_MAX_ORGS,
  VIRTUAL_CALL_REJECTION_ALERT_THRESHOLD,
  VIRTUAL_CALL_REJECTION_ALERT_WINDOW_MS,
} from './virtual-call-limits';

const CLEANUP_INTERVAL_MS = 60_000;

/**
 * In-memory limits of the visitor voice calls (virtual kiosk):
 *
 *  - Per client IP (IPv4 as is, IPv6 by /64), two SEPARATE counters over the
 *    same window: calls actually started (`VIRTUAL_CALL_MAX_STARTS_PER_IP`) and
 *    rejected attempts (`VIRTUAL_CALL_MAX_REJECTIONS_PER_IP`). They depend on
 *    the outcome of the attempt, which a throttler guard cannot know. An IP over
 *    either one is blocked until its window slides.
 *  - Alert bookkeeping per condominium: WHEN the gate staff is told, at most
 *    once per window. Alerts never block anyone.
 *
 * The slots (one call per phone, simultaneous calls per condominium) live in
 * `LiveCallRegistry` and the daily and per-house caps in the database (see
 * `VirtualCallAdmissionService`).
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
  private readonly startsByIp = new SlidingWindowCounter(
    VIRTUAL_CALL_IP_WINDOW_MS,
    VIRTUAL_CALL_MAX_STARTS_PER_IP,
    VIRTUAL_CALL_MAX_TRACKED_IPS,
  );
  private readonly rejectionsByIp = new SlidingWindowCounter(
    VIRTUAL_CALL_IP_WINDOW_MS,
    VIRTUAL_CALL_MAX_REJECTIONS_PER_IP,
    VIRTUAL_CALL_MAX_TRACKED_IPS,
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
   * Is this client IP over its limit of started calls or of rejected attempts?
   * Checked before anything else, so a blocked IP learns nothing about a house.
   */
  isIpBlocked(ip: string | undefined, now: number = Date.now()): boolean {
    const key = clientIpKey(ip);
    return (
      this.startsByIp.count(key, now) >= VIRTUAL_CALL_MAX_STARTS_PER_IP ||
      this.rejectionsByIp.count(key, now) >= VIRTUAL_CALL_MAX_REJECTIONS_PER_IP
    );
  }

  /**
   * Takes one of the IP's call starts. Synchronous check-and-add: concurrent
   * requests cannot all pass.
   * @returns `false` if the IP already used its starts in the window.
   */
  tryConsumeStart(ip: string | undefined, now: number = Date.now()): boolean {
    const key = clientIpKey(ip);
    if (this.startsByIp.count(key, now) >= VIRTUAL_CALL_MAX_STARTS_PER_IP) {
      return false;
    }
    this.startsByIp.add(key, now);
    return true;
  }

  /** Counts a rejected attempt of the IP (it does not use up a call start). */
  recordIpRejection(ip: string | undefined, now: number = Date.now()): void {
    this.rejectionsByIp.add(clientIpKey(ip), now);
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
      this.startsByIp.size() +
      this.rejectionsByIp.size() +
      this.lastRejectionAlertAt.size +
      this.lastDailyAlertAt.size
    );
  }

  purge(now: number): void {
    this.rejections.purge(now);
    this.startsByIp.purge(now);
    this.rejectionsByIp.purge(now);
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
