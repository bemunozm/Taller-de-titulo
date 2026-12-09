import { BadRequestException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import {
  NOTIFICATIONS_RECEIVE_ADMIN_PERMISSION,
  NOTIFICATIONS_RECEIVE_GATE_PERMISSION,
} from '../../common/constants/default-permissions.constant';
import type { UpdateNotificationPreferencesDto } from '../dto/update-notification-preferences.dto';
import type { NotificationPreference } from '../entities/notification-preference.entity';
import type { NotificationSettings } from '../entities/notification-settings.entity';
import {
  NotificationPreferencesService,
  type PreferenceActor,
} from './notification-preferences.service';

interface PreferenceRow {
  userId: string;
  eventKey: string;
  inApp: boolean | null;
  push: boolean | null;
}

describe('NotificationPreferencesService', () => {
  let stored: PreferenceRow[];
  let settingsRows: Array<Record<string, unknown>>;
  let preferencesRepo: {
    find: jest.Mock;
    upsert: jest.Mock;
  };
  let settingsRepo: { find: jest.Mock; upsert: jest.Mock };
  let service: NotificationPreferencesService;

  const resident: PreferenceActor = {
    userId: 'u-resident',
    isSuperAdmin: false,
    permissionNames: new Set(['visits.read', 'vehicles.read', 'families.read']),
  };
  const gate: PreferenceActor = {
    userId: 'u-gate',
    isSuperAdmin: false,
    permissionNames: new Set([
      'visits.read',
      NOTIFICATIONS_RECEIVE_GATE_PERMISSION,
    ]),
  };
  const admin: PreferenceActor = {
    userId: 'u-admin',
    isSuperAdmin: false,
    permissionNames: new Set([
      'visits.read',
      NOTIFICATIONS_RECEIVE_ADMIN_PERMISSION,
    ]),
  };
  const superAdmin: PreferenceActor = {
    userId: 'u-super',
    isSuperAdmin: true,
    permissionNames: new Set(['platform.manage-organizations']),
  };

  const update = (
    actor: PreferenceActor,
    dto: UpdateNotificationPreferencesDto,
  ) => service.update(actor, dto);

  beforeEach(() => {
    stored = [];
    settingsRows = [];
    preferencesRepo = {
      find: jest.fn(
        (options: { where: { userId: unknown; eventKey?: string } }) => {
          const where = options.where;
          const ids = Array.isArray(
            (where.userId as { value?: unknown[] })?.value,
          )
            ? ((where.userId as { value: unknown[] }).value as string[])
            : [where.userId as string];
          return Promise.resolve(
            stored.filter(
              (row) =>
                ids.includes(row.userId) &&
                (where.eventKey === undefined ||
                  row.eventKey === where.eventKey),
            ),
          );
        },
      ),
      upsert: jest.fn((rows: PreferenceRow[]) => {
        for (const row of rows) {
          stored = stored.filter(
            (existing) =>
              !(
                existing.userId === row.userId &&
                existing.eventKey === row.eventKey
              ),
          );
          stored.push({ ...row });
        }
        return Promise.resolve();
      }),
    };
    settingsRepo = {
      find: jest.fn(() => Promise.resolve(settingsRows)),
      upsert: jest.fn((row: Record<string, unknown>) => {
        settingsRows = [row];
        return Promise.resolve();
      }),
    };
    service = new NotificationPreferencesService(
      preferencesRepo as unknown as Repository<NotificationPreference>,
      settingsRepo as unknown as Repository<NotificationSettings>,
    );
  });

  describe('GET: catálogo aplicable al usuario', () => {
    it('un residente ve visitas y cuenta, no portería ni administración', async () => {
      const view = await service.getView(resident);
      const keys = view.events.map((event) => event.key);

      expect(keys).toEqual(
        expect.arrayContaining([
          'visit.arrived',
          'intercom.call',
          'account.changed',
        ]),
      );
      expect(keys).not.toContain('vehicle.pending');
      expect(keys).not.toContain('camera.down');
      expect(keys).not.toContain('system.errors');
      // El aviso de prueba no se ofrece.
      expect(keys).not.toContain('system.test');
    });

    it('portería ve sus avisos operativos; administración, los suyos', async () => {
      const gateKeys = (await service.getView(gate)).events.map(
        (event) => event.key,
      );
      const adminKeys = (await service.getView(admin)).events.map(
        (event) => event.key,
      );

      expect(gateKeys).toEqual(
        expect.arrayContaining([
          'vehicle.pending',
          'plate.read-allowed',
          'guardian.alert',
        ]),
      );
      expect(gateKeys).not.toContain('camera.down');
      expect(adminKeys).toEqual(
        expect.arrayContaining([
          'camera.down',
          'gate-module.offline',
          'vehicle.unauthorized',
        ]),
      );
      expect(adminKeys).not.toContain('vehicle.pending');
    });

    it('el super administrador solo ve los avisos de la plataforma', async () => {
      const keys = (await service.getView(superAdmin)).events.map(
        (event) => event.key,
      );
      expect(keys).toEqual(['system.errors']);
    });

    it('marca lo bloqueado y los canales no disponibles, con el valor efectivo', async () => {
      const view = await service.getView(gate);
      const pending = view.events.find(
        (event) => event.key === 'vehicle.pending',
      );
      const allowed = view.events.find(
        (event) => event.key === 'plate.read-allowed',
      );

      expect(pending?.inApp).toEqual({
        value: true,
        default: true,
        locked: true,
      });
      expect(pending?.push).toEqual({
        value: true,
        default: true,
        available: true,
      });
      // Apagado por defecto en ambos canales; con la app cerrada no se envía.
      expect(allowed?.inApp).toEqual({
        value: false,
        default: false,
        locked: false,
      });
      expect(allowed?.push).toEqual({
        value: false,
        default: false,
        available: false,
      });
    });

    it('trae los ajustes de "No molestar" de fábrica y los temas usados', async () => {
      const view = await service.getView(resident);

      expect(view.doNotDisturb).toMatchObject({
        enabled: false,
        from: '22:00',
        to: '07:00',
        allowUrgent: true,
        timeZone: 'America/Santiago',
        activeNow: false,
      });
      expect(view.topics.map((topic) => topic.id)).toEqual([
        'visits',
        'vehicles-gate',
        'account',
      ]);
    });
  });

  describe('PUT: validación', () => {
    const badRequest = (
      message: RegExp,
      actor: PreferenceActor,
      dto: UpdateNotificationPreferencesDto,
    ) =>
      expect(update(actor, dto)).rejects.toThrow(
        expect.objectContaining({
          constructor: BadRequestException,
          message: expect.stringMatching(message) as unknown,
        }) as Error,
      );

    it('no se puede apagar lo bloqueado dentro de Vigilia', async () => {
      await badRequest(/no se puede apagar/, gate, {
        preferences: [{ eventKey: 'vehicle.pending', inApp: false }],
      });
      await badRequest(/no se puede apagar/, gate, {
        preferences: [{ eventKey: 'guardian.alert', inApp: false }],
      });
      expect(preferencesRepo.upsert).not.toHaveBeenCalled();
    });

    it('solo claves del catálogo que le corresponden al usuario', async () => {
      await badRequest(/no existe o no corresponde/, resident, {
        preferences: [{ eventKey: 'vehicle.pending', push: true }],
      });
      await badRequest(/no existe o no corresponde/, resident, {
        preferences: [{ eventKey: 'inventada', inApp: true }],
      });
      await badRequest(/no existe o no corresponde/, resident, {
        preferences: [{ eventKey: 'system.test', inApp: false }],
      });
      expect(preferencesRepo.upsert).not.toHaveBeenCalled();
    });

    it('no se pide el canal con la app cerrada en un aviso que no lo admite', async () => {
      await badRequest(/no se envía con la app cerrada/, resident, {
        preferences: [{ eventKey: 'visit.left', push: true }],
      });
    });

    it('un pedido con una clave repetida o con un error no cambia nada', async () => {
      await badRequest(/repetido/, resident, {
        preferences: [
          { eventKey: 'visit.left', inApp: false },
          { eventKey: 'visit.left', inApp: true },
        ],
      });
      await badRequest(/no se puede apagar/, gate, {
        preferences: [
          { eventKey: 'plate.read-allowed', inApp: true },
          { eventKey: 'vehicle.pending', inApp: false },
        ],
      });
      expect(preferencesRepo.upsert).not.toHaveBeenCalled();
    });

    it('"No molestar" necesita un inicio distinto del término', async () => {
      await badRequest(/inicio y término distintos/, resident, {
        doNotDisturb: { enabled: true, from: '08:00', to: '08:00' },
      });
      expect(settingsRepo.upsert).not.toHaveBeenCalled();
    });
  });

  describe('PUT: persistencia', () => {
    it('guarda lo que cambió y deja en null lo que coincide con el valor de fábrica', async () => {
      await update(gate, {
        preferences: [
          { eventKey: 'plate.read-allowed', inApp: true },
          { eventKey: 'vehicle.unauthorized', push: true },
        ],
      });

      expect(stored).toEqual([
        {
          userId: 'u-gate',
          eventKey: 'plate.read-allowed',
          inApp: true,
          push: null,
        },
        // `push: true` ya es el valor de fábrica de vehicle.unauthorized.
        {
          userId: 'u-gate',
          eventKey: 'vehicle.unauthorized',
          inApp: null,
          push: null,
        },
      ]);
    });

    it('un canal omitido conserva lo que había y null lo devuelve a fábrica', async () => {
      stored.push({
        userId: 'u-admin',
        eventKey: 'camera.down',
        inApp: false,
        push: false,
      });

      await update(admin, {
        preferences: [{ eventKey: 'camera.down', push: true }],
      });
      expect(stored[0]).toMatchObject({ inApp: false, push: null });

      await update(admin, {
        preferences: [{ eventKey: 'camera.down', inApp: null }],
      });
      expect(stored[0]).toMatchObject({ inApp: null, push: null });
    });

    it('guarda "No molestar" mezclando lo enviado con lo que había', async () => {
      await update(resident, {
        doNotDisturb: { enabled: true, from: '23:00', to: '06:30' },
      });
      expect(settingsRepo.upsert).toHaveBeenCalledWith(
        {
          userId: 'u-resident',
          dndEnabled: true,
          dndFrom: '23:00',
          dndTo: '06:30',
          dndAllowUrgent: true,
        },
        ['userId'],
      );
    });

    it('desactivar "lo urgente suena igual" se guarda', async () => {
      await update(resident, { doNotDisturb: { allowUrgent: false } });
      expect(settingsRepo.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ dndAllowUrgent: false, dndEnabled: false }),
        ['userId'],
      );
    });
  });

  describe('lectura para la tubería', () => {
    it('loadOverrides indexa por usuario', async () => {
      stored.push(
        { userId: 'a', eventKey: 'visit.left', inApp: false, push: null },
        { userId: 'b', eventKey: 'visit.left', inApp: true, push: null },
        { userId: 'a', eventKey: 'camera.down', inApp: false, push: null },
      );
      // El doble de `find` filtra por el `In(...)` que arma el servicio.
      preferencesRepo.find.mockImplementationOnce(() =>
        Promise.resolve(stored.filter((row) => row.eventKey === 'visit.left')),
      );

      const map = await service.loadOverrides(['a', 'b'], 'visit.left');

      expect(map.get('a')).toEqual({ inApp: false, push: null });
      expect(map.get('b')).toEqual({ inApp: true, push: null });
    });

    it('sin usuarios no consulta', async () => {
      expect((await service.loadOverrides([], 'visit.left')).size).toBe(0);
      expect((await service.loadDoNotDisturb([])).size).toBe(0);
      expect(preferencesRepo.find).not.toHaveBeenCalled();
    });
  });
});
