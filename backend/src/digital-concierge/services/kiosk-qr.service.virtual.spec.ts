import type { AuditService } from '../../audit/audit.service';
import type { HubGateway } from '../../hub/hub.gateway';
import type { NotificationsService } from '../../notifications/notifications.service';
import type { UsersService } from '../../users/users.service';
import {
  Visit,
  VisitStatus,
  VisitType,
} from '../../visits/entities/visit.entity';
import { VisitEntryAlreadyRegisteredException } from '../../visits/visit-entry-already-registered.exception';
import type {
  VisitAccessValidation,
  VisitsService,
} from '../../visits/visits.service';
import {
  VIRTUAL_FAILURE_ALERT_THRESHOLD,
  VIRTUAL_REDEEM_CLEAN_IP_RESERVE_PER_MINUTE,
  VIRTUAL_REDEEM_MAX_PER_MINUTE_PER_ORG,
  VirtualKioskLimiter,
} from '../virtual-access/virtual-kiosk-limiter';
import { KioskQrService, type KioskRedeemer } from './kiosk-qr.service';
import {
  KIOSK_TYPED_MAX_FAILURES,
  KioskTypedCodeLimiter,
} from './kiosk-typed-code-limiter';

describe('KioskQrService - vía virtual (celular del visitante)', () => {
  const ORG = '11111111-1111-4111-8111-111111111111';
  const OTHER_ORG = '22222222-2222-4222-8222-222222222222';
  const VISIT_ID = 'a3f1c2d4-5b6e-4f70-8a91-b2c3d4e5f607';
  const HOST_ID = 'host-1';
  const QR = 'SECRETQRCODE1234';
  const SHORT = 'K7M2X9PQ';

  function phone(
    ip = '203.0.113.7',
    visitorId = 'V'.repeat(22),
  ): KioskRedeemer {
    return {
      hubId: `vk-${ORG}`,
      organizationId: ORG,
      virtual: { visitorId, clientIp: ip },
    };
  }

  let visitsService: {
    validateAccess: jest.Mock;
    checkIn: jest.Mock;
    unitIdentifierOfUser: jest.Mock;
  };
  let usersService: { isActiveMemberOfOrganization: jest.Mock };
  let hubGateway: { sendDoorOpen: jest.Mock };
  let notificationsService: { notify: jest.Mock };
  let auditService: {
    log: jest.Mock<Promise<unknown>, [Record<string, unknown>]>;
  };
  let physicalLimiter: KioskTypedCodeLimiter;
  let virtualLimiter: VirtualKioskLimiter;
  let service: KioskQrService;

  function makeVisit(overrides: Partial<Visit> = {}): Visit {
    return {
      id: VISIT_ID,
      organizationId: ORG,
      type: VisitType.PEDESTRIAN,
      status: VisitStatus.PENDING,
      visitorName: 'Juan Pérez',
      qrCode: QR,
      usedCount: 0,
      maxUses: 1,
      host: { id: HOST_ID },
      validFrom: new Date(Date.now() - 60_000),
      validUntil: new Date(Date.now() + 3_600_000),
      ...overrides,
    } as Visit;
  }

  function valid(visit: Visit): VisitAccessValidation {
    return { valid: true, visit, message: 'ok' };
  }

  function invalid(visit?: Visit): VisitAccessValidation {
    return { valid: false, visit, message: 'no' };
  }

  beforeEach(() => {
    visitsService = {
      validateAccess: jest.fn().mockResolvedValue(valid(makeVisit())),
      checkIn: jest.fn().mockResolvedValue(makeVisit()),
      unitIdentifierOfUser: jest.fn().mockResolvedValue(null),
    };
    usersService = {
      isActiveMemberOfOrganization: jest.fn().mockResolvedValue(true),
    };
    hubGateway = { sendDoorOpen: jest.fn().mockReturnValue(1) };
    notificationsService = { notify: jest.fn().mockResolvedValue([]) };
    auditService = {
      log: jest
        .fn<Promise<unknown>, [Record<string, unknown>]>()
        .mockResolvedValue({}),
    };
    physicalLimiter = new KioskTypedCodeLimiter();
    virtualLimiter = new VirtualKioskLimiter();
    service = new KioskQrService(
      visitsService as unknown as VisitsService,
      usersService as unknown as UsersService,
      hubGateway as unknown as HubGateway,
      notificationsService as unknown as NotificationsService,
      auditService as unknown as AuditService,
      physicalLimiter,
      virtualLimiter,
    );
  });

  afterEach(() => {
    virtualLimiter.onModuleDestroy();
  });

  describe('canje feliz', () => {
    it('código corto: check-in con canal virtual-kiosk y apertura a los hubs físicos (nunca al kiosco virtual)', async () => {
      const result = await service.redeem(phone(), SHORT, 'typed');

      expect(result).toEqual({
        status: 'granted',
        access: 'pedestrian',
        doorOpened: true,
      });
      expect(visitsService.checkIn).toHaveBeenCalledWith(
        VISIT_ID,
        { organizationId: ORG },
        { channel: 'virtual-kiosk', onlyFromStatus: VisitStatus.PENDING },
      );
      expect(hubGateway.sendDoorOpen).toHaveBeenCalledWith(
        { hubId: null, organizationId: ORG },
        expect.objectContaining({ type: 'pedestrian', visitId: VISIT_ID }),
      );
    });

    it('acepta también el qrCode largo (misma credencial; sin restricción por source)', async () => {
      for (const source of ['camera', 'typed'] as const) {
        visitsService.checkIn.mockClear();
        await expect(
          service.redeem(phone(), QR, source),
        ).resolves.toMatchObject({ status: 'granted' });
        expect(visitsService.checkIn).toHaveBeenCalledTimes(1);
      }
    });

    it('audita canal, visitorId e IP (sin el código)', async () => {
      await service.redeem(
        phone('203.0.113.7', 'Q'.repeat(22)),
        SHORT,
        'typed',
      );

      const entry = auditService.log.mock.calls[0][0] as {
        newValue: Record<string, unknown>;
        metadata?: { ip?: string };
        description: string;
      };
      expect(entry.newValue).toMatchObject({
        source: 'virtual-kiosk',
        visitorId: 'Q'.repeat(22),
        hubId: `vk-${ORG}`,
        result: 'granted',
      });
      expect(entry.metadata).toEqual({ ip: '203.0.113.7' });
      expect(entry.description).toContain('virtual');
      const serialized = JSON.stringify(auditService.log.mock.calls);
      expect(serialized).not.toContain(SHORT);
      expect(serialized).not.toContain(QR);
    });

    it('el kiosco físico sigue auditando source=kiosk, canal kiosk y sin metadata de IP', async () => {
      await service.redeem(
        { hubId: 'kiosk-1', organizationId: ORG },
        QR,
        'camera',
      );

      expect(visitsService.checkIn).toHaveBeenCalledWith(
        VISIT_ID,
        { organizationId: ORG },
        { channel: 'kiosk', onlyFromStatus: VisitStatus.PENDING },
      );
      const entry = auditService.log.mock.calls[0][0] as {
        newValue: Record<string, unknown>;
        metadata?: unknown;
      };
      expect(entry.newValue).toMatchObject({ source: 'kiosk' });
      expect(entry.newValue).not.toHaveProperty('visitorId');
      expect(entry.metadata).toBeUndefined();
    });
  });

  describe('canje denegado', () => {
    it('visita de otro condominio -> invalid genérico y sin escrituras', async () => {
      visitsService.validateAccess.mockResolvedValue(
        valid(makeVisit({ organizationId: OTHER_ORG })),
      );

      await expect(service.redeem(phone(), SHORT, 'typed')).resolves.toEqual({
        status: 'denied',
        reason: 'invalid',
      });
      expect(visitsService.checkIn).not.toHaveBeenCalled();
      expect(hubGateway.sendDoorOpen).not.toHaveBeenCalled();
    });

    it.each([
      ['expirada', VisitStatus.EXPIRED],
      ['completada', VisitStatus.COMPLETED],
      ['ya adentro', VisitStatus.ACTIVE],
    ])(
      'visita %s con forma de código corto -> sin oráculo, sin check-in',
      async (_l, status) => {
        visitsService.validateAccess.mockResolvedValue(
          invalid(makeVisit({ status })),
        );

        const result = await service.redeem(phone(), SHORT, 'typed');

        expect(result).toEqual({ status: 'denied', reason: 'invalid' });
        expect(visitsService.checkIn).not.toHaveBeenCalled();
        expect(hubGateway.sendDoorOpen).not.toHaveBeenCalled();
      },
    );

    it('código inexistente -> invalid genérico', async () => {
      visitsService.validateAccess.mockResolvedValue(invalid());

      await expect(service.redeem(phone(), SHORT, 'typed')).resolves.toEqual({
        status: 'denied',
        reason: 'invalid',
      });
    });
  });

  describe('límites por IP, no por kiosco', () => {
    beforeEach(() => {
      visitsService.validateAccess.mockResolvedValue(invalid());
    });

    it('5 fallos seguidos pausan a ESA IP; otro celular del condominio sigue pudiendo teclear', async () => {
      for (let i = 0; i < KIOSK_TYPED_MAX_FAILURES - 1; i += 1) {
        await service.redeem(phone('1.1.1.1'), SHORT, 'typed');
      }
      const fifth = await service.redeem(phone('1.1.1.1'), SHORT, 'typed');
      expect(fifth).toEqual({
        status: 'denied',
        reason: 'too_many_attempts',
        retryAfterSeconds: 60,
      });

      visitsService.validateAccess.mockClear();
      const paused = await service.redeem(phone('1.1.1.1'), SHORT, 'typed');
      expect(paused).toMatchObject({
        status: 'denied',
        reason: 'too_many_attempts',
      });
      expect(visitsService.validateAccess).not.toHaveBeenCalled();

      visitsService.validateAccess.mockResolvedValue(valid(makeVisit()));
      await expect(
        service.redeem(phone('2.2.2.2'), SHORT, 'typed'),
      ).resolves.toMatchObject({ status: 'granted' });
    });

    it('la pausa de una IP no toca al kiosco físico del mismo condominio', async () => {
      for (let i = 0; i < KIOSK_TYPED_MAX_FAILURES; i += 1) {
        await service.redeem(phone('1.1.1.1'), SHORT, 'typed');
      }

      expect(physicalLimiter.retryAfterSeconds(`vk-${ORG}`)).toBe(0);
      expect(physicalLimiter.retryAfterSeconds('kiosk-1')).toBe(0);
    });

    it('un valor con forma de qrCode largo fallido cuenta igual para la pausa de esa IP', async () => {
      const results: unknown[] = [];
      for (let i = 0; i < KIOSK_TYPED_MAX_FAILURES; i += 1) {
        results.push(await service.redeem(phone('1.1.1.1'), QR, 'camera'));
      }

      expect(results[0]).toEqual({ status: 'denied', reason: 'invalid' });
      expect(results[KIOSK_TYPED_MAX_FAILURES - 1]).toEqual({
        status: 'denied',
        reason: 'too_many_attempts',
        retryAfterSeconds: 60,
      });
      visitsService.validateAccess.mockClear();
      // Paused for any shape: neither a long code nor a short one is evaluated.
      await expect(
        service.redeem(phone('1.1.1.1'), QR, 'camera'),
      ).resolves.toMatchObject({ reason: 'too_many_attempts' });
      await expect(
        service.redeem(phone('1.1.1.1'), SHORT, 'typed'),
      ).resolves.toMatchObject({ reason: 'too_many_attempts' });
      expect(visitsService.validateAccess).not.toHaveBeenCalled();
    });

    it('mezclar formas no esquiva la pausa (corto y largo suman al mismo contador)', async () => {
      for (let i = 0; i < KIOSK_TYPED_MAX_FAILURES - 1; i += 1) {
        await service.redeem(phone('1.1.1.1'), i % 2 ? QR : SHORT, 'typed');
      }

      await expect(
        service.redeem(phone('1.1.1.1'), QR, 'camera'),
      ).resolves.toMatchObject({ reason: 'too_many_attempts' });
    });

    it('los rechazos por pausa NO escriben una fila de auditoría cada uno: una por ventana y condominio', async () => {
      for (let i = 0; i < KIOSK_TYPED_MAX_FAILURES; i += 1) {
        await service.redeem(phone('1.1.1.1'), SHORT, 'typed');
      }
      for (let i = 0; i < KIOSK_TYPED_MAX_FAILURES; i += 1) {
        await service.redeem(phone('3.3.3.3'), SHORT, 'typed');
      }
      auditService.log.mockClear();

      for (let i = 0; i < 25; i += 1) {
        await service.redeem(phone('1.1.1.1'), SHORT, 'typed');
        await service.redeem(phone('3.3.3.3'), SHORT, 'typed');
      }

      expect(auditService.log).toHaveBeenCalledTimes(1);
      expect(auditService.log.mock.calls[0][0]).toMatchObject({
        organizationId: ORG,
        newValue: { result: 'denied', reason: 'too_many_attempts' },
      });
    });

    it('un acierto reinicia el contador de esa IP', async () => {
      for (let i = 0; i < KIOSK_TYPED_MAX_FAILURES - 1; i += 1) {
        await service.redeem(phone('1.1.1.1'), SHORT, 'typed');
      }
      visitsService.validateAccess.mockResolvedValue(valid(makeVisit()));
      await service.redeem(phone('1.1.1.1'), SHORT, 'typed');

      visitsService.validateAccess.mockResolvedValue(invalid());
      for (let i = 0; i < KIOSK_TYPED_MAX_FAILURES - 1; i += 1) {
        await expect(
          service.redeem(phone('1.1.1.1'), SHORT, 'typed'),
        ).resolves.toEqual({ status: 'denied', reason: 'invalid' });
      }
    });
  });

  describe('alerta a nivel condominio', () => {
    beforeEach(() => {
      visitsService.validateAccess.mockResolvedValue(invalid());
    });

    it('al superar el umbral (sumando IP distintas) avisa a portería UNA vez, sin pausar a nadie', async () => {
      let lastResult: unknown;
      for (let i = 0; i < VIRTUAL_FAILURE_ALERT_THRESHOLD + 5; i += 1) {
        // Una IP distinta por intento: ninguna alcanza su propia pausa.
        lastResult = await service.redeem(
          phone(`10.0.${Math.floor(i / 200)}.${i % 200}`),
          SHORT,
          'typed',
        );
      }

      expect(notificationsService.notify).toHaveBeenCalledTimes(1);
      expect(notificationsService.notify).toHaveBeenCalledWith(
        expect.objectContaining({
          eventKey: 'kiosk.codes-blocked',
          recipients: { organizationId: ORG },
        }),
      );
      // Nadie quedó pausado: sigue la respuesta genérica.
      expect(lastResult).toEqual({ status: 'denied', reason: 'invalid' });
    });

    it('bajo el umbral no alerta', async () => {
      for (let i = 0; i < VIRTUAL_FAILURE_ALERT_THRESHOLD - 1; i += 1) {
        await service.redeem(phone(`10.0.0.${i}`), SHORT, 'typed');
      }

      expect(notificationsService.notify).not.toHaveBeenCalled();
    });

    it('un reintento de quien ya está adentro no cuenta como código inválido', async () => {
      // Carrera: la visita sigue PENDING al validar y ya está adentro al registrar.
      visitsService.validateAccess.mockResolvedValue(valid(makeVisit()));
      visitsService.checkIn.mockRejectedValue(
        new VisitEntryAlreadyRegisteredException(),
      );

      for (let i = 0; i < VIRTUAL_FAILURE_ALERT_THRESHOLD + 2; i += 1) {
        await service.redeem(phone(`10.1.0.${i}`), QR, 'typed');
      }

      expect(notificationsService.notify).not.toHaveBeenCalled();
    });
  });

  describe('fusible por condominio', () => {
    /** `count` failed redeems, each from a different IP (none reaches its own pause). */
    async function failFromDistinctIps(count: number): Promise<void> {
      visitsService.validateAccess.mockResolvedValue(invalid());
      for (let i = 0; i < count; i += 1) {
        await service.redeem(phone(`10.2.${i}.1`), QR, 'camera');
      }
    }

    it('los aciertos no consumen el fusible: muchos canjes válidos seguidos pasan todos', async () => {
      for (let i = 0; i < VIRTUAL_REDEEM_MAX_PER_MINUTE_PER_ORG + 20; i += 1) {
        await expect(
          service.redeem(phone(`10.3.${i}.1`), SHORT, 'typed'),
        ).resolves.toMatchObject({ status: 'granted' });
      }
    });

    it('saturado por fallos: una IP que ya falló recibe too_many_attempts sin evaluar el código', async () => {
      await failFromDistinctIps(VIRTUAL_REDEEM_MAX_PER_MINUTE_PER_ORG);
      visitsService.validateAccess.mockClear();

      const result = await service.redeem(phone('10.2.0.1'), SHORT, 'typed');

      expect(result).toEqual({
        status: 'denied',
        reason: 'too_many_attempts',
        retryAfterSeconds: 60,
      });
      expect(visitsService.validateAccess).not.toHaveBeenCalled();
    });

    it(`saturado: un visitante desde una IP limpia todavía canjea su código (reserva de ${VIRTUAL_REDEEM_CLEAN_IP_RESERVE_PER_MINUTE} por minuto)`, async () => {
      await failFromDistinctIps(VIRTUAL_REDEEM_MAX_PER_MINUTE_PER_ORG);
      visitsService.validateAccess.mockResolvedValue(valid(makeVisit()));

      for (let i = 0; i < VIRTUAL_REDEEM_CLEAN_IP_RESERVE_PER_MINUTE; i += 1) {
        await expect(
          service.redeem(phone(`172.16.${i}.1`), SHORT, 'typed'),
        ).resolves.toMatchObject({ status: 'granted' });
      }
      // The reserve is spent: the next clean IP has to wait for the window.
      await expect(
        service.redeem(phone('172.16.99.1'), SHORT, 'typed'),
      ).resolves.toMatchObject({ reason: 'too_many_attempts' });
    });

    it('una IP en pausa no consume el fusible (insistir pausado no acerca al condominio al corte)', async () => {
      visitsService.validateAccess.mockResolvedValue(invalid());
      for (let i = 0; i < KIOSK_TYPED_MAX_FAILURES; i += 1) {
        await service.redeem(phone('1.1.1.1'), SHORT, 'typed');
      }
      for (let i = 0; i < VIRTUAL_REDEEM_MAX_PER_MINUTE_PER_ORG * 2; i += 1) {
        await service.redeem(phone('1.1.1.1'), SHORT, 'typed');
      }
      visitsService.validateAccess.mockResolvedValue(valid(makeVisit()));

      // Another phone that already failed once is still served: not saturated.
      visitsService.validateAccess.mockResolvedValueOnce(invalid());
      await service.redeem(phone('2.2.2.2'), SHORT, 'typed');
      await expect(
        service.redeem(phone('2.2.2.2'), SHORT, 'typed'),
      ).resolves.toMatchObject({ status: 'granted' });
    });

    it('los rechazos del fusible: UNA fila de auditoría y UNA alerta por ventana, no una por petición', async () => {
      await failFromDistinctIps(VIRTUAL_REDEEM_MAX_PER_MINUTE_PER_ORG);
      auditService.log.mockClear();
      notificationsService.notify.mockClear();

      for (let i = 0; i < 40; i += 1) {
        await service.redeem(phone(`10.2.${i}.1`), SHORT, 'typed');
      }

      expect(auditService.log).toHaveBeenCalledTimes(1);
      expect(notificationsService.notify).toHaveBeenCalledTimes(1);
      const [alert] = notificationsService.notify.mock.calls[0] as [
        { title: string; message: string },
      ];
      expect(alert.title).toBe(
        'Ingreso por código limitado en el acceso virtual',
      );
      expect(alert.message).not.toContain('No se bloqueó a nadie');
    });
  });
});
