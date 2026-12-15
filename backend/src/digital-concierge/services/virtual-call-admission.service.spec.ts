import { HttpException, Logger } from '@nestjs/common';
import type { AuditService } from '../../audit/audit.service';
import { startOfZonedDay } from '../../dashboard/metrics/metrics-time';
import type { FamiliesService } from '../../families/families.service';
import type { NotificationsService } from '../../notifications/notifications.service';
import { VirtualCallLimiter } from '../virtual-access/virtual-call-limiter';
import {
  VIRTUAL_CALL_DAILY_CAP_PER_ORG,
  VIRTUAL_CALL_DAY_TIME_ZONE,
  VIRTUAL_CALL_HOUSE_WINDOW_MS,
  VIRTUAL_CALL_REJECTION_ALERT_THRESHOLD,
  VIRTUAL_CALL_MAX_PER_HOUSE,
  VIRTUAL_CALL_MAX_REJECTIONS_PER_IP,
  VIRTUAL_CALL_IP_WINDOW_MS,
  VIRTUAL_CALL_MAX_STARTS_PER_IP,
  VIRTUAL_CALL_MAX_STARTS_PER_IP_PER_DAY,
} from '../virtual-access/virtual-call-limits';
import type { DigitalConciergeService } from './digital-concierge.service';
import {
  VirtualCallAdmissionService,
  type VirtualCallRejection,
  type VirtualCallRequest,
  virtualCallRejectionError,
} from './virtual-call-admission.service';

/**
 * Admission of a visitor voice call: daily cap and per-house cap in the
 * database, ONE generic answer for every house reason (no oracle), audit with
 * channel + visitorId + IP, and one alert per window to the gate staff.
 */
describe('VirtualCallAdmissionService', () => {
  const ORG = '11111111-1111-4111-8111-111111111111';
  const REQUEST: VirtualCallRequest = {
    hubId: `vk-${ORG}`,
    organizationId: ORG,
    visitorId: 'visitorAAAAAAAAAAAAAAA',
    houseNumber: '15',
    clientIp: '203.0.113.7',
  };

  let countVirtualCallsSince: jest.Mock;
  let countVirtualCallsToFamilySince: jest.Mock;
  let markVoiceEstablished: jest.Mock;
  let resolveHouse: jest.Mock;
  let notify: jest.Mock;
  let auditLog: jest.Mock;
  let limiter: VirtualCallLimiter;
  let service: VirtualCallAdmissionService;

  const FOUND = {
    status: 'found',
    family: {
      id: 'family-15',
      unit: { identifier: 'A-15' },
      members: [{ id: 'resident-1' }],
    },
  };

  function bodyOf(error: unknown): unknown {
    expect(error).toBeInstanceOf(HttpException);
    const exception = error as HttpException;
    return { status: exception.getStatus(), body: exception.getResponse() };
  }

  async function rejectionOf(
    request: VirtualCallRequest = REQUEST,
  ): Promise<unknown> {
    try {
      await service.admit(request);
    } catch (error) {
      return bodyOf(error);
    }
    throw new Error('la llamada fue admitida');
  }

  /**
   * '15' matches A-303, B-303 and C-303; C-303 has no residents, so only the
   * first two are candidates.
   */
  function useAmbiguousHouse(): void {
    const byCode: Record<string, unknown> = {
      '15': { status: 'ambiguous', options: ['A-303', 'B-303', 'C-303'] },
      'A-303': {
        status: 'found',
        family: {
          id: 'family-a303',
          unit: { identifier: 'A-303' },
          members: [{ id: 'r-a' }],
        },
      },
      'B-303': {
        status: 'found',
        family: {
          id: 'family-b303',
          unit: { identifier: 'B-303' },
          members: [{ id: 'r-b' }],
        },
      },
      'C-303': {
        status: 'found',
        family: {
          id: 'family-c303',
          unit: { identifier: 'C-303' },
          members: [],
        },
      },
    };
    resolveHouse.mockImplementation((term: string) =>
      Promise.resolve(byCode[term] ?? { status: 'not-found' }),
    );
  }

  function audits(): Array<Record<string, unknown>> {
    return (auditLog.mock.calls as Array<[Record<string, unknown>]>).map(
      ([entry]) => entry,
    );
  }

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    countVirtualCallsSince = jest.fn().mockResolvedValue(0);
    countVirtualCallsToFamilySince = jest.fn().mockResolvedValue(0);
    markVoiceEstablished = jest.fn().mockResolvedValue(undefined);
    resolveHouse = jest.fn().mockResolvedValue(FOUND);
    notify = jest.fn().mockResolvedValue([]);
    auditLog = jest.fn().mockResolvedValue({});
    limiter = new VirtualCallLimiter();
    service = new VirtualCallAdmissionService(
      {
        countVirtualCallsSince,
        countVirtualCallsToFamilySince,
        markVoiceEstablished,
      } as unknown as DigitalConciergeService,
      { resolveHouse } as unknown as FamiliesService,
      limiter,
      { notify } as unknown as NotificationsService,
      { log: auditLog } as unknown as AuditService,
    );
  });

  afterEach(() => {
    limiter.onModuleDestroy();
    jest.restoreAllMocks();
  });

  it('casa existente, con residentes y bajo los topes -> admitida y fijada a esa familia', async () => {
    await expect(service.admit(REQUEST)).resolves.toEqual({
      targetFamilyId: 'family-15',
      destinationHouse: 'A-15',
      targetFamilyCandidates: null,
    });

    expect(resolveHouse).toHaveBeenCalledWith('15');
    expect(auditLog).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it('el tope diario se cuenta desde el inicio del día de Chile y el de la casa en su ventana', async () => {
    const before = Date.now();

    await service.admit(REQUEST);

    const [org, since] = countVirtualCallsSince.mock.calls[0] as [string, Date];
    expect(org).toBe(ORG);
    expect(since.getTime()).toBe(
      startOfZonedDay(new Date(before), VIRTUAL_CALL_DAY_TIME_ZONE).getTime(),
    );
    const [, familyId, houseSince] = countVirtualCallsToFamilySince.mock
      .calls[0] as [string, string, Date];
    expect(familyId).toBe('family-15');
    expect(before - houseSince.getTime()).toBeGreaterThanOrEqual(
      VIRTUAL_CALL_HOUSE_WINDOW_MS - 1_000,
    );
    expect(before - houseSince.getTime()).toBeLessThanOrEqual(
      VIRTUAL_CALL_HOUSE_WINDOW_MS + 1_000,
    );
  });

  it('número de casa ambiguo -> admitida sin fijar, con SOLO las familias que calzan como candidatas', async () => {
    useAmbiguousHouse();

    await expect(service.admit(REQUEST)).resolves.toEqual({
      targetFamilyId: null,
      destinationHouse: null,
      targetFamilyCandidates: ['family-a303', 'family-b303'],
    });
    expect(resolveHouse).toHaveBeenCalledWith('A-303');
    expect(resolveHouse).toHaveBeenCalledWith('B-303');
    expect(resolveHouse).toHaveBeenCalledWith('C-303');
  });

  it('número de casa ambiguo sin ninguna candidata con residentes -> la misma respuesta genérica, sin crear la llamada', async () => {
    resolveHouse.mockImplementation((term: string) =>
      Promise.resolve(
        term === '15'
          ? { status: 'ambiguous', options: ['A-303'] }
          : {
              status: 'found',
              family: { id: 'family-a303', unit: null, members: [] },
            },
      ),
    );
    const start = jest.spyOn(limiter, 'tryConsumeStart');

    expect(await rejectionOf()).toEqual({
      status: 409,
      body: virtualCallRejectionError('house_unknown').getResponse(),
    });
    expect(start).not.toHaveBeenCalled();
  });

  describe('tope diario por condominio', () => {
    it(`con ${VIRTUAL_CALL_DAILY_CAP_PER_ORG} llamadas hoy -> 429 daily_limit_reached, sin mirar la casa`, async () => {
      countVirtualCallsSince.mockResolvedValue(VIRTUAL_CALL_DAILY_CAP_PER_ORG);

      expect(await rejectionOf()).toEqual({
        status: 429,
        body: {
          statusCode: 429,
          code: 'daily_limit_reached',
          message:
            'Por hoy no es posible llamar desde este acceso; pide ayuda en portería.',
        },
      });
      expect(resolveHouse).not.toHaveBeenCalled();
    });

    it(`con ${VIRTUAL_CALL_DAILY_CAP_PER_ORG - 1} llamadas hoy -> todavía se admite`, async () => {
      countVirtualCallsSince.mockResolvedValue(
        VIRTUAL_CALL_DAILY_CAP_PER_ORG - 1,
      );

      await expect(service.admit(REQUEST)).resolves.toBeDefined();
    });

    it('avisa a portería UNA sola vez aunque se siga rechazando', async () => {
      countVirtualCallsSince.mockResolvedValue(VIRTUAL_CALL_DAILY_CAP_PER_ORG);

      await rejectionOf();
      await rejectionOf();
      await rejectionOf();

      const daily = (
        notify.mock.calls as Array<[{ data: { kind: string } }]>
      ).filter(([input]) => input.data.kind === 'virtual-call-daily-cap');
      expect(daily).toHaveLength(1);
      expect(daily[0][0]).toMatchObject({
        eventKey: 'kiosk.codes-blocked',
        recipients: { organizationId: ORG },
        title: 'Tope diario de llamadas del acceso virtual',
      });
    });
  });

  describe('sin oráculo de casas', () => {
    const cases: Array<[string, () => void]> = [
      [
        'casa inexistente',
        () => resolveHouse.mockResolvedValue({ status: 'not-found' }),
      ],
      [
        'casa sin residentes',
        () =>
          resolveHouse.mockResolvedValue({
            status: 'found',
            family: { id: 'family-9', unit: { identifier: '9' }, members: [] },
          }),
      ],
      [
        'casa sobre su tope de llamadas',
        () =>
          countVirtualCallsToFamilySince.mockResolvedValue(
            VIRTUAL_CALL_MAX_PER_HOUSE,
          ),
      ],
    ];

    it('inexistente, sin residentes y bloqueada por el tope responden EXACTAMENTE lo mismo', async () => {
      const responses: unknown[] = [];
      for (const [, arrange] of cases) {
        resolveHouse.mockResolvedValue(FOUND);
        countVirtualCallsToFamilySince.mockResolvedValue(0);
        arrange();
        responses.push(await rejectionOf());
      }

      expect(responses[0]).toEqual({
        status: 409,
        body: {
          statusCode: 409,
          code: 'house_unavailable',
          message:
            'No fue posible llamar a esa casa en este momento; pide ayuda en portería.',
        },
      });
      expect(
        new Set(responses.map((response) => JSON.stringify(response))).size,
      ).toBe(1);
    });

    it('hace el mismo trabajo para una casa inexistente (cuenta igual: sin diferencia de consultas)', async () => {
      resolveHouse.mockResolvedValue({ status: 'not-found' });

      await rejectionOf();

      expect(countVirtualCallsToFamilySince).toHaveBeenCalledTimes(1);
      expect(
        (countVirtualCallsToFamilySince.mock.calls as unknown[][])[0][1],
      ).toBe('00000000-0000-0000-0000-000000000000');
    });

    it('el motivo REAL solo queda en la auditoría interna', async () => {
      for (const [, arrange] of cases) {
        resolveHouse.mockResolvedValue(FOUND);
        countVirtualCallsToFamilySince.mockResolvedValue(0);
        arrange();
        await rejectionOf();
      }

      expect(
        audits().map((entry) => (entry.newValue as { reason: string }).reason),
      ).toEqual(['house_unknown', 'house_without_residents', 'house_call_cap']);
    });

    it(`con ${VIRTUAL_CALL_MAX_PER_HOUSE - 1} llamadas a la casa en la ventana -> todavía se admite`, async () => {
      countVirtualCallsToFamilySince.mockResolvedValue(
        VIRTUAL_CALL_MAX_PER_HOUSE - 1,
      );

      await expect(service.admit(REQUEST)).resolves.toMatchObject({
        targetFamilyId: 'family-15',
      });
    });

    it.each<VirtualCallRejection>([
      'house_unknown',
      'house_without_residents',
      'house_call_cap',
    ])('%s -> el mismo código y mensaje públicos', (reason) => {
      expect(virtualCallRejectionError(reason).getResponse()).toEqual(
        virtualCallRejectionError('house_unknown').getResponse(),
      );
    });
  });

  describe('límites por IP: una llamada creada y un intento rechazado no cuentan igual', () => {
    const TOO_MANY = {
      status: 429,
      body: {
        statusCode: 429,
        code: 'too_many_calls',
        message:
          'Demasiadas llamadas desde esta conexión. Intenta en unos minutos.',
      },
    };

    async function ipRejection(): Promise<unknown> {
      try {
        await service.assertIpAllowed(REQUEST);
      } catch (error) {
        return bodyOf(error);
      }
      return null;
    }

    it(`cada llamada admitida gasta un inicio: tras ${VIRTUAL_CALL_MAX_STARTS_PER_IP}, la IP recibe too_many_calls`, async () => {
      for (let i = 0; i < VIRTUAL_CALL_MAX_STARTS_PER_IP; i++) {
        expect(await ipRejection()).toBeNull();
        await service.admit(REQUEST);
      }

      expect(await ipRejection()).toEqual(TOO_MANY);
      // Even if the early check were skipped, admission itself refuses.
      expect(await rejectionOf()).toEqual(TOO_MANY);
    });

    it(`tope diario por IP: la llamada ${VIRTUAL_CALL_MAX_STARTS_PER_IP_PER_DAY + 1}.ª del día de Chile desde la misma IP -> too_many_calls; al día siguiente vuelve a poder`, async () => {
      // 10:00 in Chile (UTC-3 in December).
      jest.useFakeTimers({ now: new Date('2026-12-15T13:00:00.000Z') });
      try {
        for (let i = 0; i < VIRTUAL_CALL_MAX_STARTS_PER_IP_PER_DAY; i++) {
          if (i > 0 && i % VIRTUAL_CALL_MAX_STARTS_PER_IP === 0) {
            // Past the short per-IP window: only the daily cap is left.
            jest.advanceTimersByTime(VIRTUAL_CALL_IP_WINDOW_MS + 1_000);
          }
          expect(await ipRejection()).toBeNull();
          await expect(service.admit(REQUEST)).resolves.toBeDefined();
        }
        jest.advanceTimersByTime(VIRTUAL_CALL_IP_WINDOW_MS + 1_000);

        expect(await ipRejection()).toEqual(TOO_MANY);
        expect(await rejectionOf()).toEqual(TOO_MANY);
        // Another IP (and the same /64 counts as the same IP) is a different story.
        await expect(
          service.admit({ ...REQUEST, clientIp: '198.51.100.9' }),
        ).resolves.toBeDefined();

        // 00:30 of the next day in Chile.
        jest.setSystemTime(new Date('2026-12-16T03:30:00.000Z'));
        expect(await ipRejection()).toBeNull();
        await expect(service.admit(REQUEST)).resolves.toBeDefined();
      } finally {
        jest.useRealTimers();
      }
    });

    it('tope diario por IP: IPv6 se agrupa por /64 (rotar la dirección no da un contador nuevo)', async () => {
      jest.useFakeTimers({ now: new Date('2026-12-15T13:00:00.000Z') });
      try {
        for (let i = 0; i < VIRTUAL_CALL_MAX_STARTS_PER_IP_PER_DAY; i++) {
          if (i > 0 && i % VIRTUAL_CALL_MAX_STARTS_PER_IP === 0) {
            jest.advanceTimersByTime(VIRTUAL_CALL_IP_WINDOW_MS + 1_000);
          }
          await service.admit({
            ...REQUEST,
            clientIp: `2001:db8:1:2::${(i + 1).toString(16)}`,
          });
        }
        jest.advanceTimersByTime(VIRTUAL_CALL_IP_WINDOW_MS + 1_000);

        expect(
          await rejectionOf({ ...REQUEST, clientIp: '2001:db8:1:2:ffff::1' }),
        ).toEqual(TOO_MANY);
      } finally {
        jest.useRealTimers();
      }
    });

    it('una casa ambigua también gasta un inicio (la llamada se crea)', async () => {
      useAmbiguousHouse();
      for (let i = 0; i < VIRTUAL_CALL_MAX_STARTS_PER_IP; i++) {
        await service.admit(REQUEST);
      }

      expect(await ipRejection()).toEqual(TOO_MANY);
    });

    it('los rechazos por casa no gastan inicios: después el visitante todavía puede llamar', async () => {
      resolveHouse.mockResolvedValue({ status: 'not-found' });
      for (let i = 0; i < VIRTUAL_CALL_MAX_REJECTIONS_PER_IP - 1; i++) {
        await rejectionOf();
      }
      resolveHouse.mockResolvedValue(FOUND);

      expect(await ipRejection()).toBeNull();
      for (let i = 0; i < VIRTUAL_CALL_MAX_STARTS_PER_IP; i++) {
        await expect(service.admit(REQUEST)).resolves.toBeDefined();
      }
    });

    it(`tras ${VIRTUAL_CALL_MAX_REJECTIONS_PER_IP} rechazos la IP recibe too_many_calls antes de mirar ninguna casa`, async () => {
      resolveHouse.mockResolvedValue({ status: 'not-found' });
      for (let i = 0; i < VIRTUAL_CALL_MAX_REJECTIONS_PER_IP; i++) {
        expect(await ipRejection()).toBeNull();
        await rejectionOf();
      }
      resolveHouse.mockClear();

      expect(await ipRejection()).toEqual(TOO_MANY);
      expect(resolveHouse).not.toHaveBeenCalled();
    });

    it('línea ocupada y tope diario también cuentan como rechazo de la IP; el doble toque (device_busy) no', async () => {
      for (let i = 0; i < VIRTUAL_CALL_MAX_REJECTIONS_PER_IP + 5; i++) {
        await service.reject(REQUEST, 'device_busy');
      }
      expect(await ipRejection()).toBeNull();

      for (let i = 0; i < VIRTUAL_CALL_MAX_REJECTIONS_PER_IP; i++) {
        await service.reject(REQUEST, i % 2 ? 'line_busy' : 'daily_limit');
      }
      expect(await ipRejection()).toEqual(TOO_MANY);
    });

    it('insistir estando bloqueado: UNA fila de auditoría por ventana e IP, no una por petición, y sin alimentar la alerta del condominio', async () => {
      resolveHouse.mockResolvedValue({ status: 'not-found' });
      for (let i = 0; i < VIRTUAL_CALL_MAX_REJECTIONS_PER_IP; i++) {
        await rejectionOf();
      }
      auditLog.mockClear();
      notify.mockClear();

      for (let i = 0; i < 50; i++) {
        expect(await ipRejection()).toEqual(TOO_MANY);
      }

      expect(auditLog).toHaveBeenCalledTimes(1);
      expect(notify).not.toHaveBeenCalled();
      // Another blocked IP gets its own single row.
      const other = { ...REQUEST, clientIp: '203.0.113.200' };
      for (let i = 0; i < VIRTUAL_CALL_MAX_REJECTIONS_PER_IP; i++) {
        await service.reject(other, 'line_busy');
      }
      auditLog.mockClear();
      await service.assertIpAllowed(other).catch(() => undefined);
      await service.assertIpAllowed(other).catch(() => undefined);
      expect(auditLog).toHaveBeenCalledTimes(1);
    });

    it('insistir estando bloqueado no suma rechazos (el bloqueo no se alarga solo)', async () => {
      const record = jest.spyOn(limiter, 'recordIpRejection');
      resolveHouse.mockResolvedValue({ status: 'not-found' });
      for (let i = 0; i < VIRTUAL_CALL_MAX_REJECTIONS_PER_IP; i++) {
        await rejectionOf();
      }
      record.mockClear();

      await ipRejection();
      await ipRejection();

      expect(record).not.toHaveBeenCalled();
      // It is still audited: an abuse signal with IP and visitorId.
      expect((audits().pop()?.newValue as { reason: string }).reason).toBe(
        'too_many_calls',
      );
    });

    it('otra IP no hereda el bloqueo', async () => {
      resolveHouse.mockResolvedValue({ status: 'not-found' });
      for (let i = 0; i < VIRTUAL_CALL_MAX_REJECTIONS_PER_IP; i++) {
        await rejectionOf();
      }

      await expect(
        service.assertIpAllowed({ ...REQUEST, clientIp: '203.0.113.99' }),
      ).resolves.toBeUndefined();
    });
  });

  describe('línea ocupada y celular ocupado (los reserva el registro; aquí se registran)', () => {
    it('line_busy -> 409 con code line_busy y el texto de "línea ocupada"', async () => {
      const error = await service.reject(REQUEST, 'line_busy');

      expect(bodyOf(error)).toEqual({
        status: 409,
        body: {
          statusCode: 409,
          code: 'line_busy',
          message: 'La línea está ocupada, intenta en un momento.',
        },
      });
      expect(audits()).toHaveLength(1);
    });

    it('device_busy -> 409 call_already_active, sin auditoría ni conteo (doble toque del mismo celular)', async () => {
      const error = await service.reject(REQUEST, 'device_busy');

      expect(bodyOf(error)).toEqual({
        status: 409,
        body: {
          statusCode: 409,
          code: 'call_already_active',
          message: 'Ya tienes una llamada en curso desde este teléfono.',
        },
      });
      expect(auditLog).not.toHaveBeenCalled();
      expect(limiter.size()).toBe(0);
    });
  });

  describe('alerta por muchos rechazos', () => {
    it(`al rechazo ${VIRTUAL_CALL_REJECTION_ALERT_THRESHOLD} avisa a portería UNA vez; los siguientes no repiten`, async () => {
      resolveHouse.mockResolvedValue({ status: 'not-found' });

      for (let i = 0; i < VIRTUAL_CALL_REJECTION_ALERT_THRESHOLD - 1; i++) {
        await rejectionOf();
      }
      expect(notify).not.toHaveBeenCalled();

      for (let i = 0; i < 5; i++) {
        await rejectionOf();
      }

      expect(notify).toHaveBeenCalledTimes(1);
      expect((notify.mock.calls as unknown[][])[0][0]).toMatchObject({
        eventKey: 'kiosk.codes-blocked',
        recipients: { organizationId: ORG },
        title: 'Llamadas rechazadas en el acceso virtual',
        data: { channel: 'virtual-kiosk', kind: 'virtual-call-rejections' },
      });
    });

    it('la alerta no bloquea: la siguiente llamada válida se admite', async () => {
      resolveHouse.mockResolvedValue({ status: 'not-found' });
      for (let i = 0; i < VIRTUAL_CALL_REJECTION_ALERT_THRESHOLD + 2; i++) {
        await rejectionOf();
      }
      resolveHouse.mockResolvedValue(FOUND);

      await expect(service.admit(REQUEST)).resolves.toMatchObject({
        targetFamilyId: 'family-15',
      });
    });

    it('si avisar a portería falla, el rechazo llega igual', async () => {
      resolveHouse.mockResolvedValue({ status: 'not-found' });
      notify.mockRejectedValue(new Error('sin notificaciones'));

      for (let i = 0; i < VIRTUAL_CALL_REJECTION_ALERT_THRESHOLD; i++) {
        expect(await rejectionOf()).toMatchObject({ status: 409 });
      }
    });
  });

  describe('auditoría y privacidad', () => {
    it('rechazo: canal, visitorId, hub e IP, como el canje virtual', async () => {
      resolveHouse.mockResolvedValue({ status: 'not-found' });

      await rejectionOf();

      expect(audits()[0]).toMatchObject({
        module: 'DIGITAL_CONCIERGE',
        action: 'CREATE',
        organizationId: ORG,
        entityType: 'ConciergeSession',
        metadata: { ip: '203.0.113.7' },
        newValue: {
          source: 'virtual-kiosk',
          channel: 'virtual-kiosk',
          visitorId: REQUEST.visitorId,
          hubId: REQUEST.hubId,
          result: 'rejected',
          reason: 'house_unknown',
        },
      });
      expect(audits()[0]).not.toHaveProperty('userId');
    });

    it('llamada iniciada: se marca como establecida (desde ahí cuenta para los topes) y queda auditada', async () => {
      await service.recordStarted(REQUEST, 'session-abc');

      expect(markVoiceEstablished).toHaveBeenCalledWith('session-abc');
      expect(audits()[0]).toMatchObject({
        metadata: { ip: '203.0.113.7' },
        newValue: {
          channel: 'virtual-kiosk',
          visitorId: REQUEST.visitorId,
          result: 'started',
          sessionId: 'session-abc',
        },
      });
    });

    it('sin IP conocida no se inventa una', async () => {
      await service.recordStarted(
        { ...REQUEST, clientIp: undefined },
        'session-abc',
      );

      expect(audits()[0]).not.toHaveProperty('metadata');
    });

    it('si no se puede marcar como establecida, la llamada ya viva no se rompe', async () => {
      markVoiceEstablished.mockRejectedValue(new Error('BD caída'));
      jest.spyOn(Logger.prototype, 'error').mockImplementation();

      await expect(
        service.recordStarted(REQUEST, 'session-abc'),
      ).resolves.toBeUndefined();
      expect(audits()).toHaveLength(1);
    });

    it('un fallo de auditoría no cambia el resultado', async () => {
      auditLog.mockRejectedValue(new Error('BD caída'));
      resolveHouse.mockResolvedValue({ status: 'not-found' });

      expect(await rejectionOf()).toMatchObject({ status: 409 });
      await expect(
        service.recordStarted(REQUEST, 'session-abc'),
      ).resolves.toBeUndefined();
    });
  });
});
