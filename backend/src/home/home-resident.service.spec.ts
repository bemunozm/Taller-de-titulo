import { Logger } from '@nestjs/common';
import type { TenantActor } from '../common/tenant/tenant-actor';
import { VisitStatus } from '../visits/entities/visit.entity';
import { HomeResidentService, visitStateOf } from './home-resident.service';
import { fakeRepository, type FakeRepository } from './home-test-helpers';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const FAMILY_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NOW = new Date('2026-12-09T15:30:00Z');

const ALL_PERMISSIONS = ['visits.read', 'vehicles.read', 'access.manual-open'];

function actor(overrides: Partial<TenantActor> = {}): TenantActor {
  return {
    userId: 'user-a1',
    organizationId: ORG_A,
    isSuperAdmin: false,
    permissionNames: new Set<string>([...ALL_PERMISSIONS]),
    familyId: FAMILY_A,
    ...overrides,
  };
}

const FAMILY = {
  id: FAMILY_A,
  name: 'Familia Pérez',
  organizationId: ORG_A,
  unit: { identifier: 'Casa 22' },
};

interface Harness {
  service: HomeResidentService;
  families: FakeRepository<object>;
  users: FakeRepository<object>;
  visits: FakeRepository<object>;
  vehicles: FakeRepository<object>;
  audit: { recentManualOpeningsBy: jest.Mock };
}

function harness(
  options: {
    visitRows?: unknown[];
    vehicleRows?: unknown[];
    movementRows?: unknown[];
  } = {},
): Harness {
  const families = fakeRepository();
  families.findOne.mockResolvedValue(FAMILY);
  const users = fakeRepository();
  users.find.mockResolvedValue([
    { id: 'user-a1', name: 'Ana' },
    { id: 'user-a2', name: 'Beto' },
  ]);
  const visits = fakeRepository(() => options.visitRows ?? []);
  const vehicles = fakeRepository(() => options.vehicleRows ?? []);
  vehicles.find.mockResolvedValue([]);
  vehicles.query.mockResolvedValue(options.movementRows ?? []);
  const audit = { recentManualOpeningsBy: jest.fn().mockResolvedValue([]) };
  const service = new HomeResidentService(
    families.repository as never,
    users.repository as never,
    visits.repository as never,
    vehicles.repository as never,
    audit as never,
  );
  return { service, families, users, visits, vehicles, audit };
}

describe('HomeResidentService', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('sin familia', () => {
    it('responde { household: null } sin tocar ninguna fuente', async () => {
      const h = harness();

      const response = await h.service.getSummary(
        actor({ familyId: null }),
        NOW,
      );

      expect(response).toEqual({
        generatedAt: NOW.toISOString(),
        household: null,
      });
      expect(h.families.findOne).not.toHaveBeenCalled();
      expect(h.visits.queries).toHaveLength(0);
      expect(h.vehicles.queries).toHaveLength(0);
      expect(h.audit.recentManualOpeningsBy).not.toHaveBeenCalled();
    });

    it('sin condominio tampoco hay casa (fail-closed)', async () => {
      const h = harness();

      const response = await h.service.getSummary(
        actor({ organizationId: null }),
        NOW,
      );

      expect(response.household).toBeNull();
      expect(h.families.findOne).not.toHaveBeenCalled();
    });

    it('la familia del usuario pertenece a otro condominio o ya no existe: null', async () => {
      const h = harness();
      h.families.findOne.mockResolvedValue(null);

      const response = await h.service.getSummary(actor(), NOW);

      expect(response.household).toBeNull();
      expect(h.families.findOne).toHaveBeenCalledWith({
        where: { id: FAMILY_A, organizationId: ORG_A },
      });
    });
  });

  describe('tarjeta de la casa', () => {
    it('familia, unidad, cantidad de miembros y hasta 5 para el avatar stack', async () => {
      const h = harness();
      h.users.find.mockResolvedValue(
        Array.from({ length: 7 }, (_, index) => ({
          id: `u${index}`,
          name: `Miembro ${index}`,
        })),
      );

      const response = await h.service.getSummary(actor(), NOW);

      expect(response.household).toMatchObject({
        familyId: FAMILY_A,
        familyName: 'Familia Pérez',
        unit: 'Casa 22',
        memberCount: 7,
        canManage: false,
      });
      expect(response.household?.members).toHaveLength(5);
    });

    it('canManage con cualquiera de los permisos de gestión de familias', async () => {
      const h = harness();

      const response = await h.service.getSummary(
        actor({ permissionNames: new Set(['families.add-member']) }),
        NOW,
      );

      expect(response.household?.canManage).toBe(true);
    });

    it('familia sin unidad: unit null', async () => {
      const h = harness();
      h.families.findOne.mockResolvedValue({ ...FAMILY, unit: null });

      const response = await h.service.getSummary(actor(), NOW);

      expect(response.household?.unit).toBeNull();
    });

    it('loadHouseholdCard devuelve solo la tarjeta', async () => {
      const h = harness();

      const card = await h.service.loadHouseholdCard(actor());

      expect(card?.familyId).toBe(FAMILY_A);
      expect(h.visits.queries).toHaveLength(0);
    });
  });

  describe('aislamiento entre familias', () => {
    it('visitas: misma regla que VisitsService (familia actual O anfitrión = el propio usuario), dentro de su condominio', async () => {
      const h = harness();

      await h.service.getSummary(actor(), NOW);

      const visitQueries = h.visits.queries;
      expect(visitQueries.length).toBeGreaterThanOrEqual(2);
      for (const query of visitQueries) {
        expect(query.params.tenantOrgId).toBe(ORG_A);
        expect(query.params).toMatchObject({
          scopeFamilyId: FAMILY_A,
          scopeUserId: 'user-a1',
        });
        // Nunca "anfitrión = cualquier miembro": arrastraría la casa anterior.
        expect(query.params.memberIds).toBeUndefined();
        expect(query.sql.join(' ')).toContain(
          '(v.familyId = :scopeFamilyId OR v.hostId = :scopeUserId)',
        );
      }
    });

    it('usuario trasladado: la visita de la casa anterior de OTRO miembro no entra; solo las de su familia actual o las que él anfitrionó', async () => {
      const h = harness();
      h.families.findOne.mockResolvedValue({ ...FAMILY, id: 'familia-nueva' });

      await h.service.getSummary(actor({ familyId: 'familia-nueva' }), NOW);

      for (const query of h.visits.queries) {
        expect(query.params.scopeFamilyId).toBe('familia-nueva');
        expect(query.params.scopeUserId).toBe('user-a1');
      }
    });

    it('los vehículos se consultan solo con los miembros de su familia', async () => {
      const h = harness();

      await h.service.getSummary(actor(), NOW);

      expect(h.vehicles.queries[0].params.memberIds).toEqual([
        'user-a1',
        'user-a2',
      ]);
    });

    it('aperturas manuales: solo las del propio usuario, no las de los demás miembros', async () => {
      const h = harness();

      await h.service.getSummary(actor(), NOW);

      expect(h.audit.recentManualOpeningsBy).toHaveBeenCalledWith(
        ['user-a1'],
        expect.any(Date),
        8,
        { isSuperAdmin: false, organizationId: ORG_A },
      );
    });

    it('sin miembros no se arma ningún IN () vacío', async () => {
      const h = harness();
      h.users.find.mockResolvedValue([]);

      const response = await h.service.getSummary(actor(), NOW);

      expect(response.vehicles).toEqual({ ok: true, data: [] });
      expect(h.vehicles.queries).toHaveLength(0);
    });

    it('un super-admin con familia no se trata como super-admin: sigue acotado a su condominio', async () => {
      const h = harness();

      await h.service.getSummary(
        actor({ isSuperAdmin: true, organizationId: ORG_A }),
        NOW,
      );

      for (const query of h.visits.queries) {
        expect(query.params.tenantOrgId).toBe(ORG_A);
      }
    });
  });

  describe('permisos del usuario (secciones y tipos de movimiento)', () => {
    it('sin visits.read no viaja visitsToday ni se consultan visitas', async () => {
      const h = harness();

      const response = await h.service.getSummary(
        actor({ permissionNames: new Set(['vehicles.read']) }),
        NOW,
      );

      expect(response).not.toHaveProperty('visitsToday');
      expect(response).toHaveProperty('vehicles');
      expect(h.visits.queries).toHaveLength(0);
    });

    it('sin vehicles.read no viaja vehicles ni se consultan vehículos', async () => {
      const h = harness();

      const response = await h.service.getSummary(
        actor({ permissionNames: new Set(['visits.read']) }),
        NOW,
      );

      expect(response).not.toHaveProperty('vehicles');
      expect(response).toHaveProperty('visitsToday');
      expect(h.vehicles.queries).toHaveLength(0);
    });

    it('movements excluye los tipos cuyo permiso falta', async () => {
      const visitRows = [
        {
          id: 'v1',
          visitorName: 'Carla',
          entryTime: new Date('2026-12-09T13:00:00Z'),
          exitTime: null,
        },
      ];
      const h = harness({ visitRows });
      h.audit.recentManualOpeningsBy.mockResolvedValue([
        {
          id: 'log-1',
          userId: 'user-a1',
          at: new Date('2026-12-09T12:00:00Z'),
          type: 'vehicular',
        },
      ]);

      const onlyVisits = await h.service.getSummary(
        actor({ permissionNames: new Set(['visits.read']) }),
        NOW,
      );
      const onlyOpen = await h.service.getSummary(
        actor({ permissionNames: new Set(['access.manual-open']) }),
        NOW,
      );

      const kinds = (response: typeof onlyVisits) =>
        response.movements?.ok
          ? response.movements.data.map((movement) => movement.kind)
          : [];
      expect(kinds(onlyVisits)).toEqual(['visit-entry']);
      expect(kinds(onlyOpen)).toEqual(['manual-open']);
      expect(h.audit.recentManualOpeningsBy).toHaveBeenCalledTimes(1);
    });

    it('sin ninguno de los tres permisos solo viaja la casa', async () => {
      const response = await harness().service.getSummary(
        actor({ permissionNames: new Set() }),
        NOW,
      );

      expect(response.household).not.toBeNull();
      expect(response).not.toHaveProperty('visitsToday');
      expect(response).not.toHaveProperty('vehicles');
      expect(response).not.toHaveProperty('movements');
    });
  });

  describe('secciones', () => {
    it('visitas de hoy: estado, hora, patente por vehículo y de un solo ingreso', async () => {
      const at = (iso: string) => new Date(iso);
      const h = harness({
        visitRows: [
          {
            id: 'v1',
            status: VisitStatus.PENDING,
            type: 'vehicular',
            visitorName: 'Carla',
            validFrom: at('2026-12-09T19:00:00Z'),
            validUntil: at('2026-12-10T02:00:00Z'),
            entryTime: null,
            createdAt: at('2026-12-08T10:00:00Z'),
            maxUses: 1,
          },
          {
            id: 'v2',
            status: VisitStatus.ACTIVE,
            type: 'pedestrian',
            visitorName: 'Diego',
            validFrom: at('2026-12-09T12:00:00Z'),
            validUntil: at('2026-12-10T02:00:00Z'),
            entryTime: at('2026-12-09T13:10:00Z'),
            createdAt: at('2026-12-08T10:00:00Z'),
            maxUses: null,
          },
          {
            id: 'v3',
            status: VisitStatus.AWAITING_APPROVAL,
            type: 'pedestrian',
            visitorName: 'Elena',
            validFrom: at('2026-12-09T14:00:00Z'),
            validUntil: at('2026-12-09T18:00:00Z'),
            entryTime: null,
            createdAt: at('2026-12-09T15:00:00Z'),
            maxUses: null,
          },
          {
            id: 'v4',
            status: VisitStatus.CANCELLED,
            type: 'pedestrian',
            visitorName: 'Fabio',
            validFrom: at('2026-12-09T14:00:00Z'),
            validUntil: at('2026-12-09T18:00:00Z'),
            entryTime: null,
            createdAt: at('2026-12-09T15:00:00Z'),
            maxUses: null,
          },
        ],
      });

      const response = await h.service.getSummary(actor(), NOW);

      expect(response.visitsToday).toEqual({
        ok: true,
        data: [
          {
            id: 'v1',
            visitorName: 'Carla',
            at: '2026-12-09T19:00:00.000Z',
            state: 'expected',
            byVehicle: true,
            validUntil: '2026-12-10T02:00:00.000Z',
            singleEntry: true,
          },
          {
            id: 'v2',
            visitorName: 'Diego',
            at: '2026-12-09T13:10:00.000Z',
            state: 'inside',
            byVehicle: false,
            validUntil: '2026-12-10T02:00:00.000Z',
            singleEntry: false,
          },
          {
            id: 'v3',
            visitorName: 'Elena',
            at: '2026-12-09T15:00:00.000Z',
            state: 'awaiting',
            byVehicle: false,
            validUntil: '2026-12-09T18:00:00.000Z',
            singleEntry: false,
          },
        ],
      });
    });

    it('vehículos: último movimiento y "fuera" cuando fue una salida', async () => {
      const vehicleRows = [
        { id: 'car-1', plate: 'ABCD12', brand: 'Kia', model: 'Rio' },
        { id: 'car-2', plate: 'WXYZ99', brand: null, model: null },
      ];
      const withVehicles = harness({ vehicleRows });
      withVehicles.vehicles.query.mockResolvedValue([
        {
          vehicleId: 'car-1',
          passageId: 'p1',
          direction: 'exit',
          at: '2026-12-09T14:00:00.000Z',
        },
      ]);

      const response = await withVehicles.service.getSummary(actor(), NOW);

      expect(response.vehicles).toEqual({
        ok: true,
        data: [
          {
            id: 'car-1',
            plate: 'ABCD12',
            label: 'Kia Rio',
            lastMovement: { at: '2026-12-09T14:00:00.000Z', direction: 'exit' },
            away: true,
          },
          {
            id: 'car-2',
            plate: 'WXYZ99',
            label: null,
            lastMovement: null,
            away: false,
          },
        ],
      });
    });

    it('movimientos: mezcla visitas, vehículos y aperturas propias, la más nueva primero y con tope de 8', async () => {
      const visitRows = [
        {
          id: 'v1',
          visitorName: 'Carla',
          entryTime: new Date('2026-12-09T13:00:00Z'),
          exitTime: new Date('2026-12-09T14:00:00Z'),
        },
      ];
      const built = harness({
        visitRows,
        vehicleRows: [
          { id: 'car-1', plate: 'ABCD12', brand: 'Kia', model: 'Rio' },
        ],
      });
      built.vehicles.query.mockResolvedValue([
        {
          vehicleId: 'car-1',
          passageId: 'p1',
          direction: 'entry',
          at: '2026-12-09T15:00:00.000Z',
        },
      ]);
      built.audit.recentManualOpeningsBy.mockResolvedValue([
        {
          id: 'log-1',
          userId: 'user-a1',
          at: new Date('2026-12-09T12:00:00Z'),
          type: 'pedestrian',
        },
      ]);

      const response = await built.service.getSummary(actor(), NOW);

      const movements = response.movements;
      expect(movements?.ok).toBe(true);
      if (!movements?.ok) return;
      expect(movements.data.map((movement) => movement.kind)).toEqual([
        'vehicle-entry',
        'visit-exit',
        'visit-entry',
        'manual-open',
      ]);
      expect(movements.data[0].subject).toBe('Kia Rio');
      expect(movements.data[3]).toMatchObject({
        subject: 'Puerta peatonal',
        own: true,
      });
    });

    it('una fuente caída: esa sección { ok: false } y las demás siguen', async () => {
      const h = harness({
        vehicleRows: [
          { id: 'car-1', plate: 'ABCD12', brand: null, model: null },
        ],
      });
      h.vehicles.query.mockRejectedValue(new Error('BD'));

      const response = await h.service.getSummary(actor(), NOW);

      expect(response.movements).toEqual({ ok: false });
      expect(response.visitsToday?.ok).toBe(true);
      expect(response.household).not.toBeNull();
    });
  });
});

describe('visitStateOf', () => {
  it.each([
    [VisitStatus.AWAITING_APPROVAL, 'awaiting'],
    [VisitStatus.PENDING, 'expected'],
    [VisitStatus.ACTIVE, 'inside'],
    [VisitStatus.READY_FOR_REENTRY, 'left'],
    [VisitStatus.COMPLETED, 'left'],
    [VisitStatus.CANCELLED, null],
    [VisitStatus.EXPIRED, null],
    [VisitStatus.DENIED, null],
  ])('%s -> %s', (status, expected) => {
    expect(visitStateOf({ status, entryTime: null, exitTime: null })).toBe(
      expected,
    );
  });
});
