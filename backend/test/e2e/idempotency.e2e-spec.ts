import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { ensureStatus, stringAt } from './support/json';
import {
  API,
  E2eScenario,
  type E2eActor,
  type E2eCondominium,
  type E2eHousehold,
} from './support/scenario';
import { randomPlate, uniqueSuffix } from './support/test-data';

/**
 * Creación idempotente (cabecera `Idempotency-Key`) contra la app compilada y
 * una BD real: la carrera entre dos peticiones simultáneas la resuelve el
 * índice único parcial de la migración, no un doble en memoria.
 */
const MISMATCH_MESSAGE =
  'Ya se guardó un registro con los datos del primer intento. Revisa tu lista y edítalo desde ahí.';

describe('Creación idempotente (e2e, Postgres real)', () => {
  let scenario: E2eScenario;
  let db: Client;
  let condoA: E2eCondominium;
  let condoB: E2eCondominium;
  let householdA: E2eHousehold;
  let residentA1: E2eActor;
  let residentA2: E2eActor;
  let residentB: E2eActor;
  const tag = uniqueSuffix().slice(-6).toUpperCase();

  beforeAll(async () => {
    scenario = await E2eScenario.start();
    const { database } = scenario.state;
    db = new Client({
      host: database.host,
      port: database.port,
      user: database.user,
      password: database.password,
      database: database.database,
    });
    await db.connect();

    condoA = await scenario.createCondominium('IDEA');
    condoB = await scenario.createCondominium('IDEB');
    householdA = await scenario.createHousehold(condoA.admin, 'idem-a');
    residentA1 = await scenario.createMember(condoA.admin, {
      label: `Idema${tag}`,
      roles: ['Residente'],
      familyId: householdA.familyId,
    });
    residentA2 = await scenario.createMember(condoA.admin, {
      label: `Idemb${tag}`,
      roles: ['Residente'],
      familyId: householdA.familyId,
    });
    residentB = await scenario.createMember(condoB.admin, {
      label: `Idemc${tag}`,
      roles: ['Residente'],
    });
  });

  afterAll(async () => {
    await db.end();
  });

  function visitBody(host: E2eActor, name: string): Record<string, unknown> {
    const now = Date.now();
    return {
      type: 'pedestrian',
      visitorName: name,
      hostId: host.id,
      validFrom: new Date(now - 60_000).toISOString(),
      validUntil: new Date(now + 3 * 3_600_000).toISOString(),
      maxUses: 3,
    };
  }

  async function rowsWithKey(
    table: 'visits' | 'vehicles',
    key: string,
  ): Promise<number> {
    const result = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM "${table}" WHERE "idempotencyKey" = $1`,
      [key],
    );
    return result.rows[0]?.n ?? 0;
  }

  const withKey = (key: string): Record<string, string> => ({
    'Idempotency-Key': key,
  });

  describe('POST /visits', () => {
    it('dos peticiones simultáneas con la misma clave: ambas 201, mismo id, una sola fila y sin la clave en la respuesta', async () => {
      const key = randomUUID();
      const body = visitBody(residentA1, `Visita carrera ${uniqueSuffix()}`);

      const [first, second] = await Promise.all([
        residentA1.http.post(`${API}/visits`, body, withKey(key)),
        residentA1.http.post(`${API}/visits`, body, withKey(key)),
      ]);

      expect(first.status).toBe(201);
      expect(second.status).toBe(201);
      expect(stringAt(first.json, 'id', 'visita')).toBe(
        stringAt(second.json, 'id', 'visita'),
      );
      expect(await rowsWithKey('visits', key)).toBe(1);
      for (const response of [first, second]) {
        expect(response.text).not.toContain('idempotency');
        expect(response.text).not.toContain(key);
      }
    });

    it('la repetición posterior con el mismo cuerpo devuelve la misma visita', async () => {
      const key = randomUUID();
      const body = visitBody(residentA1, `Visita repetida ${uniqueSuffix()}`);
      const first = ensureStatus(
        await residentA1.http.post(`${API}/visits`, body, withKey(key)),
        [201],
        'crear la visita',
      );

      const second = await residentA1.http.post(
        `${API}/visits`,
        body,
        withKey(key),
      );

      expect(second.status).toBe(201);
      expect(stringAt(second.json, 'id', 'visita')).toBe(
        stringAt(first.json, 'id', 'visita'),
      );
      expect(await rowsWithKey('visits', key)).toBe(1);
    });

    it('la misma clave con otro cuerpo responde 422 y no crea otra visita', async () => {
      const key = randomUUID();
      const body = visitBody(residentA1, `Visita original ${uniqueSuffix()}`);
      ensureStatus(
        await residentA1.http.post(`${API}/visits`, body, withKey(key)),
        [201],
        'crear la visita',
      );

      const changed = await residentA1.http.post(
        `${API}/visits`,
        { ...body, visitorName: `Visita editada ${uniqueSuffix()}` },
        withKey(key),
      );

      expect(changed.status).toBe(422);
      expect(JSON.stringify(changed.json)).toContain(MISMATCH_MESSAGE);
      expect(await rowsWithKey('visits', key)).toBe(1);
    });

    it('el mismo contenido con las claves en otro orden es la misma solicitud (201)', async () => {
      const key = randomUUID();
      const body = visitBody(residentA1, `Visita orden ${uniqueSuffix()}`);
      const first = ensureStatus(
        await residentA1.http.post(`${API}/visits`, body, withKey(key)),
        [201],
        'crear la visita',
      );
      const reordered = Object.fromEntries(Object.entries(body).reverse());

      const second = await residentA1.http.request({
        method: 'POST',
        path: `${API}/visits`,
        rawBody: JSON.stringify(reordered),
        headers: withKey(key),
      });

      expect(second.status).toBe(201);
      expect(stringAt(second.json, 'id', 'visita')).toBe(
        stringAt(first.json, 'id', 'visita'),
      );
    });

    it('la misma clave de dos usuarios distintos y de otro condominio crea filas distintas', async () => {
      const key = randomUUID();
      const created = await Promise.all(
        [residentA1, residentA2, residentB].map((resident) =>
          resident.http.post(
            `${API}/visits`,
            visitBody(resident, `Visita compartida ${uniqueSuffix()}`),
            withKey(key),
          ),
        ),
      );

      for (const response of created) {
        expect(response.status).toBe(201);
      }
      const ids = created.map((response) =>
        stringAt(response.json, 'id', 'visita'),
      );
      expect(new Set(ids).size).toBe(3);
      expect(await rowsWithKey('visits', key)).toBe(3);
    });
  });

  describe('POST /vehicles', () => {
    it('dos peticiones simultáneas con la misma clave: ambas 201, mismo id, una sola fila y sin la clave en la respuesta', async () => {
      const key = randomUUID();
      const body = { plate: randomPlate(), brand: 'Toyota' };

      const [first, second] = await Promise.all([
        condoA.admin.http.post(`${API}/vehicles`, body, withKey(key)),
        condoA.admin.http.post(`${API}/vehicles`, body, withKey(key)),
      ]);

      expect(first.status).toBe(201);
      expect(second.status).toBe(201);
      expect(stringAt(first.json, 'id', 'vehículo')).toBe(
        stringAt(second.json, 'id', 'vehículo'),
      );
      expect(await rowsWithKey('vehicles', key)).toBe(1);
      for (const response of [first, second]) {
        expect(response.text).not.toContain('idempotency');
        expect(response.text).not.toContain(key);
      }
    });

    it('la misma clave con otro cuerpo responde 422 y no crea otro vehículo', async () => {
      const key = randomUUID();
      const plate = randomPlate();
      ensureStatus(
        await condoA.admin.http.post(
          `${API}/vehicles`,
          { plate, brand: 'Toyota' },
          withKey(key),
        ),
        [201],
        'crear el vehículo',
      );

      const changed = await condoA.admin.http.post(
        `${API}/vehicles`,
        { plate, brand: 'Honda' },
        withKey(key),
      );

      expect(changed.status).toBe(422);
      expect(JSON.stringify(changed.json)).toContain(MISMATCH_MESSAGE);
      expect(await rowsWithKey('vehicles', key)).toBe(1);
    });

    it('el mismo contenido con las claves en otro orden devuelve el mismo vehículo (201)', async () => {
      const key = randomUUID();
      const plate = randomPlate();
      const first = ensureStatus(
        await condoA.admin.http.post(
          `${API}/vehicles`,
          { plate, brand: 'Toyota' },
          withKey(key),
        ),
        [201],
        'crear el vehículo',
      );

      const second = await condoA.admin.http.request({
        method: 'POST',
        path: `${API}/vehicles`,
        rawBody: JSON.stringify({ brand: 'Toyota', plate }),
        headers: withKey(key),
      });

      expect(second.status).toBe(201);
      expect(stringAt(second.json, 'id', 'vehículo')).toBe(
        stringAt(first.json, 'id', 'vehículo'),
      );
    });

    it('la misma clave de dos usuarios distintos y de otro condominio crea filas distintas', async () => {
      const key = randomUUID();
      const created = await Promise.all([
        condoA.admin.http.post(
          `${API}/vehicles`,
          { plate: randomPlate() },
          withKey(key),
        ),
        residentA1.http.post(
          `${API}/vehicles`,
          { plate: randomPlate() },
          withKey(key),
        ),
        condoB.admin.http.post(
          `${API}/vehicles`,
          { plate: randomPlate() },
          withKey(key),
        ),
      ]);

      for (const response of created) {
        expect(response.status).toBe(201);
      }
      const ids = created.map((response) =>
        stringAt(response.json, 'id', 'vehículo'),
      );
      expect(new Set(ids).size).toBe(3);
      expect(await rowsWithKey('vehicles', key)).toBe(3);
    });
  });
});
