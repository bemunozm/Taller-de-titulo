import {
  KIOSK_TYPED_ALERT_COOLDOWN_MS,
  KIOSK_TYPED_MAX_FAILURES,
  KIOSK_TYPED_MAX_TRACKED,
  KIOSK_TYPED_PAUSE_MS,
  KioskTypedCodeLimiter,
} from './kiosk-typed-code-limiter';

describe('KioskTypedCodeLimiter', () => {
  const T0 = 1_000_000;
  let limiter: KioskTypedCodeLimiter;

  beforeEach(() => {
    limiter = new KioskTypedCodeLimiter();
  });

  function failTimes(hubId: string, times: number, at: number = T0): void {
    for (let i = 0; i < times; i += 1) {
      limiter.recordFailure(hubId, at);
    }
  }

  describe('claimPauseAlert (una alerta por kiosko cada 15 min)', () => {
    it('la primera se concede; las siguientes dentro de la ventana no', () => {
      expect(limiter.claimPauseAlert('kiosk-1', T0)).toBe(true);
      expect(limiter.claimPauseAlert('kiosk-1', T0 + 1)).toBe(false);
      expect(
        limiter.claimPauseAlert(
          'kiosk-1',
          T0 + KIOSK_TYPED_ALERT_COOLDOWN_MS - 1,
        ),
      ).toBe(false);
    });

    it('pasada la ventana se concede de nuevo (y la ventana arranca otra vez)', () => {
      limiter.claimPauseAlert('kiosk-1', T0);
      const later = T0 + KIOSK_TYPED_ALERT_COOLDOWN_MS;

      expect(limiter.claimPauseAlert('kiosk-1', later)).toBe(true);
      expect(limiter.claimPauseAlert('kiosk-1', later + 1)).toBe(false);
    });

    it('es independiente por kiosko y sobrevive a recordSuccess', () => {
      limiter.claimPauseAlert('kiosk-1', T0);
      limiter.recordSuccess('kiosk-1');

      expect(limiter.claimPauseAlert('kiosk-1', T0 + 1)).toBe(false);
      expect(limiter.claimPauseAlert('kiosk-2', T0 + 1)).toBe(true);
    });

    it('la memoria está acotada: nunca supera el tope de kioskos', () => {
      for (let i = 0; i < KIOSK_TYPED_MAX_TRACKED + 50; i += 1) {
        limiter.claimPauseAlert(`kiosk-${i}`, T0);
      }
      const size = (limiter as unknown as { lastAlertAt: Map<string, number> })
        .lastAlertAt.size;

      expect(size).toBeLessThanOrEqual(KIOSK_TYPED_MAX_TRACKED);
    });
  });

  it('sin fallos no hay pausa', () => {
    expect(limiter.retryAfterSeconds('kiosk-1', T0)).toBe(0);
  });

  it('4 fallos seguidos no pausan; el 5.º inicia la pausa de 60 s', () => {
    for (let i = 1; i < KIOSK_TYPED_MAX_FAILURES; i += 1) {
      expect(limiter.recordFailure('kiosk-1', T0)).toEqual({
        paused: false,
        retryAfterSeconds: 0,
      });
    }
    expect(limiter.retryAfterSeconds('kiosk-1', T0)).toBe(0);

    expect(limiter.recordFailure('kiosk-1', T0)).toEqual({
      paused: true,
      retryAfterSeconds: 60,
    });
    expect(limiter.retryAfterSeconds('kiosk-1', T0)).toBe(60);
  });

  it('los segundos restantes bajan y la pausa termina a los 60 s', () => {
    failTimes('kiosk-1', 5);

    expect(limiter.retryAfterSeconds('kiosk-1', T0 + 20_000)).toBe(40);
    expect(limiter.retryAfterSeconds('kiosk-1', T0 + 59_001)).toBe(1);
    expect(
      limiter.retryAfterSeconds('kiosk-1', T0 + KIOSK_TYPED_PAUSE_MS),
    ).toBe(0);
  });

  it('pasada la pausa el contador parte de cero (hacen falta 5 fallos más)', () => {
    failTimes('kiosk-1', 5);
    const later = T0 + KIOSK_TYPED_PAUSE_MS + 1;

    for (let i = 1; i < KIOSK_TYPED_MAX_FAILURES; i += 1) {
      expect(limiter.recordFailure('kiosk-1', later).paused).toBe(false);
    }
    expect(limiter.recordFailure('kiosk-1', later).paused).toBe(true);
  });

  it('un canje exitoso reinicia el contador', () => {
    failTimes('kiosk-1', 4);
    limiter.recordSuccess('kiosk-1');

    expect(limiter.recordFailure('kiosk-1', T0).paused).toBe(false);
    failTimes('kiosk-1', 3);
    expect(limiter.retryAfterSeconds('kiosk-1', T0)).toBe(0);
  });

  it('cada kiosko cuenta por separado', () => {
    failTimes('kiosk-1', 5);

    expect(limiter.retryAfterSeconds('kiosk-1', T0)).toBe(60);
    expect(limiter.retryAfterSeconds('kiosk-2', T0)).toBe(0);
  });

  it('un fallo durante la pausa no la alarga ni vuelve a avisar', () => {
    failTimes('kiosk-1', 5);

    const during = limiter.recordFailure('kiosk-1', T0 + 10_000);

    expect(during).toEqual({ paused: false, retryAfterSeconds: 50 });
    expect(limiter.retryAfterSeconds('kiosk-1', T0 + 10_000)).toBe(50);
  });

  it('los fallos viejos (inactividad > 5 min) no suman con los nuevos', () => {
    failTimes('kiosk-1', 4);

    const outcome = limiter.recordFailure('kiosk-1', T0 + 6 * 60_000);

    expect(outcome.paused).toBe(false);
    // Hacen falta 4 más (no 0): el contador volvió a empezar en 1.
    failTimes('kiosk-1', 3, T0 + 6 * 60_000);
    expect(limiter.retryAfterSeconds('kiosk-1', T0 + 6 * 60_000)).toBe(0);
  });

  it('la memoria está acotada: rotar hubId no crece sin límite', () => {
    for (let i = 0; i < KIOSK_TYPED_MAX_TRACKED + 500; i += 1) {
      limiter.recordFailure(`kiosk-${i}`, T0);
    }

    const size = (limiter as unknown as { states: Map<string, unknown> }).states
      .size;
    expect(size).toBeLessThanOrEqual(KIOSK_TYPED_MAX_TRACKED);
  });
});
