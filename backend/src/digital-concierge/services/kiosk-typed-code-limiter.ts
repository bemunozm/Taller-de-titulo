import { Injectable } from '@nestjs/common';

/** Fallos seguidos con código escrito que disparan la pausa. */
export const KIOSK_TYPED_MAX_FAILURES = 5;

/** Duración de la pausa del código escrito (el QR por cámara no se pausa). */
export const KIOSK_TYPED_PAUSE_MS = 60_000;

/**
 * Tope de kioskos con estado en memoria. Hay un puñado de kioskos por
 * condominio: el tope solo acota la memoria si alguien rota `hubId`.
 */
export const KIOSK_TYPED_MAX_TRACKED = 1_000;

/**
 * Mínimo entre dos alertas a conserjería por el mismo kiosko (15 minutos): una
 * pausa cada ~65 s no debe convertirse en una alerta cada ~65 s.
 */
export const KIOSK_TYPED_ALERT_COOLDOWN_MS = 15 * 60_000;

/** Un contador sin actividad por este tiempo se descarta (5 minutos). */
const IDLE_RESET_MS = 5 * 60_000;

interface KioskTypedState {
  failures: number;
  /** Fin de la pausa (ms epoch); 0 si no hay pausa. */
  pausedUntil: number;
  /** Última actividad (ms epoch), para descartar estados viejos. */
  lastActivity: number;
}

/** Resultado de registrar un fallo de código escrito. */
export interface TypedFailureOutcome {
  /** Este fallo fue el que inició la pausa (avisar a conserjería UNA vez). */
  paused: boolean;
  /** Segundos de pausa restantes (0 si no hay pausa). */
  retryAfterSeconds: number;
}

/**
 * Pausa por kiosko tras fallos seguidos con un valor con forma de código corto
 * (fuerza bruta del código de 8 símbolos desde el kiosko; lo decide el
 * servidor por la forma del valor, no por lo que declare el cliente).
 *
 * Reglas: `KIOSK_TYPED_MAX_FAILURES` fallos seguidos desde el mismo kiosko
 * pausan SOLO el canje con código escrito durante `KIOSK_TYPED_PAUSE_MS`; el
 * QR por cámara no pasa por aquí. Un canje exitoso reinicia el contador. Mismo
 * enfoque que `hub/hub-auth-failure-limiter.ts`: memoria del proceso, acotada
 * (tope de claves y descarte por inactividad).
 *
 * LIMITACIÓN: el estado vive en el proceso. Con varias instancias del backend
 * cada una cuenta por su lado (el límite efectivo sube a N × 5 fallos por
 * minuto) y un reinicio lo borra. Es una defensa de uso (frenar a quien teclea
 * a ciegas), no el control de fondo: el control real es el límite de
 * `concierge-qr-redeem` (10 por minuto por kiosko, ver `rate-limit.policies`),
 * que sí es del throttler. Si se escala a varias instancias, mover este
 * estado al mismo almacén compartido del throttler.
 */
@Injectable()
export class KioskTypedCodeLimiter {
  private readonly states = new Map<string, KioskTypedState>();
  /** Última alerta enviada por kiosko (ms epoch); acotado como `states`. */
  private readonly lastAlertAt = new Map<string, number>();

  /** Segundos de pausa que le quedan al kiosko (0 = puede teclear). */
  retryAfterSeconds(hubId: string, now: number = Date.now()): number {
    const state = this.states.get(hubId);
    if (!state || state.pausedUntil <= now) {
      return 0;
    }
    return Math.ceil((state.pausedUntil - now) / 1000);
  }

  /** Cuenta un fallo; al llegar al máximo inicia la pausa. */
  recordFailure(hubId: string, now: number = Date.now()): TypedFailureOutcome {
    this.evict(now);
    let state = this.states.get(hubId);
    if (!state || this.isStale(state, now)) {
      state = { failures: 0, pausedUntil: 0, lastActivity: now };
    }
    state.lastActivity = now;

    if (state.pausedUntil > now) {
      // Ya en pausa: no se acumulan fallos (los intentos ni se evalúan).
      this.states.set(hubId, state);
      return {
        paused: false,
        retryAfterSeconds: Math.ceil((state.pausedUntil - now) / 1000),
      };
    }

    state.failures += 1;
    let paused = false;
    if (state.failures >= KIOSK_TYPED_MAX_FAILURES) {
      state.failures = 0;
      state.pausedUntil = now + KIOSK_TYPED_PAUSE_MS;
      paused = true;
    }
    this.states.set(hubId, state);
    return {
      paused,
      retryAfterSeconds: paused ? Math.ceil(KIOSK_TYPED_PAUSE_MS / 1000) : 0,
    };
  }

  /**
   * ¿Corresponde alertar a conserjería por la pausa de este kiosko? A lo más
   * una vez cada `KIOSK_TYPED_ALERT_COOLDOWN_MS` por kiosko. Si devuelve
   * `true` deja registrada la alerta (el caller debe enviarla).
   */
  claimPauseAlert(hubId: string, now: number = Date.now()): boolean {
    const last = this.lastAlertAt.get(hubId);
    if (last !== undefined && now - last < KIOSK_TYPED_ALERT_COOLDOWN_MS) {
      return false;
    }
    this.evictAlerts(now);
    // Se reinserta para mantener el orden por antigüedad del Map.
    this.lastAlertAt.delete(hubId);
    this.lastAlertAt.set(hubId, now);
    return true;
  }

  /** Un canje exitoso reinicia el contador del kiosko. */
  recordSuccess(hubId: string): void {
    this.states.delete(hubId);
  }

  private evictAlerts(now: number): void {
    if (this.lastAlertAt.size < KIOSK_TYPED_MAX_TRACKED) {
      return;
    }
    for (const [hubId, at] of this.lastAlertAt) {
      if (now - at >= KIOSK_TYPED_ALERT_COOLDOWN_MS) {
        this.lastAlertAt.delete(hubId);
      }
    }
    while (this.lastAlertAt.size >= KIOSK_TYPED_MAX_TRACKED) {
      const oldest = this.lastAlertAt.keys().next();
      if (oldest.done) {
        return;
      }
      this.lastAlertAt.delete(oldest.value);
    }
  }

  private isStale(state: KioskTypedState, now: number): boolean {
    return state.pausedUntil <= now && now - state.lastActivity > IDLE_RESET_MS;
  }

  /** Descarta estados viejos y, si aún se supera el tope, los más antiguos. */
  private evict(now: number): void {
    if (this.states.size < KIOSK_TYPED_MAX_TRACKED) {
      return;
    }
    for (const [hubId, state] of this.states) {
      if (this.isStale(state, now)) {
        this.states.delete(hubId);
      }
    }
    while (this.states.size >= KIOSK_TYPED_MAX_TRACKED) {
      const oldest = this.states.keys().next();
      if (oldest.done) {
        return;
      }
      this.states.delete(oldest.value);
    }
  }
}
