import { Logger } from '@nestjs/common';
import type { AuditLogView } from '../audit/audit.service';
import type { CamerasStatusResponse } from '../cameras/camera-status.service';
import type { TenantActor } from '../common/tenant/tenant-actor';
import { HomeAdminService } from './home-admin.service';
import { fakeRepository, type FakeRepository } from './home-test-helpers';
import type { AdminHomeResponse, Household, VehicleRow } from './home.types';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';
// 9 dic 2026 12:30 -03:00
const NOW = new Date('2026-12-09T15:30:00Z');

function actor(
  overrides: Partial<TenantActor> = {},
  permissions: string[] = ['admin.dashboard', 'audit.read'],
): TenantActor {
  return {
    userId: 'user-1',
    organizationId: ORG_A,
    isSuperAdmin: false,
    permissionNames: new Set(permissions),
    familyId: null,
    ...overrides,
  };
}

const HEALTHY_STATUS: CamerasStatusResponse = {
  system: {
    video: 'ok',
    plates: 'ok',
    guardian: 'disabled',
    platesStopped: 0,
    guardianStopped: 0,
  },
  cameras: [],
};

const VEHICLE: VehicleRow = {
  id: 'car-1',
  plate: 'ABCD12',
  label: 'Kia Rio',
  lastMovement: null,
  away: false,
};

const HOUSEHOLD: Household = {
  familyId: 'fam-1',
  familyName: 'Familia Pérez',
  unit: 'Casa 22',
  memberCount: 2,
  members: [{ id: 'u1', name: 'Ana' }],
  canManage: true,
};

function auditRow(): AuditLogView {
  return {
    id: 'log-1',
    organizationId: ORG_A,
    module: 'USERS',
    action: 'UPDATE',
    userId: 'u1',
    user: { id: 'u1', name: 'Ana', email: 'ana@example.com' },
    actorRoles: ['Administrador'],
    entityId: 'e1',
    entityType: 'User',
    entityLabel: 'Pedro',
    oldValue: { secret: 'x' },
    newValue: { secret: 'y' },
    metadata: { ip: '190.•••.•••.3' },
    description: 'Editó a Pedro',
    createdAt: new Date('2026-12-09T14:00:00Z'),
  } as unknown as AuditLogView;
}

interface Harness {
  service: HomeAdminService;
  metrics: Record<string, jest.Mock>;
  cameraStatus: { getStatus: jest.Mock };
  accessPoints: { listAccessPoints: jest.Mock; getIntercom: jest.Mock };
  gateSafety: { status: jest.Mock };
  audit: Record<string, jest.Mock>;
  units: { countByStatus: jest.Mock };
  families: { countByStatus: jest.Mock };
  usersQuery: { countAccountsOf: jest.Mock };
  residents: { loadHousehold: jest.Mock; vehiclesOf: jest.Mock };
  dataSource: { query: jest.Mock };
  repos: Record<
    'visits' | 'vehicles' | 'cameras' | 'attempts' | 'anomalies' | 'sessions',
    FakeRepository<object>
  >;
}

function harness(options: { lastCallAt?: string | null } = {}): Harness {
  const metrics = {
    passTotals: jest
      .fn()
      .mockResolvedValue({ total: 12, entries: 7, exits: 4 }),
    deniedCount: jest.fn().mockResolvedValue(2),
    visitsSection: jest.fn().mockResolvedValue({
      total: 5,
      vehicular: 2,
      pedestrian: 3,
      typicalStayMinutes: 45,
    }),
    hourlySection: jest.fn().mockResolvedValue({
      data: [
        { weekday: 3, hour: 9, count: 3 },
        { weekday: 3, hour: 10, count: 6 },
        { weekday: 3, hour: 11, count: 6 },
      ],
      peak: { hourFrom: 10, hourTo: 11 },
    }),
    alertsSection: jest
      .fn()
      .mockResolvedValue({ total: 4, reviewed: 3, open: 1 }),
    dailySection: jest.fn().mockResolvedValue(
      [3, 4, 5, 6, 7, 8, 9].map((day, index) => ({
        date: `2026-12-${String(day).padStart(2, '0')}`,
        vehicles: index,
        pedestrians: 1,
      })),
    ),
  };
  const cameraStatus = {
    getStatus: jest.fn().mockResolvedValue(HEALTHY_STATUS),
  };
  const accessPoints = {
    listAccessPoints: jest.fn().mockResolvedValue([]),
    getIntercom: jest.fn().mockResolvedValue(null),
  };
  const gateSafety = { status: jest.fn().mockResolvedValue('clear') };
  const audit = {
    manualOpeningsSince: jest.fn().mockResolvedValue({
      count: 3,
      lastAt: new Date('2026-12-09T13:00:00Z'),
    }),
    lastManualOpening: jest.fn().mockResolvedValue({
      at: new Date('2026-12-09T13:00:00Z'),
      by: 'Ana',
      type: 'vehicular',
    }),
    findRecentChanges: jest.fn().mockResolvedValue([auditRow()]),
  };
  const units = {
    countByStatus: jest.fn().mockResolvedValue({
      all: 10,
      occupied: 8,
      available: 2,
      inactive: 0,
      deleted: 0,
    }),
  };
  const families = {
    countByStatus: jest.fn().mockResolvedValue({
      all: 9,
      withUnit: 8,
      withoutUnit: 1,
      inactive: 0,
      deleted: 0,
    }),
  };
  const usersQuery = {
    countAccountsOf: jest.fn().mockResolvedValue({
      active: 20,
      pending: 4,
      pendingOlderThan: 2,
      oldestPendingAt: new Date('2026-11-20T00:00:00Z'),
    }),
  };
  const residents = {
    loadHousehold: jest
      .fn()
      .mockResolvedValue({ household: HOUSEHOLD, memberIds: ['u1'] }),
    vehiclesOf: jest.fn().mockResolvedValue([VEHICLE]),
  };
  const repos = {
    visits: fakeRepository((query, terminal) => {
      if (terminal !== 'getRawOne') return [];
      // La consulta de la próxima llegada trae la unidad; la de conteos, los totales.
      return query.sql.some((sql) => sql.includes('un.identifier'))
        ? { at: '2026-12-09T20:00:00Z', unit: 'Casa 7' }
        : { insideNow: '2', awaiting: '1', expected: '3', total: '0' };
    }),
    vehicles: fakeRepository(() => ({ total: '30', added: '4' })),
    cameras: fakeRepository(),
    attempts: fakeRepository(),
    anomalies: fakeRepository(() => ({ count: '0', since: null })),
    sessions: fakeRepository(() => ({
      lastCallAt: options.lastCallAt ?? null,
    })),
  };
  const dataSource = {
    query: jest.fn().mockResolvedValue([{ name: 'Condominio Las Flores' }]),
  };
  const service = new HomeAdminService(
    metrics as never,
    cameraStatus as never,
    accessPoints as never,
    gateSafety as never,
    audit as never,
    units as never,
    families as never,
    usersQuery as never,
    residents as never,
    repos.visits.repository as never,
    repos.vehicles.repository as never,
    repos.cameras.repository as never,
    repos.attempts.repository as never,
    repos.anomalies.repository as never,
    repos.sessions.repository as never,
    dataSource as never,
  );
  return {
    service,
    dataSource,
    metrics,
    cameraStatus,
    accessPoints,
    gateSafety,
    audit,
    units,
    families,
    usersQuery,
    residents,
    repos,
  };
}

function dataOf<T>(section: { ok: boolean; data?: T } | undefined): T {
  expect(section?.ok).toBe(true);
  return section?.data as T;
}

describe('HomeAdminService', () => {
  let errorLog: jest.SpyInstance;

  beforeEach(() => {
    errorLog = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('respuesta completa', () => {
    let response: AdminHomeResponse;
    let h: Harness;

    beforeEach(async () => {
      h = harness();
      response = await h.service.getSummary(actor(), NOW);
    });

    it('todas las secciones llegan como { ok: true, data } y no se registra ningún error', () => {
      for (const key of [
        'attention',
        'today',
        'week',
        'system',
        'gate',
        'community',
        'changes',
      ] as const) {
        expect(response[key]?.ok).toBe(true);
      }
      expect(response.generatedAt).toBe(NOW.toISOString());
      expect(errorLog).not.toHaveBeenCalled();
    });

    it('today: usa la definición compartida de paso y compara con ayer a la misma hora', () => {
      h.metrics.passTotals.mockClear();
      const today = dataOf(response.today);

      expect(today.passes).toEqual({
        total: 12,
        entries: 7,
        exits: 4,
        yesterdaySameTime: 12,
      });
      expect(today.denied).toEqual({ total: 2, yesterdaySameTime: 2 });
      expect(today.peak).toEqual({ hour: 10, passes: 6 });
      expect(today.visits).toEqual({ total: 5, insideNow: 2 });
      expect(today.manualOpenings).toEqual({
        total: 3,
        lastAt: '2026-12-09T13:00:00.000Z',
      });
      expect(today.anomalies).toEqual({ total: 4, open: 1 });
      expect(today.typicalStayMinutes).toBe(45);
    });

    it('today: hoy va de la medianoche de Chile a ahora y ayer hasta la misma hora local', () => {
      const calls = h.metrics.passTotals.mock.calls as Array<[Date, Date]>;

      expect(calls).toHaveLength(2);
      expect(calls[0][0].toISOString()).toBe('2026-12-09T03:00:00.000Z');
      expect(calls[0][1]).toEqual(NOW);
      expect(calls[1][0].toISOString()).toBe('2026-12-08T03:00:00.000Z');
      expect(calls[1][1].toISOString()).toBe('2026-12-08T15:30:00.000Z');
    });

    it('week: exactamente 7 días, pasos = vehiculares + peatonales', () => {
      const week = dataOf(response.week);

      expect(week).toHaveLength(7);
      expect(week[0].passes).toBe(0 + 1);
      expect(week[6].passes).toBe(6 + 1);
    });

    it('gate: cuentas de visitas, próxima llegada y última apertura a mano con nombre', () => {
      const gate = dataOf(response.gate);

      expect(gate).toMatchObject({
        insideNow: 2,
        awaitingResponse: 1,
        expectedLaterToday: 3,
        nextArrival: { at: '2026-12-09T20:00:00.000Z', unit: null },
        lastManualOpening: {
          at: '2026-12-09T13:00:00.000Z',
          by: 'Ana',
          accessPoint: 'Portón vehicular',
        },
      });
    });

    it('community: reutiliza los conteos de unidades, familias y cuentas', () => {
      expect(dataOf(response.community)).toEqual({
        units: { total: 10, withFamily: 8, withoutFamily: 2 },
        families: { total: 9, withoutUnit: 1 },
        accounts: { total: 24, notActivated: 4 },
        vehicles: { total: 30, addedThisWeek: 4 },
      });
    });

    it('attention: cuentas sin activar solo las de más de 3 días; unidades sin familia y familias sin unidad', () => {
      const attention = dataOf(response.attention);

      const accountsCall = h.usersQuery.countAccountsOf.mock.calls[0] as [
        unknown,
        Date,
      ];
      expect(accountsCall[1].toISOString()).toBe('2026-12-06T15:30:00.000Z');
      expect(attention).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: 'accounts-not-activated',
            count: 2,
            severity: 'info',
          }),
          expect.objectContaining({ kind: 'units-without-family', count: 2 }),
          expect.objectContaining({ kind: 'families-without-unit', count: 1 }),
        ]),
      );
    });

    it('changes: las filas de GET /audit tal cual (mismo mapeo y enmascarado), sin transformarlas', () => {
      const changes = dataOf(response.changes);

      expect(changes).toEqual([auditRow()]);
      expect(h.audit.findRecentChanges).toHaveBeenCalledWith(6, {
        organizationId: ORG_A,
        isSuperAdmin: false,
      });
      expect(JSON.stringify(response)).not.toContain('190.1.2.3');
    });
  });

  describe('una fuente caída no tumba la respuesta', () => {
    it('métricas caídas: today falla, el resto sigue y el error se registra', async () => {
      const h = harness();
      h.metrics.passTotals.mockRejectedValue(new Error('BD caída'));

      const response = await h.service.getSummary(actor(), NOW);

      expect(response.today).toEqual({ ok: false });
      expect(response.week.ok).toBe(true);
      expect(response.gate.ok).toBe(true);
      expect(response.community.ok).toBe(true);
      expect(response.system.ok).toBe(true);
      expect(errorLog).toHaveBeenCalledTimes(1);
      expect(errorLog).toHaveBeenCalledWith(
        expect.stringContaining('today'),
        expect.anything(),
      );
    });

    it('estado de cámaras caído: system y attention fallan (no se disfrazan de "todo bien"), el resto sigue', async () => {
      const h = harness();
      h.cameraStatus.getStatus.mockRejectedValue(new Error('boom'));

      const response = await h.service.getSummary(actor(), NOW);

      expect(response.system).toEqual({ ok: false });
      expect(response.attention).toEqual({ ok: false });
      expect(response.today.ok).toBe(true);
      expect(response.community.ok).toBe(true);
    });

    it('conteo de unidades caído: community y attention fallan; today y gate siguen', async () => {
      const h = harness();
      h.units.countByStatus.mockRejectedValue(new Error('boom'));

      const response = await h.service.getSummary(actor(), NOW);

      expect(response.community).toEqual({ ok: false });
      expect(response.attention).toEqual({ ok: false });
      expect(response.today.ok).toBe(true);
      expect(response.gate.ok).toBe(true);
    });

    it('auditoría caída: changes falla pero hoy y portería siguen', async () => {
      const h = harness();
      h.audit.findRecentChanges.mockRejectedValue(new Error('boom'));
      h.audit.lastManualOpening.mockRejectedValue(new Error('boom'));

      const response = await h.service.getSummary(actor(), NOW);

      expect(response.changes).toEqual({ ok: false });
      expect(response.gate).toEqual({ ok: false });
      expect(response.today.ok).toBe(true);
    });

    it('todas las fuentes caídas: responde igual, con cada sección { ok: false }', async () => {
      const h = harness();
      const boom = new Error('todo caído');
      Object.values(h.metrics).forEach((mock) => mock.mockRejectedValue(boom));
      h.cameraStatus.getStatus.mockRejectedValue(boom);
      h.units.countByStatus.mockRejectedValue(boom);
      h.families.countByStatus.mockRejectedValue(boom);
      h.usersQuery.countAccountsOf.mockRejectedValue(boom);
      h.audit.manualOpeningsSince.mockRejectedValue(boom);
      h.audit.lastManualOpening.mockRejectedValue(boom);
      h.audit.findRecentChanges.mockRejectedValue(boom);

      const response = await h.service.getSummary(actor(), NOW);

      for (const key of [
        'attention',
        'today',
        'week',
        'system',
        'gate',
        'community',
        'changes',
      ] as const) {
        expect(response[key]).toEqual({ ok: false });
      }
    });
  });

  describe('ajustes de la ronda 3', () => {
    it('condominiumName: el nombre de la organización activa; null sin condominio', async () => {
      const h = harness();

      const withOrg = await h.service.getSummary(actor(), NOW);
      const without = await harness().service.getSummary(
        actor({ isSuperAdmin: true, organizationId: null }),
        NOW,
      );

      expect(withOrg.condominiumName).toBe('Condominio Las Flores');
      expect(h.dataSource.query).toHaveBeenCalledWith(expect.any(String), [
        ORG_A,
      ]);
      expect(without.condominiumName).toBeNull();
    });

    it('nextArrival.unit solo viaja con visits.read', async () => {
      const without = await harness().service.getSummary(actor(), NOW);
      const withVisits = await harness().service.getSummary(
        actor({}, ['admin.dashboard', 'visits.read']),
        NOW,
      );

      expect(dataOf(without.gate).nextArrival?.unit).toBeNull();
      expect(dataOf(withVisits.gate).nextArrival?.unit).toBe('Casa 7');
    });

    it('lastManualOpening se acota a hoy (desde la medianoche de Chile)', async () => {
      const h = harness();

      await h.service.getSummary(actor(), NOW);

      const call = h.audit.lastManualOpening.mock.calls[0] as [unknown, Date];
      expect(call[1].toISOString()).toBe('2026-12-09T03:00:00.000Z');
    });

    it('"esperadas hoy": misma condición para el conteo y la próxima llegada, con validFrom entre ahora y fin del día', async () => {
      const h = harness();

      await h.service.getSummary(actor(), NOW);

      const expectedSql = h.repos.visits.queries.filter((query) =>
        query.sql.some((sql) => sql.includes('"validFrom" >= :now')),
      );
      expect(expectedSql).toHaveLength(2);
      for (const query of expectedSql) {
        expect(query.params).toMatchObject({
          pending: 'pending',
          ready: 'ready',
          now: NOW,
        });
        expect((query.params.tomorrow as Date).toISOString()).toBe(
          '2026-12-10T03:00:00.000Z',
        );
        // Sin condición sobre validUntil: un pase de varios días ya vigente no cuenta.
        expect(query.sql.join(' ')).not.toContain('validUntil');
      }
    });

    it('community: casas con + sin familia suman el total; vehículos solo activos', async () => {
      const h = harness();
      h.units.countByStatus.mockResolvedValue({
        all: 12,
        occupied: 8,
        available: 2,
        inactive: 2,
        deleted: 0,
      });

      const response = await h.service.getSummary(actor(), NOW);

      const units = dataOf(response.community).units;
      expect(units.total).toBe(10);
      expect(units.withFamily + units.withoutFamily).toBe(units.total);
      const vehicleQuery = h.repos.vehicles.queries[0];
      expect(vehicleQuery.sql.join(' ')).toContain(
        'COALESCE(vehicle."active", true) = true',
      );
    });
  });

  describe('permisos y familia', () => {
    it('sin audit.read no viaja `changes` ni se consulta la auditoría de cambios', async () => {
      const h = harness();

      const response = await h.service.getSummary(
        actor({}, ['admin.dashboard']),
        NOW,
      );

      expect(response).not.toHaveProperty('changes');
      expect(h.audit.findRecentChanges).not.toHaveBeenCalled();
      expect(response.today.ok).toBe(true);
    });

    it('con audit.read viaja `changes`', async () => {
      const h = harness();

      const response = await h.service.getSummary(actor(), NOW);

      expect(response.changes?.ok).toBe(true);
      expect(h.audit.findRecentChanges).toHaveBeenCalledTimes(1);
    });

    it('el super-admin (todos los permisos) también recibe `changes`', async () => {
      const h = harness();

      const response = await h.service.getSummary(
        actor({ isSuperAdmin: true, organizationId: null }, []),
        NOW,
      );

      expect(response.changes?.ok).toBe(true);
    });

    it('sin familia no viaja `household` y no se consulta', async () => {
      const h = harness();

      const response = await h.service.getSummary(actor(), NOW);

      expect(response).not.toHaveProperty('household');
      expect(h.residents.loadHousehold).not.toHaveBeenCalled();
      expect(response).not.toHaveProperty('householdVehicles');
    });

    it('con familia viaja `household`', async () => {
      const h = harness();

      const response = await h.service.getSummary(
        actor({ familyId: 'fam-1' }),
        NOW,
      );

      expect(response.household).toEqual({ ok: true, data: HOUSEHOLD });
      expect(response.householdVehicles).toEqual({ ok: true, data: [VEHICLE] });
    });

    it('con familia cuya tarjeta falla: { ok: false }', async () => {
      const h = harness();
      h.residents.loadHousehold.mockRejectedValue(new Error('boom'));

      const response = await h.service.getSummary(
        actor({ familyId: 'fam-1' }),
        NOW,
      );

      expect(response.household).toEqual({ ok: false });
      expect(response.householdVehicles).toEqual({ ok: false });
    });

    it('los vehículos de la casa fallan solos: household sigue', async () => {
      const h = harness();
      h.residents.vehiclesOf.mockRejectedValue(new Error('boom'));

      const response = await h.service.getSummary(
        actor({ familyId: 'fam-1' }),
        NOW,
      );

      expect(response.household?.ok).toBe(true);
      expect(response.householdVehicles).toEqual({ ok: false });
    });

    it('con familia que ya no existe en su condominio: no viaja', async () => {
      const h = harness();
      h.residents.loadHousehold.mockResolvedValue(null);

      const response = await h.service.getSummary(
        actor({ familyId: 'fam-1' }),
        NOW,
      );

      expect(response).not.toHaveProperty('household');
      expect(response).not.toHaveProperty('householdVehicles');
    });
  });

  describe('aislamiento por condominio', () => {
    it('todos los servicios reciben el condominio del actor, nunca otro', async () => {
      const h = harness();

      await h.service.getSummary(actor({ organizationId: ORG_A }), NOW);

      const ctxArgs: unknown[] = [
        ...h.metrics.passTotals.mock.calls.map((call: unknown[]) => call[2]),
        ...h.metrics.deniedCount.mock.calls.map((call: unknown[]) => call[2]),
        ...h.metrics.visitsSection.mock.calls.map((call: unknown[]) => call[2]),
        ...h.metrics.hourlySection.mock.calls.map((call: unknown[]) => call[2]),
        ...h.metrics.alertsSection.mock.calls.map((call: unknown[]) => call[2]),
        ...h.metrics.dailySection.mock.calls.map((call: unknown[]) => call[2]),
        ...h.cameraStatus.getStatus.mock.calls.map(
          (call: unknown[]) => call[0],
        ),
        ...h.accessPoints.listAccessPoints.mock.calls.map(
          (call: unknown[]) => call[0],
        ),
        ...h.accessPoints.getIntercom.mock.calls.map(
          (call: unknown[]) => call[0],
        ),
        ...h.units.countByStatus.mock.calls.map((call: unknown[]) => call[0]),
        ...h.families.countByStatus.mock.calls.map(
          (call: unknown[]) => call[0],
        ),
        ...h.usersQuery.countAccountsOf.mock.calls.map(
          (call: unknown[]) => call[0],
        ),
      ];
      expect(ctxArgs.length).toBeGreaterThan(10);
      for (const ctx of ctxArgs) {
        expect(ctx).toEqual({ organizationId: ORG_A, isSuperAdmin: false });
      }
      expect(h.gateSafety.status).toHaveBeenCalledWith(ORG_A);
      const readers = [
        ...h.audit.manualOpeningsSince.mock.calls.map(
          (call: unknown[]) => call[1],
        ),
        ...h.audit.lastManualOpening.mock.calls.map(
          (call: unknown[]) => call[0],
        ),
        ...h.audit.findRecentChanges.mock.calls.map(
          (call: unknown[]) => call[1],
        ),
      ];
      expect(readers).toHaveLength(3);
      for (const reader of readers) {
        expect(reader).toEqual({ organizationId: ORG_A, isSuperAdmin: false });
      }
    });

    it('las consultas propias llevan el filtro de condominio del actor y ninguna otro', async () => {
      const h = harness();

      await h.service.getSummary(actor({ organizationId: ORG_A }), NOW);

      const all = Object.values(h.repos).flatMap((repo) => repo.queries);
      expect(all.length).toBeGreaterThan(5);
      for (const query of all) {
        expect(query.params.tenantOrgId).toBe(ORG_A);
        expect(JSON.stringify(query.params)).not.toContain(ORG_B);
      }
    });

    it('dos condominios distintos arman consultas con su propio filtro', async () => {
      const a = harness();
      const b = harness();

      await a.service.getSummary(actor({ organizationId: ORG_A }), NOW);
      await b.service.getSummary(actor({ organizationId: ORG_B }), NOW);

      const orgsOf = (h: Harness) =>
        new Set(
          Object.values(h.repos)
            .flatMap((repo) => repo.queries)
            .map((query) => query.params.tenantOrgId),
        );
      expect(orgsOf(a)).toEqual(new Set([ORG_A]));
      expect(orgsOf(b)).toEqual(new Set([ORG_B]));
    });

    it('un actor sin condominio no recibe datos: toda consulta propia lleva 1 = 0', async () => {
      const h = harness();

      await h.service.getSummary(actor({ organizationId: null }), NOW);

      const all = Object.values(h.repos).flatMap((repo) => repo.queries);
      for (const query of all) {
        expect(query.sql).toContain('1 = 0');
      }
      expect(h.gateSafety.status).not.toHaveBeenCalled();
    });
  });

  describe('puntos de acceso y citófono', () => {
    it('un módulo caído hace rato aparece como crítico con su nombre', async () => {
      const h = harness();
      h.accessPoints.listAccessPoints.mockResolvedValue([
        {
          id: 'p1',
          name: 'Portón vehicular',
          kind: 'vehicular',
          connected: false,
          since: '2026-12-09T10:00:00.000Z',
        },
      ]);

      const response = await h.service.getSummary(actor(), NOW);

      expect(dataOf(response.attention)[0]).toMatchObject({
        kind: 'access-point-offline',
        severity: 'critical',
        ref: 'p1',
        label: 'Portón vehicular',
      });
      expect(dataOf(response.system).accessPoints).toHaveLength(1);
    });

    it('sin kiosco el citófono es null', async () => {
      const response = await harness().service.getSummary(actor(), NOW);

      expect(dataOf(response.system).intercom).toBeNull();
    });

    it('con kiosco trae si está conectado y la última llamada; caído hace rato pide atención', async () => {
      const h = harness({ lastCallAt: '2026-12-09T12:00:00.000Z' });
      h.accessPoints.getIntercom.mockResolvedValue({
        connected: false,
        since: '2026-12-09T10:00:00.000Z',
      });

      const response = await h.service.getSummary(actor(), NOW);

      expect(dataOf(response.system).intercom).toEqual({
        connected: false,
        lastCallAt: '2026-12-09T12:00:00.000Z',
      });
      expect(dataOf(response.attention).map((item) => item.kind)).toContain(
        'intercom-offline',
      );
    });
  });
});
