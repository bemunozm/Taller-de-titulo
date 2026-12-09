import {
  arrayAt,
  asObject,
  ensureStatus,
  objectAt,
  stringAt,
  type JsonObject,
} from './support/json';
import { eventually } from './support/eventually';
import { uniqueSuffix } from './support/test-data';
import {
  API,
  E2eScenario,
  type E2eActor,
  type E2eCamera,
  type E2eCondominium,
} from './support/scenario';

/**
 * Rediseño de Auditoría y Registros técnicos: rótulo de la entidad, valor
 * anterior, filtros del servidor (`kind`, `includeReads`, búsqueda, rango),
 * estadísticas con los mismos filtros, alcance por condominio y respuesta
 * unificada de `/logs`.
 *
 * La auditoría se escribe en segundo plano (best-effort, sin esperar la
 * respuesta): cada lectura espera, con reintentos (`eventually`, hasta 30 s),
 * a que la fila aparezca. Ningún caso depende de que otro haya esperado antes:
 * el `beforeAll` espera las filas de la cámara y cada caso nuevo espera las suyas.
 */
describe('Auditoría y registros técnicos (e2e)', () => {
  let scenario: E2eScenario;
  let condominiumA: E2eCondominium;
  let condominiumB: E2eCondominium;
  let cameraA: E2eCamera;
  let nameA: string;
  let resident: E2eActor;

  beforeAll(async () => {
    scenario = await E2eScenario.start();
    condominiumA = await scenario.createCondominium('Bitácora A');
    condominiumB = await scenario.createCondominium('Bitácora B');
    cameraA = await scenario.createCamera(condominiumA.admin, 'BitacoraA');
    const household = await scenario.createHousehold(
      condominiumA.admin,
      'Bitacora',
    );
    resident = await scenario.createMember(condominiumA.admin, {
      label: 'Residente Bitácora',
      roles: ['Residente'],
      familyId: household.familyId,
    });
    const created = ensureStatus(
      await condominiumA.admin.http.get(`${API}/cameras/${cameraA.id}`),
      [200],
      'leer la cámara',
    );
    nameA = stringAt(created.json, 'name', 'cámara');
    ensureStatus(
      await condominiumA.admin.http.patch(`${API}/cameras/${cameraA.id}`, {
        location: 'Acceso sur',
      }),
      [200],
      'editar la cámara',
    );
    // Las filas de la cámara (creación y edición) se escriben en segundo plano.
    await eventually(
      () => list(condominiumA.admin, cameraQuery()),
      (page) =>
        ['CREATE', 'UPDATE'].every((action) =>
          rows(page).some((row) => row.action === action),
        ),
      'filas CREATE y UPDATE de la cámara',
    );
  });

  async function list(actor: E2eActor, query: string): Promise<JsonObject> {
    const response = await actor.http.get(`${API}/audit?${query}`);
    expect(response.status).toBe(200);
    return asObject(response.json, 'bitácora');
  }

  function rows(page: JsonObject): JsonObject[] {
    return arrayAt(page, 'data', 'bitácora').map((row) =>
      asObject(row, 'fila'),
    );
  }

  const cameraQuery = (extra = ''): string =>
    `entityType=Camera&entityId=${cameraA.id}${extra}`;

  describe('cambios: rótulo y valor anterior', () => {
    it('editar una cámara deja el nombre, el valor anterior y el nuevo; la URL no se filtra', async () => {
      const page = await eventually(
        () => list(condominiumA.admin, cameraQuery('&kind=changes')),
        (value) => rows(value).some((row) => row.action === 'UPDATE'),
        'fila UPDATE de la cámara',
      );

      const update = rows(page).find((row) => row.action === 'UPDATE');
      if (!update) throw new Error('sin fila UPDATE');
      expect(update.entityLabel).toBe(nameA);
      expect(objectAt(update, 'oldValue', 'fila').location).toBe(
        'Acceso vehicular',
      );
      expect(objectAt(update, 'newValue', 'fila').location).toBe('Acceso sur');
      expect(update.actorRoles).toContain('Administrador');
      expect(Object.keys(objectAt(update, 'user', 'fila')).sort()).toEqual([
        'email',
        'id',
        'name',
      ]);
      expect(update).not.toHaveProperty('organization');
      const text = JSON.stringify(page);
      expect(text).not.toContain('clave-');
      expect(text).not.toContain('rtsp:');
    });

    it('el historial de la entidad se pagina y topa en 100', async () => {
      await eventually(
        () =>
          condominiumA.admin.http.get(
            `${API}/audit/entity/Camera/${cameraA.id}?limit=1`,
          ),
        (response) =>
          asObject(asObject(response.json, 'historial').meta, 'meta')
            .totalPages !== undefined &&
          Number(
            asObject(asObject(response.json, 'historial').meta, 'meta').total,
          ) >= 2,
        'creación y edición en el historial',
      );
      const first = await condominiumA.admin.http.get(
        `${API}/audit/entity/Camera/${cameraA.id}?limit=1`,
      );
      const tooMany = await condominiumA.admin.http.get(
        `${API}/audit/entity/Camera/${cameraA.id}?limit=101`,
      );

      expect(first.status).toBe(200);
      expect(arrayAt(first.json, 'data', 'historial')).toHaveLength(1);
      expect(
        Number(objectAt(first.json, 'meta', 'historial').totalPages),
      ).toBeGreaterThanOrEqual(2);
      expect(tooMany.status).toBe(400);
    });
  });

  describe('filtros', () => {
    it('las lecturas (READ) se ocultan por defecto y aparecen con includeReads=true', async () => {
      ensureStatus(
        await condominiumA.admin.http.get(
          `${API}/cameras/${cameraA.id}/source`,
        ),
        [200],
        'leer la URL de origen',
      );

      const withReads = await eventually(
        () => list(condominiumA.admin, cameraQuery('&includeReads=true')),
        (value) => rows(value).some((row) => row.action === 'READ'),
        'fila READ de la cámara',
      );
      const byDefault = await list(condominiumA.admin, cameraQuery());

      expect(rows(withReads).some((row) => row.action === 'READ')).toBe(true);
      expect(rows(byDefault).some((row) => row.action === 'READ')).toBe(false);
    });

    it('kind=changes incluye la edición; gate y privacy no; sessions solo trae sesiones', async () => {
      const changes = await list(
        condominiumA.admin,
        cameraQuery('&kind=changes'),
      );
      const gate = await list(condominiumA.admin, cameraQuery('&kind=gate'));
      const privacy = await list(
        condominiumA.admin,
        cameraQuery('&kind=privacy'),
      );
      const sessions = await list(condominiumA.admin, 'kind=sessions');

      expect(rows(changes).length).toBeGreaterThanOrEqual(1);
      expect(rows(gate)).toHaveLength(0);
      expect(rows(privacy)).toHaveLength(0);
      for (const row of rows(sessions)) {
        expect([
          'LOGIN',
          'LOGOUT',
          'LOGIN_FAILED',
          'PASSWORD_CHANGE',
          'PASSWORD_RESET',
          'ACCOUNT_CONFIRM',
        ]).toContain(row.action);
      }
    });

    it('búsqueda sin distinguir mayúsculas por rótulo', async () => {
      const found = await list(
        condominiumA.admin,
        `search=${encodeURIComponent(nameA.toLowerCase())}`,
      );

      expect(rows(found).some((row) => row.entityId === cameraA.id)).toBe(true);
    });

    it('los comodines se buscan literales: "%" solo trae filas que contienen un "%", no todas', async () => {
      // No depende de lo que haya en el condominio: cada fila devuelta debe
      // contener un "%" literal en alguno de los cuatro campos que se buscan.
      // Si el "%" se interpretara como comodín, volvería TODA la bitácora
      // (que incluye las filas de la cámara, sin "%" en ningún campo).
      const wildcard = await list(condominiumA.admin, 'search=%25&limit=200');
      const all = await list(condominiumA.admin, 'limit=200');
      const searched = (row: JsonObject): string =>
        [
          row.description,
          row.entityLabel,
          (row.user as JsonObject | null)?.name,
          (row.user as JsonObject | null)?.email,
        ]
          .filter((value): value is string => typeof value === 'string')
          .join(' ');

      expect(rows(all).length).toBeGreaterThan(0);
      for (const row of rows(wildcard)) {
        expect(searched(row)).toContain('%');
      }
      expect(rows(wildcard).length).toBeLessThan(rows(all).length);
    });

    it('"_" tampoco es comodín: buscar un "_" no devuelve todas las filas', async () => {
      const underscore = await list(condominiumA.admin, 'search=_&limit=200');

      for (const row of rows(underscore)) {
        expect(
          [
            row.description,
            row.entityLabel,
            (row.user as JsonObject | null)?.email,
          ]
            .filter((value): value is string => typeof value === 'string')
            .join(' '),
        ).toContain('_');
      }
    });

    it('endDate sin startDate se aplica; un rango pasado no trae filas de hoy', async () => {
      const past = await list(
        condominiumA.admin,
        cameraQuery('&endDate=2000-01-01T00:00:00.000Z'),
      );
      const future = await list(
        condominiumA.admin,
        cameraQuery('&endDate=2999-01-01T00:00:00.000Z'),
      );

      expect(rows(past)).toHaveLength(0);
      expect(rows(future).length).toBeGreaterThanOrEqual(1);
    });

    it('validación: limit > 200, includeReads inválido y page en stats -> 400', async () => {
      const http = condominiumA.admin.http;

      expect((await http.get(`${API}/audit?limit=201`)).status).toBe(400);
      expect((await http.get(`${API}/audit?includeReads=quizas`)).status).toBe(
        400,
      );
      expect((await http.get(`${API}/audit/stats?page=1`)).status).toBe(400);
      expect((await http.get(`${API}/audit/no-es-uuid`)).status).toBe(400);
      expect((await http.get(`${API}/audit?limit=200`)).status).toBe(200);
    });
  });

  describe('estadísticas y personas', () => {
    it('totalLogs coincide con meta.total de la lista con los mismos filtros', async () => {
      const query = cameraQuery('&kind=changes');
      const page = await list(condominiumA.admin, query);
      const stats = await condominiumA.admin.http.get(
        `${API}/audit/stats?${query}`,
      );

      expect(stats.status).toBe(200);
      expect(asObject(stats.json, 'stats').totalLogs).toBe(
        objectAt(page, 'meta', 'bitácora').total,
      );
      expect(asObject(stats.json, 'stats').failedLogins).toBeNull();
      expect(Number(asObject(stats.json, 'stats').people)).toBeGreaterThan(0);
      expect(Array.isArray(asObject(stats.json, 'stats').topUsers)).toBe(true);
    });

    it('el super administrador recibe failedLogins numérico y el condominio de cada fila', async () => {
      const stats = await scenario.superAdmin.http.get(`${API}/audit/stats`);
      const page = await list(
        scenario.superAdmin,
        cameraQuery(`&organizationId=${condominiumA.id}`),
      );

      expect(typeof asObject(stats.json, 'stats').failedLogins).toBe('number');
      expect(rows(page).length).toBeGreaterThanOrEqual(1);
      expect(objectAt(rows(page)[0], 'organization', 'fila')).toEqual({
        id: condominiumA.id,
        name: condominiumA.name,
      });
    });

    it('people: los actores con actividad del condominio, solo id y nombre', async () => {
      const response = await condominiumA.admin.http.get(`${API}/audit/people`);

      expect(response.status).toBe(200);
      const people = (response.json as unknown[]).map((person) =>
        asObject(person, 'persona'),
      );
      expect(people.map((person) => person.id)).toContain(
        condominiumA.admin.id,
      );
      for (const person of people) {
        expect(Object.keys(person).sort()).toEqual(['id', 'name']);
      }
    });

    it('catalog: marca qué acciones tienen emisor', async () => {
      const response = await condominiumA.admin.http.get(
        `${API}/audit/catalog`,
      );
      const actions = arrayAt(response.json, 'actions', 'catálogo').map(
        (entry) => asObject(entry, 'acción'),
      );

      expect(response.status).toBe(200);
      expect(actions.find((entry) => entry.action === 'UPDATE')?.emitted).toBe(
        true,
      );
      expect(
        actions.find((entry) => entry.action === 'VEHICLE_REGISTER')?.emitted,
      ).toBe(false);
    });
  });

  describe('IP: enmascarada para el Administrador, completa para el super administrador', () => {
    it('metadata.ip sale como 198.•••.•••.N para el Administrador y entera para el super administrador', async () => {
      const ip = condominiumA.admin.http.clientIp;
      const lastOctet = ip.split('.').pop();
      const asAdmin = await list(condominiumA.admin, cameraQuery());
      const asSuper = await list(
        scenario.superAdmin,
        cameraQuery(`&organizationId=${condominiumA.id}`),
      );

      const adminIps = rows(asAdmin)
        .map((row) => objectAt(row, 'metadata', 'fila').ip)
        .filter((value): value is string => typeof value === 'string');
      const superIps = rows(asSuper)
        .map((row) => objectAt(row, 'metadata', 'fila').ip)
        .filter((value): value is string => typeof value === 'string');

      expect(adminIps.length).toBeGreaterThan(0);
      for (const masked of adminIps) {
        expect(masked).toMatch(/^\d{1,3}\.•••\.•••\.\d{1,3}$/);
        expect(masked).not.toBe(ip);
      }
      expect(adminIps).toContain(`198.•••.•••.${lastOctet}`);
      expect(superIps).toContain(ip);
      expect(JSON.stringify(asAdmin)).not.toContain(ip);
    });

    it('detalle e historial de la entidad también la enmascaran', async () => {
      const ip = condominiumA.admin.http.clientIp;
      const page = await list(condominiumA.admin, cameraQuery());
      const id = stringAt(rows(page)[0], 'id', 'fila');

      const detail = await condominiumA.admin.http.get(`${API}/audit/${id}`);
      const history = await condominiumA.admin.http.get(
        `${API}/audit/entity/Camera/${cameraA.id}`,
      );

      expect(detail.status).toBe(200);
      expect(JSON.stringify(detail.json)).not.toContain(ip);
      expect(history.status).toBe(200);
      expect(JSON.stringify(history.json)).not.toContain(ip);
    });
  });

  describe('roles: oldValue y newValue con la misma forma', () => {
    const SHAPE = ['description', 'id', 'name', 'permissions'];
    const tag = uniqueSuffix().slice(-6);

    async function permissionIds(
      names: string[],
    ): Promise<Map<string, string>> {
      const available = arrayAt(
        ensureStatus(
          await scenario.superAdmin.http.get(
            `${API}/roles/permissions/available`,
          ),
          [200],
          'permisos',
        ),
        'json',
        'permisos',
      );
      return new Map(
        available
          .map((permission) => asObject(permission, 'permiso'))
          .filter((permission) => names.includes(String(permission.name)))
          .map((permission) => [
            stringAt(permission, 'name', 'permiso'),
            stringAt(permission, 'id', 'permiso'),
          ]),
      );
    }

    it('PATCH, PUT de permisos, DELETE y restaurar guardan el rol como { id, name, description, permissions: nombres }', async () => {
      const ids = await permissionIds(['visits.read', 'cameras.read']);
      const http = scenario.superAdmin.http;
      const created = ensureStatus(
        await http.post(`${API}/roles`, {
          name: `Auditado ${tag}`,
          description: 'Rol para la auditoría',
          permissionIds: [ids.get('visits.read')],
        }),
        [201],
        'crear el rol',
      );
      const roleId = stringAt(created.json, 'id', 'rol');
      ensureStatus(
        await http.patch(`${API}/roles/${roleId}`, {
          description: 'Rol editado',
          permissionIds: [ids.get('cameras.read')],
        }),
        [200],
        'editar el rol',
      );
      ensureStatus(
        await http.request({
          method: 'PUT',
          path: `${API}/roles/${roleId}/permissions`,
          body: {
            permissionIds: [ids.get('visits.read'), ids.get('cameras.read')],
          },
        }),
        [200],
        'cambiar los permisos',
      );
      ensureStatus(
        await http.delete(`${API}/roles/${roleId}`),
        [200],
        'borrar',
      );
      ensureStatus(
        await http.post(`${API}/roles/${roleId}/restore`),
        [201],
        'restaurar',
      );

      const page = await eventually(
        () =>
          list(
            scenario.superAdmin,
            `entityType=Role&entityId=${roleId}&limit=100`,
          ),
        (value) => rows(value).length >= 5,
        'las cinco filas del rol (crear, editar, permisos, eliminar, restaurar)',
      );
      const byDescription = (description: string): JsonObject => {
        const row = rows(page).find(
          (entry) => entry.description === description,
        );
        if (!row) throw new Error(`sin fila "${description}"`);
        return row;
      };

      const patch = byDescription('Información de rol actualizada');
      expect(Object.keys(objectAt(patch, 'oldValue', 'PATCH')).sort()).toEqual(
        SHAPE,
      );
      expect(Object.keys(objectAt(patch, 'newValue', 'PATCH')).sort()).toEqual(
        SHAPE,
      );
      expect(objectAt(patch, 'oldValue', 'PATCH').permissions).toEqual([
        'visits.read',
      ]);
      expect(objectAt(patch, 'newValue', 'PATCH').permissions).toEqual([
        'cameras.read',
      ]);
      expect(objectAt(patch, 'newValue', 'PATCH').description).toBe(
        'Rol editado',
      );
      expect(patch.entityLabel).toBe(`Auditado ${tag}`);

      const grant = byDescription('Permisos de rol actualizados');
      expect(objectAt(grant, 'oldValue', 'PUT').permissions).toEqual([
        'cameras.read',
      ]);
      expect(objectAt(grant, 'newValue', 'PUT').permissions).toEqual([
        'cameras.read',
        'visits.read',
      ]);
      expect(Object.keys(objectAt(grant, 'newValue', 'PUT')).sort()).toEqual(
        SHAPE,
      );

      const removed = byDescription('Rol eliminado (borrado lógico)');
      expect(
        Object.keys(objectAt(removed, 'oldValue', 'DELETE')).sort(),
      ).toEqual(SHAPE);
      expect(removed.newValue ?? null).toBeNull();

      const restored = byDescription('Rol restaurado');
      expect(
        Object.keys(objectAt(restored, 'oldValue', 'restaurar')).sort(),
      ).toEqual(SHAPE);
      expect(
        Object.keys(objectAt(restored, 'newValue', 'restaurar')).sort(),
      ).toEqual(SHAPE);
      expect(objectAt(restored, 'oldValue', 'restaurar').permissions).toEqual(
        objectAt(restored, 'newValue', 'restaurar').permissions,
      );
    });
  });

  describe('lecturas dirigidas: la búsqueda en el historial de accesos deja rastro', () => {
    const SEARCH_DESCRIPTION = 'Búsqueda en el historial de accesos';
    // Patente distinta en cada corrida: la fila se identifica por su rótulo enmascarado.
    const raw = uniqueSuffix()
      .replace(/[^a-z0-9]/gi, '')
      .toUpperCase();
    const plate = `QZ${raw.slice(-4)}`;
    const masked = `${plate.slice(0, 2)}${'*'.repeat(plate.length - 4)}${plate.slice(-2)}`;

    const searchRows = async (label: string): Promise<JsonObject[]> =>
      rows(
        await list(
          condominiumA.admin,
          `action=READ&search=${encodeURIComponent(SEARCH_DESCRIPTION)}&limit=200`,
        ),
      ).filter((row) => row.entityLabel === label);

    it('el sondeo sin término no se audita; con término queda UNA fila con la patente enmascarada y no se repite', async () => {
      const http = condominiumA.admin.http;
      const before = rows(
        await list(
          condominiumA.admin,
          `action=READ&search=${encodeURIComponent(SEARCH_DESCRIPTION)}&limit=200`,
        ),
      ).length;

      // Sondeo (sin search): no deja fila.
      for (let i = 0; i < 3; i += 1) {
        ensureStatus(
          await http.get(`${API}/detections/plates/attempts?limit=5`),
          [200],
          'sondeo',
        );
      }
      // La misma búsqueda, varias veces (el sondeo de 15 s la repite).
      for (let i = 0; i < 3; i += 1) {
        ensureStatus(
          await http.get(
            `${API}/detections/plates/attempts?search=${plate.toLowerCase()}`,
          ),
          [200],
          'búsqueda',
        );
      }
      // Otra búsqueda distinta: sí deja su propia fila.
      const otherPlate = `QY${raw.slice(-4)}`;
      ensureStatus(
        await http.get(
          `${API}/detections/plates/attempts?search=${otherPlate}`,
        ),
        [200],
        'otra búsqueda',
      );

      const first = await eventually(
        () => searchRows(masked),
        (found) => found.length >= 1,
        'fila de la búsqueda',
      );
      const second = await eventually(
        () =>
          searchRows(
            `${otherPlate.slice(0, 2)}${'*'.repeat(otherPlate.length - 4)}${otherPlate.slice(-2)}`,
          ),
        (found) => found.length >= 1,
        'fila de la otra búsqueda',
      );
      // Ya están ambas escritas: la repetida sigue siendo una sola.
      expect(await searchRows(masked)).toHaveLength(1);
      expect(second).toHaveLength(1);

      const row = first[0];
      expect(row.action).toBe('READ');
      expect(row.description).toBe(SEARCH_DESCRIPTION);
      expect(row.entityLabel).toBe(masked);
      const metadata = objectAt(row, 'metadata', 'fila');
      expect(metadata.endpoint).toBe('/detections/plates/attempts');
      expect(JSON.stringify(row)).not.toContain(plate);
      expect(JSON.stringify(row)).not.toContain(plate.toLowerCase());

      // Solo las dos búsquedas: el sondeo sin término no sumó filas.
      const after = rows(
        await list(
          condominiumA.admin,
          `action=READ&search=${encodeURIComponent(SEARCH_DESCRIPTION)}&limit=200`,
        ),
      ).length;
      expect(after - before).toBe(2);
    });
  });

  describe('exportación de tiempos de respuesta', () => {
    it('devuelve la patente enmascarada y queda en la auditoría con el rango', async () => {
      const to = new Date();
      const from = new Date(to.getTime() - 60 * 60 * 1000);
      const query = `from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`;

      const response = ensureStatus(
        await condominiumA.admin.http.get(
          `${API}/dashboard/metrics/response-time/detailed?${query}`,
        ),
        [200],
        'exportar',
      );

      const body = asObject(response.json, 'exportación');
      expect(Array.isArray(body.rows)).toBe(true);
      expect(body).toHaveProperty('total');
      expect(body).toHaveProperty('truncated');
      for (const row of arrayAt(body, 'rows', 'exportación')) {
        const entry = asObject(row, 'fila');
        expect(entry).toHaveProperty('plateMasked');
        expect(entry).not.toHaveProperty('plate');
        expect(entry).not.toHaveProperty('attemptCreatedAt');
        expect(entry).toHaveProperty('decidedAt');
      }

      const page = await eventually(
        () => list(condominiumA.admin, 'action=DATA_EXPORT&module=DETECTIONS'),
        (value) => rows(value).length >= 1,
        'fila de la exportación',
      );
      const row = rows(page)[0];
      expect(row.description).toBe('Exportación de tiempos de respuesta');
      expect(objectAt(row, 'newValue', 'fila')).toMatchObject({
        rowCount: arrayAt(body, 'rows', 'exportación').length,
      });
      expect(
        objectAt(objectAt(row, 'newValue', 'fila'), 'range', 'fila'),
      ).toHaveProperty('from');
      expect(String(objectAt(row, 'metadata', 'fila').endpoint)).toContain(
        'from=',
      );
    });
  });

  describe('alcance por condominio', () => {
    it('B no ve las filas de A, ni con el filtro organizationId', async () => {
      const own = await list(condominiumB.admin, cameraQuery());
      const forced = await list(
        condominiumB.admin,
        cameraQuery(`&organizationId=${condominiumA.id}`),
      );
      const history = await condominiumB.admin.http.get(
        `${API}/audit/entity/Camera/${cameraA.id}`,
      );

      expect(rows(own)).toHaveLength(0);
      expect(rows(forced)).toHaveLength(0);
      expect(arrayAt(history.json, 'data', 'historial')).toHaveLength(0);
    });

    it('un residente sin audit.read recibe 403', async () => {
      const response = await resident.http.get(`${API}/audit`);

      expect(response.status).toBe(403);
    });
  });

  describe('registros técnicos (/logs)', () => {
    it('solo el super administrador: { data, meta } y tope de 200', async () => {
      const ok = await scenario.superAdmin.http.get(`${API}/logs?limit=5`);
      const tooMany = await scenario.superAdmin.http.get(
        `${API}/logs?limit=201`,
      );
      const denied = await condominiumA.admin.http.get(`${API}/logs`);

      expect(ok.status).toBe(200);
      expect(Array.isArray(asObject(ok.json, 'logs').data)).toBe(true);
      expect(Object.keys(objectAt(ok.json, 'meta', 'logs')).sort()).toEqual([
        'limit',
        'page',
        'total',
        'totalPages',
      ]);
      expect(tooMany.status).toBe(400);
      expect(denied.status).toBe(403);
    });

    it('level acepta una lista separada por comas (ERROR,FATAL), un solo valor, y rechaza valores fuera del enum', async () => {
      const many = await scenario.superAdmin.http.get(
        `${API}/logs?level=ERROR,FATAL&limit=50`,
      );
      const one = await scenario.superAdmin.http.get(
        `${API}/logs?level=ERROR&limit=50`,
      );

      expect(many.status).toBe(200);
      expect(one.status).toBe(200);
      for (const row of arrayAt(many.json, 'data', 'logs')) {
        expect(['ERROR', 'FATAL']).toContain(asObject(row, 'fila').level);
      }
      for (const row of arrayAt(one.json, 'data', 'logs')) {
        expect(asObject(row, 'fila').level).toBe('ERROR');
      }
      expect(
        (await scenario.superAdmin.http.get(`${API}/logs?level=ERROR,NOPE`))
          .status,
      ).toBe(400);
      expect(
        (await scenario.superAdmin.http.get(`${API}/logs?level=ERROR,ERROR`))
          .status,
      ).toBe(400);
    });

    it('stats: respeta el rango y trae topErrors y mediana', async () => {
      const response = await scenario.superAdmin.http.get(
        `${API}/logs/stats?startDate=2000-01-01T00:00:00.000Z&endDate=2000-01-02T00:00:00.000Z`,
      );
      const full = await scenario.superAdmin.http.get(`${API}/logs/stats`);

      expect(response.status).toBe(200);
      expect(asObject(response.json, 'stats').totalLogs).toBe(0);
      expect(asObject(response.json, 'stats').topErrors).toEqual([]);
      expect(typeof asObject(full.json, 'stats').medianResponseTime).toBe(
        'number',
      );
      expect(Array.isArray(asObject(full.json, 'stats').topErrors)).toBe(true);
    });

    it('detalle: 404 si no existe, 400 si el id no es UUID, 403 para el Administrador', async () => {
      const missing = await scenario.superAdmin.http.get(
        `${API}/logs/11111111-1111-4111-8111-111111111111`,
      );
      const invalid = await scenario.superAdmin.http.get(`${API}/logs/abc`);
      const denied = await condominiumA.admin.http.get(
        `${API}/logs/11111111-1111-4111-8111-111111111111`,
      );

      expect(missing.status).toBe(404);
      expect(invalid.status).toBe(400);
      expect(denied.status).toBe(403);
    });
  });
});
