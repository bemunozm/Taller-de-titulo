import { BadRequestException, ConflictException } from '@nestjs/common';
import type { AuditService } from '../../audit/audit.service';
import {
  AuditAction,
  AuditModule,
} from '../../audit/entities/audit-log.entity';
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
import { KioskQrService, type KioskRedeemer } from './kiosk-qr.service';
import { KioskTypedCodeLimiter } from './kiosk-typed-code-limiter';
import { anyString } from '../../test-utils/matchers';
import { VirtualKioskLimiter } from '../virtual-access/virtual-kiosk-limiter';

describe('KioskQrService', () => {
  const ORG = '11111111-1111-4111-8111-111111111111';
  const OTHER_ORG = '22222222-2222-4222-8222-222222222222';
  const VISIT_ID = 'a3f1c2d4-5b6e-4f70-8a91-b2c3d4e5f607';
  const HOST_ID = 'host-1';
  const QR = 'SECRETQRCODE1234';
  const KIOSK: KioskRedeemer = { hubId: 'kiosk-1', organizationId: ORG };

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
  let limiter: KioskTypedCodeLimiter;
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

  function containing(shape: Record<string, unknown>): Record<string, unknown> {
    return expect.objectContaining(shape) as Record<string, unknown>;
  }

  function valid(visit: Visit): VisitAccessValidation {
    return { valid: true, visit, message: 'Acceso autorizado' };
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
    notificationsService = {
      notify: jest.fn().mockResolvedValue([]),
    };
    auditService = {
      log: jest
        .fn<Promise<unknown>, [Record<string, unknown>]>()
        .mockResolvedValue({}),
    };
    limiter = new KioskTypedCodeLimiter();
    service = new KioskQrService(
      visitsService as unknown as VisitsService,
      usersService as unknown as UsersService,
      hubGateway as unknown as HubGateway,
      notificationsService as unknown as NotificationsService,
      auditService as unknown as AuditService,
      limiter,
      new VirtualKioskLimiter(),
    );
  });

  function expectNoWrites(): void {
    expect(visitsService.checkIn).not.toHaveBeenCalled();
    expect(hubGateway.sendDoorOpen).not.toHaveBeenCalled();
  }

  describe('concedido', () => {
    it('peatonal: check-in con scope del condominio, apertura a hubs físicos y respuesta sin PII', async () => {
      const result = await service.redeem(KIOSK, QR);

      expect(result).toEqual({
        status: 'granted',
        access: 'pedestrian',
        doorOpened: true,
      });
      expect(visitsService.validateAccess).toHaveBeenCalledWith(QR, 'qr');
      expect(usersService.isActiveMemberOfOrganization).toHaveBeenCalledWith(
        HOST_ID,
        ORG,
      );
      expect(visitsService.checkIn).toHaveBeenCalledWith(
        VISIT_ID,
        { organizationId: ORG },
        { channel: 'kiosk', onlyFromStatus: VisitStatus.PENDING },
      );
      expect(hubGateway.sendDoorOpen).toHaveBeenCalledWith(
        { hubId: null, organizationId: ORG },
        {
          type: 'pedestrian',
          visitId: VISIT_ID,
          commandId: anyString(),
        },
      );
      expect(notificationsService.notify).not.toHaveBeenCalled();
      expect(JSON.stringify(result)).not.toContain('Juan');
    });

    it('vehicular -> access vehicular y type vehicular en la orden', async () => {
      visitsService.validateAccess.mockResolvedValue(
        valid(makeVisit({ type: VisitType.VEHICULAR })),
      );

      const result = await service.redeem(KIOSK, QR);

      expect(result).toEqual({
        status: 'granted',
        access: 'vehicular',
        doorOpened: true,
      });
      expect(hubGateway.sendDoorOpen).toHaveBeenCalledWith(
        { hubId: null, organizationId: ORG },
        { type: 'vehicular', visitId: VISIT_ID, commandId: anyString() },
      );
    });

    it.each<[string, Partial<Visit>]>([
      ['READY_FOR_REENTRY', { status: VisitStatus.READY_FOR_REENTRY }],
      [
        'READY_FOR_REENTRY con usos',
        { status: VisitStatus.READY_FOR_REENTRY, usedCount: 1, maxUses: 3 },
      ],
      ['PENDING con usedCount > 0', { usedCount: 1, maxUses: 3 }],
    ])(
      'reingreso (%s) -> no_uses_left sin check-in ni apertura',
      async (_label, overrides) => {
        visitsService.validateAccess.mockResolvedValue(
          valid(makeVisit(overrides)),
        );

        await expect(service.redeem(KIOSK, QR)).resolves.toEqual({
          status: 'denied',
          reason: 'no_uses_left',
        });
        expectNoWrites();
      },
    );

    it('el check-in ocurre ANTES de la orden de apertura', async () => {
      const order: string[] = [];
      visitsService.checkIn.mockImplementation(() => {
        order.push('checkIn');
        return Promise.resolve(makeVisit());
      });
      hubGateway.sendDoorOpen.mockImplementation(() => {
        order.push('door');
        return 1;
      });

      await service.redeem(KIOSK, QR);

      expect(order).toEqual(['checkIn', 'door']);
    });
  });

  describe('0 hubs físicos entregados', () => {
    it('doorOpened false, ingreso registrado y alerta a conserjería del condominio', async () => {
      hubGateway.sendDoorOpen.mockReturnValue(0);

      const result = await service.redeem(KIOSK, QR);

      expect(result).toEqual({
        status: 'granted',
        access: 'pedestrian',
        doorOpened: false,
      });
      expect(visitsService.checkIn).toHaveBeenCalledTimes(1);
      expect(notificationsService.notify).toHaveBeenCalledWith(
        expect.objectContaining({
          eventKey: 'gate.not-opened',
          recipients: { organizationId: ORG },
          data: { visitId: VISIT_ID, hubId: 'kiosk-1' },
        }),
      );
    });

    it('portería necesita saber a qué casa va: la unidad del anfitrión va en el texto y en los datos', async () => {
      hubGateway.sendDoorOpen.mockReturnValue(0);
      visitsService.unitIdentifierOfUser.mockResolvedValue('A-303');

      await service.redeem(KIOSK, QR);

      expect(visitsService.unitIdentifierOfUser).toHaveBeenCalledWith(HOST_ID);
      expect(notificationsService.notify).toHaveBeenCalledWith(
        expect.objectContaining({
          eventKey: 'gate.not-opened',
          message: expect.stringContaining('Unidad A-303.') as unknown,
          data: {
            visitId: VISIT_ID,
            hubId: 'kiosk-1',
            unitIdentifier: 'A-303',
          },
        }),
      );
    });

    it('si el gateway lanza, tampoco se declara abierta y se alerta', async () => {
      hubGateway.sendDoorOpen.mockImplementation(() => {
        throw new Error('socket caído');
      });

      const result = await service.redeem(KIOSK, QR);

      expect(result).toMatchObject({ status: 'granted', doorOpened: false });
      expect(notificationsService.notify).toHaveBeenCalled();
    });

    it('si la alerta falla, el canje igual responde concedido', async () => {
      hubGateway.sendDoorOpen.mockReturnValue(0);
      notificationsService.notify.mockRejectedValue(new Error('boom'));

      await expect(service.redeem(KIOSK, QR)).resolves.toMatchObject({
        status: 'granted',
        doorOpened: false,
      });
    });
  });

  describe('denegado (sin check-in ni apertura)', () => {
    const past = new Date(Date.now() - 3_600_000);
    const future = new Date(Date.now() + 3_600_000);

    it.each<[string, VisitAccessValidation, string]>([
      ['código inexistente', invalid(undefined), 'invalid'],
      [
        'visita cancelada',
        invalid(makeVisit({ status: VisitStatus.CANCELLED })),
        'invalid',
      ],
      [
        'pendiente de aprobación',
        invalid(makeVisit({ status: VisitStatus.AWAITING_APPROVAL })),
        'invalid',
      ],
      [
        'rechazada',
        invalid(makeVisit({ status: VisitStatus.DENIED })),
        'invalid',
      ],
      [
        'aún no vigente',
        invalid(makeVisit({ validFrom: future, validUntil: future })),
        'not_yet_valid',
      ],
      [
        'ventana vencida',
        invalid(makeVisit({ validFrom: past, validUntil: past })),
        'expired',
      ],
      [
        'estado expirada',
        invalid(makeVisit({ status: VisitStatus.EXPIRED })),
        'expired',
      ],
      [
        'completada',
        invalid(makeVisit({ status: VisitStatus.COMPLETED })),
        'no_uses_left',
      ],
      [
        'reingreso sin usos',
        invalid(
          makeVisit({
            status: VisitStatus.READY_FOR_REENTRY,
            usedCount: 1,
            maxUses: 1,
          }),
        ),
        'no_uses_left',
      ],
    ])('%s -> %s', async (_label, validation, reason) => {
      visitsService.validateAccess.mockResolvedValue(validation);

      await expect(service.redeem(KIOSK, QR)).resolves.toEqual({
        status: 'denied',
        reason,
      });
      expectNoWrites();
    });

    it('anfitrión ya no miembro activo -> host_inactive', async () => {
      usersService.isActiveMemberOfOrganization.mockResolvedValue(false);

      await expect(service.redeem(KIOSK, QR)).resolves.toEqual({
        status: 'denied',
        reason: 'host_inactive',
      });
      expectNoWrites();
    });

    it('anfitrión deshabilitado (join nulo) -> host_inactive sin consultar membresía', async () => {
      visitsService.validateAccess.mockResolvedValue(
        valid(makeVisit({ host: null as never })),
      );

      await expect(service.redeem(KIOSK, QR)).resolves.toEqual({
        status: 'denied',
        reason: 'host_inactive',
      });
      expect(usersService.isActiveMemberOfOrganization).not.toHaveBeenCalled();
      expectNoWrites();
    });

    it('carrera: check-in con otro Conflict o BadRequest -> invalid, sin abrir', async () => {
      for (const error of [
        new ConflictException('estado'),
        new BadRequestException('ventana'),
      ]) {
        visitsService.checkIn.mockRejectedValueOnce(error);
        await expect(service.redeem(KIOSK, QR)).resolves.toEqual({
          status: 'denied',
          reason: 'invalid',
        });
      }
      expect(hubGateway.sendDoorOpen).not.toHaveBeenCalled();
    });

    it('un error inesperado del check-in se propaga y no abre', async () => {
      visitsService.checkIn.mockRejectedValue(new Error('BD caída'));

      await expect(service.redeem(KIOSK, QR)).rejects.toThrow('BD caída');
      expect(hubGateway.sendDoorOpen).not.toHaveBeenCalled();
    });
  });

  describe('aislamiento entre condominios', () => {
    it('una visita de OTRO condominio se trata como inexistente (invalid) y no se escribe nada', async () => {
      visitsService.validateAccess.mockResolvedValue(
        valid(makeVisit({ organizationId: OTHER_ORG })),
      );

      await expect(service.redeem(KIOSK, QR)).resolves.toEqual({
        status: 'denied',
        reason: 'invalid',
      });
      expectNoWrites();
      expect(usersService.isActiveMemberOfOrganization).not.toHaveBeenCalled();
    });

    it('la orden de apertura y el check-in van siempre con el condominio del kiosko', async () => {
      const otherKiosk: KioskRedeemer = {
        hubId: 'kiosk-9',
        organizationId: OTHER_ORG,
      };
      visitsService.validateAccess.mockResolvedValue(
        valid(makeVisit({ organizationId: OTHER_ORG })),
      );

      await service.redeem(otherKiosk, QR);

      expect(visitsService.checkIn).toHaveBeenCalledWith(
        VISIT_ID,
        { organizationId: OTHER_ORG },
        expect.anything(),
      );
      expect(hubGateway.sendDoorOpen).toHaveBeenCalledWith(
        { hubId: null, organizationId: OTHER_ORG },
        expect.anything(),
      );
    });
  });

  describe('doble canje (replay de un QR estático)', () => {
    it('el primero concede y el segundo (check-in ya registrado) -> already_inside, con UNA sola apertura', async () => {
      visitsService.checkIn
        .mockResolvedValueOnce(makeVisit())
        .mockRejectedValueOnce(new VisitEntryAlreadyRegisteredException());

      const first = await service.redeem(KIOSK, QR);
      const second = await service.redeem(KIOSK, QR);

      expect(first).toMatchObject({ status: 'granted' });
      expect(second).toEqual({ status: 'denied', reason: 'already_inside' });
      expect(hubGateway.sendDoorOpen).toHaveBeenCalledTimes(1);
    });
  });

  describe('auditoría y registro', () => {
    it('audita con actor de máquina (sin userId) y sin el qrCode', async () => {
      await service.redeem(KIOSK, QR);

      expect(auditService.log).toHaveBeenCalledTimes(1);
      const entry = auditService.log.mock.calls[0][0];
      expect(entry).toMatchObject({
        module: AuditModule.DIGITAL_CONCIERGE,
        action: AuditAction.VISIT_QR_VALIDATE,
        organizationId: ORG,
        entityId: VISIT_ID,
        newValue: containing({
          source: 'kiosk',
          hubId: 'kiosk-1',
          result: 'granted',
          // Une la fila con el hub:door_open que recibió el módulo.
          commandId: (
            hubGateway.sendDoorOpen.mock.calls[0] as [
              unknown,
              { commandId: string },
            ]
          )[1].commandId,
        }),
      });
      expect(entry).not.toHaveProperty('userId');
      expect(JSON.stringify(entry)).not.toContain(QR);
    });

    it('audita también el rechazo con su motivo', async () => {
      visitsService.validateAccess.mockResolvedValue(invalid(undefined));

      await service.redeem(KIOSK, QR);

      expect(auditService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          newValue: containing({
            result: 'denied',
            reason: 'invalid',
          }),
        }),
      );
    });

    it('un fallo de auditoría no altera el resultado', async () => {
      auditService.log.mockRejectedValue(new Error('BD'));

      await expect(service.redeem(KIOSK, QR)).resolves.toMatchObject({
        status: 'granted',
      });
    });

    it('el qrCode nunca aparece en los logs', async () => {
      const logger = (service as unknown as { logger: Record<string, unknown> })
        .logger;
      const calls: unknown[][] = [];
      for (const level of ['log', 'warn', 'error']) {
        logger[level] = (...args: unknown[]) => {
          calls.push(args);
        };
      }
      hubGateway.sendDoorOpen.mockReturnValue(0);
      await service.redeem(KIOSK, QR);
      visitsService.validateAccess.mockResolvedValue(invalid(undefined));
      await service.redeem(KIOSK, QR);

      const logged = JSON.stringify(calls);
      expect(logged).not.toContain(QR);
      expect(logged).toContain('kiosk-1');
    });
  });

  describe('código corto: pausa tras 5 fallos seguidos (decidida por la forma del valor)', () => {
    /** 8 símbolos del alfabeto: tiene forma de código corto. */
    const SHORT = 'ZZZZZZZZ';
    const TYPED = 'typed' as const;

    function failOnce(
      source: 'typed' | 'camera' = TYPED,
      code: string = SHORT,
    ): Promise<unknown> {
      visitsService.validateAccess.mockResolvedValue(invalid(undefined));
      return service.redeem(KIOSK, code, source);
    }

    it('los 4 primeros fallos devuelven invalid; el 5.º devuelve too_many_attempts con 60 s', async () => {
      for (let i = 0; i < 4; i += 1) {
        await expect(failOnce()).resolves.toEqual({
          status: 'denied',
          reason: 'invalid',
        });
      }

      await expect(failOnce()).resolves.toEqual({
        status: 'denied',
        reason: 'too_many_attempts',
        retryAfterSeconds: 60,
      });
    });

    it('un valor con forma de código corto declarado como camera también cuenta y se pausa', async () => {
      for (let i = 0; i < 4; i += 1) await failOnce('camera');

      await expect(failOnce('camera')).resolves.toEqual({
        status: 'denied',
        reason: 'too_many_attempts',
        retryAfterSeconds: 60,
      });
      // En pausa: ni se mira el código, aunque diga ser de la cámara.
      visitsService.validateAccess.mockClear();
      await expect(
        service.redeem(KIOSK, SHORT, 'camera'),
      ).resolves.toMatchObject({ reason: 'too_many_attempts' });
      expect(visitsService.validateAccess).not.toHaveBeenCalled();
    });

    it('el código corto con guion y minúsculas también cuenta (se normaliza antes de decidir)', async () => {
      for (let i = 0; i < 4; i += 1) await failOnce('camera', 'zzzz-zzzz');

      await expect(failOnce('camera', 'zzzz-zzzz')).resolves.toMatchObject({
        reason: 'too_many_attempts',
      });
    });

    it('un QR largo NUNCA se pausa, aunque se declare typed', async () => {
      visitsService.validateAccess.mockResolvedValue(invalid(undefined));
      for (let i = 0; i < 10; i += 1) {
        await expect(service.redeem(KIOSK, QR, TYPED)).resolves.toEqual({
          status: 'denied',
          reason: 'invalid',
        });
      }
      visitsService.validateAccess.mockResolvedValue(valid(makeVisit()));

      await expect(service.redeem(KIOSK, QR, TYPED)).resolves.toMatchObject({
        status: 'granted',
      });
      expect(notificationsService.notify).not.toHaveBeenCalled();
    });

    it('el QR largo sigue concediendo durante la pausa del código corto', async () => {
      for (let i = 0; i < 5; i += 1) await failOnce();
      visitsService.validateAccess.mockResolvedValue(valid(makeVisit()));

      await expect(service.redeem(KIOSK, QR, 'camera')).resolves.toMatchObject({
        status: 'granted',
      });
      await expect(service.redeem(KIOSK, SHORT, TYPED)).resolves.toMatchObject({
        reason: 'too_many_attempts',
      });
    });

    it('un canje exitoso reinicia el contador', async () => {
      for (let i = 0; i < 4; i += 1) await failOnce();
      visitsService.validateAccess.mockResolvedValue(valid(makeVisit()));
      await expect(service.redeem(KIOSK, SHORT, TYPED)).resolves.toMatchObject({
        status: 'granted',
      });

      // Cuatro fallos más NO pausan (el contador había vuelto a cero).
      for (let i = 0; i < 4; i += 1) {
        await expect(failOnce()).resolves.toEqual({
          status: 'denied',
          reason: 'invalid',
        });
      }
    });

    it('la pausa de un kiosko no afecta a otro', async () => {
      for (let i = 0; i < 5; i += 1) await failOnce();
      visitsService.validateAccess.mockResolvedValue(valid(makeVisit()));

      await expect(
        service.redeem({ hubId: 'kiosk-2', organizationId: ORG }, SHORT, TYPED),
      ).resolves.toMatchObject({ status: 'granted' });
    });

    it('al iniciar la pausa avisa a conserjería UNA vez, sin código ni PII', async () => {
      for (let i = 0; i < 4; i += 1) await failOnce();
      expect(notificationsService.notify).not.toHaveBeenCalled();

      await failOnce();
      await failOnce();
      await failOnce();

      expect(notificationsService.notify).toHaveBeenCalledTimes(1);
      const call = notificationsService.notify.mock.calls[0] as unknown[];
      expect(call[0]).toEqual(
        containing({
          eventKey: 'kiosk.codes-blocked',
          recipients: { organizationId: ORG },
          data: { hubId: 'kiosk-1' },
        }),
      );
      expect(JSON.stringify(call)).not.toContain(SHORT);
    });

    describe('fatiga de alertas: una por kiosko cada 15 minutos', () => {
      let now: number;
      let nowSpy: jest.SpyInstance<number, []>;

      beforeEach(() => {
        now = 1_800_000_000_000;
        nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => now);
      });

      afterEach(() => {
        nowSpy.mockRestore();
      });

      async function pauseKiosk(hubId = 'kiosk-1'): Promise<void> {
        visitsService.validateAccess.mockResolvedValue(invalid(undefined));
        for (let i = 0; i < 5; i += 1) {
          await service.redeem({ hubId, organizationId: ORG }, SHORT, TYPED);
        }
      }

      it('una segunda pausa dentro de 15 min no vuelve a alertar; pasada la ventana, sí', async () => {
        const notify = notificationsService.notify;

        await pauseKiosk();
        expect(notify).toHaveBeenCalledTimes(1);

        now += 61_000; // terminó la pausa (60 s)
        await pauseKiosk();
        expect(notify).toHaveBeenCalledTimes(1);

        now += 14 * 60_000; // 15 min y 1 s desde la primera alerta
        await pauseKiosk();
        expect(notify).toHaveBeenCalledTimes(2);
      });

      it('el límite es por kiosko', async () => {
        const notify = notificationsService.notify;

        await pauseKiosk('kiosk-1');
        await pauseKiosk('kiosk-2');

        expect(notify).toHaveBeenCalledTimes(2);
      });

      it('un canje exitoso no reabre la ventana de alertas', async () => {
        const notify = notificationsService.notify;
        await pauseKiosk();

        now += 61_000;
        visitsService.validateAccess.mockResolvedValue(valid(makeVisit()));
        await service.redeem(KIOSK, SHORT, TYPED);
        await pauseKiosk();

        expect(notify).toHaveBeenCalledTimes(1);
      });
    });

    it('un fallo del aviso no cambia la respuesta de la pausa', async () => {
      notificationsService.notify.mockRejectedValue(new Error('BD'));
      for (let i = 0; i < 4; i += 1) await failOnce();

      await expect(failOnce()).resolves.toMatchObject({
        reason: 'too_many_attempts',
      });
    });

    it('el intento en pausa queda auditado como too_many_attempts (sin el código)', async () => {
      for (let i = 0; i < 5; i += 1) await failOnce();
      auditService.log.mockClear();

      await service.redeem(KIOSK, 'SECR-ET23', TYPED);

      expect(auditService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          newValue: containing({
            result: 'denied',
            reason: 'too_many_attempts',
            redeemSource: 'typed',
          }),
        }),
      );
      expect(JSON.stringify(auditService.log.mock.calls)).not.toContain('SECR');
    });

    it('el código corto (con guion, en minúsculas) llega a validateAccess tal cual para normalizarse allí', async () => {
      await service.redeem(KIOSK, 'k7m2-x9pq', TYPED);

      expect(visitsService.validateAccess).toHaveBeenCalledWith(
        'k7m2-x9pq',
        'qr',
      );
    });
  });

  describe('sin oráculo: el rechazo de un código corto es genérico', () => {
    const SHORT = 'K7M2X9PQ';

    const REAL_REASONS: Array<[string, Visit, string]> = [
      ['expired', makeVisitFor({ status: VisitStatus.EXPIRED }), 'expired'],
      [
        'not_yet_valid',
        makeVisitFor({
          validFrom: new Date(Date.now() + 3_600_000),
          validUntil: new Date(Date.now() + 7_200_000),
        }),
        'not_yet_valid',
      ],
      [
        'no_uses_left',
        makeVisitFor({ status: VisitStatus.COMPLETED }),
        'no_uses_left',
      ],
    ];

    function makeVisitFor(overrides: Partial<Visit>): Visit {
      return {
        id: VISIT_ID,
        organizationId: ORG,
        type: VisitType.PEDESTRIAN,
        status: VisitStatus.PENDING,
        usedCount: 0,
        maxUses: 1,
        host: { id: HOST_ID },
        validFrom: new Date(Date.now() - 60_000),
        validUntil: new Date(Date.now() + 3_600_000),
        ...overrides,
      } as Visit;
    }

    it.each(REAL_REASONS)(
      '%s: responde invalid y deja el motivo real en la auditoría',
      async (_name, visit, real) => {
        visitsService.validateAccess.mockResolvedValue(invalid(visit));

        await expect(service.redeem(KIOSK, SHORT, 'camera')).resolves.toEqual({
          status: 'denied',
          reason: 'invalid',
        });

        expect(auditService.log).toHaveBeenCalledWith(
          expect.objectContaining({
            newValue: containing({
              result: 'denied',
              reason: real,
              redeemSource: 'camera',
            }),
          }),
        );
      },
    );

    it('host_inactive también se oculta, pero queda auditado', async () => {
      usersService.isActiveMemberOfOrganization.mockResolvedValue(false);

      await expect(service.redeem(KIOSK, SHORT, 'typed')).resolves.toEqual({
        status: 'denied',
        reason: 'invalid',
      });
      expect(auditService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          newValue: containing({ reason: 'host_inactive' }),
        }),
      );
    });

    it('already_inside se conserva (el visitante ya entró con ese código)', async () => {
      visitsService.checkIn.mockRejectedValue(
        new VisitEntryAlreadyRegisteredException(),
      );

      await expect(service.redeem(KIOSK, SHORT, 'typed')).resolves.toEqual({
        status: 'denied',
        reason: 'already_inside',
      });
    });

    it('el QR largo conserva su motivo real (el comportamiento no cambia)', async () => {
      visitsService.validateAccess.mockResolvedValue(
        invalid(makeVisitFor({ status: VisitStatus.EXPIRED })),
      );

      await expect(service.redeem(KIOSK, QR, 'camera')).resolves.toEqual({
        status: 'denied',
        reason: 'expired',
      });
    });
  });
});
