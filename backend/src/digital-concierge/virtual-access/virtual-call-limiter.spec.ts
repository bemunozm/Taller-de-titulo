import { VirtualCallLimiter } from './virtual-call-limiter';
import {
  VIRTUAL_CALL_DAILY_ALERT_WINDOW_MS,
  VIRTUAL_CALL_DAILY_CAP_PER_ORG,
  VIRTUAL_CALL_HOUSE_WINDOW_MS,
  VIRTUAL_CALL_LIMITER_MAX_ORGS,
  VIRTUAL_CALL_MAX_CONCURRENT_PER_HUB,
  VIRTUAL_CALL_MAX_PER_HOUSE,
  VIRTUAL_CALL_REJECTION_ALERT_THRESHOLD,
  VIRTUAL_CALL_REJECTION_ALERT_WINDOW_MS,
} from './virtual-call-limits';

describe('VirtualCallLimiter (alertas de las llamadas por la vía virtual)', () => {
  const ORG = 'org-1';
  const T0 = 1_800_000_000_000;
  let limiter: VirtualCallLimiter;

  beforeEach(() => {
    limiter = new VirtualCallLimiter();
  });

  afterEach(() => {
    limiter.onModuleDestroy();
  });

  it('los valores documentados (docs/modulos/kiosco-virtual.md)', () => {
    expect(VIRTUAL_CALL_MAX_CONCURRENT_PER_HUB).toBe(2);
    expect(VIRTUAL_CALL_DAILY_CAP_PER_ORG).toBe(60);
    expect(VIRTUAL_CALL_MAX_PER_HOUSE).toBe(3);
    expect(VIRTUAL_CALL_HOUSE_WINDOW_MS).toBe(30 * 60_000);
    expect(VIRTUAL_CALL_REJECTION_ALERT_THRESHOLD).toBe(10);
    expect(VIRTUAL_CALL_REJECTION_ALERT_WINDOW_MS).toBe(10 * 60_000);
  });

  it('rechazos: alerta UNA vez al llegar al umbral y no se repite dentro de la ventana', () => {
    const results: boolean[] = [];
    for (let i = 0; i < VIRTUAL_CALL_REJECTION_ALERT_THRESHOLD + 5; i++) {
      results.push(limiter.recordRejectionAndShouldAlert(ORG, T0 + i * 1_000));
    }

    expect(results.filter(Boolean)).toHaveLength(1);
    expect(results[VIRTUAL_CALL_REJECTION_ALERT_THRESHOLD - 1]).toBe(true);
  });

  it('rechazos: bajo el umbral no alerta, y los viejos salen de la ventana', () => {
    for (let i = 0; i < VIRTUAL_CALL_REJECTION_ALERT_THRESHOLD - 1; i++) {
      expect(limiter.recordRejectionAndShouldAlert(ORG, T0)).toBe(false);
    }

    expect(
      limiter.recordRejectionAndShouldAlert(
        ORG,
        T0 + VIRTUAL_CALL_REJECTION_ALERT_WINDOW_MS + 1,
      ),
    ).toBe(false);
  });

  it('rechazos: pasada la ventana, un nuevo estallido vuelve a alertar', () => {
    for (let i = 0; i < VIRTUAL_CALL_REJECTION_ALERT_THRESHOLD; i++) {
      limiter.recordRejectionAndShouldAlert(ORG, T0);
    }
    const later = T0 + VIRTUAL_CALL_REJECTION_ALERT_WINDOW_MS + 1;
    const results: boolean[] = [];
    for (let i = 0; i < VIRTUAL_CALL_REJECTION_ALERT_THRESHOLD; i++) {
      results.push(limiter.recordRejectionAndShouldAlert(ORG, later + i));
    }

    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it('rechazos: los condominios no se mezclan', () => {
    for (let i = 0; i < VIRTUAL_CALL_REJECTION_ALERT_THRESHOLD - 1; i++) {
      limiter.recordRejectionAndShouldAlert(ORG, T0);
    }

    expect(limiter.recordRejectionAndShouldAlert('org-2', T0)).toBe(false);
    expect(limiter.recordRejectionAndShouldAlert(ORG, T0)).toBe(true);
  });

  it('tope diario: alerta una vez por ventana y por condominio', () => {
    expect(limiter.shouldAlertDailyCap(ORG, T0)).toBe(true);
    expect(limiter.shouldAlertDailyCap(ORG, T0 + 60_000)).toBe(false);
    expect(limiter.shouldAlertDailyCap('org-2', T0 + 60_000)).toBe(true);
    expect(
      limiter.shouldAlertDailyCap(ORG, T0 + VIRTUAL_CALL_DAILY_ALERT_WINDOW_MS),
    ).toBe(true);
  });

  it('memoria acotada: tope de condominios y purga por expiración', () => {
    for (let i = 0; i < VIRTUAL_CALL_LIMITER_MAX_ORGS + 50; i++) {
      limiter.shouldAlertDailyCap(`org-${i}`, T0);
      limiter.recordRejectionAndShouldAlert(`org-${i}`, T0);
    }
    // Two bounded maps here (rejections and daily alerts).
    expect(limiter.size()).toBeLessThanOrEqual(
      2 * VIRTUAL_CALL_LIMITER_MAX_ORGS,
    );

    limiter.purge(T0 + VIRTUAL_CALL_DAILY_ALERT_WINDOW_MS + 1);

    expect(limiter.size()).toBe(0);
  });
});
