import type { DataSource } from 'typeorm';
import {
  VehicleActivityService,
  PASSAGES_RECENT_DAYS,
} from './vehicle-activity.service';
import type { Vehicle } from './entities/vehicle.entity';
import { LPR_MATCHABLE } from '../visits/visit-state-machine';
import type { FamilyScope } from '../common/tenant/tenant-actor';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const CAMERA_ID = '33333333-3333-4333-8333-333333333333';
const RESIDENT: FamilyScope = { userId: 'res-1', familyId: 'fam-1' };
const CREATED_AT = new Date('2026-11-01T12:00:00.000Z');
// Later than createdAt: the owner changed after registration.
const SCOPE_SINCE = new Date('2026-11-20T08:00:00.000Z');

function vehicle(overrides: Partial<Vehicle>): Vehicle {
  return {
    id: 'veh-1',
    organizationId: ORG_A,
    plate: 'ABCD12',
    accessLevel: 'residente',
    active: true,
    ownerId: null,
    createdAt: CREATED_AT,
    scopeSince: SCOPE_SINCE,
    ...overrides,
  } as Vehicle;
}

type QueryArgs = [string, unknown[]];

describe('VehicleActivityService', () => {
  let queries: QueryArgs[];
  let handlers: Array<(sql: string, params: unknown[]) => unknown>;
  let cameraFind: jest.Mock;
  let service: VehicleActivityService;

  /** Registers the rows returned by the first query whose SQL contains `marker`. */
  function when(marker: string, rows: unknown): void {
    handlers.push((sql) => (sql.includes(marker) ? rows : undefined));
  }

  beforeEach(() => {
    queries = [];
    handlers = [];
    cameraFind = jest.fn().mockResolvedValue([]);
    const dataSource = {
      query: jest.fn((sql: string, params: unknown[]) => {
        queries.push([sql, params]);
        for (const handler of handlers) {
          const rows = handler(sql, params);
          if (rows !== undefined) {
            return Promise.resolve(rows);
          }
        }
        return Promise.resolve([]);
      }),
      getRepository: jest.fn(() => ({ find: cameraFind })),
    };
    service = new VehicleActivityService(dataSource as unknown as DataSource);
  });

  describe('describe (lista)', () => {
    it('sin vehículos no consulta nada', async () => {
      await expect(service.describe([], null)).resolves.toEqual(new Map());
      expect(queries).toHaveLength(0);
    });

    it('resuelve lastPassage, household y hasActiveVisit por vehículo, sin N+1 (una consulta por tema)', async () => {
      const vehicles = [
        vehicle({ id: 'v1', plate: 'AAAA11', ownerId: 'u1' }),
        vehicle({
          id: 'v2',
          plate: 'BBBB22',
          ownerId: 'u2',
          accessLevel: 'visitante',
        }),
        vehicle({ id: 'v3', plate: 'CCCC33', ownerId: null }),
        vehicle({
          id: 'v4',
          plate: 'DDDD44',
          accessLevel: 'visitante',
          ownerId: null,
        }),
      ];
      when('FROM "vehicle_passages"', [
        {
          organizationId: ORG_A,
          plate: 'AAAA11',
          lastSeenAt: '2026-12-05T14:30:00.000Z',
          direction: 'entry',
        },
        {
          organizationId: ORG_A,
          plate: 'BBBB22',
          lastSeenAt: '2026-12-04T10:00:00.000Z',
          direction: 'weird-value',
        },
      ]);
      when('FROM "user" u', [
        { userId: 'u1', household: 'A-303' },
        { userId: 'u2', household: null },
      ]);
      when('FROM "visits" v', [{ vehicleId: 'v2' }]);

      const activity = await service.describe(vehicles, null);

      expect(queries).toHaveLength(3);
      expect(activity.get('v1')).toEqual({
        lastPassage: {
          at: new Date('2026-12-05T14:30:00.000Z'),
          direction: 'entry',
        },
        household: 'A-303',
        hasActiveVisit: false,
      });
      // Unknown direction values degrade to "unknown"; no unit -> null.
      expect(activity.get('v2')).toEqual({
        lastPassage: {
          at: new Date('2026-12-04T10:00:00.000Z'),
          direction: 'unknown',
        },
        household: null,
        hasActiveVisit: true,
      });
      expect(activity.get('v3')).toEqual({
        lastPassage: null,
        household: null,
        hasActiveVisit: false,
      });
      expect(activity.get('v4')?.hasActiveVisit).toBe(false);
    });

    it('la consulta de visitas solo mira vehículos de nivel visitante, con la misma regla que findByPlate', async () => {
      await service.describe(
        [
          vehicle({ id: 'res', accessLevel: 'residente' }),
          vehicle({ id: 'vis', plate: 'VISI11', accessLevel: 'visitante' }),
          vehicle({ id: 'svc', plate: 'SERV11', accessLevel: null }),
        ],
        null,
      );

      const [sql, params] = queries.find(([q]) => q.includes('FROM "visits"'))!;
      expect(params).toEqual([['vis'], [...LPR_MATCHABLE]]);
      expect(sql).toContain('v."validFrom" <= now()');
      expect(sql).toContain('v."validUntil" >= now()');
    });

    it('sin vehículos de nivel visitante no consulta visitas', async () => {
      await service.describe([vehicle({ id: 'res' })], null);

      expect(queries.some(([q]) => q.includes('FROM "visits"'))).toBe(false);
    });

    it('pasos: parámetros enlazados (arrays paralelos), patente normalizada y sin cota para view-all', async () => {
      await service.describe(
        [
          vehicle({ id: 'v1', plate: 'kj-tr 42' }),
          vehicle({ id: 'sin-condominio', organizationId: null }),
        ],
        null,
      );

      const [sql, params] = queries.find(([q]) =>
        q.includes('FROM "vehicle_passages"'),
      )!;
      expect(sql).toContain(
        'unnest($1::uuid[], $2::text[], $3::timestamptz[])',
      );
      expect(sql).toContain('p."anonymizedAt" IS NULL');
      // The vehicle without condominium has no passages: it is not queried.
      expect(params).toEqual([[ORG_A], ['KJTR42'], [null]]);
    });

    it('alcance de familia: solo pasos desde el registro del vehículo', async () => {
      await service.describe([vehicle({ id: 'v1' })], RESIDENT);

      const [, params] = queries.find(([q]) =>
        q.includes('FROM "vehicle_passages"'),
      )!;
      expect(params[2]).toEqual([SCOPE_SINCE.toISOString()]);
    });

    it('vehículos sin condominio no disparan la consulta de pasos', async () => {
      await service.describe(
        [vehicle({ id: 'v1', organizationId: null })],
        null,
      );

      expect(queries.some(([q]) => q.includes('FROM "vehicle_passages"'))).toBe(
        false,
      );
    });

    it('alcance de familia: hasActiveVisit solo cuenta visitas de SU familia o que él anfitrió (misma regla que VisitsService)', async () => {
      await service.describe(
        [vehicle({ id: 'vis', accessLevel: 'visitante' })],
        RESIDENT,
      );

      const [sql, params] = queries.find(([q]) => q.includes('FROM "visits"'))!;
      expect(sql).toContain('AND (v."familyId" = $3 OR v."hostId" = $4)');
      expect(params).toEqual([['vis'], [...LPR_MATCHABLE], 'fam-1', 'res-1']);
    });

    it('alcance sin familia: solo visitas que él anfitrió', async () => {
      await service.describe(
        [vehicle({ id: 'vis', accessLevel: 'visitante' })],
        { userId: 'res-solo', familyId: null },
      );

      const [sql, params] = queries.find(([q]) => q.includes('FROM "visits"'))!;
      expect(sql).toContain('AND v."hostId" = $3');
      expect(sql).not.toContain('familyId');
      expect(params).toEqual([['vis'], [...LPR_MATCHABLE], 'res-solo']);
    });

    it('con vista completa no se agrega la regla de familia', async () => {
      await service.describe(
        [vehicle({ id: 'vis', accessLevel: 'visitante' })],
        null,
      );

      const [sql] = queries.find(([q]) => q.includes('FROM "visits"'))!;
      expect(sql).not.toContain('hostId');
    });

    it('las visitas borradas (soft delete) no cuentan, ni en la lista ni en el detalle', async () => {
      await service.describe(
        [vehicle({ id: 'vis', accessLevel: 'visitante' })],
        null,
      );
      await service.findActiveVisit(
        vehicle({ id: 'vis', accessLevel: 'visitante' }),
      );

      const visitQueries = queries.filter(([q]) => q.includes('FROM "visits"'));
      expect(visitQueries).toHaveLength(2);
      for (const [sql] of visitQueries) {
        expect(sql).toContain('v."deletedAt" IS NULL');
      }
    });

    it('alcance sin familia: ningún paso (misma política que DetectionsService.familyPlates)', async () => {
      const lone: FamilyScope = { userId: 'res-solo', familyId: null };
      when('FROM "vehicle_passages"', [
        {
          organizationId: ORG_A,
          plate: 'ABCD12',
          lastSeenAt: '2026-12-05T14:30:00.000Z',
          direction: 'entry',
        },
      ]);

      const activity = await service.describe([vehicle({ id: 'v1' })], lone);
      const page = await service.findPassages(vehicle({ id: 'v1' }), lone);

      expect(activity.get('v1')?.lastPassage).toBeNull();
      expect(page).toEqual({ items: [], last30Days: 0 });
      expect(queries.some(([q]) => q.includes('vehicle_passages'))).toBe(false);
    });

    it('household: solo la etiqueta de la unidad, una consulta con los dueños distintos', async () => {
      await service.describe(
        [
          vehicle({ id: 'v1', plate: 'AAAA11', ownerId: 'u1' }),
          vehicle({ id: 'v2', plate: 'BBBB22', ownerId: 'u1' }),
        ],
        null,
      );

      const [sql, params] = queries.find(([q]) => q.includes('FROM "user" u'))!;
      expect(params).toEqual([['u1']]);
      expect(sql).toContain('un."identifier" AS "household"');
      expect(sql).not.toMatch(/f\."name"|u\."email"|u\."rut"/);
    });
  });

  describe('findActiveVisit (detalle)', () => {
    it('devuelve { id, visitorName, validUntil } de la visita vigente', async () => {
      when('FROM "visits" v', [
        {
          id: 'visit-1',
          visitorName: 'Ana Visita',
          validUntil: '2026-12-06T23:00:00.000Z',
        },
      ]);

      const visit = await service.findActiveVisit(
        vehicle({ id: 'vis', accessLevel: 'visitante' }),
      );

      expect(visit).toEqual({
        id: 'visit-1',
        visitorName: 'Ana Visita',
        validUntil: new Date('2026-12-06T23:00:00.000Z'),
      });
      const [sql, params] = queries[0];
      expect(params).toEqual(['vis', [...LPR_MATCHABLE]]);
      expect(sql).toContain('v."validFrom" <= now()');
    });

    it('sin visita vigente -> null', async () => {
      await expect(
        service.findActiveVisit(vehicle({ accessLevel: 'visitante' })),
      ).resolves.toBeNull();
    });

    it('un vehículo que no es de nivel visitante no consulta', async () => {
      await expect(
        service.findActiveVisit(vehicle({ accessLevel: 'residente' })),
      ).resolves.toBeNull();
      expect(queries).toHaveLength(0);
    });
  });

  describe('findPassages', () => {
    const NOW = new Date('2026-12-06T12:00:00.000Z');

    it('items con dirección, cámara y decisión + last30Days; patente exacta y condominio del vehículo', async () => {
      cameraFind.mockResolvedValue([
        { id: CAMERA_ID, name: 'Portón principal' },
      ]);
      when('SELECT a."id" AS "attemptId"', [
        {
          attemptId: 'att-2',
          at: '2026-12-05T14:30:00.000Z',
          direction: 'entry',
          decision: 'Permitido',
          reason:
            'Visita pre-aprobada - Juan Pérez - Apertura cancelada: persona en la puerta peatonal durante 30 s',
          cameraId: CAMERA_ID,
        },
        {
          attemptId: 'att-1',
          at: '2026-12-04T09:00:00.000Z',
          direction: 'exit',
          decision: 'Pendiente',
          cameraId: null,
        },
      ]);
      when('SELECT COUNT(*)', [{ total: '14' }]);

      const page = await service.findPassages(
        vehicle({ plate: 'ab-cd 12' }),
        null,
        3,
        NOW,
      );

      expect(page).toEqual({
        items: [
          {
            attemptId: 'att-2',
            at: new Date('2026-12-05T14:30:00.000Z'),
            direction: 'entry',
            cameraName: 'Portón principal',
            decision: 'Permitido',
            reason:
              'Visita pre-aprobada - Juan Pérez - Apertura cancelada: persona en la puerta peatonal durante 30 s',
          },
          {
            attemptId: 'att-1',
            at: new Date('2026-12-04T09:00:00.000Z'),
            direction: 'exit',
            cameraName: null,
            decision: 'Pendiente',
            reason: null,
          },
        ],
        last30Days: 14,
      });
      const [itemsSql, itemsParams] = queries.find(([q]) =>
        q.includes('"attemptId"'),
      )!;
      expect(itemsParams).toEqual([ORG_A, 'ABCD12', null, 3]);
      expect(itemsSql).toContain('p."plate" = $2');
      expect(itemsSql).toContain('p."organizationId" = $1');
      expect(itemsSql).toContain('p."anonymizedAt" IS NULL');
      expect(itemsSql).toContain('ORDER BY p."lastSeenAt" DESC, a."id" DESC');
      const [, countParams] = queries.find(([q]) => q.includes('COUNT(*)'))!;
      const expectedFrom = new Date(
        NOW.getTime() - PASSAGES_RECENT_DAYS * 24 * 60 * 60 * 1000,
      ).toISOString();
      expect(countParams).toEqual([ORG_A, 'ABCD12', null, expectedFrom]);
    });

    it('alcance de familia: solo desde el registro del vehículo, en ambas consultas', async () => {
      await service.findPassages(vehicle({}), RESIDENT, 3, NOW);

      for (const [, params] of queries) {
        expect(params[2]).toBe(SCOPE_SINCE.toISOString());
      }
    });

    it('reason: la vista completa recibe el texto; el alcance de familia SOLO el sufijo del interlock (o null)', async () => {
      const row = (attemptId: string, reason: string | null) => ({
        attemptId,
        at: '2026-12-05T14:30:00.000Z',
        direction: 'entry',
        decision: 'Permitido',
        reason,
        cameraId: null,
      });
      const rows = [
        row(
          'a1',
          'Visita Ready - María Soto - Apertura retenida 4 s: persona en la puerta peatonal',
        ),
        row('a2', 'Visita Ready - María Soto'),
        row(
          'a3',
          'Vehículo residente registrado y activo - Apertura cancelada: sin señal de la cámara de seguridad del portón',
        ),
        row('a4', null),
      ];
      when('SELECT a."id" AS "attemptId"', rows);
      const full = await service.findPassages(vehicle({}), null, 4, NOW);
      expect(full.items.map((i) => i.reason)).toEqual(
        rows.map((r) => r.reason),
      );

      when('SELECT a."id" AS "attemptId"', rows);
      const family = await service.findPassages(vehicle({}), RESIDENT, 4, NOW);
      expect(family.items.map((i) => i.reason)).toEqual([
        'Apertura retenida 4 s: persona en la puerta peatonal',
        null,
        'Apertura cancelada: sin señal de la cámara de seguridad del portón',
        null,
      ]);
      expect(JSON.stringify(family)).not.toContain('María');
    });

    it('la consulta trae `reason` en el mismo SELECT (sin consultas extra por paso)', async () => {
      await service.findPassages(vehicle({}), null, 3, NOW);
      const [sql] = queries.find(([q]) => q.includes('"attemptId"'))!;
      expect(sql).toContain('a."reason"');
    });

    it('el nombre de la cámara se resuelve en lote (una sola búsqueda)', async () => {
      when('SELECT a."id" AS "attemptId"', [
        {
          attemptId: 'a1',
          at: '2026-12-05T14:30:00.000Z',
          direction: 'entry',
          decision: 'Permitido',
          cameraId: CAMERA_ID,
        },
        {
          attemptId: 'a2',
          at: '2026-12-05T13:30:00.000Z',
          direction: 'entry',
          decision: 'Permitido',
          cameraId: CAMERA_ID,
        },
      ]);

      await service.findPassages(vehicle({}), null, 3, NOW);

      expect(cameraFind).toHaveBeenCalledTimes(1);
    });

    it('vehículo sin condominio: vacío, sin consultar', async () => {
      await expect(
        service.findPassages(vehicle({ organizationId: null }), null, 3, NOW),
      ).resolves.toEqual({ items: [], last30Days: 0 });
      expect(queries).toHaveLength(0);
    });

    it('sin pasos: items vacíos y last30Days 0', async () => {
      await expect(
        service.findPassages(vehicle({}), null, 3, NOW),
      ).resolves.toEqual({ items: [], last30Days: 0 });
    });
  });
});
