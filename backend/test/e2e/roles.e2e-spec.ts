import { arrayAt, asObject, ensureStatus, stringAt } from './support/json';
import type { JsonObject } from './support/json';
import {
  API,
  E2eScenario,
  type E2eActor,
  type E2eCondominium,
} from './support/scenario';
import { uniqueSuffix } from './support/test-data';

/**
 * Rediseño de Roles contra Postgres real: crear con permisos, nombre único sin
 * distinguir mayúsculas, edición atómica, permisos de plataforma vetados,
 * conteos acotados por condominio, borrado lógico con 409 y restauración.
 */
describe('Roles (e2e, Postgres real)', () => {
  let scenario: E2eScenario;
  let condo: E2eCondominium;
  let otherCondo: E2eCondominium;
  let admin: E2eActor;
  let permissionId: Map<string, string>;
  const tag = uniqueSuffix().slice(-6);

  function obj(value: unknown): JsonObject {
    return asObject(value, 'respuesta');
  }

  function messageOf(json: unknown): string {
    const message = obj(json).message;
    return Array.isArray(message) ? message.join(' | ') : String(message);
  }

  async function createRole(
    name: string,
    permissionNames: string[] = [],
  ): Promise<JsonObject> {
    return obj(
      ensureStatus(
        await scenario.superAdmin.http.post(`${API}/roles`, {
          name,
          description: 'Rol de prueba e2e',
          permissionIds: permissionNames.map((p) => permissionId.get(p)),
        }),
        [201],
        `crear el rol ${name}`,
      ).json,
    );
  }

  async function getRole(id: string, actor: E2eActor = scenario.superAdmin) {
    return obj(
      ensureStatus(await actor.http.get(`${API}/roles/${id}`), [200], 'rol')
        .json,
    );
  }

  function permissionNames(role: JsonObject): string[] {
    return arrayAt(role, 'permissions', 'rol')
      .map((permission) => stringAt(permission, 'name', 'permiso'))
      .sort();
  }

  beforeAll(async () => {
    scenario = await E2eScenario.start();
    condo = await scenario.createCondominium('Roles A');
    otherCondo = await scenario.createCondominium('Roles B');
    admin = condo.admin;
    permissionId = new Map(
      arrayAt(
        ensureStatus(
          await scenario.superAdmin.http.get(
            `${API}/roles/permissions/available`,
          ),
          [200],
          'permisos',
        ),
        'json',
        'permisos',
      ).map((permission) => [
        stringAt(permission, 'name', 'permiso'),
        stringAt(permission, 'id', 'permiso'),
      ]),
    );
  });

  it('POST /roles guarda los permisos pedidos', async () => {
    const role = await createRole(`Jardinero ${tag}`, [
      'visits.read',
      'cameras.read',
    ]);

    expect(permissionNames(role)).toEqual(['cameras.read', 'visits.read']);
    expect(permissionNames(await getRole(stringAt(role, 'id', 'rol')))).toEqual(
      ['cameras.read', 'visits.read'],
    );
  });

  it('el nombre es único sin distinguir mayúsculas ni espacios', async () => {
    await createRole(`Vigía ${tag}`);

    const response = await scenario.superAdmin.http.post(`${API}/roles`, {
      name: `  vigía ${tag}  `,
    });

    expect(response.status).toBe(400);
    expect(messageOf(response.json)).toBe('Ya existe un rol con ese nombre.');
  });

  it('un rol personalizado no recibe permisos de plataforma (crear y editar)', async () => {
    const hubs = permissionId.get('platform.manage-hubs');
    const created = await scenario.superAdmin.http.post(`${API}/roles`, {
      name: `Técnico ${tag}`,
      permissionIds: [hubs],
    });
    expect(created.status).toBe(400);
    expect(messageOf(created.json)).toContain('platform.manage-hubs');

    const role = await createRole(`Técnico ok ${tag}`);
    const patched = await scenario.superAdmin.http.patch(
      `${API}/roles/${stringAt(role, 'id', 'rol')}`,
      { permissionIds: [hubs] },
    );
    expect(patched.status).toBe(400);
  });

  it('el veto a permisos de plataforma mira el módulo (sin mayúsculas ni espacios) y el prefijo del nombre', async () => {
    // Permisos "mal sembrados": el módulo es texto libre. Se crean y se borran en este caso.
    const created: string[] = [];
    try {
      for (const [name, module] of [
        [`zz.veto-modulo-${tag}`, ' Platform '],
        [`Platform.veto-prefijo-${tag}`, 'otro'],
      ]) {
        const permission = ensureStatus(
          await scenario.superAdmin.http.post(`${API}/permissions`, {
            name,
            description: 'Permiso de prueba e2e',
            module,
            action: 'manage',
          }),
          [201],
          `crear el permiso ${name}`,
        );
        const id = stringAt(permission.json, 'id', 'permiso');
        created.push(id);

        const response = await scenario.superAdmin.http.post(`${API}/roles`, {
          name: `Veto ${name}`,
          permissionIds: [id],
        });

        expect(response.status).toBe(400);
        expect(messageOf(response.json)).toContain(name);
      }
    } finally {
      for (const id of created) {
        await scenario.superAdmin.http.delete(`${API}/permissions/${id}`);
      }
    }
  });

  it('PATCH edita nombre, descripción y permisos de una vez (y atómico si falla)', async () => {
    const role = await createRole(`Editable ${tag}`, ['visits.read']);
    const id = stringAt(role, 'id', 'rol');

    const ok = ensureStatus(
      await scenario.superAdmin.http.patch(`${API}/roles/${id}`, {
        name: `Editable 2 ${tag}`,
        description: 'Nueva',
        permissionIds: [permissionId.get('cameras.read')],
      }),
      [200],
      'editar el rol',
    );
    expect(obj(ok.json).name).toBe(`Editable 2 ${tag}`);
    expect(permissionNames(obj(ok.json))).toEqual(['cameras.read']);

    const failed = await scenario.superAdmin.http.patch(`${API}/roles/${id}`, {
      name: `Editable 3 ${tag}`,
      permissionIds: [permissionId.get('platform.manage-hubs')],
    });
    expect(failed.status).toBe(400);
    const after = await getRole(id);
    expect(after.name).toBe(`Editable 2 ${tag}`);
    expect(permissionNames(after)).toEqual(['cameras.read']);
  });

  it('PATCH sin permissionIds no toca los permisos', async () => {
    const role = await createRole(`Solo nombre ${tag}`, ['visits.read']);
    const id = stringAt(role, 'id', 'rol');

    await scenario.superAdmin.http.patch(`${API}/roles/${id}`, {
      description: 'Otra',
    });

    expect(permissionNames(await getRole(id))).toEqual(['visits.read']);
  });

  it('GET /roles trae los conteos acotados: el Administrador solo ve su condominio', async () => {
    const roleId = stringAt(await createRole(`Conteo ${tag}`), 'id', 'rol');
    await scenario.createMember(admin, {
      label: 'Con rol A',
      roles: [],
      extraRoleIds: [roleId],
    });
    await scenario.createMember(otherCondo.admin, {
      label: 'Con rol B',
      roles: [],
      extraRoleIds: [roleId],
    });

    const asSuper = await getRole(roleId);
    const asAdmin = await getRole(roleId, admin);

    expect(asSuper.userCount).toBeGreaterThanOrEqual(2);
    expect(asAdmin.userCount).toBe(1);
    expect(typeof asAdmin.cameraTotal).toBe('number');
    expect(asAdmin.cameraCount).toBe(0);

    const list = arrayAt(
      ensureStatus(await admin.http.get(`${API}/roles`), [200], 'roles'),
      'json',
      'roles',
    );
    const mine = list.map(obj).find((r) => r.id === roleId);
    expect(mine?.userCount).toBe(1);
    expect(mine?.isSystem).toBe(false);
  });

  describe('eliminar y restaurar', () => {
    it('con personas -> 409 con motivo y conteos; sin ellas, borrado lógico', async () => {
      const roleId = stringAt(await createRole(`Borrable ${tag}`), 'id', 'rol');
      const member = await scenario.createMember(admin, {
        label: 'Con rol borrable',
        roles: ['Residente'],
        extraRoleIds: [roleId],
      });

      const blocked = await scenario.superAdmin.http.delete(
        `${API}/roles/${roleId}`,
      );
      expect(blocked.status).toBe(409);
      expect(obj(blocked.json)).toMatchObject({
        userCount: 1,
        cameraCount: 0,
        message: 'Lo tiene 1 persona. Cámbiale el rol antes de eliminarlo.',
      });

      ensureStatus(
        await admin.http.patch(`${API}/users/${member.id}`, {
          roleIds: [await scenario.roleId('Residente')],
        }),
        [200],
        'quitar el rol a la persona',
      );
      const deleted = await scenario.superAdmin.http.delete(
        `${API}/roles/${roleId}`,
      );
      expect(deleted.status).toBe(200);

      // Ya no aparece, ni se lee, ni se asigna.
      const active = arrayAt(
        ensureStatus(
          await scenario.superAdmin.http.get(`${API}/roles`),
          [200],
          'roles',
        ),
        'json',
        'roles',
      ).map(obj);
      expect(active.some((r) => r.id === roleId)).toBe(false);
      expect(
        (await scenario.superAdmin.http.get(`${API}/roles/${roleId}`)).status,
      ).toBe(404);
      const assign = await admin.http.patch(`${API}/users/${member.id}`, {
        roleIds: [roleId],
      });
      expect(assign.status).toBe(400);

      // La lista de eliminados es solo del super administrador.
      const only = arrayAt(
        ensureStatus(
          await scenario.superAdmin.http.get(`${API}/roles?deleted=only`),
          [200],
          'eliminados',
        ),
        'json',
        'eliminados',
      ).map(obj);
      const entry = only.find((r) => r.id === roleId);
      expect(entry?.deletedAt).toEqual(expect.any(String));
      expect(entry?.deletedBy).toEqual({
        id: scenario.superAdmin.id,
        name: expect.any(String) as unknown,
      });
      expect((await admin.http.get(`${API}/roles?deleted=only`)).status).toBe(
        403,
      );
    });

    it('con cámaras -> 409 con cameraCount', async () => {
      const roleId = stringAt(await createRole(`Camaras ${tag}`), 'id', 'rol');
      const camera = await scenario.createCamera(admin, `Rol ${tag}`);
      ensureStatus(
        await admin.http.patch(`${API}/cameras/${camera.id}`, {
          roleIds: [await scenario.roleId('Administrador'), roleId],
        }),
        [200],
        'asignar el rol a la cámara',
      );

      const blocked = await scenario.superAdmin.http.delete(
        `${API}/roles/${roleId}`,
      );

      expect(blocked.status).toBe(409);
      expect(obj(blocked.json)).toMatchObject({ userCount: 0, cameraCount: 1 });
    });

    it('un nombre eliminado queda libre; restaurar choca (409) si otro rol ya lo tomó', async () => {
      const name = `Reutilizable ${tag}`;
      const first = stringAt(await createRole(name), 'id', 'rol');
      ensureStatus(
        await scenario.superAdmin.http.delete(`${API}/roles/${first}`),
        [200],
        'eliminar',
      );
      const second = stringAt(await createRole(name), 'id', 'rol');

      const clash = await scenario.superAdmin.http.post(
        `${API}/roles/${first}/restore`,
      );
      expect(clash.status).toBe(409);

      ensureStatus(
        await scenario.superAdmin.http.delete(`${API}/roles/${second}`),
        [200],
        'eliminar el segundo',
      );
      const restored = await scenario.superAdmin.http.post(
        `${API}/roles/${first}/restore`,
      );
      expect(restored.status).toBe(201);
      expect(obj(restored.json).deletedAt ?? null).toBeNull();
      expect((await getRole(first)).name).toBe(name);

      expect(
        (await scenario.superAdmin.http.post(`${API}/roles/${first}/restore`))
          .status,
      ).toBe(400);
      expect(
        (await admin.http.post(`${API}/roles/${second}/restore`)).status,
      ).toBe(403);
    });

    it('los roles de sistema no se eliminan', async () => {
      const adminRole = await scenario.roleId('Administrador');
      const response = await scenario.superAdmin.http.delete(
        `${API}/roles/${adminRole}`,
      );
      expect(response.status).toBe(403);
    });
  });
});
