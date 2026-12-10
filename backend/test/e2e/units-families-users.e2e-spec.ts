import { Client } from 'pg';
import { activationRedirectUrl } from '../../src/auth/activation-link';
import type { E2eResponse } from './support/http-client';
import { asObject, ensureStatus, isJsonObject, stringAt } from './support/json';
import type { JsonObject } from './support/json';
import {
  API,
  E2eScenario,
  type E2eActor,
  type E2eCondominium,
} from './support/scenario';
import {
  randomPhone,
  randomRut,
  uniqueEmail,
  uniqueSuffix,
} from './support/test-data';

/**
 * Rediseño de Unidades, Familias y Usuarios contra Postgres real: borrado
 * lógico y restauración, historial de ocupación en cada camino, listados
 * paginados con filtros y conteos, alcance del residente, reenvío de
 * activación, baja lógica de usuarios y vaciado de campos.
 */

function obj(value: unknown, what = 'respuesta'): JsonObject {
  return asObject(value, what);
}

function list(value: unknown, key = 'items'): JsonObject[] {
  const field = obj(value)[key];
  if (!Array.isArray(field)) {
    throw new Error(`se esperaba un arreglo en "${key}"`);
  }
  return field.map((entry) => obj(entry, key));
}

function ids(rows: JsonObject[]): string[] {
  return rows.map((row) => String(row.id));
}

function messageOf(response: E2eResponse): string {
  const message = obj(response.json).message;
  return Array.isArray(message) ? message.join(' | ') : String(message);
}

describe('Unidades, Familias y Usuarios (e2e, Postgres real)', () => {
  let scenario: E2eScenario;
  let condo: E2eCondominium;
  let otherCondo: E2eCondominium;
  let admin: E2eActor;
  let conserje: E2eActor;
  let db: Client;
  const tag = uniqueSuffix().slice(-6).toUpperCase();
  const block = `U${tag}`;
  let seq = 100;

  async function createUnit(
    body: Record<string, unknown> = {},
    actor: E2eActor = admin,
  ): Promise<JsonObject> {
    seq += 1;
    return obj(
      ensureStatus(
        await actor.http.post(`${API}/units`, {
          block,
          number: String(seq),
          ...body,
        }),
        [201],
        'crear unidad',
      ).json,
    );
  }

  async function createFamily(
    body: Record<string, unknown> = {},
  ): Promise<JsonObject> {
    return obj(
      ensureStatus(
        await admin.http.post(`${API}/families`, {
          name: `Familia ${uniqueSuffix()}`,
          ...body,
        }),
        [201],
        'crear familia',
      ).json,
    );
  }

  async function unitDetail(id: string): Promise<JsonObject> {
    return obj(
      ensureStatus(await admin.http.get(`${API}/units/${id}`), [200], 'unidad')
        .json,
    );
  }

  async function familyDetail(id: string): Promise<JsonObject> {
    return obj(
      ensureStatus(
        await admin.http.get(`${API}/families/${id}`),
        [200],
        'familia',
      ).json,
    );
  }

  async function history(unitId: string): Promise<JsonObject[]> {
    const detail = await unitDetail(unitId);
    return list(detail, 'occupancyHistory');
  }

  async function unitList(query: string): Promise<JsonObject> {
    return obj(
      ensureStatus(
        await admin.http.get(`${API}/units?${query}`),
        [200],
        'listar unidades',
      ).json,
    );
  }

  async function familyList(query: string): Promise<JsonObject> {
    return obj(
      ensureStatus(
        await admin.http.get(`${API}/families?${query}`),
        [200],
        'listar familias',
      ).json,
    );
  }

  async function createUserRaw(
    body: Record<string, unknown>,
  ): Promise<E2eResponse> {
    return admin.http.post(`${API}/users/create-by-admin`, {
      rut: randomRut(),
      name: `Persona ${uniqueSuffix()}`,
      email: uniqueEmail('persona'),
      phone: randomPhone(),
      age: 30,
      roleIds: [await scenario.roleId('Residente')],
      ...body,
    });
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
    condo = await scenario.createCondominium('UFU');
    otherCondo = await scenario.createCondominium('UFU2');
    admin = condo.admin;
    conserje = await scenario.createMember(admin, {
      label: `Conserje${tag}`,
      roles: ['Conserje'],
    });
  });

  afterAll(async () => {
    await db.end();
  });

  // ===========================================================================
  describe('Unidades', () => {
    it('piso negativo se acepta; fuera de rango, número vacío o largos excedidos -> 400', async () => {
      const basement = await createUnit({ floor: -2, type: 'Estacionamiento' });
      expect(basement.floor).toBe(-2);

      const bad = async (body: Record<string, unknown>) =>
        admin.http.post(`${API}/units`, { block, number: '9', ...body });
      expect((await bad({ floor: -21 })).status).toBe(400);
      expect((await bad({ floor: 201 })).status).toBe(400);
      expect((await bad({ number: '' })).status).toBe(400);
      expect((await bad({ number: '   ' })).status).toBe(400);
      expect((await bad({ number: 'x'.repeat(17) })).status).toBe(400);
      expect((await bad({ block: 'b'.repeat(17) })).status).toBe(400);
      expect((await bad({ type: 't'.repeat(51) })).status).toBe(400);
      // Los 16 caracteres que la columna ya admite (antes: varchar(10) -> 500).
      const long = await bad({ number: 'n'.repeat(16), block: 'b'.repeat(16) });
      expect(long.status).toBe(201);
      expect(obj(long.json).identifier).toBe(
        `${'B'.repeat(16)}-${'n'.repeat(16)}`,
      );

      // Editar: piso negativo, vaciar y número no nulo.
      const id = String(basement.id);
      const edited = await admin.http.patch(`${API}/units/${id}`, {
        floor: -5,
      });
      expect(edited.status).toBe(200);
      expect(obj(edited.json).floor).toBe(-5);
      const cleared = await admin.http.patch(`${API}/units/${id}`, {
        floor: null,
      });
      expect(obj(cleared.json).floor).toBeNull();
      expect(
        (await admin.http.patch(`${API}/units/${id}`, { number: null })).status,
      ).toBe(400);
      expect(
        (await admin.http.patch(`${API}/units/${id}`, { floor: -99 })).status,
      ).toBe(400);
    });

    it('el número se recorta y se compone el identificador', async () => {
      seq += 1;
      const created = obj(
        ensureStatus(
          await admin.http.post(`${API}/units`, {
            block: ` ${block.toLowerCase()} `,
            number: `  ${seq}  `,
          }),
          [201],
          'crear',
        ).json,
      );
      expect(created.number).toBe(String(seq));
      expect(created.identifier).toBe(`${block}-${seq}`);
    });

    it('orden natural: "2" antes que "10"', async () => {
      const nat = `N${tag}`;
      for (const number of ['10', '2', '1', '21']) {
        ensureStatus(
          await admin.http.post(`${API}/units`, { block: nat, number }),
          [201],
          'crear',
        );
      }
      const result = await unitList(`search=${nat}&limit=10`);
      expect(list(result).map((row) => row.number)).toEqual([
        '1',
        '2',
        '10',
        '21',
      ]);
    });

    it('listado: paginación, búsqueda, filtros y conteos coherentes', async () => {
      const lb = `L${tag}`;
      const free: JsonObject[] = [];
      for (const number of ['1', '2', '3', '4']) {
        free.push(
          obj(
            ensureStatus(
              await admin.http.post(`${API}/units`, { block: lb, number }),
              [201],
              'crear',
            ).json,
          ),
        );
      }
      // 1 ocupada, 1 desactivada, 1 eliminada, 1 disponible.
      await createFamily({ unitId: free[0].id });
      ensureStatus(
        await admin.http.patch(`${API}/units/${String(free[1].id)}`, {
          active: false,
        }),
        [200],
        'desactivar',
      );
      ensureStatus(
        await admin.http.delete(`${API}/units/${String(free[2].id)}`),
        [200],
        'eliminar',
      );

      const all = await unitList(`search=${lb}`);
      expect(all.total).toBe(3);
      const counts = obj(all.counts);
      expect(counts.all).toBe(
        Number(counts.occupied) +
          Number(counts.available) +
          Number(counts.inactive),
      );
      expect(Number(counts.deleted)).toBeGreaterThanOrEqual(1);

      expect(list(await unitList(`search=${lb}&status=occupied`))).toHaveLength(
        1,
      );
      expect(
        list(await unitList(`search=${lb}&status=available`)).map((r) => r.id),
      ).toEqual([free[3].id]);
      expect(
        list(await unitList(`search=${lb}&status=inactive`)).map((r) => r.id),
      ).toEqual([free[1].id]);
      expect(
        list(await unitList(`search=${lb}&status=deleted`)).map((r) => r.id),
      ).toEqual([free[2].id]);

      // La ocupada trae su familia; la desactivada, quién y cuándo.
      const occupied = list(await unitList(`search=${lb}&status=occupied`))[0];
      const currentFamily = obj(occupied.currentFamily);
      expect(typeof currentFamily.name).toBe('string');
      expect(currentFamily.memberCount).toBe(0);
      expect(Array.isArray(currentFamily.memberPreview)).toBe(true);
      const inactive = list(await unitList(`search=${lb}&status=inactive`))[0];
      expect(inactive.deactivatedAt).toBeTruthy();
      expect(obj(inactive.deactivatedBy).id).toBe(admin.id);

      // Paginación.
      const page1 = await unitList(`search=${lb}&limit=2&page=1`);
      const page2 = await unitList(`search=${lb}&limit=2&page=2`);
      expect(list(page1)).toHaveLength(2);
      expect(list(page2)).toHaveLength(1);
      expect(page1.total).toBe(3);
      expect((await admin.http.get(`${API}/units?status=borrado`)).status).toBe(
        400,
      );
      expect((await admin.http.get(`${API}/units?limit=101`)).status).toBe(400);
      // Un `%` en la búsqueda es literal, no un comodín.
      expect(
        list(await unitList(`search=${encodeURIComponent('%')}`)),
      ).toHaveLength(0);
    });

    it('desactivar una unidad ocupada -> 409 (PATCH y DELETE con el mismo mensaje); libre: se desactiva y reactiva', async () => {
      const unit = await createUnit();
      const family = await createFamily({
        unitId: unit.id,
        name: 'Familia Rojas',
      });

      const patch = await admin.http.patch(`${API}/units/${String(unit.id)}`, {
        active: false,
      });
      const del = await admin.http.delete(`${API}/units/${String(unit.id)}`);
      expect(patch.status).toBe(409);
      expect(del.status).toBe(409);
      expect(messageOf(patch)).toBe(messageOf(del));
      expect(messageOf(patch)).toContain('vive la familia "Familia Rojas"');

      // Libera la unidad (quita la unidad a la familia) y ahora sí.
      ensureStatus(
        await admin.http.patch(`${API}/families/${String(family.id)}`, {
          unitId: null,
        }),
        [200],
        'quitar unidad',
      );
      const off = await admin.http.patch(`${API}/units/${String(unit.id)}`, {
        active: false,
      });
      expect(off.status).toBe(200);
      expect(obj(off.json).active).toBe(false);
      expect(obj(off.json).deactivatedById).toBe(admin.id);
      const on = await admin.http.patch(`${API}/units/${String(unit.id)}`, {
        active: true,
      });
      expect(obj(on.json).active).toBe(true);
      expect(obj(on.json).deactivatedAt).toBeNull();
    });

    it('eliminar es lógico: libera el identificador, restaura con 409 si lo tomaron, y la fila sigue en la BD', async () => {
      const first = await createUnit({ number: `d${seq + 1}` });
      const identifier = String(first.identifier);
      ensureStatus(
        await admin.http.delete(`${API}/units/${String(first.id)}`),
        [200],
        'eliminar',
      );

      const row = await db.query(
        `SELECT "deletedAt", "deletedById" FROM "units" WHERE "id" = $1`,
        [first.id],
      );
      expect(row.rows[0].deletedAt).not.toBeNull();
      expect(row.rows[0].deletedById).toBe(admin.id);
      expect(
        (await admin.http.get(`${API}/units/identifier/${identifier}`)).json,
      ).toBeFalsy();

      // El identificador quedó libre.
      const second = obj(
        ensureStatus(
          await admin.http.post(`${API}/units`, {
            block,
            number: String(first.number),
          }),
          [201],
          'recrear',
        ).json,
      );
      expect(second.identifier).toBe(identifier);

      // Restaurar la primera choca con la segunda.
      const clash = await admin.http.post(
        `${API}/units/${String(first.id)}/restore`,
      );
      expect(clash.status).toBe(409);

      ensureStatus(
        await admin.http.delete(`${API}/units/${String(second.id)}`),
        [200],
        'eliminar la segunda',
      );
      const restored = await admin.http.post(
        `${API}/units/${String(first.id)}/restore`,
      );
      expect(restored.status).toBe(201);
      expect(obj(restored.json).deletedAt).toBeNull();
      // Restaurar algo que no está eliminado: 400.
      expect(
        (await admin.http.post(`${API}/units/${String(first.id)}/restore`))
          .status,
      ).toBe(400);
    });

    it('una unidad desactivada sigue ocupando su identificador', async () => {
      const unit = await createUnit();
      ensureStatus(
        await admin.http.patch(`${API}/units/${String(unit.id)}`, {
          active: false,
        }),
        [200],
        'desactivar',
      );
      const dup = await admin.http.post(`${API}/units`, {
        block,
        number: String(unit.number),
      });
      expect(dup.status).toBe(409);
    });

    it('creación masiva: devuelve creadas y omitidas, acepta piso negativo, inactivas y los límites', async () => {
      const bb = `B${tag}`;
      ensureStatus(
        await admin.http.post(`${API}/units`, { block: bb, number: '2' }),
        [201],
        'crear',
      );
      const bulk = obj(
        ensureStatus(
          await admin.http.post(`${API}/units/bulk`, {
            block: bb,
            numberFrom: 1,
            numberTo: 3,
            floor: -1,
            type: 'Estacionamiento',
            active: false,
          }),
          [201],
          'masivo',
        ).json,
      );
      expect(list(bulk, 'created').map((u) => u.identifier)).toEqual([
        `${bb}-1`,
        `${bb}-3`,
      ]);
      expect(bulk.skipped).toEqual([`${bb}-2`]);
      expect(bulk.total).toBe(3);
      const first = list(bulk, 'created')[0];
      expect(first.floor).toBe(-1);
      expect(first.active).toBe(false);
      expect(first.deactivatedAt).toBeTruthy();

      expect(
        (
          await admin.http.post(`${API}/units/bulk`, {
            numberFrom: 1,
            numberTo: 1001,
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await admin.http.post(`${API}/units/bulk`, {
            numberFrom: 5,
            numberTo: 1,
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await admin.http.post(`${API}/units/bulk`, {
            numberFrom: 1,
            numberTo: 2,
            floor: -50,
          })
        ).status,
      ).toBe(400);
    });

    it('permisos: el Conserje lee pero no crea, edita ni elimina', async () => {
      expect((await conserje.http.get(`${API}/units`)).status).toBe(200);
      expect(
        (await conserje.http.post(`${API}/units`, { block, number: '9999' }))
          .status,
      ).toBe(403);
      const unit = await createUnit();
      const id = String(unit.id);
      expect(
        (await conserje.http.patch(`${API}/units/${id}`, { floor: 1 })).status,
      ).toBe(403);
      expect((await conserje.http.delete(`${API}/units/${id}`)).status).toBe(
        403,
      );
      expect(
        (await conserje.http.post(`${API}/units/${id}/restore`)).status,
      ).toBe(403);
    });

    it('aislamiento: otro condominio no ve ni toca la unidad (404)', async () => {
      const unit = await createUnit();
      const id = String(unit.id);
      expect(
        (await otherCondo.admin.http.get(`${API}/units/${id}`)).status,
      ).toBe(404);
      expect(
        (await otherCondo.admin.http.patch(`${API}/units/${id}`, { floor: 1 }))
          .status,
      ).toBe(404);
      expect(
        (await otherCondo.admin.http.delete(`${API}/units/${id}`)).status,
      ).toBe(404);
    });
  });

  // ===========================================================================
  describe('Historial de ocupación', () => {
    it('crear con unidad, mover, quitar con null y volver: cada cambio cierra y abre la fila', async () => {
      const u1 = await createUnit();
      const u2 = await createUnit();
      const family = await createFamily({
        unitId: u1.id,
        name: 'Familia Mover',
      });
      const fid = String(family.id);

      let h1 = await history(String(u1.id));
      expect(h1).toHaveLength(1);
      expect(h1[0].familyName).toBe('Familia Mover');
      expect(h1[0].endedAt).toBeNull();
      expect(h1[0].startedById).toBe(admin.id);
      expect(h1[0].startedByName).toBeTruthy();

      // Mover a u2.
      ensureStatus(
        await admin.http.patch(`${API}/families/${fid}`, { unitId: u2.id }),
        [200],
        'mover',
      );
      h1 = await history(String(u1.id));
      expect(h1[0].endedAt).not.toBeNull();
      expect(h1[0].endedById).toBe(admin.id);
      const h2 = await history(String(u2.id));
      expect(h2).toHaveLength(1);
      expect(h2[0].endedAt).toBeNull();

      // Quitar la unidad con null (PATCH real).
      const removed = await admin.http.patch(`${API}/families/${fid}`, {
        unitId: null,
      });
      expect(removed.status).toBe(200);
      expect(obj(removed.json).unit).toBeNull();
      expect((await history(String(u2.id)))[0].endedAt).not.toBeNull();

      // La familia lista las unidades previas, la más reciente primero.
      const detail = await familyDetail(fid);
      const previous = list(detail, 'previousUnits');
      expect(previous.map((p) => p.unitId)).toEqual([u2.id, u1.id]);
      expect(detail.unitSince).toBeNull();

      // Volver a u1: una fila nueva (la historia crece, no se reescribe).
      ensureStatus(
        await admin.http.patch(`${API}/families/${fid}`, { unitId: u1.id }),
        [200],
        'volver',
      );
      expect(await history(String(u1.id))).toHaveLength(2);
      expect(obj(await familyDetail(fid)).unitSince).toBeTruthy();
    });

    it('desactivar cierra la ocupación; reactivar la reabre; reactivar con la unidad tomada -> 409', async () => {
      const unit = await createUnit();
      const family = await createFamily({ unitId: unit.id });
      const fid = String(family.id);

      ensureStatus(
        await admin.http.patch(`${API}/families/${fid}`, { active: false }),
        [200],
        'desactivar',
      );
      expect((await history(String(unit.id)))[0].endedAt).not.toBeNull();
      // La unidad queda disponible y se la queda otra familia.
      expect(
        list(
          await unitList(`status=available&search=${String(unit.identifier)}`),
        ),
      ).toHaveLength(1);
      const other = await createFamily({
        unitId: unit.id,
        name: 'Familia Nueva',
      });

      const clash = await admin.http.patch(`${API}/families/${fid}`, {
        active: true,
      });
      expect(clash.status).toBe(409);
      expect(messageOf(clash)).toContain('Familia Nueva');

      // La otra se va: ahora la reactivación procede y reabre la fila.
      ensureStatus(
        await admin.http.patch(`${API}/families/${String(other.id)}`, {
          unitId: null,
        }),
        [200],
        'liberar',
      );
      ensureStatus(
        await admin.http.patch(`${API}/families/${fid}`, { active: true }),
        [200],
        'reactivar',
      );
      const rows = await history(String(unit.id));
      expect(rows.filter((r) => r.endedAt === null)).toHaveLength(1);
      expect(rows.find((r) => r.endedAt === null)?.familyId).toBe(fid);
    });

    it('asignar una unidad ocupada o desactivada -> 409; de otro condominio -> 404', async () => {
      const unit = await createUnit();
      await createFamily({ unitId: unit.id, name: 'Dueña' });
      const free = await createFamily();
      const taken = await admin.http.patch(
        `${API}/families/${String(free.id)}`,
        {
          unitId: unit.id,
        },
      );
      expect(taken.status).toBe(409);
      expect(messageOf(taken)).toContain('Dueña');

      const off = await createUnit();
      ensureStatus(
        await admin.http.patch(`${API}/units/${String(off.id)}`, {
          active: false,
        }),
        [200],
        'desactivar',
      );
      const inactive = await admin.http.patch(
        `${API}/families/${String(free.id)}`,
        {
          unitId: off.id,
        },
      );
      expect(inactive.status).toBe(409);
      expect(messageOf(inactive)).toContain('desactivada');
      expect(
        (
          await admin.http.post(`${API}/families`, {
            name: 'F',
            unitId: off.id,
          })
        ).status,
      ).toBe(409);

      const foreign = obj(
        ensureStatus(
          await otherCondo.admin.http.post(`${API}/units`, {
            number: `Z${tag}`,
          }),
          [201],
          'unidad ajena',
        ).json,
      );
      expect(
        (
          await admin.http.patch(`${API}/families/${String(free.id)}`, {
            unitId: foreign.id,
          })
        ).status,
      ).toBe(404);
    });

    it('la BD garantiza una sola ocupación vigente por unidad y por familia', async () => {
      const unit = await createUnit();
      const family = await createFamily({ unitId: unit.id });
      const second = await createFamily();
      await expect(
        db.query(
          `INSERT INTO "unit_occupancies" ("unitId", "familyId", "startedAt") VALUES ($1, $2, now())`,
          [unit.id, second.id],
        ),
      ).rejects.toThrow(/UQ_unit_occupancies_open_unit/);
      await expect(
        db.query(
          `INSERT INTO "unit_occupancies" ("unitId", "familyId", "startedAt") VALUES ($1, $2, now())`,
          [(await createUnit()).id, family.id],
        ),
      ).rejects.toThrow(/UQ_unit_occupancies_open_family/);
    });

    it('eliminar una unidad suelta a la familia inactiva que la conservaba', async () => {
      const unit = await createUnit();
      const family = await createFamily({ unitId: unit.id });
      ensureStatus(
        await admin.http.patch(`${API}/families/${String(family.id)}`, {
          active: false,
        }),
        [200],
        'desactivar',
      );
      ensureStatus(
        await admin.http.delete(`${API}/units/${String(unit.id)}`),
        [200],
        'eliminar la unidad',
      );
      expect(obj(await familyDetail(String(family.id))).unit).toBeNull();
      // Reactivarla sin unidad es válido.
      expect(
        (
          await admin.http.patch(`${API}/families/${String(family.id)}`, {
            active: true,
          })
        ).status,
      ).toBe(200);
    });
  });

  // ===========================================================================
  describe('Familias', () => {
    it('validaciones: nombre obligatorio y largos', async () => {
      expect(
        (await admin.http.post(`${API}/families`, { name: '' })).status,
      ).toBe(400);
      expect(
        (await admin.http.post(`${API}/families`, { name: '   ' })).status,
      ).toBe(400);
      expect(
        (await admin.http.post(`${API}/families`, { name: 'n'.repeat(129) }))
          .status,
      ).toBe(400);
      expect(
        (
          await admin.http.post(`${API}/families`, {
            name: 'ok',
            description: 'd'.repeat(257),
          })
        ).status,
      ).toBe(400);
      const family = await createFamily();
      expect(
        (
          await admin.http.patch(`${API}/families/${String(family.id)}`, {
            name: null,
          })
        ).status,
      ).toBe(400);
    });

    it('conserje digital: sin unidad -> 409; con unidad (o junto con ella) se activa; apagarlo siempre se puede', async () => {
      const family = await createFamily();
      const fid = String(family.id);
      const refused = await admin.http.patch(`${API}/families/${fid}`, {
        digitalConciergeEnabled: true,
      });
      expect(refused.status).toBe(409);
      expect(messageOf(refused)).toContain('no tiene unidad');

      const unit = await createUnit();
      const both = await admin.http.patch(`${API}/families/${fid}`, {
        unitId: unit.id,
        digitalConciergeEnabled: true,
      });
      expect(both.status).toBe(200);
      expect(obj(both.json).digitalConciergeEnabled).toBe(true);

      // Aparece en el listado de la unidad y en la lista del hub.
      const row = list(await unitList(`search=${String(unit.identifier)}`))[0];
      expect(obj(row.currentFamily).digitalConciergeEnabled).toBe(true);

      const off = await admin.http.patch(`${API}/families/${fid}`, {
        digitalConciergeEnabled: false,
      });
      expect(obj(off.json).digitalConciergeEnabled).toBe(false);
    });

    it('eliminar: suelta a los miembros y la unidad, cierra la ocupación, no toca la fila; restaurar vuelve sin unidad ni miembros', async () => {
      const unit = await createUnit();
      const family = await createFamily({
        unitId: unit.id,
        name: 'Familia Baja',
      });
      const fid = String(family.id);
      const member = await scenario.createMember(admin, {
        label: `Miembro${tag}`,
        roles: ['Residente'],
        familyId: fid,
      });

      ensureStatus(
        await admin.http.delete(`${API}/families/${fid}`),
        [200],
        'eliminar la familia',
      );

      const row = await db.query(
        `SELECT "deletedAt", "deletedById", "unit_id" FROM "families" WHERE "id" = $1`,
        [fid],
      );
      expect(row.rows[0].deletedAt).not.toBeNull();
      expect(row.rows[0].deletedById).toBe(admin.id);
      expect(row.rows[0].unit_id).toBeNull();
      const user = await db.query(
        `SELECT "familyId" FROM "user" WHERE "id" = $1`,
        [member.id],
      );
      expect(user.rows[0].familyId).toBeNull();
      expect((await history(String(unit.id)))[0].endedAt).not.toBeNull();
      expect(
        list(
          await unitList(`status=available&search=${String(unit.identifier)}`),
        ),
      ).toHaveLength(1);

      // Sigue visible en "eliminadas" con quién la eliminó; no en el resto.
      const deleted = list(
        await familyList('status=deleted&search=Familia%20Baja'),
      );
      expect(ids(deleted)).toEqual([fid]);
      expect(obj(deleted[0].deletedBy).id).toBe(admin.id);
      expect(list(await familyList('search=Familia%20Baja'))).toHaveLength(0);
      // El historial conserva el nombre de la familia eliminada.
      expect((await history(String(unit.id)))[0].familyDeleted).toBe(true);
      // Eliminar otra vez: 404.
      expect((await admin.http.delete(`${API}/families/${fid}`)).status).toBe(
        404,
      );

      const restored = await admin.http.post(`${API}/families/${fid}/restore`);
      expect(restored.status).toBe(201);
      expect(obj(restored.json).unit).toBeNull();
      expect(list(restored.json, 'members')).toHaveLength(0);
      expect(
        (await admin.http.post(`${API}/families/${fid}/restore`)).status,
      ).toBe(400);
      // La unidad puede ahora recibir a otra familia.
      await createFamily({ unitId: unit.id });
    });

    it('listado: filtros, búsqueda por nombre / unidad / miembro, paginación y conteos', async () => {
      const unit = await createUnit();
      const named = `Zeta${tag}`;
      const withUnit = await createFamily({
        name: `${named} A`,
        unitId: unit.id,
      });
      const withoutUnit = await createFamily({ name: `${named} B` });
      const inactive = await createFamily({
        name: `${named} C`,
        active: false,
      });
      const gone = await createFamily({ name: `${named} D` });
      ensureStatus(
        await admin.http.delete(`${API}/families/${String(gone.id)}`),
        [200],
        'eliminar',
      );
      const member = await scenario.createMember(admin, {
        label: `Buscable${tag}`,
        roles: ['Residente'],
        familyId: String(withoutUnit.id),
      });

      const all = await familyList(`search=${named}`);
      expect(ids(list(all)).sort()).toEqual(
        [withUnit.id, withoutUnit.id, inactive.id].map(String).sort(),
      );
      expect(
        ids(list(await familyList(`search=${named}&status=with-unit`))),
      ).toEqual([String(withUnit.id)]);
      expect(
        ids(list(await familyList(`search=${named}&status=inactive`))),
      ).toEqual([String(inactive.id)]);
      expect(
        ids(list(await familyList(`search=${named}&status=deleted`))),
      ).toEqual([String(gone.id)]);
      // Por unidad y por nombre de un miembro.
      expect(
        ids(list(await familyList(`search=${String(unit.identifier)}`))),
      ).toEqual([String(withUnit.id)]);
      const byMember = list(await familyList(`search=Buscable${tag}`));
      expect(ids(byMember)).toEqual([String(withoutUnit.id)]);
      expect(byMember[0].memberCount).toBe(1);
      expect((list(byMember[0], 'memberPreview')[0] as JsonObject).id).toBe(
        member.id,
      );

      const counts = obj(all.counts);
      expect(counts.all).toBe(
        Number(counts.withUnit) + Number(counts.withoutUnit),
      );
      expect(Number(counts.inactive)).toBeGreaterThanOrEqual(1);
      expect(Number(counts.deleted)).toBeGreaterThanOrEqual(1);

      const page1 = await familyList(`search=${named}&limit=2&page=1`);
      const page2 = await familyList(`search=${named}&limit=2&page=2`);
      expect(list(page1)).toHaveLength(2);
      expect(list(page2)).toHaveLength(1);
      expect(page1.total).toBe(3);

      // Selector liviano para formularios (sin paginar).
      const options = ensureStatus(
        await admin.http.get(`${API}/families/options`),
        [200],
        'options',
      );
      expect(Array.isArray(options.json)).toBe(true);
    });

    it('miembros: agregar varios en una llamada, quitar uno, y candidatos con búsqueda por nombre, correo o RUT', async () => {
      const family = await createFamily();
      const fid = String(family.id);
      const rutA = randomRut();
      const emailA = uniqueEmail('cand.a');
      const userA = String(
        obj(
          obj(
            ensureStatus(
              await createUserRaw({
                name: `Candidata${tag} Ana`,
                rut: rutA,
                email: emailA,
              }),
              [201],
              'crear a',
            ).json,
          ).user,
        ).id,
      );
      const userB = String(
        obj(
          obj(
            ensureStatus(
              await createUserRaw({ name: `Candidato${tag} Beto` }),
              [201],
              'crear b',
            ).json,
          ).user,
        ).id,
      );

      const candidates = async (query: string): Promise<string[]> => {
        const response = ensureStatus(
          await admin.http.get(`${API}/families/available-users?${query}`),
          [200],
          'candidatos',
        );
        if (!Array.isArray(response.json)) {
          throw new Error('se esperaba un arreglo');
        }
        return response.json.map((row) => String(obj(row).id));
      };
      expect(await candidates(`search=Candidata${tag}`)).toEqual([userA]);
      expect(await candidates(`search=${encodeURIComponent(emailA)}`)).toEqual([
        userA,
      ]);
      expect(await candidates(`search=${encodeURIComponent(rutA)}`)).toEqual([
        userA,
      ]);
      expect(
        (await candidates(`search=Candidat`)).length,
      ).toBeGreaterThanOrEqual(2);
      expect(await candidates(`search=Candidat&limit=1`)).toHaveLength(1);
      expect(
        (await admin.http.get(`${API}/families/available-users?limit=0`))
          .status,
      ).toBe(400);
      // El Conserje no puede buscar por correo ni RUT (no los ve).
      expect(
        (
          await conserje.http.get(
            `${API}/families/available-users?search=${encodeURIComponent(emailA)}`,
          )
        ).json,
      ).toEqual([]);

      const added = await admin.http.post(
        `${API}/families/${fid}/members/bulk`,
        {
          userIds: [userA, userB],
        },
      );
      expect(added.status).toBe(201);
      expect(ids(list(added.json, 'members')).sort()).toEqual(
        [userA, userB].sort(),
      );
      expect(await candidates(`search=Candidat`)).not.toContain(userA);

      // Un usuario inválido en el lote no deja nada a medias.
      const other = await createFamily();
      const mixed = await admin.http.post(
        `${API}/families/${String(other.id)}/members/bulk`,
        {
          userIds: [userA, userB],
        },
      );
      expect(mixed.status).toBe(400);
      expect(
        list(await familyDetail(String(other.id)), 'members'),
      ).toHaveLength(0);

      const removed = await admin.http.delete(
        `${API}/families/${fid}/members/${userA}`,
      );
      expect(removed.status).toBe(200);
      expect(ids(list(removed.json, 'members'))).toEqual([userB]);
      expect(await candidates(`search=Candidata${tag}`)).toEqual([userA]);
    });

    it('permisos: el Conserje solo lee familias', async () => {
      const family = await createFamily();
      const fid = String(family.id);
      expect((await conserje.http.get(`${API}/families`)).status).toBe(200);
      expect(
        (await conserje.http.post(`${API}/families`, { name: 'X' })).status,
      ).toBe(403);
      expect(
        (await conserje.http.patch(`${API}/families/${fid}`, { name: 'Y' }))
          .status,
      ).toBe(403);
      expect(
        (await conserje.http.delete(`${API}/families/${fid}`)).status,
      ).toBe(403);
      expect(
        (await conserje.http.post(`${API}/families/${fid}/restore`)).status,
      ).toBe(403);
      expect(
        (
          await conserje.http.post(`${API}/families/${fid}/members`, {
            userId: conserje.id,
          })
        ).status,
      ).toBe(403);
    });
  });

  // ===========================================================================
  describe('Alcance del residente', () => {
    it('solo ve SU unidad y SU familia, en todos los caminos de lectura', async () => {
      const mine = await createUnit();
      const neighbor = await createUnit();
      const myFamily = await createFamily({
        unitId: mine.id,
        name: 'Familia Mia',
      });
      const neighborFamily = await createFamily({
        unitId: neighbor.id,
        name: 'Familia Vecina',
      });
      const resident = await scenario.createMember(admin, {
        label: `Res${tag}`,
        roles: ['Residente'],
        familyId: String(myFamily.id),
      });

      const units = obj(
        ensureStatus(await resident.http.get(`${API}/units`), [200], 'unidades')
          .json,
      );
      expect(ids(list(units))).toEqual([String(mine.id)]);
      expect(units.total).toBe(1);
      expect(obj(units.counts).all).toBe(1);
      expect(
        ids(
          list(
            obj(
              (
                await resident.http.get(
                  `${API}/units?search=${block}&limit=100`,
                )
              ).json,
            ),
          ),
        ),
      ).toEqual([String(mine.id)]);

      expect(
        (await resident.http.get(`${API}/units/${String(neighbor.id)}`)).status,
      ).toBe(404);
      const own = await resident.http.get(`${API}/units/${String(mine.id)}`);
      expect(own.status).toBe(200);
      // El historial del residente: solo tramos de SU familia y sin quién los operó.
      const ownHistory = list(own.json, 'occupancyHistory');
      expect(ownHistory).toHaveLength(1);
      expect(ownHistory[0].familyId).toBe(myFamily.id);
      for (const key of [
        'startedById',
        'endedById',
        'startedByName',
        'endedByName',
      ]) {
        expect(ownHistory[0][key]).toBeNull();
      }
      expect(JSON.stringify(own.json)).not.toContain(admin.id);
      // El personal sí los ve.
      const staffHistory = await history(String(mine.id));
      expect(staffHistory[0].startedById).toBe(admin.id);
      expect(staffHistory[0].startedByName).toBeTruthy();
      const byBlock = await resident.http.get(`${API}/units/block/${block}`);
      expect(ids((byBlock.json as JsonObject[]).map((u) => obj(u)))).toEqual([
        String(mine.id),
      ]);
      const byId = await resident.http.get(
        `${API}/units/identifier/${String(neighbor.identifier)}`,
      );
      expect(JSON.stringify(byId.json ?? null)).not.toContain('Familia Vecina');

      const families = obj(
        ensureStatus(
          await resident.http.get(`${API}/families`),
          [200],
          'familias',
        ).json,
      );
      expect(ids(list(families))).toEqual([String(myFamily.id)]);
      expect(
        (
          await resident.http.get(
            `${API}/families/${String(neighborFamily.id)}`,
          )
        ).status,
      ).toBe(404);
      // No puede operar: ni crear/editar unidades ni familias.
      expect(
        (
          await resident.http.patch(`${API}/units/${String(mine.id)}`, {
            floor: 3,
          })
        ).status,
      ).toBe(403);
      expect(
        (await resident.http.delete(`${API}/families/${String(myFamily.id)}`))
          .status,
      ).toBe(403);
    });
  });

  // ===========================================================================
  describe('Usuarios', () => {
    async function userList(
      query: string,
      actor: E2eActor = admin,
    ): Promise<JsonObject> {
      return obj(
        ensureStatus(
          await actor.http.get(`${API}/users?${query}`),
          [200],
          'listar usuarios',
        ).json,
      );
    }

    it('alta: emailVerified/status en el listado, activationEmailSent y conteos que suman el total', async () => {
      const name = `Pendiente${tag}`;
      const created = await createUserRaw({ name });
      expect(created.status).toBe(201);
      const body = obj(created.json);
      expect(body.activationEmailSent).toBe(true);
      const user = obj(body.user);
      expect(user.emailVerified).toBe(false);
      expect(user.status).toBe('pending');

      const result = await userList(`search=${name}`);
      expect(result.view).toBe('detail');
      const [row] = list(result);
      expect(row.emailVerified).toBe(false);
      expect(row.status).toBe('pending');
      expect(row.activationEmailSentAt).toBeTruthy();
      expect(row.activatedAt).toBeNull();
      expect(Array.isArray(row.roles)).toBe(true);
      expect(row.organization).toBeUndefined();

      const counts = obj(result.counts);
      expect(counts.all).toBe(
        Number(counts.active) +
          Number(counts.pending) +
          Number(counts.disabled) +
          Number(counts.anonymized),
      );
      expect(
        ids(list(await userList(`status=pending&search=${name}`))),
      ).toEqual([String(user.id)]);
      expect(list(await userList(`status=active&search=${name}`))).toHaveLength(
        0,
      );

      // El conserje (activado) figura como activo y con activatedAt.
      const active = list(
        await userList(`status=active&search=Conserje${tag}`),
      );
      expect(active).toHaveLength(1);
      expect(active[0].emailVerified).toBe(true);
      expect(active[0].activatedAt).toBeTruthy();

      // Filtro por rol.
      const conserjeRole = await scenario.roleId('Conserje');
      expect(
        ids(list(await userList(`role=${conserjeRole}&search=${tag}`))),
      ).toContain(conserje.id);
      expect(
        ids(list(await userList(`role=${conserjeRole}&search=${name}`))),
      ).toHaveLength(0);

      expect((await admin.http.get(`${API}/users?status=x`)).status).toBe(400);
      expect((await admin.http.get(`${API}/users?role=no-uuid`)).status).toBe(
        400,
      );
      // Detalle y selector sin paginar.
      const detail = obj(
        ensureStatus(
          await admin.http.get(`${API}/users/${String(user.id)}`),
          [200],
          'detalle',
        ).json,
      );
      expect(detail.status).toBe('pending');
      expect(detail.emailVerified).toBe(false);
      const options = await admin.http.get(`${API}/users/options`);
      expect(Array.isArray(options.json)).toBe(true);
    });

    it('el Conserje (solo users.read) recibe el directorio mínimo, sin correo ni estado', async () => {
      const result = obj(
        ensureStatus(
          await conserje.http.get(`${API}/users?limit=5`),
          [200],
          'directorio',
        ).json,
      );
      expect(result.view).toBe('directory');
      for (const row of list(result)) {
        expect(Object.keys(row).sort()).toEqual(['family', 'id', 'name']);
      }
    });

    it('reenviar activación: solo cuentas pendientes, con espera de 60 s, guarda la fecha y exige users.update', async () => {
      const created = obj(
        ensureStatus(
          await createUserRaw({ name: `Reenvio${tag}` }),
          [201],
          'crear',
        ).json,
      );
      const id = String(obj(created.user).id);

      const tooSoon = await admin.http.post(
        `${API}/users/${id}/resend-activation`,
      );
      expect(tooSoon.status).toBe(429);

      await db.query(
        `UPDATE "user" SET "activationEmailSentAt" = now() - interval '5 minutes' WHERE "id" = $1`,
        [id],
      );
      const before = await db.query(
        `SELECT "activationEmailSentAt" FROM "user" WHERE "id" = $1`,
        [id],
      );
      const sent = await admin.http.post(
        `${API}/users/${id}/resend-activation`,
      );
      expect(sent.status).toBe(200);
      expect(obj(sent.json).activationEmailSent).toBe(true);
      const after = await db.query(
        `SELECT "activationEmailSentAt" FROM "user" WHERE "id" = $1`,
        [id],
      );
      expect(
        new Date(after.rows[0].activationEmailSentAt).getTime(),
      ).toBeGreaterThan(
        new Date(before.rows[0].activationEmailSentAt).getTime(),
      );

      // Cuenta ya activa -> 409; sin permiso -> 403; de otro condominio -> 404.
      expect(
        (await admin.http.post(`${API}/users/${conserje.id}/resend-activation`))
          .status,
      ).toBe(409);
      expect(
        (await conserje.http.post(`${API}/users/${id}/resend-activation`))
          .status,
      ).toBe(403);
      expect(
        (
          await otherCondo.admin.http.post(
            `${API}/users/${id}/resend-activation`,
          )
        ).status,
      ).toBe(404);
    });

    it('DELETE es baja lógica (la fila queda), restaurable con enable; nadie se da de baja a sí mismo', async () => {
      const member = await scenario.createMember(admin, {
        label: `Baja${tag}`,
        roles: ['Residente'],
      });
      const response = await admin.http.delete(`${API}/users/${member.id}`);
      expect(response.status).toBe(200);
      expect(obj(response.json).affected).toBe(1);

      const row = await db.query(
        `SELECT "deletedAt", "deletedById" FROM "user" WHERE "id" = $1`,
        [member.id],
      );
      expect(row.rows).toHaveLength(1);
      expect(row.rows[0].deletedAt).not.toBeNull();
      expect(row.rows[0].deletedById).toBe(admin.id);

      const [disabled] = list(
        await userList(`status=disabled&search=Baja${tag}`),
      );
      expect(disabled.status).toBe('disabled');
      expect(obj(disabled.deletedBy).id).toBe(admin.id);
      expect(disabled.deletedAt).toBeTruthy();
      // Sus sesiones se cerraron: el usuario ya no entra.
      expect((await member.http.get(`${API}/auth/user`)).status).toBe(401);

      const enabled = await admin.http.patch(
        `${API}/users/${member.id}/enable`,
      );
      expect(enabled.status).toBe(200);
      const [back] = list(await userList(`search=Baja${tag}`));
      expect(back.status).toBe('active');
      expect(back.deletedById).toBeNull();
      expect(back.deletedBy).toBeNull();

      expect((await admin.http.delete(`${API}/users/${admin.id}`)).status).toBe(
        403,
      );
      expect(
        (await admin.http.patch(`${API}/users/${admin.id}/disable`)).status,
      ).toBe(403);
      // Sin users.delete, DELETE sigue siendo 403 (la deshabilitación por PATCH exige users.update).
      expect(
        (await conserje.http.delete(`${API}/users/${member.id}`)).status,
      ).toBe(403);
    });

    it('supresión inmediata de una cuenta deshabilitada: queda anonimizada y se cuenta aparte', async () => {
      const member = await scenario.createMember(admin, {
        label: `Anon${tag}`,
        roles: ['Residente'],
      });
      ensureStatus(
        await admin.http.delete(`${API}/users/${member.id}`),
        [200],
        'baja',
      );
      ensureStatus(
        await admin.http.post(`${API}/privacy/erasure`, { userId: member.id }),
        [200],
        'erasure',
      );
      const anonymized = list(await userList('status=anonymized&limit=100'));
      expect(ids(anonymized)).toContain(member.id);
      expect(anonymized.find((u) => u.id === member.id)?.status).toBe(
        'anonymized',
      );
      expect(
        Number(obj((await userList('limit=1')).counts).anonymized),
      ).toBeGreaterThanOrEqual(1);
      expect(
        (await admin.http.patch(`${API}/users/${member.id}/enable`)).status,
      ).toBe(409);
      expect(
        (await admin.http.post(`${API}/users/${member.id}/resend-activation`))
          .status,
      ).toBe(409);
    });

    it('editar: vaciar familia, teléfono y edad con null; validaciones de edad', async () => {
      const family = await createFamily();
      const phone = randomPhone();
      const created = obj(
        ensureStatus(
          await createUserRaw({ phone, age: 40, familyId: family.id }),
          [201],
          'crear',
        ).json,
      );
      const id = String(obj(created.user).id);
      const before = obj((await admin.http.get(`${API}/users/${id}`)).json);
      expect(before.phone).toBe(phone);
      expect(before.age).toBe(40);
      expect(obj(before.family).id).toBe(family.id);

      const patched = await admin.http.patch(`${API}/users/${id}`, {
        phone: null,
        age: null,
        familyId: null,
      });
      expect(patched.status).toBe(200);
      const after = obj((await admin.http.get(`${API}/users/${id}`)).json);
      expect(after.phone).toBeNull();
      expect(after.age).toBeNull();
      expect(after.family).toBeNull();

      for (const age of [15, 101, 30.5]) {
        expect(
          (await admin.http.patch(`${API}/users/${id}`, { age })).status,
        ).toBe(400);
      }
      expect(
        (await admin.http.patch(`${API}/users/${id}`, { age: 16 })).status,
      ).toBe(200);
      expect(
        (
          await admin.http.patch(`${API}/users/${id}`, {
            phone: '1'.repeat(16),
          })
        ).status,
      ).toBe(400);
      expect((await createUserRaw({ age: 12 })).status).toBe(400);
    });

    it('un correo ya reservado por una cuenta deshabilitada sigue chocando (409) hasta anonimizarla', async () => {
      const email = uniqueEmail('reservado');
      const created = obj(
        ensureStatus(await createUserRaw({ email }), [201], 'crear').json,
      );
      const id = String(obj(created.user).id);
      ensureStatus(
        await admin.http.delete(`${API}/users/${id}`),
        [200],
        'baja',
      );
      expect((await createUserRaw({ email })).status).toBe(409);
    });

    it('el super-admin ve el condominio de cada cuenta', async () => {
      const result = obj(
        ensureStatus(
          await scenario.superAdmin.http.get(
            `${API}/users?search=Conserje${tag}`,
          ),
          [200],
          'listar como super-admin',
        ).json,
      );
      const [row] = list(result);
      expect(obj(row.organization).id).toBe(condo.id);
    });

    it('aislamiento: el listado del admin no incluye cuentas de otro condominio', async () => {
      const foreign = await scenario.createMember(otherCondo.admin, {
        label: `Ajeno${tag}`,
        roles: ['Residente'],
      });
      expect(ids(list(await userList(`search=Ajeno${tag}`)))).not.toContain(
        foreign.id,
      );
      expect(isJsonObject(await userList(`search=Ajeno${tag}`))).toBe(true);
      expect(stringAt(await userList('limit=1'), 'view', 'lista')).toBe(
        'detail',
      );
    });
  });

  // ===========================================================================
  describe('Correcciones de revisión', () => {
    async function withAudit(
      entityId: string,
      action: 'UPDATE' | 'DELETE',
    ): Promise<JsonObject> {
      const deadline = Date.now() + 8_000;
      for (;;) {
        const result = await db.query<{ oldValue: JsonObject | null }>(
          `SELECT "oldValue" FROM audit_logs
            WHERE "entityId" = $1 AND module = 'UNITS' AND action = $2
            ORDER BY "createdAt" DESC LIMIT 1`,
          [entityId, action],
        );
        const row = result.rows[0];
        if (row) {
          return obj(row.oldValue, 'oldValue');
        }
        if (Date.now() > deadline) {
          throw new Error(`sin auditoría ${action} de la unidad ${entityId}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }

    it('residente: el historial de una unidad con familias anteriores solo trae los tramos de SU familia', async () => {
      const shared = await createUnit();
      const before = await createFamily({
        unitId: shared.id,
        name: `Anterior${tag}`,
      });
      ensureStatus(
        await admin.http.patch(`${API}/families/${String(before.id)}`, {
          unitId: null,
        }),
        [200],
        'mover la familia anterior',
      );
      const current = await createFamily({ unitId: shared.id });
      const resident = await scenario.createMember(admin, {
        label: `Hist${tag}`,
        roles: ['Residente'],
        familyId: String(current.id),
      });

      const staff = await history(String(shared.id));
      expect(staff).toHaveLength(2);
      const mine = list(
        ensureStatus(
          await resident.http.get(`${API}/units/${String(shared.id)}`),
          [200],
          'detalle del residente',
        ).json,
        'occupancyHistory',
      );
      expect(mine).toHaveLength(1);
      expect(mine[0].familyId).toBe(current.id);
      expect(JSON.stringify(mine)).not.toContain(`Anterior${tag}`);
    });

    it('una cuenta deshabilitada no figura como miembro vigente en el detalle de la familia ni en el de la unidad', async () => {
      const unit = await createUnit();
      const family = await createFamily({
        unitId: unit.id,
        name: `Con baja${tag}`,
      });
      const fid = String(family.id);
      const keep = await scenario.createMember(admin, {
        label: `Vigente${tag}`,
        roles: ['Residente'],
        familyId: fid,
      });
      const gone = await scenario.createMember(admin, {
        label: `Baja2${tag}`,
        roles: ['Residente'],
        familyId: fid,
      });
      ensureStatus(
        await admin.http.delete(`${API}/users/${gone.id}`),
        [200],
        'baja',
      );

      const detail = await familyDetail(fid);
      expect(ids(list(detail, 'members'))).toEqual([keep.id]);
      const [row] = list(await familyList(`search=Con%20baja${tag}`));
      expect(row.memberCount).toBe(1);
      expect(list(detail, 'members')).toHaveLength(Number(row.memberCount));
      const unitView = await unitDetail(String(unit.id));
      const [unitFamily] = list(unitView, 'families');
      expect(ids(list(unitFamily, 'members'))).toEqual([keep.id]);

      // Una familia eliminada se abre (con families.delete) pero sin miembros.
      ensureStatus(
        await admin.http.delete(`${API}/families/${fid}`),
        [200],
        'eliminar',
      );
      expect(list(await familyDetail(fid), 'members')).toHaveLength(0);
    });

    it('directorio: el filtro role (y status) se ignora para quien solo tiene users.read', async () => {
      const resident = await scenario.createMember(admin, {
        label: `DirRes${tag}`,
        roles: ['Residente'],
      });
      const conserjeRole = await scenario.roleId('Conserje');
      const response = obj(
        ensureStatus(
          await conserje.http.get(
            `${API}/users?role=${conserjeRole}&status=disabled&search=DirRes${tag}`,
          ),
          [200],
          'directorio',
        ).json,
      );
      expect(response.view).toBe('directory');
      expect(ids(list(response))).toEqual([resident.id]);
      // El admin (detalle) sí filtra por rol.
      expect(
        list(
          await admin.http
            .get(`${API}/users?role=${conserjeRole}&search=DirRes${tag}`)
            .then((r) => r.json),
        ),
      ).toHaveLength(0);
    });

    it('deshabilitar invalida el enlace de activación pendiente; el token de una cuenta con baja no cambia su clave; olvidé mi contraseña responde igual', async () => {
      const created = obj(
        ensureStatus(await createUserRaw({}), [201], 'crear').json,
      );
      const user = obj(created.user);
      const id = String(user.id);
      const email = String(user.email);
      const pending = await db.query(
        `SELECT 1 FROM verification WHERE value = $1 AND identifier LIKE 'reset-password:%'`,
        [id],
      );
      expect(pending.rows.length).toBeGreaterThan(0);

      ensureStatus(
        await admin.http.delete(`${API}/users/${id}`),
        [200],
        'baja',
      );
      const after = await db.query(
        `SELECT 1 FROM verification WHERE value = $1`,
        [id],
      );
      expect(after.rows).toHaveLength(0);

      // Un token emitido en medio (carrera) sigue sin servir para una cuenta con baja.
      const token = `tok-${uniqueSuffix()}`;
      await db.query(
        `INSERT INTO verification (id, identifier, value, "expiresAt", "createdAt", "updatedAt")
         VALUES (gen_random_uuid(), $1, $2, now() + interval '1 hour', now(), now())`,
        [`reset-password:${token}`, id],
      );
      const reset = await scenario
        .newClient()
        .post(`${API}/auth/reset-password`, {
          token,
          password: 'Nueva-clave-segura-1',
        });
      expect(reset.status).toBe(404);
      const row = await db.query<{
        emailVerified: boolean;
        activatedAt: Date | null;
      }>(`SELECT "emailVerified", "activatedAt" FROM "user" WHERE "id" = $1`, [
        id,
      ]);
      expect(row.rows[0].emailVerified).toBe(false);
      expect(row.rows[0].activatedAt).toBeNull();
      await db.query(`DELETE FROM verification WHERE value = $1`, [id]);

      // forgot-password: misma respuesta para deshabilitada, activa e inexistente;
      // solo la activa recibe un enlace.
      const forgot = async (mail: string) =>
        scenario
          .newClient()
          .post(`${API}/auth/forgot-password`, { email: mail });
      const disabledResponse = await forgot(email);
      const unknownResponse = await forgot(uniqueEmail('nadie'));
      const activeResponse = await forgot(conserje.email);
      expect(disabledResponse.status).toBe(unknownResponse.status);
      expect(disabledResponse.status).toBe(activeResponse.status);
      expect(JSON.stringify(disabledResponse.json)).toBe(
        JSON.stringify(unknownResponse.json),
      );
      const links = await db.query(
        `SELECT 1 FROM verification WHERE value = $1 AND identifier LIKE 'reset-password:%'`,
        [id],
      );
      expect(links.rows).toHaveLength(0);
      const activeLinks = await db.query(
        `SELECT 1 FROM verification WHERE value = $1 AND identifier LIKE 'reset-password:%'`,
        [conserje.id],
      );
      expect(activeLinks.rows.length).toBeGreaterThan(0);

      // Habilitar y volver a pedir la activación sigue funcionando (flujo normal).
      ensureStatus(
        await admin.http.patch(`${API}/users/${id}/enable`),
        [200],
        'habilitar',
      );
      await db.query(
        `UPDATE "user" SET "activationEmailSentAt" = now() - interval '5 minutes' WHERE "id" = $1`,
        [id],
      );
      ensureStatus(
        await admin.http.post(`${API}/users/${id}/resend-activation`),
        [200],
        'reenviar',
      );
    });

    it('members/bulk: entre 1 y 50 ids únicos; todo o nada', async () => {
      const family = await createFamily();
      const fid = String(family.id);
      const valid = String(
        obj(
          obj(ensureStatus(await createUserRaw({}), [201], 'crear').json).user,
        ).id,
      );
      const uuid = (n: number) =>
        `bbbbbbbb-0000-4000-8000-${String(n).padStart(12, '0')}`;
      const post = (userIds: string[]) =>
        admin.http.post(`${API}/families/${fid}/members/bulk`, { userIds });

      expect((await post([])).status).toBe(400);
      expect(
        (await post(Array.from({ length: 51 }, (_, i) => uuid(i)))).status,
      ).toBe(400);
      expect((await post([valid, valid])).status).toBe(400);
      // Uno inexistente: 403 (no enumera usuarios) y el válido NO queda agregado.
      expect((await post([valid, uuid(1)])).status).toBe(403);
      expect(list(await familyDetail(fid), 'members')).toHaveLength(0);
      const stored = await db.query<{ familyId: string | null }>(
        `SELECT "familyId" FROM "user" WHERE "id" = $1`,
        [valid],
      );
      expect(stored.rows[0].familyId).toBeNull();
      expect((await post([valid])).status).toBe(201);
    });

    it('page fuera de rango -> 400 (no 500) en los tres listados', async () => {
      for (const path of ['units', 'families', 'users']) {
        expect(
          (await admin.http.get(`${API}/${path}?page=100001`)).status,
        ).toBe(400);
        expect(
          (await admin.http.get(`${API}/${path}?page=99999999999999`)).status,
        ).toBe(400);
        const edge = await admin.http.get(`${API}/${path}?page=100000`);
        expect(edge.status).toBe(200);
        expect(list(edge.json)).toHaveLength(0);
      }
    });

    it('una familia legacy que comparte unidad con otra (estado previo a la migración) sigue editable', async () => {
      const unit = await createUnit();
      const names = [`Legacy1${tag}`, `Legacy2${tag}`];
      const inserted: string[] = [];
      for (const name of names) {
        const row = await db.query<{ id: string }>(
          `INSERT INTO families (id, "organizationId", name, active, unit_id)
           VALUES (gen_random_uuid(), $1, $2, true, $3) RETURNING id`,
          [condo.id, name, unit.id],
        );
        inserted.push(row.rows[0].id);
      }

      const renamed = await admin.http.patch(`${API}/families/${inserted[1]}`, {
        name: `Renombrada${tag}`,
      });
      expect(renamed.status).toBe(200);
      expect(obj(renamed.json).name).toBe(`Renombrada${tag}`);
      expect(
        (
          await admin.http.patch(`${API}/families/${inserted[1]}`, {
            digitalConciergeEnabled: true,
          })
        ).status,
      ).toBe(200);
      // Cambiar su unidad o active sí aplica las reglas de ocupación.
      expect(
        (
          await admin.http.patch(`${API}/families/${inserted[1]}`, {
            active: false,
          })
        ).status,
      ).toBe(200);
    });

    it('eliminar una familia y agregarle miembros a la vez nunca deja a un usuario apuntando a una familia eliminada', async () => {
      for (let round = 0; round < 6; round += 1) {
        const family = await createFamily({ name: `Carrera${round}${tag}` });
        const fid = String(family.id);
        const userId = String(
          obj(
            obj(ensureStatus(await createUserRaw({}), [201], 'crear').json)
              .user,
          ).id,
        );
        const [removed, added] = await Promise.all([
          admin.http.delete(`${API}/families/${fid}`),
          round % 2 === 0
            ? admin.http.post(`${API}/families/${fid}/members`, { userId })
            : admin.http.post(`${API}/families/${fid}/members/bulk`, {
                userIds: [userId],
              }),
        ]);

        expect(removed.status).toBe(200);
        expect([201, 404]).toContain(added.status);
        const rows = await db.query<{ familyId: string | null }>(
          `SELECT u."familyId", f."deletedAt"
             FROM "user" u LEFT JOIN families f ON f.id = u."familyId"
            WHERE u."id" = $1`,
          [userId],
        );
        expect(rows.rows[0].familyId).toBeNull();
      }
    });

    it('familias y unidades eliminadas solo se ven con families.delete / units.delete (el Conserje no)', async () => {
      const unit = await createUnit();
      ensureStatus(
        await admin.http.delete(`${API}/units/${String(unit.id)}`),
        [200],
        'eliminar unidad',
      );
      const family = await createFamily({ name: `Borrada${tag}` });
      ensureStatus(
        await admin.http.delete(`${API}/families/${String(family.id)}`),
        [200],
        'eliminar familia',
      );

      // El admin las ve y las abre.
      expect(
        Number(obj((await unitList('limit=1')).counts).deleted),
      ).toBeGreaterThanOrEqual(1);
      expect(
        Number(obj((await familyList('limit=1')).counts).deleted),
      ).toBeGreaterThanOrEqual(1);
      expect(
        ids(
          list(
            await unitList(`status=deleted&search=${String(unit.identifier)}`),
          ),
        ),
      ).toEqual([String(unit.id)]);
      expect(
        String(obj(await unitDetail(String(unit.id))).deletedAt),
      ).toBeTruthy();

      // El Conserje (view-all, sin units.delete ni families.delete) no.
      expect(
        (await conserje.http.get(`${API}/units?status=deleted`)).status,
      ).toBe(403);
      expect(
        (await conserje.http.get(`${API}/families?status=deleted`)).status,
      ).toBe(403);
      const unitsAsConserje = obj(
        ensureStatus(
          await conserje.http.get(`${API}/units?limit=1`),
          [200],
          'unidades',
        ).json,
      );
      expect(obj(unitsAsConserje.counts).deleted).toBe(0);
      const familiesAsConserje = obj(
        ensureStatus(
          await conserje.http.get(`${API}/families?limit=1`),
          [200],
          'familias',
        ).json,
      );
      expect(obj(familiesAsConserje.counts).deleted).toBe(0);
      expect(
        (await conserje.http.get(`${API}/units/${String(unit.id)}`)).status,
      ).toBe(404);
      expect(
        (await conserje.http.get(`${API}/families/${String(family.id)}`))
          .status,
      ).toBe(404);
    });

    it('auditoría de unidades: PATCH y DELETE guardan el estado previo (solo la ficha, sin familias)', async () => {
      const unit = await createUnit({ floor: 2, type: 'Departamento' });
      const uid = String(unit.id);
      ensureStatus(
        await admin.http.patch(`${API}/units/${uid}`, { floor: 5 }),
        [200],
        'editar',
      );
      const updated = await withAudit(uid, 'UPDATE');
      expect(updated).toMatchObject({
        id: uid,
        identifier: unit.identifier,
        floor: 2,
        type: 'Departamento',
        active: true,
      });
      expect(updated).not.toHaveProperty('families');

      ensureStatus(
        await admin.http.delete(`${API}/units/${uid}`),
        [200],
        'eliminar',
      );
      const deleted = await withAudit(uid, 'DELETE');
      expect(deleted).toMatchObject({ id: uid, floor: 5 });
    });

    it('/units/search: los comodines son literales y un término larguísimo no rompe', async () => {
      const literal = await createUnit({ number: '9%9' });
      await createUnit({ number: '9x9' });
      const result = ensureStatus(
        await admin.http.get(
          `${API}/units/search?term=${encodeURIComponent('9%9')}`,
        ),
        [200],
        'buscar',
      );
      if (!Array.isArray(result.json)) {
        throw new Error('se esperaba un arreglo');
      }
      expect(result.json.map((row) => String(obj(row).id))).toEqual([
        String(literal.id),
      ]);
      expect(
        (await admin.http.get(`${API}/units/search?term=${'a'.repeat(5000)}`))
          .status,
      ).toBe(200);
    });
  });

  describe('Solicitudes de hogar: ocupación y enlace de activación', () => {
    it('GET /families/invitations trae household con el mismo cálculo del tope (vigentes + pendientes de activación, sin deshabilitados; más solicitudes pendientes) y null si la familia fue eliminada', async () => {
      const family = await createFamily();
      const familyId = String(family.id);
      // Dos miembros pendientes de activación (cuentan) y uno deshabilitado (no cuenta).
      ensureStatus(await createUserRaw({ familyId }), [201], 'miembro 1');
      ensureStatus(await createUserRaw({ familyId }), [201], 'miembro 2');
      const gone = obj(
        ensureStatus(await createUserRaw({ familyId }), [201], 'miembro 3')
          .json,
      );
      ensureStatus(
        await admin.http.delete(`${API}/users/${String(obj(gone.user).id)}`),
        [200],
        'deshabilitar',
      );
      const insertInvitation = async (
        status: string,
        familyIdOf: string,
      ): Promise<void> => {
        await db.query(
          `INSERT INTO "household_invitations"
             ("organizationId", "familyId", "rut", "name", "email", "status")
           VALUES ($1, $2, $3, $4, $5, $6::household_invitations_status_enum)`,
          [
            condo.id,
            familyIdOf,
            randomRut(),
            'Solicitado',
            uniqueEmail('sol'),
            status,
          ],
        );
      };
      await insertInvitation('pending', familyId);
      await insertInvitation('pending', familyId);
      await insertInvitation('approved', familyId);

      const response = obj(
        ensureStatus(
          await admin.http.get(
            `${API}/families/invitations?familyId=${familyId}`,
          ),
          [200],
          'listar solicitudes',
        ).json,
      );
      const items = list(response);
      expect(items).toHaveLength(3);
      for (const item of items) {
        // 2 miembros vigentes + 2 solicitudes pendientes.
        expect(item.household).toEqual({
          currentMembers: 4,
          maxMembers: 10,
          pendingInvitations: 2,
        });
      }

      // Familia eliminada: la solicitud sigue en la lista y household es null.
      ensureStatus(
        await admin.http.delete(`${API}/families/${familyId}`),
        [200],
        'eliminar familia',
      );
      const after = list(
        ensureStatus(
          await admin.http.get(
            `${API}/families/invitations?familyId=${familyId}`,
          ),
          [200],
          'listar solicitudes',
        ).json,
      );
      expect(after.length).toBeGreaterThan(0);
      for (const item of after) {
        expect(item.household).toBeNull();
      }
    });

    it('el redirectTo de activación (intent=activate) pasa por better-auth real: el token es válido y el destino conserva intent y token', async () => {
      const created = obj(
        ensureStatus(await createUserRaw({}), [201], 'crear').json,
      );
      const userId = String(obj(created.user).id);
      const identifier = (
        await db.query<{ identifier: string }>(
          `SELECT identifier FROM verification
            WHERE value = $1 AND identifier LIKE 'reset-password:%'
            ORDER BY "createdAt" DESC LIMIT 1`,
          [userId],
        )
      ).rows[0]?.identifier;
      expect(identifier).toBeDefined();
      const token = String(identifier).slice('reset-password:'.length);

      const callbackURL = encodeURIComponent(
        activationRedirectUrl(scenario.state.frontendOrigin),
      );
      const response = await scenario
        .newClient()
        .get(`/api/auth/reset-password/${token}?callbackURL=${callbackURL}`);

      expect(response.status).toBe(302);
      const location = new URL(String(response.headers.location));
      expect(location.origin + location.pathname).toBe(
        `${scenario.state.frontendOrigin}/auth/new-password`,
      );
      expect(location.searchParams.get('intent')).toBe('activate');
      expect(location.searchParams.get('token')).toBe(token);
      expect(location.searchParams.get('error')).toBeNull();
    });
  });
});
