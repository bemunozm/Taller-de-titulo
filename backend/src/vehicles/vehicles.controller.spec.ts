import { NotFoundException } from '@nestjs/common';
import type { DataSource, Repository } from 'typeorm';
import { VehiclesController } from './vehicles.controller';
import { VehiclesService } from './vehicles.service';
import type { VehicleActivityService } from './vehicle-activity.service';
import type { Vehicle } from './entities/vehicle.entity';
import type { User } from '../users/entities/user.entity';
import type { UsersService } from '../users/users.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { TenantContextService } from '../common/tenant/tenant-context.service';
import type { TenantActor } from '../common/tenant/tenant-actor';
import {
  createTenantContextDouble,
  type TenantContextDouble,
} from '../test-utils/tenant-context.double';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const FAMILY_ID = 'fam-1';
const MINE = '44444444-4444-4444-8444-444444444441';
const NEIGHBOR = '44444444-4444-4444-8444-444444444442';
const MISSING = '44444444-4444-4444-8444-444444444449';

function actor(permissions: string[]): TenantActor {
  return {
    userId: 'res-1',
    organizationId: ORG_A,
    isSuperAdmin: false,
    permissionNames: new Set(permissions),
    familyId: FAMILY_ID,
  };
}

/** Concierge/admin: sees the whole condominium. */
const STAFF = actor(['vehicles.read', 'condominium.view-all']);
/** Resident: scoped to their family. */
const RESIDENT = actor(['vehicles.read']);

function vehicle(overrides: Partial<Vehicle>): Vehicle {
  return {
    id: MINE,
    organizationId: ORG_A,
    plate: 'MINE11',
    accessLevel: 'visitante',
    active: true,
    ownerId: 'res-2',
    owner: { id: 'res-2', name: 'Ana', email: 'ana@x.cl' } as User,
    createdAt: new Date('2026-11-01T00:00:00.000Z'),
    scopeSince: new Date('2026-11-01T00:00:00.000Z'),
    ...overrides,
  } as Vehicle;
}

describe('VehiclesController — lista, stats, detalle y pasos', () => {
  let rows: Vehicle[];
  let tenantContext: TenantContextDouble;
  let activity: {
    describe: jest.Mock;
    findActiveVisit: jest.Mock;
    findPassages: jest.Mock;
  };
  let service: VehiclesService;
  let controller: VehiclesController;

  beforeEach(() => {
    rows = [
      vehicle({ id: MINE, plate: 'MINE11', ownerId: 'res-2' }),
      vehicle({
        id: NEIGHBOR,
        plate: 'NEIG22',
        ownerId: 'neighbor',
        owner: { id: 'neighbor', name: 'Vecino' } as User,
      }),
    ];
    const repo = {
      findOne: jest.fn(
        (options: {
          where: { id?: string; plate?: string; organizationId?: string };
        }) =>
          Promise.resolve(
            rows.find(
              (row) =>
                (options.where.id === undefined ||
                  row.id === options.where.id) &&
                (options.where.plate === undefined ||
                  row.plate === options.where.plate) &&
                (options.where.organizationId === undefined ||
                  row.organizationId === options.where.organizationId),
            ) ?? null,
          ),
      ),
    };
    tenantContext = createTenantContextDouble(
      { organizationId: ORG_A, isSuperAdmin: false },
      [ORG_A],
    );
    service = new VehiclesService(
      repo as unknown as Repository<Vehicle>,
      {
        findByFamily: jest
          .fn()
          .mockResolvedValue([{ id: 'res-1' }, { id: 'res-2' }]),
      } as unknown as UsersService,
      {} as NotificationsService,
      tenantContext as unknown as TenantContextService,
      {} as DataSource,
    );
    activity = {
      describe: jest.fn().mockResolvedValue(
        new Map([
          [
            MINE,
            {
              lastPassage: {
                at: new Date('2026-12-05T14:30:00.000Z'),
                direction: 'entry',
              },
              household: 'A-303',
              hasActiveVisit: true,
            },
          ],
        ]),
      ),
      findActiveVisit: jest.fn().mockResolvedValue({
        id: 'visit-1',
        visitorName: 'Ana Visita',
        validUntil: new Date('2026-12-06T23:00:00.000Z'),
      }),
      findPassages: jest.fn().mockResolvedValue({ items: [], last30Days: 0 }),
    };
    controller = new VehiclesController(
      service,
      activity as unknown as VehicleActivityService,
    );
  });

  describe('GET /vehicles', () => {
    it('suma lastPassage, household y hasActiveVisit a cada item y devuelve { items, total }', async () => {
      jest
        .spyOn(service, 'listPage')
        .mockResolvedValue({ items: [rows[0], rows[1]], total: 9 });

      const page = await controller.list({}, STAFF);

      expect(page.total).toBe(9);
      expect(page.items).toHaveLength(2);
      expect(page.items[0]).toMatchObject({
        id: MINE,
        household: 'A-303',
        hasActiveVisit: true,
        lastPassage: {
          at: new Date('2026-12-05T14:30:00.000Z'),
          direction: 'entry',
        },
      });
      // No activity row: neutral defaults, never undefined.
      expect(page.items[1]).toMatchObject({
        id: NEIGHBOR,
        household: null,
        hasActiveVisit: false,
        lastPassage: null,
      });
    });

    it('las consultas de actividad van por lote (una llamada para toda la página)', async () => {
      jest
        .spyOn(service, 'listPage')
        .mockResolvedValue({ items: [rows[0], rows[1]], total: 2 });

      await controller.list({}, STAFF);

      expect(activity.describe).toHaveBeenCalledTimes(1);
    });

    it('pasa el alcance de familia del actor al servicio y a la actividad', async () => {
      const listPage = jest
        .spyOn(service, 'listPage')
        .mockResolvedValue({ items: [rows[0]], total: 1 });

      await controller.list({ group: 'visits' }, RESIDENT);

      expect(listPage).toHaveBeenCalledWith(
        { group: 'visits' },
        { userId: 'res-1', familyId: FAMILY_ID },
      );
      expect(activity.describe).toHaveBeenCalledWith([rows[0]], {
        userId: 'res-1',
        familyId: FAMILY_ID,
      });
    });

    it('con view-all pasa scope null', async () => {
      const listPage = jest
        .spyOn(service, 'listPage')
        .mockResolvedValue({ items: [], total: 0 });

      await controller.list({}, STAFF);

      expect(listPage).toHaveBeenCalledWith({}, null);
    });

    it('scopeSince (ancla interna) no sale en ninguna respuesta', async () => {
      jest
        .spyOn(service, 'listPage')
        .mockResolvedValue({ items: [rows[0]], total: 1 });

      const { items } = await controller.list({}, STAFF);
      const detail = await controller.findOne(MINE, STAFF);

      expect(items[0]).not.toHaveProperty('scopeSince');
      expect(detail).not.toHaveProperty('scopeSince');
    });

    it('el propietario va resumido sin users.update (no se expone el User completo)', async () => {
      jest
        .spyOn(service, 'listPage')
        .mockResolvedValue({ items: [rows[0]], total: 1 });

      const { items } = await controller.list({}, STAFF);

      expect(items[0].owner).toEqual({ id: 'res-2', name: 'Ana' });
    });
  });

  describe('GET /vehicles/stats', () => {
    it('delega en el servicio con el alcance del actor', async () => {
      const stats = {
        total: 3,
        residents: 1,
        visits: 1,
        service: 1,
        inactive: 0,
      };
      const spy = jest.spyOn(service, 'stats').mockResolvedValue(stats);

      await expect(controller.stats(RESIDENT)).resolves.toEqual(stats);
      expect(spy).toHaveBeenCalledWith({
        userId: 'res-1',
        familyId: FAMILY_ID,
      });

      await controller.stats(STAFF);
      expect(spy).toHaveBeenLastCalledWith(null);
    });
  });

  describe('GET /vehicles/:id', () => {
    it('quien ve todo el condominio recibe activeVisit', async () => {
      const detail = await controller.findOne(MINE, STAFF);

      expect(detail).toMatchObject({
        id: MINE,
        household: 'A-303',
        hasActiveVisit: true,
        activeVisit: {
          id: 'visit-1',
          visitorName: 'Ana Visita',
          validUntil: new Date('2026-12-06T23:00:00.000Z'),
        },
      });
    });

    it('con alcance de familia activeVisit es SIEMPRE null y ni se consulta (nombra al visitante)', async () => {
      const detail = await controller.findOne(MINE, RESIDENT);

      expect(detail.activeVisit).toBeNull();
      expect(detail.hasActiveVisit).toBe(true);
      expect(activity.findActiveVisit).not.toHaveBeenCalled();
    });

    it('un vehículo de otra familia es 404 y no se lee su actividad', async () => {
      await expect(controller.findOne(NEIGHBOR, RESIDENT)).rejects.toThrow(
        NotFoundException,
      );
      expect(activity.describe).not.toHaveBeenCalled();
      expect(activity.findActiveVisit).not.toHaveBeenCalled();
    });

    it('un vehículo inexistente es 404', async () => {
      await expect(controller.findOne(MISSING, STAFF)).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('GET /vehicles/plate/:plate', () => {
    it('normaliza la patente del parámetro y devuelve la forma del detalle', async () => {
      const detail = await controller.findByPlate('mi-ne 11', STAFF);

      expect(detail).toMatchObject({
        id: MINE,
        activeVisit: { id: 'visit-1' },
      });
    });

    it('patente vacía o demasiado larga -> 404 sin consultar', async () => {
      await expect(controller.findByPlate('---', STAFF)).rejects.toThrow(
        NotFoundException,
      );
      await expect(
        controller.findByPlate('A'.repeat(40), STAFF),
      ).rejects.toThrow(NotFoundException);
    });

    it('con alcance de familia, la patente de un vecino es 404', async () => {
      await expect(controller.findByPlate('neig22', RESIDENT)).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('GET /vehicles/:id/passages', () => {
    it('devuelve los pasos del vehículo con el alcance del actor', async () => {
      const page = {
        items: [
          {
            attemptId: 'att-1',
            at: new Date('2026-12-05T14:30:00.000Z'),
            direction: 'entry' as const,
            cameraName: 'Portón',
            decision: 'Permitido',
          },
        ],
        last30Days: 4,
      };
      activity.findPassages.mockResolvedValue(page);

      await expect(
        controller.passages(MINE, { limit: 5 }, RESIDENT),
      ).resolves.toBe(page);

      expect(activity.findPassages).toHaveBeenCalledWith(
        rows[0],
        { userId: 'res-1', familyId: FAMILY_ID },
        5,
      );
    });

    it('un residente NO ve pasos de un vehículo ajeno: 404 y no se lee ningún paso', async () => {
      await expect(controller.passages(NEIGHBOR, {}, RESIDENT)).rejects.toThrow(
        NotFoundException,
      );
      expect(activity.findPassages).not.toHaveBeenCalled();
    });

    it('un vehículo de otro condominio es 404 también para el personal', async () => {
      rows = [vehicle({ id: MINE, organizationId: 'otro-condominio' })];

      await expect(controller.passages(MINE, {}, STAFF)).rejects.toThrow(
        NotFoundException,
      );
      expect(activity.findPassages).not.toHaveBeenCalled();
    });

    it('limit ausente: lo resuelve el servicio de actividad (valor por defecto)', async () => {
      await controller.passages(MINE, {}, STAFF);

      expect(activity.findPassages).toHaveBeenCalledWith(
        rows[0],
        null,
        undefined,
      );
    });
  });
});
