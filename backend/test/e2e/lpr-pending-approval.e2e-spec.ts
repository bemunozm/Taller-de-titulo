import { Client } from 'pg';
import type { E2eHttpClient } from './support/http-client';
import {
  asObject,
  ensureStatus,
  isJsonObject,
  stringAt,
  type JsonObject,
} from './support/json';
import {
  API,
  E2eScenario,
  type E2eActor,
  type E2eCamera,
  type E2eCondominium,
} from './support/scenario';
import { randomPlate } from './support/test-data';

/**
 * `PATCH /detections/pending/:id/respond` de un intento LPR pendiente contra
 * la app compilada y una BD real: aprobar, rechazar, doble respuesta, vencido,
 * permisos y aislamiento por condominio.
 *
 * No hay un módulo físico conectado en el e2e: aprobar deja el paso
 * "Permitido" con `gate: { opened: false, modules: 0 }` y la orden de
 * apertura queda auditada como no entregada (`source: lpr-approval`).
 */
describe('PATCH /detections/pending/:id/respond - intento LPR (e2e)', () => {
  let scenario: E2eScenario;
  let condominium: E2eCondominium;
  let other: E2eCondominium;
  let resident: E2eActor;
  let camera: E2eCamera;
  let lpr: E2eHttpClient;

  beforeAll(async () => {
    scenario = await E2eScenario.start();
    condominium = await scenario.createCondominium('Aprobacion LPR');
    other = await scenario.createCondominium('Aprobacion LPR ajeno');
    const household = await scenario.createHousehold(
      condominium.admin,
      'aprobacion',
    );
    resident = await scenario.createMember(condominium.admin, {
      label: 'Residente aprobacion',
      roles: ['Residente'],
      familyId: household.familyId,
    });
    camera = await scenario.createCamera(condominium.admin, 'Aprobacion');
    lpr = scenario.lprClient(
      await scenario.createServiceApiKey(condominium.admin),
    );
  });

  /** Ingesta una patente desconocida y devuelve el id de su intento Pendiente. */
  async function createPending(): Promise<{
    attemptId: string;
    plate: string;
  }> {
    const plate = randomPlate();
    const response = ensureStatus(
      await lpr.post(`${API}/detections/plates`, {
        cameraId: camera.id,
        plate,
        plate_raw: plate,
        det_confidence: 0.97,
        ocr_confidence: 0.95,
        detectionTimestamp: Date.now(),
      }),
      [200, 201],
      'ingestar una patente desconocida',
    );
    const body = asObject(response.json, 'ingesta');
    expect(body.requiresApproval).toBe(true);
    const attempt = asObject(body.attempt, 'ingesta.attempt');
    expect(attempt.decision).toBe('Pendiente');
    return { attemptId: stringAt(attempt, 'id', 'intento'), plate };
  }

  function respond(
    actor: E2eActor,
    attemptId: string,
    decision: 'approved' | 'denied',
  ) {
    return actor.http.patch(`${API}/detections/pending/${attemptId}/respond`, {
      decision,
    });
  }

  async function withDb<T>(run: (client: Client) => Promise<T>): Promise<T> {
    const client = new Client({
      ...scenario.state.database,
      connectionTimeoutMillis: 10_000,
    });
    await client.connect();
    try {
      return await run(client);
    } finally {
      await client.end();
    }
  }

  /** Auditorías de apertura física del intento (se escriben en segundo plano). */
  async function openAudits(attemptId: string): Promise<JsonObject[]> {
    const deadline = Date.now() + 8_000;
    for (;;) {
      const rows = await withDb(async (client) => {
        const result = await client.query<{ newValue: JsonObject }>(
          `SELECT "newValue" FROM audit_logs
            WHERE "entityType" = 'DoorOpenCommand'
              AND "newValue"->>'attemptId' = $1`,
          [attemptId],
        );
        return result.rows.map((row) => row.newValue);
      });
      if (rows.length > 0 || Date.now() > deadline) return rows;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  async function attemptDecision(attemptId: string): Promise<string> {
    const response = ensureStatus(
      await condominium.admin.http.get(
        `${API}/detections/plates/attempts/${attemptId}`,
      ),
      [200],
      'leer el intento',
    );
    return stringAt(response.json, 'decision', 'intento');
  }

  it('aprobar: Permitido, gate sin módulos y la orden de apertura queda auditada como no entregada', async () => {
    const { attemptId } = await createPending();

    const response = await respond(condominium.admin, attemptId, 'approved');

    expect(response.status).toBe(200);
    const body = asObject(response.json, 'respond');
    expect(body.decision).toBe('approved');
    // No gate-safety zone in this condominium: the status travels along, the opening is unaffected.
    expect(body.gate).toEqual({ opened: false, modules: 0, gateSafety: 'not-configured' });
    const attempt = asObject(body.attempt, 'respond.attempt');
    expect(attempt.decision).toBe('Permitido');
    expect(attempt.method).toBe('Manual - Conserje');
    expect(await attemptDecision(attemptId)).toBe('Permitido');

    const audits = await openAudits(attemptId);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      source: 'lpr-approval',
      accessType: 'vehicular',
      delivered: false,
      modules: 0,
      attemptId,
    });
  });

  it('aprobar sin abrir: Permitido, gate null y ninguna orden de apertura auditada', async () => {
    const { attemptId } = await createPending();

    const response = await condominium.admin.http.patch(
      `${API}/detections/pending/${attemptId}/respond`,
      { decision: 'approved', openGate: false },
    );

    expect(response.status).toBe(200);
    const body = asObject(response.json, 'respond');
    expect(body.decision).toBe('approved');
    expect(body.gate).toBeNull();
    const attempt = asObject(body.attempt, 'respond.attempt');
    expect(attempt.decision).toBe('Permitido');
    expect(String(attempt.reason)).toContain('sin abrir el portón');
    expect(await attemptDecision(attemptId)).toBe('Permitido');
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(await withDb(auditCount(attemptId))).toBe(0);
  });

  it('rechazar: Denegado, gate null y ninguna orden de apertura', async () => {
    const { attemptId } = await createPending();

    const response = await respond(condominium.admin, attemptId, 'denied');

    expect(response.status).toBe(200);
    const body = asObject(response.json, 'respond');
    expect(body.decision).toBe('denied');
    expect(body.gate).toBeNull();
    expect(asObject(body.attempt, 'respond.attempt').decision).toBe('Denegado');
    expect(await attemptDecision(attemptId)).toBe('Denegado');
    // Dar tiempo a una auditoría en segundo plano que no debería existir.
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(await withDb(auditCount(attemptId))).toBe(0);
  });

  function auditCount(attemptId: string) {
    return async (client: Client): Promise<number> => {
      const result = await client.query<{ total: string }>(
        `SELECT count(*)::text AS total FROM audit_logs
          WHERE "entityType" = 'DoorOpenCommand'
            AND "newValue"->>'attemptId' = $1`,
        [attemptId],
      );
      return Number(result.rows[0]?.total ?? '0');
    };
  }

  it('doble respuesta: la segunda recibe 409 y no hay una segunda orden de apertura', async () => {
    const { attemptId } = await createPending();
    ensureStatus(
      await respond(condominium.admin, attemptId, 'approved'),
      [200],
      'primera respuesta',
    );

    const second = await respond(condominium.admin, attemptId, 'approved');

    expect(second.status).toBe(409);
    expect(await openAudits(attemptId)).toHaveLength(1);
  });

  it('dos aprobaciones simultáneas: una gana (200) y la otra recibe 409, con una sola orden', async () => {
    const { attemptId } = await createPending();

    const [first, second] = await Promise.all([
      respond(condominium.admin, attemptId, 'approved'),
      respond(condominium.admin, attemptId, 'approved'),
    ]);

    expect([first.status, second.status].sort()).toEqual([200, 409]);
    expect(await openAudits(attemptId)).toHaveLength(1);
  });

  it('vencido: 400, queda Expirado y no se ordena apertura', async () => {
    const { attemptId } = await createPending();
    await withDb((client) =>
      client.query(
        `UPDATE access_attempts SET "expiresAt" = now() - interval '1 minute' WHERE id = $1`,
        [attemptId],
      ),
    );

    const response = await respond(condominium.admin, attemptId, 'approved');

    expect(response.status).toBe(400);
    expect(await attemptDecision(attemptId)).toBe('Expirado');
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(await withDb(auditCount(attemptId))).toBe(0);
  });

  it('un Pendiente sin expiresAt no se puede responder: 400, queda Expirado y no se ordena apertura', async () => {
    const { attemptId } = await createPending();
    await withDb((client) =>
      client.query(
        `UPDATE access_attempts SET "expiresAt" = NULL WHERE id = $1`,
        [attemptId],
      ),
    );

    const response = await respond(condominium.admin, attemptId, 'approved');

    expect(response.status).toBe(400);
    expect(await attemptDecision(attemptId)).toBe('Expirado');
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(await withDb(auditCount(attemptId))).toBe(0);
  });

  it('la ruta legada POST /detections/plates/attempts ya no crea Pendiente ni Registrado (400)', async () => {
    const { attemptId } = await createPending();
    const detail = ensureStatus(
      await condominium.admin.http.get(
        `${API}/detections/plates/attempts/${attemptId}`,
      ),
      [200],
      'leer el intento',
    );
    const detectionId = stringAt(
      asObject(detail.json, 'intento').detection,
      'id',
      'detection',
    );

    for (const decision of ['Pendiente', 'Registrado']) {
      const response = await lpr.post(`${API}/detections/plates/attempts`, {
        detectionId,
        decision,
      });
      expect(response.status).toBe(400);
    }
  });

  it('un residente (sin detections.approve) recibe 403 y el paso sigue Pendiente', async () => {
    const { attemptId } = await createPending();

    const response = await respond(resident, attemptId, 'approved');

    expect(response.status).toBe(403);
    expect(await attemptDecision(attemptId)).toBe('Pendiente');
    expect(await withDb(auditCount(attemptId))).toBe(0);
  });

  it('el admin de otro condominio recibe 404 y el paso sigue Pendiente', async () => {
    const { attemptId } = await createPending();

    const response = await respond(other.admin, attemptId, 'approved');

    expect(response.status).toBe(404);
    expect(await attemptDecision(attemptId)).toBe('Pendiente');
    expect(await withDb(auditCount(attemptId))).toBe(0);
  });

  it('promoción: pasada iniciada por una cámara de solo registro y promovida por una de acceso -> requestedByCamera es la de acceso', async () => {
    const registerCamera = await scenario.createCamera(
      condominium.admin,
      'Aprobacion registro',
      { lprAction: 'unconfigured' },
    );
    const plate = randomPlate();
    const read = (cameraId: string) =>
      lpr.post(`${API}/detections/plates`, {
        cameraId,
        plate,
        plate_raw: plate,
        det_confidence: 0.97,
        ocr_confidence: 0.95,
        detectionTimestamp: Date.now(),
      });
    const first = ensureStatus(
      await read(registerCamera.id),
      [200, 201],
      'lectura de la cámara de solo registro',
    );
    const registered = asObject(
      asObject(first.json, 'ingesta').attempt,
      'attempt',
    );
    expect(registered.decision).toBe('Registrado');

    const second = ensureStatus(
      await read(camera.id),
      [200, 201],
      'lectura de la cámara de acceso',
    );
    expect(asObject(second.json, 'ingesta').requiresApproval).toBe(true);

    const detail = ensureStatus(
      await condominium.admin.http.get(
        `${API}/detections/plates/attempts/${stringAt(registered, 'id', 'intento')}`,
      ),
      [200],
      'leer el intento promovido',
    );
    const view = asObject(detail.json, 'intento');
    expect(view.decision).toBe('Pendiente');
    expect(asObject(view.requestedByCamera, 'requestedByCamera').id).toBe(
      camera.id,
    );
    // El intento conserva su primera lectura (la cámara de solo registro).
    expect(asObject(view.detection, 'detection').cameraId).toBe(
      registerCamera.id,
    );
  });

  it('el pendiente y su detalle nombran la cámara que pidió la aprobación', async () => {
    const { attemptId, plate } = await createPending();

    const detail = ensureStatus(
      await condominium.admin.http.get(
        `${API}/detections/plates/attempts/${attemptId}`,
      ),
      [200],
      'leer el intento',
    );
    const requestedBy = asObject(
      asObject(detail.json, 'intento').requestedByCamera,
      'requestedByCamera',
    );
    expect(requestedBy.id).toBe(camera.id);
    expect(typeof requestedBy.name).toBe('string');

    const pending = ensureStatus(
      await condominium.admin.http.get(`${API}/detections/pending`),
      [200],
      'listar pendientes',
    );
    const mine = (Array.isArray(pending.json) ? pending.json : []).find(
      (entry): entry is JsonObject =>
        isJsonObject(entry) &&
        isJsonObject(entry.detection) &&
        entry.detection.plate === plate,
    );
    expect(mine?.requestedByCamera).toEqual(requestedBy);
  });
});
