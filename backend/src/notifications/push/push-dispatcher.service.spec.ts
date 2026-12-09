import { Logger } from '@nestjs/common';
import { NOTIFICATION_CATALOG } from '../catalog/notification-catalog';
import type { PushConfigService } from './push-config.service';
import {
  PUSH_CONCURRENCY,
  PUSH_MAX_BACKLOG,
  PUSH_MAX_PER_USER_PER_MINUTE,
  PUSH_MAX_URGENT_PER_USER_PER_MINUTE,
  PushDispatcher,
  type PushJob,
} from './push-dispatcher.service';
import type {
  DeliverableDevice,
  PushDevicesService,
} from './push-devices.service';
import type { PushMessage } from './push-payload';
import type { PushSendOptions, PushSendResult } from './web-push.client';

const DEVICE: DeliverableDevice = {
  id: 'device-1',
  userId: 'user-1',
  endpoint: 'https://fcm.googleapis.com/fcm/send/secret-endpoint-token',
  p256dh: 'B'.repeat(87),
  auth: 'a'.repeat(22),
};

describe('PushDispatcher', () => {
  let enabled: boolean;
  let sent: Array<{
    device: DeliverableDevice;
    message: PushMessage;
    options: PushSendOptions;
  }>;
  let results: PushSendResult[];
  let client: {
    send: jest.Mock<
      Promise<PushSendResult>,
      [DeliverableDevice, string, PushSendOptions]
    >;
  };
  let devices: {
    findDeliverableDevices: jest.Mock<
      Promise<DeliverableDevice[]>,
      [string, string | null]
    >;
    recordSuccess: jest.Mock;
    recordRejection: jest.Mock;
    deactivate: jest.Mock;
  };
  let nowMs: number;
  let sleeps: number[];
  let dispatcher: PushDispatcher;
  let logged: string[];

  const pendingJob = (overrides: Partial<PushJob> = {}): PushJob => ({
    recipientId: 'user-1',
    definition: NOTIFICATION_CATALOG['vehicle.pending'],
    notificationId: 'notif-1',
    organizationId: 'org-1',
    targetPath: '/traceability/attempt-1',
    expiresAt: new Date(nowMs + 120_000),
    collapseKey: 'attempt-1',
    ...overrides,
  });

  beforeEach(() => {
    enabled = true;
    nowMs = Date.parse('2026-12-09T15:00:00Z');
    sleeps = [];
    logged = [];
    sent = [];
    results = [];
    jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(
        (message: unknown) => void logged.push(String(message)),
      );
    jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(
        (message: unknown) => void logged.push(String(message)),
      );
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);

    client = {
      send: jest.fn((device, payload, options) => {
        sent.push({
          device,
          message: JSON.parse(payload) as PushMessage,
          options,
        });
        return Promise.resolve(results.shift() ?? { status: 'sent' });
      }),
    };
    devices = {
      findDeliverableDevices: jest
        .fn<Promise<DeliverableDevice[]>, [string, string | null]>()
        .mockResolvedValue([DEVICE]),
      recordSuccess: jest.fn().mockResolvedValue(undefined),
      recordRejection: jest.fn().mockResolvedValue(undefined),
      deactivate: jest.fn().mockResolvedValue(undefined),
    };
    dispatcher = new PushDispatcher(
      {
        get enabled() {
          return enabled;
        },
      } as PushConfigService,
      devices as unknown as PushDevicesService,
      client,
    );
    dispatcher.configureForTests({
      clock: {
        now: () => new Date(nowMs),
        sleep: (ms) => {
          sleeps.push(ms);
          nowMs += ms;
          return Promise.resolve();
        },
      },
      retryDelaysMs: [1_000, 3_000],
    });
  });

  afterEach(() => jest.restoreAllMocks());

  it('sin claves VAPID el canal está desactivado: no consulta equipos ni envía', async () => {
    enabled = false;

    dispatcher.enqueue([pendingJob()]);
    await dispatcher.whenIdle();

    expect(devices.findDeliverableDevices).not.toHaveBeenCalled();
    expect(client.send).not.toHaveBeenCalled();
  });

  describe('contenido y opciones del envío', () => {
    it('manda el texto genérico del catálogo, con ruta, id del aviso y vencimiento; urgencia alta y TTL corto', async () => {
      dispatcher.enqueue([pendingJob()]);
      await dispatcher.whenIdle();

      expect(sent).toHaveLength(1);
      const { message, options } = sent[0];
      expect(message).toMatchObject({
        title: 'Hay un vehículo esperando en el portón',
        url: '/traceability/attempt-1',
        notificationId: 'notif-1',
        eventKey: 'vehicle.pending',
        expiresAt: new Date(nowMs + 120_000).toISOString(),
      });
      expect(options).toMatchObject({ urgency: 'high', ttlSeconds: 120 });
      expect(options.topic).toMatch(/^[A-Za-z0-9_-]{1,32}$/);
      // Nada del destino ni de las claves viaja en el mensaje.
      const text = JSON.stringify(message);
      expect(text).not.toContain('secret-endpoint-token');
      expect(text).not.toContain(DEVICE.auth);
    });

    it('el TTL no supera lo que falta para que venza la espera', async () => {
      dispatcher.enqueue([pendingJob({ expiresAt: new Date(nowMs + 30_000) })]);
      await dispatcher.whenIdle();
      expect(sent[0].options.ttlSeconds).toBe(30);
    });

    it('si la espera ya venció no se envía nada', async () => {
      dispatcher.enqueue([pendingJob({ expiresAt: new Date(nowMs - 1_000) })]);
      await dispatcher.whenIdle();
      expect(client.send).not.toHaveBeenCalled();
      expect(devices.findDeliverableDevices).not.toHaveBeenCalled();
    });

    it('si la consulta de equipos hizo vencer la espera, tampoco hace el primer envío', async () => {
      devices.findDeliverableDevices.mockImplementation(() => {
        nowMs += 60_000;
        return Promise.resolve([DEVICE]);
      });
      dispatcher.enqueue([pendingJob({ expiresAt: new Date(nowMs + 30_000) })]);
      await dispatcher.whenIdle();
      expect(client.send).not.toHaveBeenCalled();
      expect(devices.recordSuccess).not.toHaveBeenCalled();
    });

    it('un equipo lento no retrasa a los demás: los envíos del aviso arrancan a la vez y cada resultado se cuenta aparte', async () => {
      devices.findDeliverableDevices.mockResolvedValue([
        DEVICE,
        { ...DEVICE, id: 'device-2' },
        { ...DEVICE, id: 'device-3' },
      ]);
      let releaseFirst: (() => void) | undefined;
      client.send.mockImplementation((device) => {
        if (device.id === 'device-1') {
          return new Promise((resolve) => {
            releaseFirst = () => resolve({ status: 'sent' });
          });
        }
        return Promise.resolve(
          device.id === 'device-2'
            ? { status: 'gone' as const }
            : { status: 'sent' as const },
        );
      });

      dispatcher.enqueue([pendingJob()]);
      await new Promise((resolve) => setImmediate(resolve));

      // El primero sigue colgado y los otros dos ya se enviaron y se contaron.
      expect(client.send).toHaveBeenCalledTimes(3);
      expect(devices.deactivate).toHaveBeenCalledWith('device-2');
      expect(devices.recordSuccess).toHaveBeenCalledWith('device-3');
      expect(devices.recordSuccess).not.toHaveBeenCalledWith('device-1');

      releaseFirst?.();
      await dispatcher.whenIdle();
      expect(devices.recordSuccess).toHaveBeenCalledWith('device-1');
    });

    it('envía a todos los equipos del usuario', async () => {
      devices.findDeliverableDevices.mockResolvedValue([
        DEVICE,
        { ...DEVICE, id: 'device-2' },
      ]);
      dispatcher.enqueue([pendingJob()]);
      await dispatcher.whenIdle();
      expect(sent.map((entry) => entry.device.id)).toEqual([
        'device-1',
        'device-2',
      ]);
    });
  });

  describe('usuario deshabilitado o cambiado de condominio', () => {
    it('sin equipos entregables (la regla se aplica al enviar) no sale nada', async () => {
      devices.findDeliverableDevices.mockResolvedValue([]);

      dispatcher.enqueue([pendingJob()]);
      await dispatcher.whenIdle();

      expect(devices.findDeliverableDevices).toHaveBeenCalledWith(
        'user-1',
        'org-1',
      );
      expect(client.send).not.toHaveBeenCalled();
    });
  });

  describe('respuesta del servicio de push', () => {
    it('correcto: anota el envío y reinicia los fallos', async () => {
      dispatcher.enqueue([pendingJob()]);
      await dispatcher.whenIdle();
      expect(devices.recordSuccess).toHaveBeenCalledWith('device-1');
    });

    it.each([404, 410])(
      '%i: la suscripción ya no existe; el equipo se da de baja (baja lógica) y no se reintenta',
      async () => {
        results = [{ status: 'gone' }];
        dispatcher.enqueue([pendingJob()]);
        await dispatcher.whenIdle();

        expect(devices.deactivate).toHaveBeenCalledWith('device-1');
        expect(devices.recordRejection).not.toHaveBeenCalled();
        expect(client.send).toHaveBeenCalledTimes(1);
      },
    );

    it('un rechazo permanente (403) cuenta para la baja y no se reintenta', async () => {
      results = [{ status: 'rejected', statusCode: 403 }];
      dispatcher.enqueue([pendingJob()]);
      await dispatcher.whenIdle();

      expect(devices.recordRejection).toHaveBeenCalledWith('device-1');
      expect(client.send).toHaveBeenCalledTimes(1);
    });

    it('una falla transitoria se reintenta (acotado) y, si luego sale bien, no cuenta fallo', async () => {
      results = [
        { status: 'retry', statusCode: 503, retryAfterSeconds: null },
        { status: 'sent' },
      ];
      dispatcher.enqueue([pendingJob()]);
      await dispatcher.whenIdle();

      expect(client.send).toHaveBeenCalledTimes(2);
      expect(sleeps).toEqual([1_000]);
      expect(devices.recordSuccess).toHaveBeenCalled();
      expect(devices.recordRejection).not.toHaveBeenCalled();
    });

    it('reintentos acotados: 1 envío + 2 reintentos y, si sigue fallando, NO cuenta para la baja del equipo', async () => {
      results = [
        { status: 'retry', statusCode: 500, retryAfterSeconds: null },
        { status: 'retry', statusCode: 500, retryAfterSeconds: null },
        { status: 'retry', statusCode: 500, retryAfterSeconds: null },
        { status: 'retry', statusCode: 500, retryAfterSeconds: null },
      ];
      dispatcher.enqueue([pendingJob()]);
      await dispatcher.whenIdle();

      expect(client.send).toHaveBeenCalledTimes(3);
      expect(sleeps).toEqual([1_000, 3_000]);
      expect(devices.recordRejection).not.toHaveBeenCalled();
      expect(devices.deactivate).not.toHaveBeenCalled();
    });

    it('no reintenta si el aviso vencería durante la espera', async () => {
      results = [
        { status: 'retry', statusCode: 429, retryAfterSeconds: 4 },
        { status: 'retry', statusCode: 429, retryAfterSeconds: 4 },
      ];
      // Vence a los 5,5 s: la primera pausa (4 s) cabe; la segunda ya no.
      dispatcher.enqueue([pendingJob({ expiresAt: new Date(nowMs + 5_500) })]);
      await dispatcher.whenIdle();

      expect(client.send).toHaveBeenCalledTimes(2);
      expect(sleeps).toEqual([4_000]);
      expect(devices.recordRejection).not.toHaveBeenCalled();
    });

    it('un 429 que pide esperar más de lo razonable no se insiste', async () => {
      results = [{ status: 'retry', statusCode: 429, retryAfterSeconds: 60 }];
      dispatcher.enqueue([pendingJob()]);
      await dispatcher.whenIdle();

      expect(client.send).toHaveBeenCalledTimes(1);
      expect(sleeps).toEqual([]);
      expect(devices.recordRejection).not.toHaveBeenCalled();
    });
  });

  describe('la operación que origina el aviso no se ve afectada', () => {
    it('enqueue no lanza ni bloquea aunque la consulta de equipos falle', async () => {
      devices.findDeliverableDevices.mockRejectedValue(new Error('db caída'));

      expect(() => dispatcher.enqueue([pendingJob()])).not.toThrow();
      await dispatcher.whenIdle();

      expect(client.send).not.toHaveBeenCalled();
      expect(logged.join('\n')).toContain('Falló el envío con la app cerrada');
    });

    it('un envío colgado en un equipo no frena la cola (concurrencia acotada)', async () => {
      let active = 0;
      let peak = 0;
      client.send.mockImplementation(async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setImmediate(resolve));
        active -= 1;
        return { status: 'sent' };
      });
      const jobs = Array.from({ length: 12 }, (_value, index) =>
        pendingJob({ recipientId: `user-${index}`, collapseKey: `a-${index}` }),
      );
      devices.findDeliverableDevices.mockImplementation((userId) =>
        Promise.resolve([{ ...DEVICE, id: `d-${userId}`, userId }]),
      );

      dispatcher.enqueue(jobs);
      await dispatcher.whenIdle();

      expect(client.send).toHaveBeenCalledTimes(12);
      expect(peak).toBeLessThanOrEqual(PUSH_CONCURRENCY);
    });

    it('si la cola se llena descarta lo más antiguo y lo registra', async () => {
      const jobs = Array.from(
        { length: PUSH_MAX_BACKLOG + 25 },
        (_value, index) =>
          pendingJob({ recipientId: `u-${index}`, collapseKey: `k-${index}` }),
      );
      devices.findDeliverableDevices.mockResolvedValue([]);

      dispatcher.enqueue(jobs);
      await dispatcher.whenIdle();

      expect(logged.join('\n')).toContain(
        'Cola de avisos con la app cerrada llena',
      );
      // Se procesaron como máximo el tope de la cola más los que ya estaban en curso.
      expect(
        devices.findDeliverableDevices.mock.calls.length,
      ).toBeLessThanOrEqual(PUSH_MAX_BACKLOG + PUSH_CONCURRENCY);
    });
  });

  describe('tope de envíos por usuario y por minuto', () => {
    it('pasado el tope se omiten los envíos y se registra; el minuto siguiente vuelve a andar', async () => {
      for (let i = 0; i < PUSH_MAX_PER_USER_PER_MINUTE + 5; i += 1) {
        dispatcher.enqueue([pendingJob({ collapseKey: `a-${i}` })]);
        await dispatcher.whenIdle();
      }
      expect(client.send).toHaveBeenCalledTimes(PUSH_MAX_PER_USER_PER_MINUTE);
      expect(logged.join('\n')).toContain('Tope de');

      nowMs += 61_000;
      dispatcher.enqueue([
        pendingJob({ expiresAt: new Date(nowMs + 120_000) }),
      ]);
      await dispatcher.whenIdle();
      expect(client.send).toHaveBeenCalledTimes(
        PUSH_MAX_PER_USER_PER_MINUTE + 1,
      );
    });

    it('el tope es por usuario', async () => {
      for (let i = 0; i < PUSH_MAX_PER_USER_PER_MINUTE; i += 1) {
        dispatcher.enqueue([pendingJob({ collapseKey: `a-${i}` })]);
        await dispatcher.whenIdle();
      }
      devices.findDeliverableDevices.mockResolvedValue([
        { ...DEVICE, userId: 'user-2', id: 'd2' },
      ]);
      dispatcher.enqueue([pendingJob({ recipientId: 'user-2' })]);
      await dispatcher.whenIdle();

      expect(client.send).toHaveBeenCalledTimes(
        PUSH_MAX_PER_USER_PER_MINUTE + 1,
      );
    });
  });

  describe('lo urgente no se queda sin cupo (ruido informativo no lo desplaza)', () => {
    const infoJob = (overrides: Partial<PushJob> = {}): PushJob =>
      pendingJob({
        definition: NOTIFICATION_CATALOG['vehicle.unauthorized'],
        expiresAt: new Date(nowMs + 3_600_000),
        ...overrides,
      });

    it('agotar el tope informativo NO impide enviar un aviso urgente del mismo usuario', async () => {
      for (let i = 0; i < PUSH_MAX_PER_USER_PER_MINUTE + 10; i += 1) {
        dispatcher.enqueue([infoJob({ collapseKey: `ruido-${i}` })]);
        await dispatcher.whenIdle();
      }
      expect(client.send).toHaveBeenCalledTimes(PUSH_MAX_PER_USER_PER_MINUTE);

      dispatcher.enqueue([pendingJob({ collapseKey: 'urgente' })]);
      await dispatcher.whenIdle();

      expect(client.send).toHaveBeenCalledTimes(
        PUSH_MAX_PER_USER_PER_MINUTE + 1,
      );
      expect(sent[sent.length - 1].message.eventKey).toBe('vehicle.pending');
    });

    it('lo urgente tiene su propio tope por usuario', async () => {
      for (let i = 0; i < PUSH_MAX_URGENT_PER_USER_PER_MINUTE + 3; i += 1) {
        dispatcher.enqueue([pendingJob({ collapseKey: `u-${i}` })]);
        await dispatcher.whenIdle();
      }

      expect(client.send).toHaveBeenCalledTimes(
        PUSH_MAX_URGENT_PER_USER_PER_MINUTE,
      );
    });

    it('lo bloqueado dentro de Vigilia (alerta del Guardián) también cuenta como urgente', async () => {
      for (let i = 0; i < PUSH_MAX_PER_USER_PER_MINUTE; i += 1) {
        dispatcher.enqueue([infoJob({ collapseKey: `ruido-${i}` })]);
        await dispatcher.whenIdle();
      }

      dispatcher.enqueue([
        pendingJob({
          definition: NOTIFICATION_CATALOG['guardian.alert'],
          collapseKey: 'guardian',
          expiresAt: null,
        }),
      ]);
      await dispatcher.whenIdle();

      expect(client.send).toHaveBeenCalledTimes(
        PUSH_MAX_PER_USER_PER_MINUTE + 1,
      );
    });

    it('con la cola llena descarta primero lo informativo y conserva lo urgente', () => {
      // El primero queda en curso; el resto se acumula mientras tanto.
      devices.findDeliverableDevices.mockImplementation(
        () => new Promise(() => undefined),
      );
      const urgent = Array.from({ length: 10 }, (_value, index) =>
        pendingJob({
          recipientId: `urgente-${index}`,
          collapseKey: `u${index}`,
        }),
      );
      const noise = Array.from(
        { length: PUSH_MAX_BACKLOG + PUSH_CONCURRENCY },
        (_value, index) =>
          infoJob({ recipientId: `ruido-${index}`, collapseKey: `n${index}` }),
      );

      dispatcher.enqueue(urgent);
      dispatcher.enqueue(noise);

      const queued = (dispatcher as unknown as { queue: PushJob[] }).queue;
      expect(queued.length).toBeLessThanOrEqual(PUSH_MAX_BACKLOG);
      const urgentLeft = new Set(
        queued
          .filter((job) => job.definition.key === 'vehicle.pending')
          .map((job) => job.recipientId),
      );
      const urgentInFlight = PUSH_CONCURRENCY;
      expect(urgentLeft.size).toBe(urgent.length - urgentInFlight);
      expect(logged.join(' | ')).toContain('informativos');
    });

    it('el trabajo urgente se envía antes que los informativos que llegaron antes', async () => {
      devices.findDeliverableDevices.mockImplementation((userId) =>
        Promise.resolve([{ ...DEVICE, id: `d-${userId}`, userId }]),
      );
      const noise = Array.from(
        { length: PUSH_CONCURRENCY + 3 },
        (_value, index) =>
          infoJob({ recipientId: `ruido-${index}`, collapseKey: `n${index}` }),
      );

      dispatcher.enqueue([
        ...noise,
        pendingJob({ recipientId: 'urgente', collapseKey: 'u' }),
      ]);
      await dispatcher.whenIdle();

      const order = sent.map((entry) => entry.device.userId);
      expect(order.indexOf('urgente')).toBeLessThan(
        order.indexOf(`ruido-${PUSH_CONCURRENCY + 2}`),
      );
    });
  });

  describe('aviso de prueba a un equipo', () => {
    it('envía el aviso fijo y responde "sent"', async () => {
      await expect(dispatcher.sendTest('user-1', DEVICE)).resolves.toBe('sent');
      expect(sent[0].message.title).toBe('Aviso de prueba');
      expect(devices.recordSuccess).toHaveBeenCalledWith('device-1');
    });

    it('404/410: el equipo se da de baja y responde "device-expired"', async () => {
      results = [{ status: 'gone' }];
      await expect(dispatcher.sendTest('user-1', DEVICE)).resolves.toBe(
        'device-expired',
      );
      expect(devices.deactivate).toHaveBeenCalledWith('device-1');
    });

    it('otros fallos: "failed"; canal apagado: "disabled"; exceso: "rate-limited"', async () => {
      results = [{ status: 'rejected', statusCode: 400 }];
      await expect(dispatcher.sendTest('user-1', DEVICE)).resolves.toBe(
        'failed',
      );

      enabled = false;
      await expect(dispatcher.sendTest('user-1', DEVICE)).resolves.toBe(
        'disabled',
      );

      enabled = true;
      for (let i = 0; i < PUSH_MAX_PER_USER_PER_MINUTE; i += 1) {
        await dispatcher.sendTest('user-9', DEVICE);
      }
      await expect(dispatcher.sendTest('user-9', DEVICE)).resolves.toBe(
        'rate-limited',
      );
    });
  });
});
