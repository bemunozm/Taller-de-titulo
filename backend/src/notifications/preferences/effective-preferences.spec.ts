import { NOTIFICATION_CATALOG } from '../catalog/notification-catalog';
import {
  DEFAULT_DO_NOT_DISTURB,
  effectiveInApp,
  effectivePush,
  inAppFactoryDefault,
  isPushSilencedByDoNotDisturb,
  pushFactoryDefault,
  type DoNotDisturbSettings,
} from './effective-preferences';

const NIGHT_ON: DoNotDisturbSettings = {
  enabled: true,
  from: '22:00',
  to: '07:00',
  allowUrgent: true,
};
/** 23:00 en Chile (verano). */
const DURING = new Date('2026-12-10T02:00:00Z');
/** 12:00 en Chile. */
const OUTSIDE = new Date('2026-12-10T15:00:00Z');

describe('preferencias efectivas', () => {
  describe('dentro de Vigilia', () => {
    it('lo bloqueado es siempre verdadero, aunque haya una preferencia guardada en contra', () => {
      const pending = NOTIFICATION_CATALOG['vehicle.pending'];
      expect(effectiveInApp(pending, { inApp: false, push: null })).toBe(true);
      expect(
        effectiveInApp(NOTIFICATION_CATALOG['guardian.alert'], {
          inApp: false,
          push: null,
        }),
      ).toBe(true);
    });

    it('sin preferencia vale el de fábrica; con preferencia, la del usuario', () => {
      const arrived = NOTIFICATION_CATALOG['visit.arrived'];
      expect(effectiveInApp(arrived, undefined)).toBe(true);
      expect(effectiveInApp(arrived, { inApp: false, push: null })).toBe(false);
      const allowed = NOTIFICATION_CATALOG['plate.read-allowed'];
      expect(effectiveInApp(allowed, undefined)).toBe(false);
      expect(effectiveInApp(allowed, { inApp: true, push: null })).toBe(true);
    });
  });

  describe('con la app cerrada', () => {
    it('un aviso que no admite el canal nunca lo usa', () => {
      const created = NOTIFICATION_CATALOG['visit.created'];
      expect(effectivePush(created, { inApp: null, push: true })).toBe(false);
    });

    it('"activado" viene prendido, "opcional" viene apagado y el usuario puede cambiarlo', () => {
      const unauthorized = NOTIFICATION_CATALOG['vehicle.unauthorized'];
      const manualOpen = NOTIFICATION_CATALOG['gate.manual-open'];
      expect(effectivePush(unauthorized, undefined)).toBe(true);
      expect(effectivePush(unauthorized, { inApp: null, push: false })).toBe(
        false,
      );
      expect(effectivePush(manualOpen, undefined)).toBe(false);
      expect(effectivePush(manualOpen, { inApp: null, push: true })).toBe(true);
    });

    it('valores de fábrica', () => {
      expect(pushFactoryDefault(NOTIFICATION_CATALOG['camera.down'])).toBe(
        true,
      );
      expect(pushFactoryDefault(NOTIFICATION_CATALOG['account.changed'])).toBe(
        false,
      );
      expect(
        inAppFactoryDefault(NOTIFICATION_CATALOG['plate.read-allowed']),
      ).toBe(false);
    });
  });

  describe('"No molestar" sobre el canal con la app cerrada', () => {
    it('fuera del horario no silencia nada', () => {
      expect(
        isPushSilencedByDoNotDisturb(
          NOTIFICATION_CATALOG['camera.down'],
          NIGHT_ON,
          OUTSIDE,
        ),
      ).toBe(false);
    });

    it('dentro del horario silencia lo no urgente', () => {
      expect(
        isPushSilencedByDoNotDisturb(
          NOTIFICATION_CATALOG['camera.down'],
          NIGHT_ON,
          DURING,
        ),
      ).toBe(true);
      expect(
        isPushSilencedByDoNotDisturb(
          NOTIFICATION_CATALOG['vehicle.unauthorized'],
          NIGHT_ON,
          DURING,
        ),
      ).toBe(true);
    });

    it('lo urgente pasa (pide respuesta y alerta del Guardián) mientras "lo urgente suena igual"', () => {
      for (const key of [
        'vehicle.pending',
        'intercom.call',
        'guardian.alert',
      ] as const) {
        expect(
          isPushSilencedByDoNotDisturb(
            NOTIFICATION_CATALOG[key],
            NIGHT_ON,
            DURING,
          ),
        ).toBe(false);
      }
    });

    it('si el usuario desactiva "lo urgente suena igual", también se silencia lo urgente', () => {
      const strict = { ...NIGHT_ON, allowUrgent: false };
      expect(
        isPushSilencedByDoNotDisturb(
          NOTIFICATION_CATALOG['vehicle.pending'],
          strict,
          DURING,
        ),
      ).toBe(true);
    });

    it('por defecto "No molestar" está apagado y lo urgente suena igual', () => {
      expect(DEFAULT_DO_NOT_DISTURB.enabled).toBe(false);
      expect(DEFAULT_DO_NOT_DISTURB.allowUrgent).toBe(true);
      expect(
        isPushSilencedByDoNotDisturb(
          NOTIFICATION_CATALOG['camera.down'],
          DEFAULT_DO_NOT_DISTURB,
          DURING,
        ),
      ).toBe(false);
    });
  });
});
