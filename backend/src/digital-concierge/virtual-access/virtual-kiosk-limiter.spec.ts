import { KIOSK_TYPED_MAX_FAILURES } from '../services/kiosk-typed-code-limiter';
import {
  VIRTUAL_FAILURE_ALERT_THRESHOLD,
  VIRTUAL_FAILURE_ALERT_WINDOW_MS,
  VIRTUAL_LIMITER_MAX_ORGS,
  VIRTUAL_REDEEM_FUSE_WINDOW_MS,
  VIRTUAL_REDEEM_MAX_PER_MINUTE_PER_ORG,
  VirtualKioskLimiter,
} from './virtual-kiosk-limiter';
import {
  VISITOR_SESSION_FAILURE_WINDOW_MS,
  VISITOR_SESSION_MAX_FAILURES_PER_IP,
  VISITOR_SESSION_MAX_TRACKED_IPS,
  VisitorSessionFailureLimiter,
} from './visitor-session-failure-limiter';

describe('VirtualKioskLimiter', () => {
  const HUB = 'vk-1';
  const ORG = '11111111-1111-4111-8111-111111111111';
  const T0 = 1_800_000_000_000;
  let limiter: VirtualKioskLimiter;

  beforeEach(() => {
    limiter = new VirtualKioskLimiter();
  });

  afterEach(() => {
    limiter.onModuleDestroy();
  });

  describe('pausa del teclado por hubId + IP', () => {
    it('5 fallos seguidos desde la MISMA IP pausan solo a esa IP', () => {
      for (let i = 0; i < KIOSK_TYPED_MAX_FAILURES - 1; i += 1) {
        expect(limiter.recordTypedFailure(HUB, '1.1.1.1', T0).paused).toBe(
          false,
        );
      }
      const last = limiter.recordTypedFailure(HUB, '1.1.1.1', T0);

      expect(last).toEqual({ paused: true, retryAfterSeconds: 60 });
      expect(limiter.typedRetryAfterSeconds(HUB, '1.1.1.1', T0 + 1_000)).toBe(
        59,
      );
      // Otro celular del mismo condominio NO queda pausado.
      expect(limiter.typedRetryAfterSeconds(HUB, '2.2.2.2', T0 + 1_000)).toBe(
        0,
      );
    });

    it('la pausa termina a los 60 s y un acierto reinicia el contador', () => {
      for (let i = 0; i < KIOSK_TYPED_MAX_FAILURES; i += 1) {
        limiter.recordTypedFailure(HUB, '1.1.1.1', T0);
      }
      expect(limiter.typedRetryAfterSeconds(HUB, '1.1.1.1', T0 + 60_000)).toBe(
        0,
      );

      limiter.recordTypedFailure(HUB, '1.1.1.1', T0 + 61_000);
      limiter.recordTypedSuccess(HUB, '1.1.1.1');
      for (let i = 0; i < KIOSK_TYPED_MAX_FAILURES - 1; i += 1) {
        expect(
          limiter.recordTypedFailure(HUB, '1.1.1.1', T0 + 62_000).paused,
        ).toBe(false);
      }
    });

    it('IPv6 del mismo /64 comparten contador; IPv4 mapeada = IPv4', () => {
      for (let i = 0; i < KIOSK_TYPED_MAX_FAILURES; i += 1) {
        limiter.recordTypedFailure(HUB, `2001:db8:1:2::${i + 1}`, T0);
      }
      expect(
        limiter.typedRetryAfterSeconds(HUB, '2001:db8:1:2:ffff::9', T0),
      ).toBeGreaterThan(0);

      limiter.recordTypedFailure(HUB, '::ffff:9.9.9.9', T0);
      for (let i = 0; i < KIOSK_TYPED_MAX_FAILURES - 1; i += 1) {
        limiter.recordTypedFailure(HUB, '9.9.9.9', T0);
      }
      expect(
        limiter.typedRetryAfterSeconds(HUB, '9.9.9.9', T0),
      ).toBeGreaterThan(0);
    });
  });

  describe('fusible por condominio', () => {
    it('admite 60 canjes por minuto y rechaza el siguiente; otro condominio no se afecta', () => {
      for (let i = 0; i < VIRTUAL_REDEEM_MAX_PER_MINUTE_PER_ORG; i += 1) {
        expect(limiter.tryConsumeRedeem(ORG, T0)).toBe(true);
      }
      expect(limiter.tryConsumeRedeem(ORG, T0)).toBe(false);
      expect(
        limiter.tryConsumeRedeem('22222222-2222-4222-8222-222222222222', T0),
      ).toBe(true);
    });

    it('se libera al pasar la ventana', () => {
      for (let i = 0; i < VIRTUAL_REDEEM_MAX_PER_MINUTE_PER_ORG; i += 1) {
        limiter.tryConsumeRedeem(ORG, T0);
      }

      expect(
        limiter.tryConsumeRedeem(ORG, T0 + VIRTUAL_REDEEM_FUSE_WINDOW_MS + 1),
      ).toBe(true);
    });
  });

  describe('alerta por condominio (sin bloqueo global)', () => {
    it('alerta UNA vez al llegar al umbral sumando todas las IP, y no vuelve en la ventana', () => {
      const results: boolean[] = [];
      for (let i = 0; i < VIRTUAL_FAILURE_ALERT_THRESHOLD + 10; i += 1) {
        results.push(limiter.recordFailureAndShouldAlert(ORG, T0 + i));
      }

      expect(results.filter(Boolean)).toHaveLength(1);
      expect(results.indexOf(true)).toBe(VIRTUAL_FAILURE_ALERT_THRESHOLD - 1);
    });

    it('no alerta bajo el umbral', () => {
      for (let i = 0; i < VIRTUAL_FAILURE_ALERT_THRESHOLD - 1; i += 1) {
        expect(limiter.recordFailureAndShouldAlert(ORG, T0 + i)).toBe(false);
      }
    });

    it('fallos separados por más que la ventana no suman', () => {
      for (let i = 0; i < VIRTUAL_FAILURE_ALERT_THRESHOLD - 1; i += 1) {
        limiter.recordFailureAndShouldAlert(ORG, T0);
      }

      expect(
        limiter.recordFailureAndShouldAlert(
          ORG,
          T0 + VIRTUAL_FAILURE_ALERT_WINDOW_MS + 1,
        ),
      ).toBe(false);
    });

    it('pasada la ventana vuelve a alertar si sigue el ataque', () => {
      for (let i = 0; i < VIRTUAL_FAILURE_ALERT_THRESHOLD; i += 1) {
        limiter.recordFailureAndShouldAlert(ORG, T0);
      }
      const later = T0 + VIRTUAL_FAILURE_ALERT_WINDOW_MS + 1;
      let alerted = false;
      for (let i = 0; i < VIRTUAL_FAILURE_ALERT_THRESHOLD; i += 1) {
        alerted = limiter.recordFailureAndShouldAlert(ORG, later) || alerted;
      }

      expect(alerted).toBe(true);
    });

    it('la alerta de un condominio no afecta al otro', () => {
      for (let i = 0; i < VIRTUAL_FAILURE_ALERT_THRESHOLD; i += 1) {
        limiter.recordFailureAndShouldAlert(ORG, T0);
      }

      expect(
        limiter.recordFailureAndShouldAlert(
          '22222222-2222-4222-8222-222222222222',
          T0,
        ),
      ).toBe(false);
    });
  });

  it('memoria acotada: muchos condominios no superan el tope de claves', () => {
    for (let i = 0; i < VIRTUAL_LIMITER_MAX_ORGS + 200; i += 1) {
      limiter.tryConsumeRedeem(`org-${i}`, T0);
      limiter.recordFailureAndShouldAlert(`org-${i}`, T0);
    }

    // Lo más antiguo se descartó (vuelve a tener cupo completo) y lo reciente se conserva.
    expect(limiter.tryConsumeRedeem('org-0', T0)).toBe(true);
  });
});

describe('VisitorSessionFailureLimiter', () => {
  const T0 = 1_800_000_000_000;
  let limiter: VisitorSessionFailureLimiter;

  beforeEach(() => {
    limiter = new VisitorSessionFailureLimiter();
  });

  afterEach(() => {
    limiter.onModuleDestroy();
  });

  it('bloquea a la IP tras el máximo de fallos en la ventana, sin afectar a otras', () => {
    for (let i = 0; i < VISITOR_SESSION_MAX_FAILURES_PER_IP - 1; i += 1) {
      limiter.recordFailure('1.1.1.1', T0);
    }
    expect(limiter.isBlocked('1.1.1.1', T0)).toBe(false);

    limiter.recordFailure('1.1.1.1', T0);

    expect(limiter.isBlocked('1.1.1.1', T0)).toBe(true);
    expect(limiter.isBlocked('2.2.2.2', T0)).toBe(false);
  });

  it('el bloqueo expira con la ventana', () => {
    for (let i = 0; i < VISITOR_SESSION_MAX_FAILURES_PER_IP; i += 1) {
      limiter.recordFailure('1.1.1.1', T0);
    }

    expect(
      limiter.isBlocked('1.1.1.1', T0 + VISITOR_SESSION_FAILURE_WINDOW_MS + 1),
    ).toBe(false);
  });

  it('IPv6 se cuenta por /64', () => {
    for (let i = 0; i < VISITOR_SESSION_MAX_FAILURES_PER_IP; i += 1) {
      limiter.recordFailure(`2001:db8:a:b::${i + 1}`, T0);
    }

    expect(limiter.isBlocked('2001:db8:a:b:1:2:3:4', T0)).toBe(true);
  });

  it('memoria acotada: rotar IPs no crece sin tope', () => {
    for (let i = 0; i < VISITOR_SESSION_MAX_TRACKED_IPS + 500; i += 1) {
      limiter.recordFailure(
        `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`,
        T0,
      );
    }

    expect(limiter.size()).toBeLessThanOrEqual(VISITOR_SESSION_MAX_TRACKED_IPS);
  });
});
