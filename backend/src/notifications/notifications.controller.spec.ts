import { BadRequestException, ValidationPipe } from '@nestjs/common';
import {
  GUARDS_METADATA,
  PATH_METADATA,
  METHOD_METADATA,
} from '@nestjs/common/constants';
import { RequestMethod } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthGuard } from '../auth/auth.guard';
import { PERMISSIONS_KEY } from '../auth/decorators/permissions.decorator';
import { AuthorizationGuard } from '../auth/guards/authorization.guard';
import { RATE_LIMIT_POLICIES } from '../common/rate-limit/rate-limit.policies';
import { VigiliaThrottlerGuard } from '../common/rate-limit/vigilia-throttler.guard';
import {
  DeleteOldNotificationsDto,
  SendTestNotificationDto,
} from './dto/notification-actions.dto';
import { GetNotificationsDto } from './dto/get-notifications.dto';
import { MarkAsReadDto } from './dto/mark-as-read.dto';
import {
  CurrentPushDeviceDto,
  RegisterPushDeviceDto,
} from './dto/push-device.dto';
import { UpdateNotificationPreferencesDto } from './dto/update-notification-preferences.dto';
import type { TenantActor } from '../common/tenant/tenant-actor';
import { NotificationsController } from './notifications.controller';
import { PushController, PushReleaseController } from './push/push.controller';

interface Route {
  method: string;
  path: string;
  handler: string;
}

const METHOD_NAMES: Record<number, string> = {
  [RequestMethod.GET]: 'GET',
  [RequestMethod.POST]: 'POST',
  [RequestMethod.PUT]: 'PUT',
  [RequestMethod.DELETE]: 'DELETE',
};

function routesOf(controller: new (...args: never[]) => unknown): Route[] {
  const prototype = controller.prototype as Record<string, unknown>;
  return Object.getOwnPropertyNames(prototype)
    .filter((name) => name !== 'constructor')
    .flatMap((handler) => {
      const fn = prototype[handler] as object;
      const method = Reflect.getMetadata(METHOD_METADATA, fn) as
        | number
        | undefined;
      if (method === undefined) return [];
      return [
        {
          method: METHOD_NAMES[method],
          path: (Reflect.getMetadata(PATH_METADATA, fn) as string) || '/',
          handler,
        },
      ];
    });
}

const permissionsOf = (
  controller: object,
  handler: string,
): string[] | undefined => {
  const prototype = (controller as { prototype: Record<string, object> })
    .prototype;
  return (
    (Reflect.getMetadata(PERMISSIONS_KEY, prototype[handler]) as
      | string[]
      | undefined) ??
    (Reflect.getMetadata(PERMISSIONS_KEY, controller) as string[] | undefined)
  );
};

describe('NotificationsController: permisos y rutas', () => {
  const routes = routesOf(NotificationsController);

  it('sesión y autorización a nivel de controlador', () => {
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      NotificationsController,
    ) as unknown[];
    expect(guards).toEqual([AuthGuard, AuthorizationGuard]);
  });

  it('la bandeja propia solo exige SESIÓN: un rol personalizado sin permisos de avisos igual tiene su campana', () => {
    expect(routes.length).toBeGreaterThanOrEqual(12);
    const administrative = new Set(['sendTest', 'deleteOld']);
    for (const route of routes) {
      if (administrative.has(route.handler)) {
        continue;
      }
      expect(permissionsOf(NotificationsController, route.handler)).toEqual(
        undefined,
      );
    }
  });

  it('los permisos quedan SOLO para lo administrativo: el aviso de prueba y el borrado por antigüedad', () => {
    const actual: Record<string, string> = {};
    for (const route of routes) {
      const permission = permissionsOf(
        NotificationsController,
        route.handler,
      )?.[0];
      if (permission !== undefined) {
        actual[`${route.method} ${route.path}`] = permission;
      }
    }
    expect(actual).toEqual({
      'POST delete-old': 'notifications.delete',
      'POST test': 'notifications.create',
    });
  });

  it('las rutas fijas se declaran ANTES de :id (si no, "summary" o "preferences" se tomarían por un id)', () => {
    const order = routes.map((route) => `${route.method} ${route.path}`);
    const detail = order.indexOf('GET :id');
    for (const fixed of ['GET summary', 'GET preferences']) {
      expect(order.indexOf(fixed)).toBeLessThan(detail);
    }
  });

  it('POST /test tiene límite de tasa (política notifications-test)', () => {
    const handler = (
      NotificationsController.prototype as unknown as Record<string, object>
    ).sendTest;
    const guards = Reflect.getMetadata(GUARDS_METADATA, handler) as unknown[];
    expect(guards).toContain(VigiliaThrottlerGuard);
    expect(RATE_LIMIT_POLICIES['notifications-test']).toEqual({
      limit: 10,
      ttl: 60_000,
    });
    expect(Throttle).toBeDefined();
  });

  it('el cambio de preferencias queda auditado (módulo NOTIFICATIONS, entidad NotificationPreferences)', () => {
    const handler = (
      NotificationsController.prototype as unknown as Record<string, object>
    ).updatePreferences;
    const audit = Reflect.getMetadata('auditable', handler) as Record<
      string,
      unknown
    >;
    expect(audit).toMatchObject({
      module: 'NOTIFICATIONS',
      action: 'UPDATE',
      entityType: 'NotificationPreferences',
      captureOldValue: true,
      captureResponse: false,
    });
  });
});

describe('GET /notifications/:id: quién ve los nombres de los demás destinatarios', () => {
  const build = () => {
    const query = { detail: jest.fn().mockResolvedValue({}) };
    const controller = new NotificationsController(
      query as never,
      {} as never,
      {} as never,
    );
    return { controller, query };
  };
  const actor = (permissions: string[]): TenantActor =>
    ({
      userId: 'u-1',
      organizationId: 'org-1',
      permissionNames: new Set(permissions),
    }) as unknown as TenantActor;

  it('lo decide poder ver a los usuarios del condominio (users.read), NO notifications.receive-admin', async () => {
    const { controller, query } = build();

    await controller.detail(actor(['users.read']), 'n-1');
    await controller.detail(actor(['notifications.receive-admin']), 'n-1');
    await controller.detail(actor([]), 'n-1');

    const calls = query.detail.mock.calls as unknown[][];
    expect(calls.map((call) => call[2])).toEqual([true, false, false]);
  });
});

describe('PushController: permisos, límites de tasa y auditoría', () => {
  const routes = routesOf(PushController);

  it('solo sesión (sin permisos): la campana de un rol personalizado también funciona', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, PushController)).toEqual([
      AuthGuard,
      AuthorizationGuard,
    ]);
    expect(
      Reflect.getMetadata(PERMISSIONS_KEY, PushController),
    ).toBeUndefined();
    for (const route of routes) {
      expect(permissionsOf(PushController, route.handler)).toBeUndefined();
    }
  });

  it('las rutas son las del contrato (el endpoint nunca viaja en la URL)', () => {
    expect(
      routes.map((route) => `${route.method} ${route.path}`).sort(),
    ).toEqual(
      [
        'GET config',
        'POST devices',
        'GET devices',
        'POST devices/current',
        'DELETE devices/:id',
        'POST devices/:id/test',
      ].sort(),
    );
    expect(routes.some((route) => route.path.includes('endpoint'))).toBe(false);
  });

  it('registrar y probar un equipo tienen límite de tasa', () => {
    const prototype = PushController.prototype as unknown as Record<
      string,
      object
    >;
    expect(Reflect.getMetadata(GUARDS_METADATA, prototype.register)).toContain(
      VigiliaThrottlerGuard,
    );
    expect(Reflect.getMetadata(GUARDS_METADATA, prototype.test)).toContain(
      VigiliaThrottlerGuard,
    );
    expect(
      RATE_LIMIT_POLICIES['notifications-push-test'].limit,
    ).toBeLessThanOrEqual(5);
  });

  it('el alta y la baja de equipos quedan auditadas sin guardar endpoint ni claves', () => {
    const prototype = PushController.prototype as unknown as Record<
      string,
      object
    >;
    expect(Reflect.getMetadata('auditable', prototype.register)).toMatchObject({
      module: 'NOTIFICATIONS',
      action: 'CREATE',
      entityType: 'PushDevice',
    });
    expect(Reflect.getMetadata('auditable', prototype.remove)).toMatchObject({
      module: 'NOTIFICATIONS',
      action: 'DELETE',
      entityType: 'PushDevice',
      captureOldValue: true,
    });
  });
});

describe('PushReleaseController: baja sin sesión por prueba de posesión', () => {
  const routes = routesOf(PushReleaseController);

  it('es la ÚNICA ruta de avisos sin sesión: sin AuthGuard, con límite de tasa por IP', () => {
    expect(routes.map((route) => `${route.method} ${route.path}`)).toEqual([
      'POST devices/release',
    ]);
    expect(
      Reflect.getMetadata(GUARDS_METADATA, PushReleaseController),
    ).toBeUndefined();
    const handler = (
      PushReleaseController.prototype as unknown as Record<string, object>
    ).release;
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([
      VigiliaThrottlerGuard,
    ]);
    expect(RATE_LIMIT_POLICIES['notifications-push-release']).toEqual({
      limit: 20,
      ttl: 60_000,
    });
  });
});

describe('validación de los cuerpos y queries (ValidationPipe como en main.ts)', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });
  const validate = <T>(type: new () => T, value: unknown, metatype = 'body') =>
    pipe.transform(value, {
      type: metatype as 'body' | 'query',
      metatype: type,
    });

  describe('POST /notifications/delete-old', () => {
    it('acepta un entero entre 7 y 365 (también como texto) y el vacío', async () => {
      await expect(validate(DeleteOldNotificationsDto, {})).resolves.toEqual(
        {},
      );
      await expect(
        validate(DeleteOldNotificationsDto, { daysOld: 30 }),
      ).resolves.toMatchObject({ daysOld: 30 });
      await expect(
        validate(DeleteOldNotificationsDto, { daysOld: '90' }),
      ).resolves.toMatchObject({ daysOld: 90 });
    });

    it.each([-5, 0, 6, 366, 1.5, 'abc', 'NaN', [], {}, true])(
      'rechaza %p (antes -5 ponía el corte en el futuro y borraba todo)',
      async (daysOld) => {
        await expect(
          validate(DeleteOldNotificationsDto, { daysOld }),
        ).rejects.toThrow(BadRequestException);
      },
    );
  });

  describe('POST /notifications/test', () => {
    it('acepta un tipo válido y rechaza uno inválido con 400 (antes daba 500)', async () => {
      await expect(
        validate(SendTestNotificationDto, {
          type: 'SYSTEM_INFO',
          requiresAction: false,
          priority: 'normal',
        }),
      ).resolves.toBeDefined();
      await expect(
        validate(SendTestNotificationDto, { type: 'NO_EXISTE' }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        validate(SendTestNotificationDto, { priority: 'critica' }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        validate(SendTestNotificationDto, { recipientId: 'otro' }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('POST /notifications/mark-as-read', () => {
    it('acota la cantidad de ids y exige uuids', async () => {
      const ids = Array.from(
        { length: 101 },
        (_value, index) =>
          `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
      );
      await expect(
        validate(MarkAsReadDto, { notificationIds: ids }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        validate(MarkAsReadDto, { notificationIds: [] }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        validate(MarkAsReadDto, { notificationIds: ['no-uuid'] }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        validate(MarkAsReadDto, { notificationIds: ids.slice(0, 100) }),
      ).resolves.toBeDefined();
    });
  });

  describe('GET /notifications (query)', () => {
    const query = (value: Record<string, unknown>) =>
      validate(GetNotificationsDto, value, 'query');

    it('acepta los filtros del centro de avisos', async () => {
      await expect(
        query({
          unread: 'true',
          needsResponse: 'true',
          topic: 'visits',
          q: 'portón',
          limit: '30',
        }),
      ).resolves.toMatchObject({
        unread: true,
        needsResponse: true,
        topic: 'visits',
        limit: 30,
      });
    });

    it('tope de página, tema inválido, texto largo y recipientId (IDOR) se rechazan', async () => {
      await expect(query({ limit: '101' })).rejects.toThrow(
        BadRequestException,
      );
      await expect(query({ limit: '0' })).rejects.toThrow(BadRequestException);
      await expect(query({ topic: 'otro' })).rejects.toThrow(
        BadRequestException,
      );
      await expect(query({ q: 'x'.repeat(101) })).rejects.toThrow(
        BadRequestException,
      );
      await expect(
        query({ recipientId: '00000000-0000-4000-8000-000000000001' }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('PUT /notifications/preferences', () => {
    const body = (value: unknown) =>
      validate(UpdateNotificationPreferencesDto, value);

    it('acepta cambios por aviso (true/false/null) y el horario de no molestar', async () => {
      await expect(
        body({
          preferences: [
            { eventKey: 'visit.arrived', inApp: false, push: null },
            { eventKey: 'camera.down', push: true },
          ],
          doNotDisturb: {
            enabled: true,
            from: '22:00',
            to: '07:00',
            allowUrgent: false,
          },
        }),
      ).resolves.toBeDefined();
    });

    it.each([
      ['hora inválida', { doNotDisturb: { from: '25:00' } }],
      ['hora sin formato', { doNotDisturb: { to: '7am' } }],
      ['propiedad desconocida', { doNotDisturb: { zona: 'x' } }],
      [
        'canal que no es booleano',
        { preferences: [{ eventKey: 'visit.left', inApp: 'si' }] },
      ],
      [
        'más de 60 cambios',
        {
          preferences: Array.from({ length: 61 }, () => ({
            eventKey: 'visit.left',
          })),
        },
      ],
      ['clave muy larga', { preferences: [{ eventKey: 'x'.repeat(65) }] }],
      ['propiedad ajena', { userId: 'otro' }],
    ])('rechaza: %s', async (_label, value) => {
      await expect(body(value)).rejects.toThrow(BadRequestException);
    });
  });

  describe('POST /notifications/push/devices', () => {
    const device = (value: unknown) => validate(RegisterPushDeviceDto, value);

    it('acepta lo que devuelve PushSubscription.toJSON()', async () => {
      await expect(
        device({
          endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
          expirationTime: null,
          keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) },
        }),
      ).resolves.toBeDefined();
    });

    it('el cuerpo de "este equipo" lleva el endpoint y nada más', async () => {
      await expect(
        validate(CurrentPushDeviceDto, {
          endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
        }),
      ).resolves.toBeDefined();
      await expect(validate(CurrentPushDeviceDto, {})).rejects.toThrow(
        BadRequestException,
      );
      await expect(
        validate(CurrentPushDeviceDto, {
          endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
          userId: 'otro',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('rechaza lo que falta o trae de más', async () => {
      await expect(
        device({ endpoint: 'https://fcm.googleapis.com/x' }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        device({
          endpoint: 'x'.repeat(2000),
          keys: { p256dh: 'a', auth: 'b' },
        }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        device({
          endpoint: 'https://fcm.googleapis.com/x',
          keys: { p256dh: 'a', auth: 'b' },
          userId: 'otro',
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });
});
