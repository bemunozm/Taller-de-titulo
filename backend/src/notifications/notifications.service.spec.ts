import { Logger } from '@nestjs/common';
import type { EntityManager, Repository } from 'typeorm';
import {
  NotificationType,
  type Notification,
} from './entities/notification.entity';
import type { NotificationsGateway } from './notifications.gateway';
import {
  NOTIFICATION_SOCKET_EVENTS,
  NotificationsService,
  sanitizeData,
  type NotifyInput,
} from './notifications.service';
import type { NotificationPreferencesService } from './preferences/notification-preferences.service';
import type {
  DoNotDisturbSettings,
  PreferenceOverride,
} from './preferences/effective-preferences';
import type { PushDispatcher, PushJob } from './push/push-dispatcher.service';
import type { RecipientResolver } from './recipients/recipient-resolver.service';
import type { UserNamesLookup } from './user-names.lookup';

const ORG = 'org-1';

/** QueryBuilder falso: cada método devuelve el mismo objeto; los terminales responden lo configurado. */
function fakeQueryBuilder(terminals: {
  getRawMany?: () => Promise<unknown[]>;
  execute?: () => Promise<{ raw: unknown[] }>;
}) {
  const calls: Record<string, unknown[][]> = {};
  const proxy: unknown = new Proxy(
    {},
    {
      get: (_target, property: string) => {
        if (property === 'getRawMany')
          return terminals.getRawMany ?? (() => Promise.resolve([]));
        if (property === 'execute')
          return terminals.execute ?? (() => Promise.resolve({ raw: [] }));
        if (property === 'calls') return calls;
        return (...args: unknown[]) => {
          (calls[property] ??= []).push(args);
          return proxy;
        };
      },
    },
  );
  return proxy as { calls: Record<string, unknown[][]> };
}

describe('NotificationsService: tubería única de entrega', () => {
  let saved: Notification[];
  let repo: {
    create: jest.Mock<Partial<Notification>, [Partial<Notification>]>;
    save: jest.Mock;
    createQueryBuilder: jest.Mock;
    manager: { transaction: jest.Mock };
  };
  /** Operaciones de la transacción del dedupe, en el orden en que ocurrieron. */
  let txLog: string[];
  let txManager: {
    query: jest.Mock;
    save: jest.Mock;
    createQueryBuilder: jest.Mock;
  };
  let visibleUsers: Set<string>;
  let gateway: { sendToUser: jest.Mock; hasVisibleConnection: jest.Mock };
  let resolver: { resolve: jest.Mock };
  let overrides: Map<string, PreferenceOverride>;
  let dnd: Map<string, DoNotDisturbSettings>;
  let preferences: { loadOverrides: jest.Mock; loadDoNotDisturb: jest.Mock };
  let dispatcher: { enqueue: jest.Mock<void, [PushJob[]]> };
  const createdRow = (index: number): Partial<Notification> =>
    repo.create.mock.calls[index][0];
  let names: { namesOf: jest.Mock };
  let duplicatedRecipients: string[];
  let counters: Array<{ recipientId: string; unread: string; pending: string }>;
  let service: NotificationsService;
  let errors: string[];

  const emitted = (event: string) =>
    gateway.sendToUser.mock.calls.filter(([, name]) => name === event) as Array<
      [string, string, Record<string, unknown>]
    >;

  const pendingVehicle = (
    overrides: Partial<NotifyInput> = {},
  ): NotifyInput => ({
    eventKey: 'vehicle.pending',
    recipients: { organizationId: ORG },
    message: 'Hay un vehículo con patente AB**12 esperando en el portón.',
    data: { attemptId: 'attempt-1', plate: 'AB**12' },
    routeParams: { attemptId: 'attempt-1' },
    response: {
      expiresAt: new Date(Date.now() + 120_000),
      ref: { type: 'detection-attempt', id: 'attempt-1' },
    },
    ...overrides,
  });

  beforeEach(() => {
    saved = [];
    duplicatedRecipients = [];
    counters = [];
    errors = [];
    txLog = [];
    visibleUsers = new Set();
    overrides = new Map();
    dnd = new Map();
    jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(
        (message: unknown) => void errors.push(String(message)),
      );
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);

    const saveRows = (rows: Notification[]): Promise<Notification[]> => {
      saved = rows.map((row, index) => ({
        ...row,
        id: `n-${index + 1}`,
        createdAt: new Date('2026-12-09T15:00:00Z'),
      }));
      return Promise.resolve(saved);
    };
    // La transacción del dedupe: candado, consulta de repetidos y guardado.
    txManager = {
      query: jest.fn((sql: string, params: unknown[]) => {
        txLog.push(`query:${sql.split('(')[0].trim()}:${String(params[0])}`);
        return Promise.resolve([]);
      }),
      save: jest.fn((rows: Notification[]) => {
        txLog.push('save');
        return saveRows(rows);
      }),
      createQueryBuilder: jest.fn(() => {
        txLog.push('find-duplicates');
        return fakeQueryBuilder({
          getRawMany: () =>
            Promise.resolve(
              duplicatedRecipients.map((recipientId) => ({ recipientId })),
            ),
        });
      }),
    };
    repo = {
      create: jest.fn((data: Partial<Notification>) => ({ ...data })),
      save: jest.fn(saveRows),
      createQueryBuilder: jest.fn(() =>
        fakeQueryBuilder({
          getRawMany: () => Promise.resolve(counters),
        }),
      ),
      manager: {
        transaction: jest.fn((work: (manager: EntityManager) => unknown) =>
          Promise.resolve(work(txManager as unknown as EntityManager)),
        ),
      },
    };
    gateway = {
      sendToUser: jest.fn(),
      hasVisibleConnection: jest.fn((userId: string) =>
        visibleUsers.has(userId),
      ),
    };
    resolver = {
      resolve: jest.fn().mockResolvedValue({
        organizationId: ORG,
        userIds: ['gate-1', 'gate-2'],
      }),
    };
    preferences = {
      loadOverrides: jest.fn(() => Promise.resolve(overrides)),
      loadDoNotDisturb: jest.fn(() => Promise.resolve(dnd)),
    };
    dispatcher = { enqueue: jest.fn<void, [PushJob[]]>() };
    names = {
      namesOf: jest
        .fn()
        .mockResolvedValue(new Map([['resolver-1', 'Carla Conserje']])),
    };

    service = new NotificationsService(
      repo as unknown as Repository<Notification>,
      gateway as unknown as NotificationsGateway,
      resolver as unknown as RecipientResolver,
      preferences as unknown as NotificationPreferencesService,
      dispatcher as unknown as PushDispatcher,
      names as unknown as UserNamesLookup,
    );
  });

  afterEach(() => jest.restoreAllMocks());

  describe('guardar y emitir', () => {
    it('crea una fila por destinatario con la clave del evento, el tipo legado, la prioridad y la ruta', async () => {
      const created = await service.notify(pendingVehicle());

      expect(created).toHaveLength(2);
      expect(repo.create).toHaveBeenCalledTimes(2);
      const row = createdRow(0);
      expect(row).toMatchObject({
        recipientId: 'gate-1',
        organizationId: ORG,
        type: NotificationType.UNKNOWN_VEHICLE,
        eventKey: 'vehicle.pending',
        priority: 'urgent',
        read: false,
        needsResponse: true,
        responseRefType: 'detection-attempt',
        responseRefId: 'attempt-1',
        targetPath: '/traceability/attempt-1',
        title: 'Vehículo esperando respuesta',
      });
      expect(row.expiresAt).toBeInstanceOf(Date);
      // Una sola inserción para todos los destinatarios.
      expect(repo.save).toHaveBeenCalledTimes(1);
    });

    it('todos los destinatarios de un mismo hecho comparten groupId (para "también lo recibieron N personas")', async () => {
      await service.notify(pendingVehicle());

      const groups = repo.create.mock.calls.map(([row]) => row.groupId);
      expect(groups[0]).toBeTruthy();
      expect(new Set(groups).size).toBe(1);
    });

    it('emite `notification` por socket a cada destinatario, con los alias del contrato anterior, y los contadores reales', async () => {
      counters = [
        { recipientId: 'gate-1', unread: '7', pending: '2' },
        { recipientId: 'gate-2', unread: '1', pending: '1' },
      ];

      await service.notify(pendingVehicle());

      const created = emitted(NOTIFICATION_SOCKET_EVENTS.created);
      expect(created.map(([user]) => user)).toEqual(['gate-1', 'gate-2']);
      expect(created[0][2]).toMatchObject({
        id: 'n-1',
        eventKey: 'vehicle.pending',
        topic: 'vehicles-gate',
        urgency: 'needs-response',
        type: 'UNKNOWN_VEHICLE',
        needsResponse: true,
        status: 'pending',
        targetPath: '/traceability/attempt-1',
        // Alias del contrato anterior:
        timestamp: '2026-12-09T15:00:00.000Z',
        requiresAction: true,
        data: expect.objectContaining({
          notificationId: 'n-1',
          requiresAction: true,
          attemptId: 'attempt-1',
        }) as unknown,
      });
      const counterEvents = emitted(NOTIFICATION_SOCKET_EVENTS.counters);
      expect(counterEvents.find(([user]) => user === 'gate-1')?.[2]).toEqual({
        unread: 7,
        pendingResponses: 2,
        serverNow: expect.any(String) as unknown,
      });
    });

    it('sin destinatarios no guarda ni emite nada', async () => {
      resolver.resolve.mockResolvedValue({ organizationId: ORG, userIds: [] });

      await expect(service.notify(pendingVehicle())).resolves.toEqual([]);

      expect(repo.save).not.toHaveBeenCalled();
      expect(gateway.sendToUser).not.toHaveBeenCalled();
      expect(dispatcher.enqueue).not.toHaveBeenCalled();
    });

    it('resuelve los destinatarios con las reglas del catálogo y el contexto del emisor (por permiso, no por rol)', async () => {
      await service.notify(
        pendingVehicle({
          eventKey: 'vehicle.unauthorized',
          response: undefined,
          recipients: { organizationId: ORG },
        }),
      );

      expect(resolver.resolve).toHaveBeenCalledWith(
        ['gate-staff', 'administration'],
        { organizationId: ORG },
      );
    });
  });

  describe('preferencias de cada destinatario', () => {
    it('un aviso bloqueado ignora una preferencia guardada en contra', async () => {
      overrides.set('gate-1', { inApp: false, push: null });

      const created = await service.notify(pendingVehicle());

      expect(created.map((row) => row.recipientId)).toEqual([
        'gate-1',
        'gate-2',
      ]);
    });

    it('plate.read-allowed viene apagado: nadie recibe nada salvo quien lo activó', async () => {
      const input: NotifyInput = {
        eventKey: 'plate.read-allowed',
        recipients: { organizationId: ORG },
        message: 'Se leyó la patente AB**12 en la entrada: acceso permitido.',
      };

      await expect(service.notify(input)).resolves.toEqual([]);
      expect(repo.save).not.toHaveBeenCalled();

      overrides.set('gate-2', { inApp: true, push: null });
      const created = await service.notify(input);

      expect(created.map((row) => row.recipientId)).toEqual(['gate-2']);
      // Y nunca con la app cerrada: este aviso no admite el canal.
      expect(dispatcher.enqueue).not.toHaveBeenCalled();
    });

    it('si apaga "dentro de Vigilia" pero mantiene la app cerrada: no se guarda fila y el envío sale sin id', async () => {
      overrides.set('gate-1', { inApp: false, push: true });
      resolver.resolve.mockResolvedValue({
        organizationId: ORG,
        userIds: ['gate-1'],
      });

      const created = await service.notify({
        eventKey: 'camera.down',
        recipients: { organizationId: ORG },
        message: 'La cámara "Portón" dejó de transmitir.',
      });

      expect(created).toEqual([]);
      const [jobs] = dispatcher.enqueue.mock.calls[0];
      expect(jobs).toHaveLength(1);
      expect(jobs[0]).toMatchObject({
        recipientId: 'gate-1',
        notificationId: null,
        organizationId: ORG,
      });
    });

    it('los que lo tienen activado entran a la cola con el id del aviso guardado', async () => {
      await service.notify({
        eventKey: 'vehicle.unauthorized',
        recipients: { organizationId: ORG },
        message: 'Un vehículo no autorizado intentó la entrada.',
        routeParams: { attemptId: 'a-1' },
      });

      const [jobs] = dispatcher.enqueue.mock.calls[0];
      expect(jobs.map((job) => [job.recipientId, job.notificationId])).toEqual([
        ['gate-1', 'n-1'],
        ['gate-2', 'n-2'],
      ]);
      expect(jobs[0].targetPath).toBe('/traceability/a-1');
    });

    it('el texto del emisor (pushCopy) solo viaja en eventos que lo admiten', async () => {
      const pushCopy = { title: 'Texto del emisor', body: 'Con datos' };
      await service.notify({
        eventKey: 'vehicle.unauthorized',
        recipients: { organizationId: ORG },
        message: 'Un vehículo no autorizado intentó la entrada.',
        routeParams: { attemptId: 'a-1' },
        pushCopy,
      });

      const [jobs] = dispatcher.enqueue.mock.calls[0];
      expect(jobs.every((job) => job.pushCopy === null)).toBe(true);
    });

    it('intercom.call: el texto del emisor (nombre y canal) viaja a la cola', async () => {
      const pushCopy = {
        title: 'Visita esperando en la entrada',
        body: 'Ana quiere ingresar. Toca para aprobar o rechazar.',
      };
      await service.notify({
        eventKey: 'intercom.call',
        recipients: { organizationId: ORG, userIds: ['gate-1', 'gate-2'] },
        message: 'Ana está esperando en la entrada.',
        response: {
          expiresAt: new Date(Date.now() + 10 * 60_000),
          ref: { type: 'concierge-request', id: 'visit-1' },
        },
        pushCopy,
      });

      const [jobs] = dispatcher.enqueue.mock.calls[0];
      expect(jobs.length).toBeGreaterThan(0);
      expect(jobs.every((job) => job.pushCopy === pushCopy)).toBe(true);
      expect(jobs[0].collapseKey).toBe('visit-1');
    });

    it('respeta lo opcional: gate.manual-open viene apagado con la app cerrada y el usuario lo puede prender', async () => {
      resolver.resolve.mockResolvedValue({
        organizationId: ORG,
        userIds: ['admin-1', 'admin-2'],
      });
      overrides.set('admin-2', { inApp: null, push: true });

      await service.notify({
        eventKey: 'gate.manual-open',
        recipients: { organizationId: ORG },
        message: 'Se abrió el portón a mano.',
      });

      const [jobs] = dispatcher.enqueue.mock.calls[0];
      expect(jobs.map((job) => job.recipientId)).toEqual(['admin-2']);
      // Los dos guardan el aviso dentro de Vigilia.
      expect(saved).toHaveLength(2);
    });
  });

  describe('"No molestar"', () => {
    const NIGHT: DoNotDisturbSettings = {
      enabled: true,
      from: '22:00',
      to: '07:00',
      allowUrgent: true,
    };

    beforeEach(() => {
      // Dentro del horario: 23:00 en Chile (verano, UTC-3).
      jest.useFakeTimers({
        now: new Date('2026-12-10T02:00:00Z'),
        doNotFake: ['setImmediate', 'nextTick'],
      });
      resolver.resolve.mockResolvedValue({
        organizationId: ORG,
        userIds: ['admin-1'],
      });
    });

    afterEach(() => jest.useRealTimers());

    it('silencia con la app cerrada lo no urgente, pero igual lo guarda dentro de Vigilia', async () => {
      dnd.set('admin-1', NIGHT);

      const created = await service.notify({
        eventKey: 'camera.down',
        recipients: { organizationId: ORG },
        message: 'La cámara "Portón" dejó de transmitir.',
      });

      expect(created).toHaveLength(1);
      expect(dispatcher.enqueue).not.toHaveBeenCalled();
    });

    it('lo urgente suena igual (pide respuesta, alerta del Guardián) por defecto', async () => {
      resolver.resolve.mockResolvedValue({
        organizationId: ORG,
        userIds: ['gate-1'],
      });
      dnd.set('gate-1', NIGHT);

      await service.notify(pendingVehicle());
      await service.notify({
        eventKey: 'guardian.alert',
        recipients: { organizationId: ORG },
        message: 'Alerta',
      });

      expect(dispatcher.enqueue).toHaveBeenCalledTimes(2);
    });

    it('si desactiva "lo urgente suena igual", también se silencia', async () => {
      resolver.resolve.mockResolvedValue({
        organizationId: ORG,
        userIds: ['gate-1'],
      });
      dnd.set('gate-1', { ...NIGHT, allowUrgent: false });

      const created = await service.notify(pendingVehicle());

      expect(created).toHaveLength(1);
      expect(dispatcher.enqueue).not.toHaveBeenCalled();
    });

    it('fuera del horario (o apagado) todo sale', async () => {
      jest.setSystemTime(new Date('2026-12-10T15:00:00Z')); // 12:00 en Chile
      dnd.set('admin-1', NIGHT);

      await service.notify({
        eventKey: 'camera.down',
        recipients: { organizationId: ORG },
        message: 'x',
      });

      expect(dispatcher.enqueue).toHaveBeenCalledTimes(1);
    });
  });

  describe('deduplicación', () => {
    it('quien ya tiene un aviso con la misma clave dentro de la ventana no recibe otro', async () => {
      duplicatedRecipients = ['gate-1'];

      const created = await service.notify(
        pendingVehicle({
          eventKey: 'guardian.alert',
          response: undefined,
          dedupe: { key: 'guardian:abc', windowSeconds: 60 },
        }),
      );

      expect(created.map((row) => row.recipientId)).toEqual(['gate-2']);
      expect(createdRow(0).dedupeKey).toBe('guardian:abc');
    });

    it('incluye los avisos borrados por el usuario (borrarlos no reabre la puerta a repetidos)', async () => {
      duplicatedRecipients = [];
      await service.notify(
        pendingVehicle({
          response: undefined,
          eventKey: 'guardian.alert',
          dedupe: { key: 'k', windowSeconds: 30 },
        }),
      );

      const qb = txManager.createQueryBuilder.mock.results[0].value as {
        calls: Record<string, unknown[][]>;
      };
      expect(Object.keys(qb.calls)).toContain('withDeleted');
    });

    it('es ATÓMICO: candado por clave -> buscar repetidos -> guardar, todo en una transacción (dos avisos simultáneos no se duplican)', async () => {
      await service.notify(
        pendingVehicle({
          response: undefined,
          eventKey: 'guardian.alert',
          dedupe: { key: 'guardian:abc', windowSeconds: 60 },
        }),
      );

      expect(repo.manager.transaction).toHaveBeenCalledTimes(1);
      expect(txLog).toEqual([
        'query:SELECT pg_advisory_xact_lock:guardian:abc',
        'find-duplicates',
        'save',
      ]);
      // El guardado va por el manager de la transacción, no por el repositorio.
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('sin dedupe no abre transacción ni consulta duplicados', async () => {
      await service.notify(pendingVehicle());

      expect(repo.manager.transaction).not.toHaveBeenCalled();
      expect(txManager.createQueryBuilder).not.toHaveBeenCalled();
      expect(repo.createQueryBuilder).toHaveBeenCalledTimes(1); // solo los contadores
    });

    describe('quien recibe SOLO con la app cerrada (sin fila que lo recuerde)', () => {
      const pushOnlyInput = (): NotifyInput => ({
        eventKey: 'camera.down',
        recipients: { organizationId: ORG },
        message: 'El lector de patentes de la cámara "Portón" está detenido.',
        dedupe: { key: 'camera-down:cam-1', windowSeconds: 1800 },
      });

      beforeEach(() => {
        overrides.set('admin-1', { inApp: false, push: true });
        resolver.resolve.mockResolvedValue({
          organizationId: ORG,
          userIds: ['admin-1'],
        });
      });

      it('no recibe el mismo hecho dos veces dentro de la ventana', async () => {
        await service.notify(pushOnlyInput());
        await service.notify(pushOnlyInput());

        expect(saved).toEqual([]);
        expect(dispatcher.enqueue).toHaveBeenCalledTimes(1);
      });

      it('pasada la ventana vuelve a recibirlo', async () => {
        jest.useFakeTimers({
          now: new Date('2026-12-10T15:00:00Z'),
          doNotFake: ['setImmediate', 'nextTick'],
        });
        try {
          await service.notify(pushOnlyInput());
          jest.setSystemTime(new Date('2026-12-10T15:31:00Z'));
          await service.notify(pushOnlyInput());
        } finally {
          jest.useRealTimers();
        }

        expect(dispatcher.enqueue).toHaveBeenCalledTimes(2);
      });

      it('la clave es por destinatario y por hecho: otra cámara u otra persona sí lo recibe', async () => {
        await service.notify(pushOnlyInput());
        await service.notify({
          ...pushOnlyInput(),
          dedupe: { key: 'camera-down:cam-2', windowSeconds: 1800 },
        });

        expect(dispatcher.enqueue).toHaveBeenCalledTimes(2);
      });
    });
  });

  describe('sin aviso doble con la app abierta (presencia)', () => {
    const unauthorized = (): NotifyInput => ({
      eventKey: 'vehicle.unauthorized',
      recipients: { organizationId: ORG },
      message: 'Un vehículo no autorizado intentó la entrada.',
      routeParams: { attemptId: 'a-1' },
    });

    it('quien tiene la app VISIBLE no recibe el aviso externo (el pop-up lo cubre); el otro sí', async () => {
      visibleUsers.add('gate-1');

      const created = await service.notify(unauthorized());

      expect(created).toHaveLength(2); // los dos tienen su aviso dentro de Vigilia
      const [jobs] = dispatcher.enqueue.mock.calls[0];
      expect(jobs.map((job) => job.recipientId)).toEqual(['gate-2']);
    });

    it('si todos están visibles no se encola nada', async () => {
      visibleUsers.add('gate-1').add('gate-2');

      const created = await service.notify(unauthorized());

      expect(created).toHaveLength(2);
      expect(dispatcher.enqueue).not.toHaveBeenCalled();
    });

    it('lo urgente se envía siempre, aunque la app esté visible (el doble aviso se acepta)', async () => {
      visibleUsers.add('gate-1').add('gate-2');

      await service.notify(pendingVehicle());

      const [jobs] = dispatcher.enqueue.mock.calls[0];
      expect(jobs.map((job) => job.recipientId).sort()).toEqual([
        'gate-1',
        'gate-2',
      ]);
    });

    it('sin nadie visible se envía a todos (comportamiento anterior)', async () => {
      await service.notify(unauthorized());

      const [jobs] = dispatcher.enqueue.mock.calls[0];
      expect(jobs).toHaveLength(2);
    });
  });

  describe('destino de los avisos que piden respuesta: /notifications?item=<id>', () => {
    it('intercom.call lleva en cada fila SU propio id en la ruta (y el aviso externo la usa)', async () => {
      await service.notify({
        eventKey: 'intercom.call',
        recipients: { organizationId: ORG, userIds: ['gate-1', 'gate-2'] },
        message: 'Ana está esperando en la entrada.',
        routeParams: { sessionId: 'sesion-1' },
        response: {
          expiresAt: new Date(Date.now() + 60_000),
          ref: { type: 'concierge-request', id: 'visit-1' },
        },
      });

      const first = createdRow(0);
      const second = createdRow(1);
      expect(first.targetPath).toBe(`/notifications?item=${first.id}`);
      expect(second.targetPath).toBe(`/notifications?item=${second.id}`);
      expect(first.id).not.toBe(second.id);
      const [jobs] = dispatcher.enqueue.mock.calls[0];
      expect(jobs[0].targetPath).toBe(first.targetPath);
    });
  });

  describe('hora del servidor (serverNow) para corregir el desfase del reloj del cliente', () => {
    it('el aviso nuevo, las actualizaciones y los contadores la llevan', async () => {
      await service.notify(pendingVehicle());
      service.emitUpdated('gate-1', { ids: ['n-1'], patch: { read: true } });

      const created = emitted(NOTIFICATION_SOCKET_EVENTS.created)[0][2];
      const updated = emitted(NOTIFICATION_SOCKET_EVENTS.updated)[0][2];
      const counterEvent = emitted(NOTIFICATION_SOCKET_EVENTS.counters)[0][2];
      for (const payload of [created, updated, counterEvent]) {
        expect(typeof payload.serverNow).toBe('string');
        expect(
          Math.abs(Date.parse(payload.serverNow as string) - Date.now()),
        ).toBeLessThan(5_000);
      }
    });
  });

  describe('una falla de afuera no rompe la operación que origina el aviso', () => {
    it('el envío con la app cerrada que lanza al encolar no afecta al aviso guardado', async () => {
      dispatcher.enqueue.mockImplementation(() => {
        throw new Error('cola rota');
      });

      const created = await service.notify({
        eventKey: 'vehicle.unauthorized',
        recipients: { organizationId: ORG },
        message: 'x',
      });

      expect(created).toHaveLength(2);
      expect(errors.join('\n')).toContain(
        'No se pudo encolar el envío con la app cerrada',
      );
    });

    it('si el socket falla, el aviso igual queda guardado', async () => {
      gateway.sendToUser.mockImplementation(() => {
        throw new Error('server no listo');
      });

      await expect(service.notify(pendingVehicle())).resolves.toHaveLength(2);
    });

    it('notify NUNCA lanza: un error de BD o de destinatarios se registra y devuelve []', async () => {
      resolver.resolve.mockRejectedValue(new Error('db down'));
      await expect(service.notify(pendingVehicle())).resolves.toEqual([]);

      resolver.resolve.mockResolvedValue({
        organizationId: ORG,
        userIds: ['a'],
      });
      repo.save.mockRejectedValue(new Error('insert falló'));
      await expect(service.notify(pendingVehicle())).resolves.toEqual([]);

      expect(errors.join('\n')).toContain(
        'No se pudo crear el aviso "vehicle.pending"',
      );
      // Y el error registrado no trae datos de la persona.
      expect(errors.join('\n')).not.toContain('AB**12');
    });

    it('un evento que pide respuesta sin "response" es un error de programación: se registra y no se crea nada', async () => {
      await expect(
        service.notify(pendingVehicle({ response: undefined })),
      ).resolves.toEqual([]);
      expect(errors.join('\n')).toContain('pide respuesta: falta "response"');
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('una clave de evento desconocida se registra y no se crea nada', async () => {
      await expect(
        service.notify({
          ...pendingVehicle(),
          eventKey: 'no.existe' as NotifyInput['eventKey'],
        }),
      ).resolves.toEqual([]);
      expect(errors.join('\n')).toContain('Aviso desconocido');
    });
  });

  describe('sanitizeData', () => {
    it('quita lo indefinido y deja null si queda vacío', () => {
      expect(sanitizeData({ a: 1, b: undefined as unknown as number })).toEqual(
        { a: 1 },
      );
      expect(sanitizeData({})).toBeNull();
      expect(sanitizeData(undefined)).toBeNull();
    });

    it('rechaza un data demasiado grande', () => {
      expect(() => sanitizeData({ big: 'x'.repeat(5_000) })).toThrow(
        'demasiado grande',
      );
    });
  });

  describe('resolver un aviso que pide respuesta: gana el primero y se resuelve para todos', () => {
    let updated: ReturnType<typeof fakeQueryBuilder> | undefined;
    const updateCalls = () =>
      (updated as ReturnType<typeof fakeQueryBuilder>).calls;

    beforeEach(() => {
      updated = undefined;
      repo.createQueryBuilder.mockImplementation(() => {
        // La primera consulta es el UPDATE; las demás, los contadores.
        if (!updated) {
          updated = fakeQueryBuilder({
            execute: () =>
              Promise.resolve({
                raw: [
                  { id: 'n-1', recipientId: 'gate-1' },
                  { id: 'n-2', recipientId: 'gate-2' },
                ],
              }),
          });
          return updated;
        }
        return fakeQueryBuilder({ getRawMany: () => Promise.resolve([]) });
      });
    });

    it('actualiza todas las filas pendientes del vínculo con quién respondió y avisa a cada destinatario', async () => {
      const resolved = await service.resolveByRef(
        { type: 'detection-attempt', id: 'attempt-1' },
        { resolution: 'approved', resolvedById: 'resolver-1' },
      );

      expect(resolved).toBe(2);
      const set = updateCalls().set[0][0] as Record<string, unknown>;
      expect(set).toMatchObject({
        resolution: 'approved',
        resolvedById: 'resolver-1',
        read: true,
      });
      expect(set.resolvedAt).toBeInstanceOf(Date);
      // Solo las pendientes del vínculo: idempotente si dos responden a la vez.
      const where = [...updateCalls().where, ...updateCalls().andWhere].map(
        ([sql]) => sql as string,
      );
      expect(where).toEqual(
        expect.arrayContaining([
          '"responseRefType" = :type',
          '"responseRefId" = :id',
          '"needsResponse" = true',
          '"resolvedAt" IS NULL',
        ]),
      );

      const events = emitted(NOTIFICATION_SOCKET_EVENTS.updated);
      expect(events.map(([user]) => user).sort()).toEqual(['gate-1', 'gate-2']);
      expect(events[0][2]).toMatchObject({
        ids: expect.any(Array) as unknown,
        patch: {
          status: 'resolved',
          resolution: 'approved',
          resolvedBy: { id: 'resolver-1', name: 'Carla Conserje' },
          read: true,
        },
      });
      // Los contadores se vuelven a emitir.
      expect(
        emitted(NOTIFICATION_SOCKET_EVENTS.counters).length,
      ).toBeGreaterThan(0);
    });

    it('un vencimiento (sin persona) deja el aviso como "expired" y no lo marca leído', async () => {
      const count = await service.expirePendingResponses(
        new Date('2026-12-09T15:20:00Z'),
      );

      expect(count).toBe(2);
      const set = updateCalls().set[0][0] as Record<string, unknown>;
      expect(set).toMatchObject({ resolution: 'expired', resolvedById: null });
      const event = emitted(NOTIFICATION_SOCKET_EVENTS.updated)[0][2] as {
        patch: Record<string, unknown>;
      };
      expect(event.patch).toMatchObject({
        status: 'expired',
        resolution: 'expired',
        resolvedBy: null,
      });
      expect(event.patch.read).toBeUndefined();
    });

    it('resolveByRef con "expired" marca leído en la base y por eso el parche de socket también lo lleva', async () => {
      await service.resolveByRef(
        { type: 'concierge-request', id: 'v-1' },
        { resolution: 'expired' },
      );

      const set = updateCalls().set[0][0] as Record<string, unknown>;
      expect(set).toMatchObject({ resolution: 'expired', read: true });
      const event = emitted(NOTIFICATION_SOCKET_EVENTS.updated)[0][2] as {
        patch: Record<string, unknown>;
      };
      expect(event.patch).toMatchObject({ status: 'expired', read: true });
      expect(event.patch.readAt).toEqual(expect.any(String));
    });

    it('si falla la base resolveByRef no lanza (la respuesta ya se procesó) y devuelve 0', async () => {
      repo.createQueryBuilder.mockImplementation(() =>
        fakeQueryBuilder({ execute: () => Promise.reject(new Error('db')) }),
      );

      await expect(
        service.resolveByRef(
          { type: 'concierge-request', id: 'v-1' },
          { resolution: 'rejected', resolvedById: 'resolver-1' },
        ),
      ).resolves.toBe(0);
    });
  });
});
