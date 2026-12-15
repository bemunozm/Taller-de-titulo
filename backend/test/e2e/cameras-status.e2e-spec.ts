import { Client } from 'pg';
import { asObject, ensureStatus, stringAt } from './support/json';
import {
  API,
  E2eScenario,
  type E2eActor,
  type E2eCamera,
  type E2eCondominium,
} from './support/scenario';

/**
 * Estado de las cámaras, permiso de análisis, roles obligatorios y auditoría
 * de la credencial (rediseño de Configuración › Cámaras, etapa 1).
 *
 * La app de prueba corre SIN MediaMTX ni manager LPR (`e2e-env`): es justo el
 * escenario "ningún servicio disponible", y el estado debe responder 200 con
 * lo que no pudo consultar marcado como `down`/`disabled`/`null`.
 */
describe('Cámaras: estado, permiso de análisis y roles (e2e)', () => {
  let scenario: E2eScenario;
  let condominiumA: E2eCondominium;
  let condominiumB: E2eCondominium;
  let cameraA: E2eCamera;
  let cameraB: E2eCamera;
  /** Cámara con Patentes apagado, para probar el permiso de análisis. */
  let cameraNoLpr: E2eCamera;
  let resident: E2eActor;
  /** Administra cámaras (read/create/update) pero NO tiene `cameras.enable-ia`. */
  let operator: E2eActor;
  let adminRoleId: string;

  beforeAll(async () => {
    scenario = await E2eScenario.start();
    condominiumA = await scenario.createCondominium('Estado A');
    condominiumB = await scenario.createCondominium('Estado B');
    adminRoleId = await scenario.roleId('Administrador');
    cameraA = await scenario.createCamera(condominiumA.admin, 'EstadoA');
    cameraB = await scenario.createCamera(condominiumB.admin, 'EstadoB');
    cameraNoLpr = await scenario.createCamera(condominiumA.admin, 'SinLpr', {
      enableLpr: false,
    });
    const household = await scenario.createHousehold(
      condominiumA.admin,
      'Estado',
    );
    resident = await scenario.createMember(condominiumA.admin, {
      label: 'Residente Estado',
      roles: ['Residente'],
      familyId: household.familyId,
    });
    const operatorRoleId = await scenario.createRole('Operador de cámaras', [
      'cameras.read',
      'cameras.create',
      'cameras.update',
    ]);
    operator = await scenario.createMember(condominiumA.admin, {
      label: 'Operador cámaras',
      roles: [],
      extraRoleIds: [operatorRoleId],
    });
  });

  function newCameraBody(
    label: string,
    extra: Record<string, unknown> = {},
  ): Record<string, unknown> {
    return {
      name: `Cámara ${label} ${Date.now()}`,
      location: 'Acceso',
      sourceUrl: 'rtsp://e2e:clave-secreta@192.0.2.20:554/stream1',
      active: true,
      roleIds: [adminRoleId],
      ...extra,
    };
  }

  function cameraEntries(json: unknown): Array<Record<string, unknown>> {
    const cameras = asObject(json, 'estado').cameras;
    if (!Array.isArray(cameras)) throw new Error('falta cameras');
    return cameras.map((camera) => asObject(camera, 'cámara'));
  }

  describe('GET /cameras/status', () => {
    it('sin MediaMTX ni manager responde 200 con el contrato completo (nada se cae)', async () => {
      const response = await condominiumA.admin.http.get(
        `${API}/cameras/status`,
      );

      expect(response.status).toBe(200);
      const body = asObject(response.json, 'estado');
      expect(body.system).toEqual({
        video: 'down',
        plates: 'disabled',
        guardian: 'disabled',
        platesStopped: 0,
        guardianStopped: 0,
      });
      const own = cameraEntries(response.json).find(
        (camera) => camera.id === cameraA.id,
      );
      expect(own).toEqual({
        id: cameraA.id,
        state: 'idle',
        video: { registered: false, ready: null },
        plates: { enabled: true, worker: null },
        guardian: { enabled: false, worker: null },
      });
    });

    it('alcance por condominio: A no ve la cámara de B (y viceversa); el super-admin ve ambas', async () => {
      const fromA = await condominiumA.admin.http.get(`${API}/cameras/status`);
      const fromB = await condominiumB.admin.http.get(`${API}/cameras/status`);
      const fromSuper = await scenario.superAdmin.http.get(
        `${API}/cameras/status`,
      );

      const idsA = cameraEntries(fromA.json).map((camera) => camera.id);
      const idsB = cameraEntries(fromB.json).map((camera) => camera.id);
      const idsSuper = cameraEntries(fromSuper.json).map((camera) => camera.id);
      expect(idsA).toContain(cameraA.id);
      expect(idsA).not.toContain(cameraB.id);
      expect(idsB).toContain(cameraB.id);
      expect(idsB).not.toContain(cameraA.id);
      expect(idsSuper).toEqual(
        expect.arrayContaining([cameraA.id, cameraB.id]),
      );
    });

    it('exige cameras.update: un Residente recibe 403 y sin sesión 401', async () => {
      const forbidden = await resident.http.get(`${API}/cameras/status`);
      const anonymous = await scenario.newClient().get(`${API}/cameras/status`);

      expect(forbidden.status).toBe(403);
      expect(anonymous.status).toBe(401);
    });

    it('no expone infraestructura ni la URL de origen', async () => {
      const response = await condominiumA.admin.http.get(
        `${API}/cameras/status`,
      );

      expect(response.text).not.toMatch(
        /hosts|pid|logPath|rtsp:|clave-|192\.0\.2\./,
      );
    });

    it('una cámara desactivada sale disabled y una con análisis encendido sin manager no se marca degradada', async () => {
      const created = ensureStatus(
        await condominiumA.admin.http.post(
          `${API}/cameras`,
          newCameraBody('Estado2', { enableLpr: true }),
        ),
        [201],
        'crear una cámara con patentes',
      );
      const id = stringAt(created.json, 'id', 'cámara');
      ensureStatus(
        await condominiumA.admin.http.patch(`${API}/cameras/${id}`, {
          active: false,
        }),
        [200],
        'desactivar la cámara',
      );

      const response = await condominiumA.admin.http.get(
        `${API}/cameras/status`,
      );
      const camera = cameraEntries(response.json).find((c) => c.id === id);

      expect(camera?.state).toBe('disabled');
      expect(camera?.plates).toEqual({ enabled: true, worker: null });
    });
  });

  describe('permiso de análisis (cameras.enable-ia)', () => {
    it('crear con patentes o Guardián encendidos sin el permiso -> 403 con mensaje claro y sin crear la cámara', async () => {
      const name = `Sin permiso ${Date.now()}`;
      const lpr = await operator.http.post(
        `${API}/cameras`,
        newCameraBody('x', { name, enableLpr: true }),
      );
      const guardian = await operator.http.post(
        `${API}/cameras`,
        newCameraBody('x', { name, enableGuardian: true }),
      );

      expect(lpr.status).toBe(403);
      expect(guardian.status).toBe(403);
      expect(stringAt(lpr.json, 'message', 'error')).toContain(
        'No tienes permiso',
      );
      const list = await condominiumA.admin.http.get(`${API}/cameras`);
      expect(list.text).not.toContain(name);
    });

    it('crear con enableLpr:false o sin los flags sí funciona sin el permiso', async () => {
      const explicit = await operator.http.post(
        `${API}/cameras`,
        newCameraBody('off', { enableLpr: false, enableGuardian: false }),
      );
      const omitted = await operator.http.post(
        `${API}/cameras`,
        newCameraBody('omit'),
      );

      expect(explicit.status).toBe(201);
      expect(omitted.status).toBe(201);
    });

    it('editar: cambiar un flag -> 403; el mismo valor o editar otros campos -> 200; con el permiso -> 200', async () => {
      const denied = await operator.http.patch(
        `${API}/cameras/${cameraNoLpr.id}`,
        {
          enableLpr: true,
        },
      );
      const sameValue = await operator.http.patch(
        `${API}/cameras/${cameraNoLpr.id}`,
        { enableLpr: false, location: 'Acceso norte' },
      );
      const allowed = await condominiumA.admin.http.patch(
        `${API}/cameras/${cameraNoLpr.id}`,
        { enableLpr: true },
      );

      expect(denied.status).toBe(403);
      expect(sameValue.status).toBe(200);
      expect(allowed.status).toBe(200);
      expect(asObject(allowed.json, 'cámara').enableLpr).toBe(true);
    });
  });

  describe('activar y desactivar', () => {
    it('desactivar pide solo cameras.update; reactivar con análisis encendido exige además cameras.enable-ia (403)', async () => {
      const camera = await scenario.createCamera(
        condominiumA.admin,
        'Reactivar',
      );
      const path = `${API}/cameras/${camera.id}`;

      const off = await operator.http.patch(path, { active: false });
      const deniedOn = await operator.http.patch(path, { active: true });
      const allowedOn = await condominiumA.admin.http.patch(path, {
        active: true,
      });

      expect(off.status).toBe(200);
      expect(deniedOn.status).toBe(403);
      expect(stringAt(deniedOn.json, 'message', 'error')).toContain(
        'Reactivar esta cámara',
      );
      expect(allowedOn.status).toBe(200);
    });

    it('POST :id/register de una cámara desactivada responde 200 con registered:false y el motivo', async () => {
      const camera = await scenario.createCamera(
        condominiumA.admin,
        'Registrar',
      );
      const path = `${API}/cameras/${camera.id}`;
      await condominiumA.admin.http.patch(path, { active: false });

      const response = await condominiumA.admin.http.post(
        `${path}/register`,
        {},
      );

      expect(response.status).toBe(201);
      expect(response.json).toEqual({
        registered: false,
        reason: 'La cámara está desactivada. Actívala para reconectarla.',
      });
    });
  });

  describe('roles: una cámara no puede quedar sin roles', () => {
    it('crear sin roleIds o con [] -> 400', async () => {
      const without = newCameraBody('norol');
      delete without.roleIds;

      const missing = await condominiumA.admin.http.post(
        `${API}/cameras`,
        without,
      );
      const empty = await condominiumA.admin.http.post(
        `${API}/cameras`,
        newCameraBody('norol2', { roleIds: [] }),
      );

      expect(missing.status).toBe(400);
      expect(empty.status).toBe(400);
      expect(empty.text).toContain('al menos un rol');
    });

    it('editar con roleIds vacío -> 400; sin roleIds -> 200 y conserva los roles', async () => {
      const emptied = await condominiumA.admin.http.patch(
        `${API}/cameras/${cameraA.id}`,
        { roleIds: [] },
      );
      const untouched = await condominiumA.admin.http.patch(
        `${API}/cameras/${cameraA.id}`,
        { location: 'Otra' },
      );

      expect(emptied.status).toBe(400);
      expect(untouched.status).toBe(200);
      const roles = asObject(untouched.json, 'cámara').roles;
      expect(Array.isArray(roles) && roles.length).toBeGreaterThan(0);
    });
  });

  describe('GET /cameras: nombre del condominio para el super-admin', () => {
    it('el super-admin recibe organizationName; el admin del condominio no', async () => {
      const fromSuper = await scenario.superAdmin.http.get(`${API}/cameras`);
      const fromAdmin = await condominiumA.admin.http.get(`${API}/cameras`);

      const own = (fromSuper.json as unknown[])
        .map((camera) => asObject(camera, 'cámara'))
        .find((camera) => camera.id === cameraA.id);
      expect(own?.organizationName).toBe(condominiumA.name);
      expect(fromAdmin.text).not.toContain('organizationName');
      // lprSettings viaja a quien edita (cameras.update).
      expect(fromAdmin.text).toContain('lprSettings');
    });
  });

  describe('GET /cameras/:id/source: auditoría de la credencial', () => {
    async function readAudits(cameraId: string): Promise<string[]> {
      const client = new Client({
        ...scenario.state.database,
        connectionTimeoutMillis: 10_000,
      });
      await client.connect();
      try {
        const deadline = Date.now() + 8_000;
        for (;;) {
          const { rows } = await client.query<{ row: string }>(
            `SELECT row_to_json(a)::text AS row FROM audit_logs a
              WHERE a."entityType" = 'Camera' AND a."entityId" = $1
                AND a.action = 'READ'`,
            [cameraId],
          );
          if (rows.length > 0 || Date.now() > deadline) {
            return rows.map((row) => row.row);
          }
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
      } finally {
        await client.end();
      }
    }

    it('devuelve la URL a quien edita, deja un registro READ y la URL NO queda en audit_logs', async () => {
      const response = await condominiumA.admin.http.get(
        `${API}/cameras/${cameraA.id}/source`,
      );
      expect(response.status).toBe(200);
      expect(stringAt(response.json, 'sourceUrl', 'source')).toBe(
        cameraA.sourceUrl,
      );

      const audits = await readAudits(cameraA.id);
      expect(audits.length).toBeGreaterThan(0);
      for (const row of audits) {
        expect(row).not.toContain('clave-');
        expect(row).not.toContain('rtsp:');
      }
    });
  });
});
