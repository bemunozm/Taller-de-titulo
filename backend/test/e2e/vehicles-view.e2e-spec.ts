import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { NormalizeVehiclePlates1791700000000 } from '../../src/migrations/1791700000000-NormalizeVehiclePlates';
import { VehicleScopeSince1791710000000 } from '../../src/migrations/1791710000000-VehicleScopeSince';
import { ensureStatus, isJsonObject, stringAt } from './support/json';
import type { JsonObject } from './support/json';
import {
  API,
  E2eScenario,
  type E2eActor,
  type E2eCamera,
  type E2eCondominium,
  type E2eHousehold,
} from './support/scenario';
import { randomPlate, uniqueSuffix } from './support/test-data';

/**
 * Vista de Vehículos contra Postgres real (Etapa 1 del rediseño): lista
 * paginada con orden por actividad, grupos, búsqueda, contadores, detalle,
 * búsqueda por patente, pasos del vehículo, alcance por condominio y por
 * familia (ancla `scopeSince`) y las dos migraciones nuevas.
 *
 * Las pasadas, intentos, detecciones y visitas se siembran con SQL directo
 * (la ingesta por LPR no deja elegir fechas ni `anonymizedAt`); los vehículos,
 * usuarios y cámaras se crean por la API.
 */

const DAY = 24 * 60 * 60 * 1000;

function iso(offsetMs: number): string {
  return new Date(Date.now() + offsetMs).toISOString();
}

function object(value: unknown, what: string): JsonObject {
  if (!isJsonObject(value)) {
    throw new Error(`${what}: se esperaba un objeto JSON`);
  }
  return value;
}

function items(json: unknown): JsonObject[] {
  const list = object(json, 'respuesta').items;
  if (!Array.isArray(list)) {
    throw new Error('se esperaba { items }');
  }
  return list.map((entry) => object(entry, 'item'));
}

function plates(json: unknown): string[] {
  return items(json).map((entry) => String(entry.plate));
}

interface SeededVehicle {
  id: string;
  plate: string;
}

describe('Vista de Vehículos (e2e, Postgres real)', () => {
  let scenario: E2eScenario;
  let condoA: E2eCondominium;
  let condoB: E2eCondominium;
  let houseA1: E2eHousehold;
  let houseA2: E2eHousehold;
  let residentA1: E2eActor;
  let residentA2: E2eActor;
  let loneResident: E2eActor;
  let camera: E2eCamera;
  let cameraName: string;
  let db: Client;
  const tag = uniqueSuffix().slice(-6).toUpperCase();

  const v: Record<
    'p1' | 'p2' | 'p3' | 'p4' | 'p5' | 'p6' | 'p8' | 'p9' | 'p10',
    SeededVehicle
  > = {} as never;
  let vehicleInB: SeededVehicle;

  async function createVehicle(
    admin: E2eActor,
    body: Record<string, unknown>,
  ): Promise<SeededVehicle> {
    const response = ensureStatus(
      await admin.http.post(`${API}/vehicles`, body),
      [201],
      'crear el vehículo',
    );
    return {
      id: stringAt(response.json, 'id', 'vehículo'),
      plate: stringAt(response.json, 'plate', 'vehículo'),
    };
  }

  async function seedPassage(options: {
    organizationId: string;
    plate: string;
    at: string;
    anonymized?: boolean;
    attempt?: { decision: string; withDetection: boolean } | null;
  }): Promise<void> {
    const passage = await db.query<{ id: string }>(
      `INSERT INTO "vehicle_passages"
         ("organizationId", "plate", "direction", "firstSeenAt", "lastSeenAt", "leaderToken", "anonymizedAt")
       VALUES ($1, $2, 'entry', $3, $3, $4, $5) RETURNING "id"`,
      [
        options.organizationId,
        options.plate,
        options.at,
        randomUUID(),
        options.anonymized ? options.at : null,
      ],
    );
    if (!options.attempt) {
      return;
    }
    let detectionId: string | null = null;
    if (options.attempt.withDetection) {
      const detection = await db.query<{ id: string }>(
        `INSERT INTO "plate_detections" ("organizationId", "cameraId", "plate")
         VALUES ($1, $2, $3) RETURNING "id"`,
        [options.organizationId, camera.id, options.plate],
      );
      detectionId = detection.rows[0].id;
    }
    await db.query(
      `INSERT INTO "access_attempts" ("organizationId", "decision", "passageId", "detectionId", "createdAt")
       VALUES ($1, $2, $3, $4, $5)`,
      [
        options.organizationId,
        options.attempt.decision,
        passage.rows[0].id,
        detectionId,
        options.at,
      ],
    );
  }

  async function seedVisit(options: {
    organizationId: string;
    vehicleId: string;
    hostId: string;
    familyId: string;
    visitorName: string;
    validFrom: string;
    validUntil: string;
    deleted?: boolean;
  }): Promise<string> {
    const result = await db.query<{ id: string }>(
      `INSERT INTO "visits"
         ("organizationId", "type", "status", "visitorName", "validFrom", "validUntil", "hostId", "familyId", "vehicleId", "deletedAt")
       VALUES ($1, 'vehicular', 'pending', $2, $3, $4, $5, $6, $7, $8) RETURNING "id"`,
      [
        options.organizationId,
        options.visitorName,
        options.validFrom,
        options.validUntil,
        options.hostId,
        options.familyId,
        options.vehicleId,
        options.deleted ? new Date().toISOString() : null,
      ],
    );
    return result.rows[0].id;
  }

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

    condoA = await scenario.createCondominium('VEHA');
    condoB = await scenario.createCondominium('VEHB');
    houseA1 = await scenario.createHousehold(condoA.admin, 'veh-a1');
    houseA2 = await scenario.createHousehold(condoA.admin, 'veh-a2');
    residentA1 = await scenario.createMember(condoA.admin, {
      label: `Duenoa${tag}`,
      roles: ['Residente'],
      familyId: houseA1.familyId,
    });
    residentA2 = await scenario.createMember(condoA.admin, {
      label: `Duenob${tag}`,
      roles: ['Residente'],
      familyId: houseA2.familyId,
    });
    loneResident = await scenario.createMember(condoA.admin, {
      label: `Solo${tag}`,
      roles: ['Residente'],
    });
    const residentB = await scenario.createMember(condoB.admin, {
      label: 'Residente VEHB',
      roles: ['Residente'],
    });
    camera = await scenario.createCamera(condoA.admin, 'VEHA');
    const cameraRow = await db.query<{ name: string }>(
      'SELECT "name" FROM "camera" WHERE "id" = $1',
      [camera.id],
    );
    cameraName = cameraRow.rows[0].name;

    // Created oldest to newest (the "recent" order is the reverse).
    v.p1 = await createVehicle(condoA.admin, {
      plate: randomPlate(),
      brand: `Marca${tag}`,
      model: 'Corolla',
      ownerId: residentA1.id,
      accessLevel: 'residente',
      vehicleType: 'auto',
    });
    v.p2 = await createVehicle(condoA.admin, {
      plate: randomPlate(),
      accessLevel: 'visitante',
    });
    v.p3 = await createVehicle(condoA.admin, {
      plate: randomPlate(),
      ownerId: residentA2.id,
      accessLevel: 'servicio',
    });
    v.p4 = await createVehicle(condoA.admin, {
      plate: randomPlate(),
      ownerId: residentA1.id,
      accessLevel: 'residente',
      active: false,
    });
    v.p5 = await createVehicle(condoA.admin, { plate: randomPlate() });
    v.p6 = await createVehicle(condoA.admin, {
      plate: randomPlate(),
      ownerId: residentA2.id,
      accessLevel: 'residente',
    });
    v.p8 = await createVehicle(condoA.admin, {
      plate: randomPlate(),
      ownerId: residentA1.id,
      accessLevel: 'visitante',
    });
    v.p9 = await createVehicle(condoA.admin, {
      plate: randomPlate(),
      ownerId: residentA1.id,
      accessLevel: 'visitante',
    });
    v.p10 = await createVehicle(condoA.admin, {
      plate: randomPlate(),
      ownerId: loneResident.id,
      accessLevel: 'residente',
    });
    // Same plate as p1 in ANOTHER condominium: it must see none of A's passages.
    vehicleInB = await createVehicle(condoB.admin, {
      plate: v.p1.plate,
      ownerId: residentB.id,
      accessLevel: 'residente',
    });

    // P1: attempt with detection (-2d), attempt without detection (-1d),
    // anonymised passage (-10m), old attempt (-40d) and a passage without
    // attempt (-1m, counts for `lastPassage` only).
    await seedPassage({
      organizationId: condoA.id,
      plate: v.p1.plate,
      at: iso(-2 * DAY),
      attempt: { decision: 'Permitido', withDetection: true },
    });
    await seedPassage({
      organizationId: condoA.id,
      plate: v.p1.plate,
      at: iso(-1 * DAY),
      attempt: { decision: 'Denegado', withDetection: false },
    });
    await seedPassage({
      organizationId: condoA.id,
      plate: v.p1.plate,
      at: iso(-10 * 60 * 1000),
      anonymized: true,
      attempt: { decision: 'Permitido', withDetection: true },
    });
    await seedPassage({
      organizationId: condoA.id,
      plate: v.p1.plate,
      at: iso(-40 * DAY),
      attempt: { decision: 'Permitido', withDetection: true },
    });
    await seedPassage({
      organizationId: condoA.id,
      plate: v.p1.plate,
      at: iso(-60 * 1000),
      attempt: null,
    });
    await seedPassage({
      organizationId: condoA.id,
      plate: v.p3.plate,
      at: iso(-3 * DAY),
      attempt: { decision: 'Pendiente', withDetection: true },
    });
    await seedPassage({
      organizationId: condoA.id,
      plate: v.p2.plate,
      at: iso(-5 * DAY),
      attempt: { decision: 'Permitido', withDetection: true },
    });
    await seedPassage({
      organizationId: condoA.id,
      plate: v.p10.plate,
      at: iso(-1 * DAY),
      attempt: { decision: 'Permitido', withDetection: true },
    });

    // Visits. p2: expired + soft-deleted (never active). p8: valid, hosted by
    // family A2. p9: valid, hosted by family A1.
    await seedVisit({
      organizationId: condoA.id,
      vehicleId: v.p2.id,
      hostId: residentA1.id,
      familyId: houseA1.familyId,
      visitorName: 'Visita vencida',
      validFrom: iso(-3 * DAY),
      validUntil: iso(-1 * DAY),
    });
    await seedVisit({
      organizationId: condoA.id,
      vehicleId: v.p2.id,
      hostId: residentA1.id,
      familyId: houseA1.familyId,
      visitorName: 'Visita borrada',
      validFrom: iso(-1 * 60 * 60 * 1000),
      validUntil: iso(60 * 60 * 1000),
      deleted: true,
    });
    await seedVisit({
      organizationId: condoA.id,
      vehicleId: v.p8.id,
      hostId: residentA2.id,
      familyId: houseA2.familyId,
      visitorName: 'Visita de la familia A2',
      validFrom: iso(-1 * 60 * 60 * 1000),
      validUntil: iso(60 * 60 * 1000),
    });
    await seedVisit({
      organizationId: condoA.id,
      vehicleId: v.p9.id,
      hostId: residentA1.id,
      familyId: houseA1.familyId,
      visitorName: 'Visita de la familia A1',
      validFrom: iso(-1 * 60 * 60 * 1000),
      validUntil: iso(60 * 60 * 1000),
    });

    // The families see history from `scopeSince` on: back-date p1 and p10 so
    // the seeded passages (-2d, -1d) fall inside, and the -40d one outside.
    await db.query(
      `UPDATE "vehicles" SET "scopeSince" = $1 WHERE "id" = ANY($2::uuid[])`,
      [iso(-3 * DAY), [v.p1.id, v.p10.id]],
    );
  });

  afterAll(async () => {
    await db.end();
  });

  describe('esquema', () => {
    it('vehicles.scopeSince es NOT NULL con DEFAULT now() y existe la tabla de respaldo', async () => {
      const column = await db.query<{ is_nullable: string; def: string }>(
        `SELECT is_nullable, column_default AS def FROM information_schema.columns
          WHERE table_name = 'vehicles' AND column_name = 'scopeSince'`,
      );
      expect(column.rows[0]).toEqual({ is_nullable: 'NO', def: 'now()' });
      const log = await db.query(
        `SELECT 1 FROM information_schema.tables WHERE table_name = 'vehicle_plate_normalization_log'`,
      );
      expect(log.rowCount).toBe(1);
    });
  });

  describe('GET /vehicles (administración)', () => {
    const admin = (): E2eActor => condoA.admin;

    it('devuelve solo los vehículos del condominio, con total', async () => {
      const response = await admin().http.get(`${API}/vehicles`);

      expect(response.status).toBe(200);
      expect(object(response.json, 'lista').total).toBe(9);
      expect(items(response.json)).toHaveLength(9);
    });

    it('orden por actividad (por defecto): último paso primero, sin pasos al final por registro', async () => {
      const response = await admin().http.get(`${API}/vehicles?sort=activity`);

      expect(plates(response.json)).toEqual([
        v.p1.plate, // passage -1m (counts even without attempt)
        v.p10.plate, // -1d
        v.p3.plate, // -3d
        v.p2.plate, // -5d
        v.p9.plate, // no passages: by registration, newest first
        v.p8.plate,
        v.p6.plate,
        v.p5.plate,
        v.p4.plate,
      ]);
    });

    it('lastPassage trae fecha y dirección; null sin pasos; el paso anonimizado no cuenta', async () => {
      const response = await admin().http.get(`${API}/vehicles?limit=100`);
      const byPlate = new Map(
        items(response.json).map((entry) => [String(entry.plate), entry]),
      );

      const p1 = object(byPlate.get(v.p1.plate)?.lastPassage, 'lastPassage');
      expect(p1.direction).toBe('entry');
      // -1m, not the anonymised -10m one.
      expect(Date.now() - Date.parse(String(p1.at))).toBeLessThan(
        5 * 60 * 1000,
      );
      expect(Date.now() - Date.parse(String(p1.at))).toBeGreaterThan(30 * 1000);
      expect(byPlate.get(v.p5.plate)?.lastPassage).toBeNull();
    });

    it('orden por patente y por registro', async () => {
      const byPlate = await admin().http.get(`${API}/vehicles?sort=plate`);
      const sorted = [...plates(byPlate.json)];
      expect(sorted).toEqual([...sorted].sort());

      const recent = await admin().http.get(`${API}/vehicles?sort=recent`);
      expect(plates(recent.json).slice(0, 3)).toEqual([
        v.p10.plate,
        v.p9.plate,
        v.p8.plate,
      ]);
    });

    it('grupos: residents, visits y service (servicio + sin nivel)', async () => {
      const residents = await admin().http.get(
        `${API}/vehicles?group=residents`,
      );
      const visits = await admin().http.get(`${API}/vehicles?group=visits`);
      const service = await admin().http.get(`${API}/vehicles?group=service`);

      expect(plates(residents.json).sort()).toEqual(
        [v.p1.plate, v.p4.plate, v.p6.plate, v.p10.plate].sort(),
      );
      expect(plates(visits.json).sort()).toEqual(
        [v.p2.plate, v.p8.plate, v.p9.plate].sort(),
      );
      expect(plates(service.json).sort()).toEqual(
        [v.p3.plate, v.p5.plate].sort(),
      );
    });

    it('active=false solo inactivos; active=true los demás', async () => {
      const inactive = await admin().http.get(`${API}/vehicles?active=false`);
      const active = await admin().http.get(`${API}/vehicles?active=true`);

      expect(plates(inactive.json)).toEqual([v.p4.plate]);
      expect(object(active.json, 'activos').total).toBe(8);
    });

    it('búsqueda: patente con guion y minúsculas, marca, propietario; los comodines son literales', async () => {
      const dirty = `${v.p1.plate.slice(0, 2)}-${v.p1.plate.slice(2).toLowerCase()}`;
      const byPlate = await admin().http.get(
        `${API}/vehicles?search=${encodeURIComponent(dirty)}`,
      );
      const byBrand = await admin().http.get(
        `${API}/vehicles?search=${encodeURIComponent(`marca${tag}`)}`,
      );
      const byOwner = await admin().http.get(
        `${API}/vehicles?search=${encodeURIComponent(`duenoa${tag}`)}`,
      );
      const percent = await admin().http.get(`${API}/vehicles?search=%25`);
      const underscore = await admin().http.get(`${API}/vehicles?search=_`);

      expect(plates(byPlate.json)).toContain(v.p1.plate);
      expect(plates(byBrand.json)).toEqual([v.p1.plate]);
      expect(plates(byOwner.json).sort()).toEqual(
        [v.p1.plate, v.p4.plate, v.p8.plate, v.p9.plate].sort(),
      );
      expect(object(percent.json, 'porcentaje').total).toBe(0);
      expect(object(underscore.json, 'guion bajo').total).toBe(0);
    });

    it('paginación: páginas sin repetir ni saltar filas y total estable', async () => {
      const seen: string[] = [];
      for (const offset of [0, 3, 6]) {
        const page = await admin().http.get(
          `${API}/vehicles?sort=plate&limit=3&offset=${offset}`,
        );
        expect(object(page.json, 'página').total).toBe(9);
        seen.push(...plates(page.json));
      }

      expect(new Set(seen).size).toBe(9);
    });

    it('household y hasActiveVisit: vigente cuenta; vencida y borrada no', async () => {
      const response = await admin().http.get(`${API}/vehicles?limit=100`);
      const byPlate = new Map(
        items(response.json).map((entry) => [String(entry.plate), entry]),
      );

      expect(byPlate.get(v.p1.plate)?.household).toBe(houseA1.house);
      expect(byPlate.get(v.p2.plate)?.household).toBeNull();
      expect(byPlate.get(v.p2.plate)?.hasActiveVisit).toBe(false);
      expect(byPlate.get(v.p8.plate)?.hasActiveVisit).toBe(true);
      expect(byPlate.get(v.p9.plate)?.hasActiveVisit).toBe(true);
      expect(byPlate.get(v.p1.plate)?.hasActiveVisit).toBe(false);
    });

    it('parámetros inválidos -> 400', async () => {
      for (const query of [
        'limit=1000',
        'limit=0',
        'group=admins',
        'sort=random',
        'active=maybe',
        'offset=-1',
      ]) {
        const response = await admin().http.get(`${API}/vehicles?${query}`);
        expect(response.status).toBe(400);
      }
    });

    it('la entidad no expone scopeSince ni el usuario completo', async () => {
      const response = await admin().http.get(`${API}/vehicles?limit=1`);

      expect(items(response.json)[0]).not.toHaveProperty('scopeSince');
    });
  });

  describe('GET /vehicles/stats', () => {
    it('administración: total, grupos (activos e inactivos) e inactivos aparte', async () => {
      const response = await condoA.admin.http.get(`${API}/vehicles/stats`);

      expect(response.status).toBe(200);
      expect(response.json).toEqual({
        total: 9,
        residents: 4,
        visits: 3,
        service: 2,
        inactive: 1,
      });
    });

    it('residente de la familia A1: solo sus vehículos', async () => {
      const response = await residentA1.http.get(`${API}/vehicles/stats`);

      expect(response.json).toEqual({
        total: 4,
        residents: 2,
        visits: 2,
        service: 0,
        inactive: 1,
      });
    });

    it('otro condominio: solo el suyo', async () => {
      const response = await condoB.admin.http.get(`${API}/vehicles/stats`);

      expect(object(response.json, 'stats').total).toBe(1);
    });
  });

  describe('GET /vehicles/:id y /plate/:plate', () => {
    it('detalle de administración con activeVisit', async () => {
      const response = await condoA.admin.http.get(
        `${API}/vehicles/${v.p9.id}`,
      );

      expect(response.status).toBe(200);
      const body = object(response.json, 'detalle');
      expect(body.hasActiveVisit).toBe(true);
      expect(object(body.activeVisit, 'activeVisit')).toMatchObject({
        visitorName: 'Visita de la familia A1',
      });
    });

    it('el residente ve su vehículo pero activeVisit es null (nombra al visitante)', async () => {
      const response = await residentA1.http.get(`${API}/vehicles/${v.p9.id}`);

      expect(response.status).toBe(200);
      const body = object(response.json, 'detalle');
      expect(body.activeVisit).toBeNull();
      expect(body.hasActiveVisit).toBe(true);
    });

    it('B4: una visita de OTRA familia sobre mi vehículo no se refleja en hasActiveVisit', async () => {
      const mine = await residentA1.http.get(`${API}/vehicles/${v.p8.id}`);
      const admin = await condoA.admin.http.get(`${API}/vehicles/${v.p8.id}`);

      expect(object(mine.json, 'detalle').hasActiveVisit).toBe(false);
      expect(object(admin.json, 'detalle').hasActiveVisit).toBe(true);
    });

    it('un vehículo ajeno, de otra familia u otro condominio, es 404; un id no UUID, 400', async () => {
      expect(
        (await residentA1.http.get(`${API}/vehicles/${v.p3.id}`)).status,
      ).toBe(404);
      expect(
        (await condoB.admin.http.get(`${API}/vehicles/${v.p1.id}`)).status,
      ).toBe(404);
      expect(
        (await condoA.admin.http.get(`${API}/vehicles/no-es-uuid`)).status,
      ).toBe(400);
    });

    it('/plate/:plate normaliza el parámetro y respeta el condominio', async () => {
      const dirty = `${v.p1.plate.slice(0, 2)} - ${v.p1.plate.slice(2).toLowerCase()}`;

      const mine = await condoA.admin.http.get(
        `${API}/vehicles/plate/${encodeURIComponent(dirty)}`,
      );
      const theirs = await condoB.admin.http.get(
        `${API}/vehicles/plate/${v.p1.plate}`,
      );

      expect(object(mine.json, 'por patente').id).toBe(v.p1.id);
      expect(object(theirs.json, 'por patente').id).toBe(vehicleInB.id);
      expect(
        (await condoA.admin.http.get(`${API}/vehicles/plate/%20--`)).status,
      ).toBe(404);
    });
  });

  describe('GET /vehicles/:id/passages', () => {
    it('administración: pasos con intento, sin anonimizados ni pasadas sin intento; last30Days', async () => {
      const response = await condoA.admin.http.get(
        `${API}/vehicles/${v.p1.id}/passages`,
      );

      expect(response.status).toBe(200);
      const list = items(response.json);
      // -1d (no detection), -2d (camera), -40d; the anonymised and the passage
      // without attempt are excluded.
      expect(list.map((entry) => entry.decision)).toEqual([
        'Denegado',
        'Permitido',
        'Permitido',
      ]);
      expect(list[0].cameraName).toBeNull();
      expect(list[1].cameraName).toBe(cameraName);
      expect(list[0].direction).toBe('entry');
      expect(typeof list[0].attemptId).toBe('string');
      expect(object(response.json, 'pasos').last30Days).toBe(2);
    });

    it('limit: acota y valida', async () => {
      const two = await condoA.admin.http.get(
        `${API}/vehicles/${v.p1.id}/passages?limit=2`,
      );
      expect(items(two.json)).toHaveLength(2);
      for (const limit of ['0', '21', 'x']) {
        expect(
          (
            await condoA.admin.http.get(
              `${API}/vehicles/${v.p1.id}/passages?limit=${limit}`,
            )
          ).status,
        ).toBe(400);
      }
    });

    it('residente de la familia: solo pasos desde scopeSince (el de -40d no)', async () => {
      const response = await residentA1.http.get(
        `${API}/vehicles/${v.p1.id}/passages?limit=20`,
      );

      expect(response.status).toBe(200);
      expect(items(response.json)).toHaveLength(2);
      expect(object(response.json, 'pasos').last30Days).toBe(2);
    });

    it('un residente NO ve pasos de un vehículo ajeno (404), ni de otro condominio', async () => {
      expect(
        (await residentA1.http.get(`${API}/vehicles/${v.p3.id}/passages`))
          .status,
      ).toBe(404);
      expect(
        (await condoB.admin.http.get(`${API}/vehicles/${v.p1.id}/passages`))
          .status,
      ).toBe(404);
    });

    it('la misma patente en otro condominio no ve los pasos del primero', async () => {
      const response = await condoB.admin.http.get(
        `${API}/vehicles/${vehicleInB.id}/passages`,
      );

      expect(response.status).toBe(200);
      expect(response.json).toEqual({ items: [], last30Days: 0 });
      const list = await condoB.admin.http.get(`${API}/vehicles`);
      expect(items(list.json)[0].lastPassage).toBeNull();
    });

    it('usuario sin familia: ningún paso, ni en /passages ni en lastPassage', async () => {
      const passages = await loneResident.http.get(
        `${API}/vehicles/${v.p10.id}/passages`,
      );
      const list = await loneResident.http.get(`${API}/vehicles`);

      expect(passages.json).toEqual({ items: [], last30Days: 0 });
      expect(items(list.json)).toHaveLength(1);
      expect(items(list.json)[0].lastPassage).toBeNull();
    });
  });

  describe('alcance por familia en la lista', () => {
    it('el residente solo ve los vehículos de su familia', async () => {
      const response = await residentA1.http.get(`${API}/vehicles?limit=100`);

      expect(plates(response.json).sort()).toEqual(
        [v.p1.plate, v.p4.plate, v.p8.plate, v.p9.plate].sort(),
      );
      expect(object(response.json, 'lista').total).toBe(4);
    });

    it('la búsqueda del residente no filtra vehículos de otras familias', async () => {
      const response = await residentA1.http.get(
        `${API}/vehicles?search=${encodeURIComponent(`duenob${tag}`)}`,
      );

      expect(object(response.json, 'lista').total).toBe(0);
    });
  });

  describe('patente normalizada al crear', () => {
    it('"kj-tr 42" se guarda como KJTR42 y 2-16 alfanuméricos es lo único que se acepta', async () => {
      const raw = randomPlate();
      const dirty = `${raw.slice(0, 2).toLowerCase()}-${raw.slice(2, 4)} ${raw.slice(4)}`;

      const created = await condoA.admin.http.post(`${API}/vehicles`, {
        plate: dirty,
      });
      const invalid = await condoA.admin.http.post(`${API}/vehicles`, {
        plate: '---',
      });
      const duplicate = await condoA.admin.http.post(`${API}/vehicles`, {
        plate: raw,
      });

      expect(created.status).toBe(201);
      expect(object(created.json, 'vehículo').plate).toBe(raw);
      expect(invalid.status).toBe(400);
      expect(duplicate.status).toBe(409);
    });
  });

  describe('scopeSince: cambio de dueño de la familia A a la B', () => {
    it('la nueva familia no ve los pasos anteriores al cambio, la anterior pierde el vehículo', async () => {
      const before = await residentA1.http.get(
        `${API}/vehicles/${v.p1.id}/passages`,
      );
      expect(items(before.json).length).toBeGreaterThan(0);

      ensureStatus(
        await condoA.admin.http.request({
          method: 'PUT',
          path: `${API}/vehicles/${v.p1.id}`,
          body: { ownerId: residentA2.id },
        }),
        [200],
        'cambiar el dueño',
      );

      const after = await residentA2.http.get(
        `${API}/vehicles/${v.p1.id}/passages`,
      );
      expect(after.status).toBe(200);
      expect(after.json).toEqual({ items: [], last30Days: 0 });
      expect(
        (await residentA1.http.get(`${API}/vehicles/${v.p1.id}/passages`))
          .status,
      ).toBe(404);
      // The administration still sees the whole history.
      const admin = await condoA.admin.http.get(
        `${API}/vehicles/${v.p1.id}/passages`,
      );
      expect(items(admin.json)).toHaveLength(3);
    });
  });

  describe('migraciones sobre el esquema real', () => {
    function runner(): QueryRunner {
      return {
        query: async (sql: string, params?: unknown[]): Promise<unknown> => {
          const result = await db.query(sql, params);
          return result.rows;
        },
      } as unknown as QueryRunner;
    }

    it('NormalizeVehiclePlates: normaliza, salta conflictos y vacíos, deja rastro y es idempotente', async () => {
      const suffix = uniqueSuffix().slice(-5).toUpperCase();
      const clean = `CL${suffix}`;
      const dirtyConflict = `cl-${suffix.toLowerCase()}`; // collides with `clean`
      const dirtyOk = `zz ${suffix.toLowerCase()}-9`;
      const empty = '---';
      const insert = async (plate: string, org: string): Promise<string> => {
        const result = await db.query<{ id: string }>(
          `INSERT INTO "vehicles" ("organizationId", "plate", "accessLevel", "active")
           VALUES ($1, $2, 'residente', true) RETURNING "id"`,
          [org, plate],
        );
        return result.rows[0].id;
      };
      await insert(clean, condoA.id);
      const conflictId = await insert(dirtyConflict, condoA.id);
      const okId = await insert(dirtyOk, condoA.id);
      const emptyId = await insert(empty, condoA.id);
      const migration = new NormalizeVehiclePlates1791700000000();

      await migration.up(runner());
      await migration.up(runner());

      const plateOf = async (id: string): Promise<string> =>
        (
          await db.query<{ plate: string }>(
            'SELECT "plate" FROM "vehicles" WHERE "id" = $1',
            [id],
          )
        ).rows[0].plate;
      expect(await plateOf(okId)).toBe(`ZZ${suffix}9`);
      expect(await plateOf(conflictId)).toBe(dirtyConflict);
      expect(await plateOf(emptyId)).toBe(empty);
      const log = await db.query<{ vehicleId: string; outcome: string }>(
        `SELECT "vehicleId", "outcome" FROM "vehicle_plate_normalization_log"
          WHERE "vehicleId" = ANY($1::uuid[]) ORDER BY "outcome"`,
        [[conflictId, okId, emptyId]],
      );
      // One entry per row even after two runs.
      expect(log.rows.map((row) => row.outcome).sort()).toEqual([
        'normalized',
        'skipped_conflict',
        'skipped_empty',
      ]);
    });

    it('VehicleScopeSince: reaplicarla no cambia nada (idempotente)', async () => {
      const before = await db.query(
        `SELECT "id", "scopeSince" FROM "vehicles" ORDER BY "id"`,
      );

      await new VehicleScopeSince1791710000000().up(runner());

      const after = await db.query(
        `SELECT "id", "scopeSince" FROM "vehicles" ORDER BY "id"`,
      );
      expect(after.rows).toEqual(before.rows);
    });
  });
});
