import { asObject, ensureStatus, objectAt, stringAt } from './support/json';
import { randomPlate } from './support/test-data';
import {
  API,
  E2eScenario,
  type E2eActor,
  type E2eCondominium,
  type E2eHousehold,
} from './support/scenario';

/**
 * Resúmenes de Inicio (`GET /home/admin`, `GET /home/resident`): permisos,
 * secciones `{ ok, data }`, aislamiento entre condominios y entre familias, y
 * las secciones que dependen de un permiso (`changes`) o de tener familia
 * (`household`). La app de prueba corre SIN MediaMTX ni manager LPR: el estado
 * del sistema debe responder igual (`ok: true`, con lo no consultable marcado).
 */
describe('Inicio: resúmenes de administración y residente (e2e)', () => {
  let scenario: E2eScenario;
  let condominiumA: E2eCondominium;
  let condominiumB: E2eCondominium;
  let householdA: E2eHousehold;
  let householdB: E2eHousehold;
  let residentA: E2eActor;
  let residentB: E2eActor;
  /** Administrador del condominio A que además vive en la casa A. */
  let adminWithFamily: E2eActor;
  /** Tiene `admin.dashboard` pero no `audit.read`. */
  let dashboardOnly: E2eActor;

  beforeAll(async () => {
    scenario = await E2eScenario.start();
    condominiumA = await scenario.createCondominium('Inicio A');
    condominiumB = await scenario.createCondominium('Inicio B');
    householdA = await scenario.createHousehold(condominiumA.admin, 'InicioA');
    householdB = await scenario.createHousehold(condominiumB.admin, 'InicioB1');
    await scenario.createHousehold(condominiumB.admin, 'InicioB2');
    residentA = await scenario.createMember(condominiumA.admin, {
      label: 'Residente Inicio A',
      roles: ['Residente'],
      familyId: householdA.familyId,
    });
    residentB = await scenario.createMember(condominiumB.admin, {
      label: 'Residente Inicio B',
      roles: ['Residente'],
      familyId: householdB.familyId,
    });
    adminWithFamily = await scenario.createMember(condominiumA.admin, {
      label: 'Admin con casa',
      roles: ['Administrador'],
      familyId: householdA.familyId,
    });
    const dashboardRoleId = await scenario.createRole('Solo Inicio', [
      'admin.dashboard',
    ]);
    dashboardOnly = await scenario.createMember(condominiumA.admin, {
      label: 'Solo inicio',
      roles: [],
      extraRoleIds: [dashboardRoleId],
    });
  });

  function sectionData(body: unknown, key: string): unknown {
    const section = objectAt(body, key, 'resumen');
    expect(section.ok).toBe(true);
    return section.data;
  }

  describe('GET /home/admin', () => {
    it('sin sesión responde 401', async () => {
      const response = await scenario.newClient().get(`${API}/home/admin`);

      expect(response.status).toBe(401);
    });

    it('un Residente no lo lee (403)', async () => {
      const response = await residentA.http.get(`${API}/home/admin`);

      expect(response.status).toBe(403);
    });

    it('el admin recibe todas las secciones, cada una { ok: true, data }', async () => {
      const response = await condominiumA.admin.http.get(`${API}/home/admin`);

      expect(response.status).toBe(200);
      expect(typeof stringAt(response.json, 'generatedAt', 'resumen')).toBe(
        'string',
      );
      expect(Array.isArray(sectionData(response.json, 'attention'))).toBe(true);
      const today = asObject(sectionData(response.json, 'today'), 'today');
      expect(asObject(today.passes, 'passes').total).toBe(0);
      expect(sectionData(response.json, 'week')).toHaveLength(7);
      const system = asObject(sectionData(response.json, 'system'), 'system');
      expect(system.accessPoints).toEqual([]);
      expect(system.intercom).toBeNull();
      expect(sectionData(response.json, 'gate')).toBeDefined();
      expect(objectAt(response.json, 'changes', 'resumen').ok).toBe(true);
    });

    it('el estado del sistema no filtra wifi, IP ni firmware', async () => {
      await scenario.createHub(condominiumA.id);

      const response = await condominiumA.admin.http.get(`${API}/home/admin`);

      expect(response.status).toBe(200);
      // El hub de prueba no tiene `accessType`: no es ni portón ni puerta.
      expect(response.text).not.toMatch(
        /ipAddress|firmware|rssi|telemetry|wifi|secret/i,
      );
    });

    it('cada condominio ve solo lo suyo', async () => {
      const a = await condominiumA.admin.http.get(`${API}/home/admin`);
      const b = await condominiumB.admin.http.get(`${API}/home/admin`);

      const unitsA = objectAt(
        asObject(sectionData(a.json, 'community'), 'community'),
        'units',
        'community',
      );
      const unitsB = objectAt(
        asObject(sectionData(b.json, 'community'), 'community'),
        'units',
        'community',
      );
      expect(unitsA.total).toBe(1);
      expect(unitsB.total).toBe(2);
    });

    it('changes: filas con la misma forma que GET /audit (mismo mapeo y enmascarado), máximo 6', async () => {
      const home = await condominiumA.admin.http.get(`${API}/home/admin`);
      const audit = await condominiumA.admin.http.get(
        `${API}/audit?kind=changes&limit=6`,
      );

      const rows = sectionData(home.json, 'changes') as unknown[];
      const auditRows = (asObject(audit.json, 'auditoría').data ??
        []) as unknown[];
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.length).toBeLessThanOrEqual(6);
      expect(Object.keys(asObject(rows[0], 'fila')).sort()).toEqual(
        Object.keys(asObject(auditRows[0], 'fila de auditoría')).sort(),
      );
      expect(asObject(rows[0], 'fila')).toEqual(asObject(auditRows[0], 'fila'));
    });

    it('condominiumName: el nombre del condominio del usuario', async () => {
      const a = await condominiumA.admin.http.get(`${API}/home/admin`);
      const b = await condominiumB.admin.http.get(`${API}/home/admin`);

      expect(asObject(a.json, 'resumen').condominiumName).toBe(
        condominiumA.name,
      );
      expect(asObject(b.json, 'resumen').condominiumName).toBe(
        condominiumB.name,
      );
    });

    it('sin audit.read no viaja `changes`; con él sí', async () => {
      const without = await dashboardOnly.http.get(`${API}/home/admin`);
      const withAudit = await condominiumA.admin.http.get(`${API}/home/admin`);

      expect(without.status).toBe(200);
      expect(asObject(without.json, 'resumen')).not.toHaveProperty('changes');
      expect(asObject(withAudit.json, 'resumen')).toHaveProperty('changes');
    });

    it('`household` solo viaja si el usuario tiene familia', async () => {
      const without = await condominiumA.admin.http.get(`${API}/home/admin`);
      const withFamily = await adminWithFamily.http.get(`${API}/home/admin`);

      expect(asObject(without.json, 'resumen')).not.toHaveProperty('household');
      const household = asObject(
        sectionData(withFamily.json, 'household'),
        'household',
      );
      expect(household.familyId).toBe(householdA.familyId);
      expect(household.unit).toBe(householdA.house);
      expect(sectionData(withFamily.json, 'householdVehicles')).toBeDefined();
      expect(asObject(without.json, 'resumen')).not.toHaveProperty(
        'householdVehicles',
      );
    });
  });

  describe('GET /home/resident', () => {
    it('sin sesión responde 401', async () => {
      const response = await scenario.newClient().get(`${API}/home/resident`);

      expect(response.status).toBe(401);
    });

    it('cada residente ve solo su familia', async () => {
      const a = await residentA.http.get(`${API}/home/resident`);
      const b = await residentB.http.get(`${API}/home/resident`);

      expect(a.status).toBe(200);
      expect(b.status).toBe(200);
      expect(objectAt(a.json, 'household', 'resumen').familyId).toBe(
        householdA.familyId,
      );
      expect(objectAt(b.json, 'household', 'resumen').familyId).toBe(
        householdB.familyId,
      );
    });

    it('un usuario sin familia recibe { household: null } y nada más', async () => {
      const response = await condominiumA.admin.http.get(
        `${API}/home/resident`,
      );

      expect(response.status).toBe(200);
      const body = asObject(response.json, 'resumen');
      expect(body.household).toBeNull();
      expect(body).not.toHaveProperty('visitsToday');
      expect(body).not.toHaveProperty('vehicles');
      expect(body).not.toHaveProperty('movements');
    });

    it('las secciones del residente son { ok: true, data } con listas vacías en una casa nueva', async () => {
      const response = await residentA.http.get(`${API}/home/resident`);

      expect(sectionData(response.json, 'visitsToday')).toEqual([]);
      expect(sectionData(response.json, 'vehicles')).toEqual([]);
      expect(sectionData(response.json, 'movements')).toEqual([]);
    });
  });

  describe('con datos reales', () => {
    const plate = randomPlate();
    let visitId: string;

    beforeAll(async () => {
      ensureStatus(
        await condominiumA.admin.http.post(`${API}/vehicles`, {
          plate,
          ownerId: residentA.id,
          accessLevel: 'residente',
          vehicleType: 'auto',
        }),
        [201],
        'registrar el vehículo del residente A',
      );
      const now = Date.now();
      const visit = ensureStatus(
        await condominiumA.admin.http.post(`${API}/visits`, {
          type: 'pedestrian',
          visitorName: 'Visita de Inicio',
          hostId: residentA.id,
          validFrom: new Date(now + 2 * 60_000).toISOString(),
          validUntil: new Date(now + 3 * 3_600_000).toISOString(),
          maxUses: 1,
        }),
        [201],
        'crear la visita del residente A',
      );
      visitId = stringAt(visit.json, 'id', 'visita');
      // Pase de varios días ya vigente desde ayer: NO es "esperada hoy".
      ensureStatus(
        await condominiumA.admin.http.post(`${API}/visits`, {
          type: 'pedestrian',
          visitorName: 'Pase de varios días',
          hostId: residentA.id,
          validFrom: new Date(now - 24 * 3_600_000).toISOString(),
          validUntil: new Date(now + 48 * 3_600_000).toISOString(),
          maxUses: 10,
        }),
        [201],
        'crear el pase de varios días',
      );
      // Un módulo del portón del condominio A (el super-admin lo provisiona).
      const hub = await scenario.createHub(condominiumA.id);
      ensureStatus(
        await scenario.superAdmin.http.patch(`${API}/hubs/${hub.hubId}`, {
          accessType: 'vehicular',
        }),
        [200],
        'asignar accessType al hub',
      );
    });

    it('el residente ve su vehículo y su visita; el de otra familia no ve nada de eso', async () => {
      const own = await residentA.http.get(`${API}/home/resident`);
      const other = await residentB.http.get(`${API}/home/resident`);

      const vehicles = sectionData(own.json, 'vehicles') as unknown[];
      expect(vehicles).toHaveLength(1);
      expect(asObject(vehicles[0], 'vehículo')).toMatchObject({
        plate,
        lastMovement: null,
        away: false,
      });
      const visits = sectionData(own.json, 'visitsToday') as unknown[];
      expect(visits).toHaveLength(2);
      expect(visits.map((visit) => asObject(visit, 'visita').id)).toContain(
        visitId,
      );
      const expected = visits
        .map((visit) => asObject(visit, 'visita'))
        .find((visit) => visit.id === visitId);
      expect(expected).toMatchObject({
        id: visitId,
        visitorName: 'Visita de Inicio',
        state: 'expected',
        byVehicle: false,
        singleEntry: true,
      });
      expect(sectionData(other.json, 'vehicles')).toEqual([]);
      expect(sectionData(other.json, 'visitsToday')).toEqual([]);
      expect(other.text).not.toContain(plate);
    });

    it('la otra persona de la misma casa ve lo mismo; un usuario sin familia no ve nada', async () => {
      const sibling = await adminWithFamily.http.get(`${API}/home/resident`);
      const noFamily = await condominiumA.admin.http.get(
        `${API}/home/resident`,
      );

      expect(sectionData(sibling.json, 'vehicles')).toHaveLength(1);
      expect(asObject(noFamily.json, 'resumen').household).toBeNull();
      expect(noFamily.text).not.toContain(plate);
    });

    it('administración: visita esperada, vehículo registrado y módulo del portón (sin telemetría) solo en su condominio', async () => {
      const a = await condominiumA.admin.http.get(`${API}/home/admin`);
      const b = await condominiumB.admin.http.get(`${API}/home/admin`);

      const gateA = asObject(sectionData(a.json, 'gate'), 'gate');
      expect(gateA.expectedLaterToday).toBe(1);
      const communityA = asObject(
        sectionData(a.json, 'community'),
        'community',
      );
      expect(objectAt(communityA, 'vehicles', 'community').total).toBe(1);
      const systemA = asObject(sectionData(a.json, 'system'), 'system');
      const points = systemA.accessPoints as unknown[];
      // El módulo con accessType vehicular + el hub sin tipo del test anterior (no queda invisible).
      expect(points).toHaveLength(2);
      const point = asObject(points[0], 'punto de acceso');
      expect(Object.keys(point).sort()).toEqual([
        'connected',
        'id',
        'kind',
        'name',
        'since',
      ]);
      expect(point).toMatchObject({ kind: 'vehicular', connected: false });
      expect(
        points.map((entry) => asObject(entry, 'punto de acceso').kind),
      ).toEqual(['vehicular', 'vehicular']);

      const gateB = asObject(sectionData(b.json, 'gate'), 'gate');
      expect(gateB.expectedLaterToday).toBe(0);
      const communityB = asObject(
        sectionData(b.json, 'community'),
        'community',
      );
      expect(objectAt(communityB, 'vehicles', 'community').total).toBe(0);
      expect(
        asObject(sectionData(b.json, 'system'), 'system').accessPoints,
      ).toEqual([]);
      expect(b.text).not.toContain(plate);
    });
  });
});
