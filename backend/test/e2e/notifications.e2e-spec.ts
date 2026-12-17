import { Client } from 'pg';
import {
  conciergePath,
  reportPlate,
  requestVisitThroughConcierge,
} from './support/concierge';
import { eventually } from './support/eventually';
import type { E2eHttpClient } from './support/http-client';
import {
  arrayAt,
  asObject,
  ensureStatus,
  stringAt,
  type JsonObject,
} from './support/json';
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
 * Rediseño de Notificaciones contra la app compilada y una BD real:
 *  - destinatarios por permiso (portería, administración, la familia) y
 *    aislamiento por condominio;
 *  - avisos que piden respuesta: el primero que responde los resuelve para
 *    todos; contadores reales; filtros, borrado y restauración;
 *  - preferencias y "No molestar";
 *  - equipos con la app cerrada (Web Push): alta, lista blanca de endpoints
 *    contra SSRF, tope y que nunca se devuelva el endpoint ni las claves.
 *
 * El ENVÍO real a un servicio de push no se prueba aquí (no hay red de push);
 * lo cubren las pruebas unitarias con la librería real y un servidor falso con
 * TLS local. Por eso ningún usuario con equipo registrado recibe avisos
 * mientras dura el equipo.
 */
describe('Notificaciones (e2e)', () => {
  let scenario: E2eScenario;
  let condo: E2eCondominium;
  let other: E2eCondominium;
  let household: E2eHousehold;
  let host: E2eActor; // residente que registra las visitas
  let familyMember: E2eActor; // misma familia
  let neighbor: E2eActor; // otra familia del mismo condominio
  let conserjeA: E2eActor;
  let conserjeB: E2eActor;
  let conserjeOther: E2eActor; // otro condominio
  let camera: E2eCamera;
  let lpr: E2eHttpClient;

  beforeAll(async () => {
    scenario = await E2eScenario.start();
    condo = await scenario.createCondominium('Avisos');
    other = await scenario.createCondominium('Avisos ajeno');
    household = await scenario.createHousehold(condo.admin, 'avisos');
    const neighborHousehold = await scenario.createHousehold(
      condo.admin,
      'vecina-avisos',
    );
    const member = (
      label: string,
      roles: Array<'Residente' | 'Conserje'>,
      familyId?: string,
    ) => scenario.createMember(condo.admin, { label, roles, familyId });
    host = await member(
      'Residente anfitrion',
      ['Residente'],
      household.familyId,
    );
    familyMember = await member(
      'Residente familiar',
      ['Residente'],
      household.familyId,
    );
    neighbor = await member(
      'Residente vecino',
      ['Residente'],
      neighborHousehold.familyId,
    );
    conserjeA = await member('Conserje A', ['Conserje']);
    conserjeB = await member('Conserje B', ['Conserje']);
    conserjeOther = await scenario.createMember(other.admin, {
      label: 'Conserje ajeno',
      roles: ['Conserje'],
    });
    camera = await scenario.createCamera(condo.admin, 'Avisos');
    lpr = scenario.lprClient(await scenario.createServiceApiKey(condo.admin));
  });

  // ------------------------------------------------------------------ helpers
  interface NoticeList {
    notifications: JsonObject[];
    total: number;
    unreadCount: number;
    pendingResponseCount: number;
    nextCursor: string | null;
    hasMore: boolean;
  }

  async function list(actor: E2eActor, query = ''): Promise<NoticeList> {
    const response = ensureStatus(
      await actor.http.get(`${API}/notifications${query ? `?${query}` : ''}`),
      [200],
      `listar los avisos de ${actor.email}`,
    );
    const body = asObject(response.json, 'lista');
    return {
      notifications: arrayAt(body, 'notifications', 'lista').map((entry) =>
        asObject(entry, 'aviso'),
      ),
      total: Number(body.total),
      unreadCount: Number(body.unreadCount),
      pendingResponseCount: Number(body.pendingResponseCount),
      nextCursor: typeof body.nextCursor === 'string' ? body.nextCursor : null,
      hasMore: body.hasMore === true,
    };
  }

  const ofEvent = (
    notices: JsonObject[],
    eventKey: string,
    filter?: (n: JsonObject) => boolean,
  ) =>
    notices.filter(
      (notice) => notice.eventKey === eventKey && (filter?.(notice) ?? true),
    );

  async function summary(
    actor: E2eActor,
  ): Promise<{ unread: number; pendingResponses: number }> {
    const response = ensureStatus(
      await actor.http.get(`${API}/notifications/summary`),
      [200],
      'resumen',
    );
    const body = asObject(response.json, 'resumen');
    return {
      unread: Number(body.unread),
      pendingResponses: Number(body.pendingResponses),
    };
  }

  /** Ingesta una patente desconocida y devuelve el id de su intento Pendiente. */
  async function createPendingVehicle(): Promise<string> {
    return (await createPendingVehicleWithPlate()).attemptId;
  }

  /** Igual, y devuelve también la patente COMPLETA que leyó la cámara. */
  async function createPendingVehicleWithPlate(): Promise<{
    attemptId: string;
    plate: string;
  }> {
    const plate = randomPlate();
    const result = await reportPlate(lpr, camera.id, plate);
    expect(result.requiresApproval).toBe(true);
    return {
      attemptId: stringAt(
        asObject(result.body?.attempt, 'attempt'),
        'id',
        'intento',
      ),
      plate,
    };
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

  function pedestrianVisit(name: string) {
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

  // ---------------------------------------------------------------- permisos
  describe('permisos de los endpoints', () => {
    it('los roles de sistema leen su propia lista y sus contadores', async () => {
      for (const actor of [host, conserjeA, condo.admin]) {
        expect((await actor.http.get(`${API}/notifications`)).status).toBe(200);
        expect(
          (await actor.http.get(`${API}/notifications/summary`)).status,
        ).toBe(200);
      }
    });

    it('sin sesión: 401', async () => {
      const anonymous = scenario.newClient();
      expect((await anonymous.get(`${API}/notifications`)).status).toBe(401);
      expect(
        (await anonymous.get(`${API}/notifications/push/config`)).status,
      ).toBe(401);
    });

    it('la bandeja propia solo exige SESIÓN: un rol personalizado sin permisos de avisos igual tiene su campana', async () => {
      const roleId = await scenario.createRole('Sin avisos', ['visits.read']);
      const noNotices = await scenario.createMember(condo.admin, {
        label: 'Sin avisos',
        roles: [],
        extraRoleIds: [roleId],
      });

      for (const path of [
        '/notifications',
        '/notifications/summary',
        '/notifications/preferences',
        '/notifications/push/config',
        '/notifications/push/devices',
      ]) {
        const response = await noNotices.http.get(`${API}${path}`);
        expect([path, response.status]).toEqual([path, 200]);
      }
      for (const path of [
        '/notifications/mark-all-as-read',
        '/notifications/delete-all',
      ]) {
        const response = await noNotices.http.post(`${API}${path}`, {});
        expect([path, response.status]).toEqual([path, 200]);
      }
      // Y lo suyo se puede ver, leer y borrar: no hay permisos que falten.
      const own = await list(noNotices);
      expect(own.total).toBeGreaterThanOrEqual(0);
      const registered = await noNotices.http.request({
        method: 'POST',
        path: `${API}/notifications/push/devices/current`,
        body: { endpoint: 'https://fcm.googleapis.com/fcm/send/no-registrado' },
      });
      expect(registered.status).toBe(404); // sin permisos pedidos: llega a la lógica

      // Lo administrativo SÍ exige permiso.
      expect(
        (await noNotices.http.post(`${API}/notifications/test`, {})).status,
      ).toBe(403);
      expect(
        (
          await noNotices.http.post(`${API}/notifications/delete-old`, {
            daysOld: 30,
          })
        ).status,
      ).toBe(403);
    });

    it('POST /notifications/test exige notifications.create (un residente no lo tiene) y valida el tipo', async () => {
      expect(
        (await host.http.post(`${API}/notifications/test`, {})).status,
      ).toBe(403);
      // Tipo inválido: 400 (antes 500 por el enum de la BD).
      expect(
        (
          await conserjeA.http.post(`${API}/notifications/test`, {
            type: 'NO_EXISTE',
          })
        ).status,
      ).toBe(400);
      const ok = await conserjeA.http.post(`${API}/notifications/test`, {
        type: 'SYSTEM_ALERT',
      });
      expect(ok.status).toBe(200);
      expect(
        (await list(conserjeA, 'q=prueba')).notifications.length,
      ).toBeGreaterThan(0);
    });

    it('POST /notifications/delete-old valida daysOld', async () => {
      for (const daysOld of [-5, 0, 'abc', 6, 100000]) {
        expect(
          (await host.http.post(`${API}/notifications/delete-old`, { daysOld }))
            .status,
        ).toBe(400);
      }
      expect(
        (
          await host.http.post(`${API}/notifications/delete-old`, {
            daysOld: 30,
          })
        ).status,
      ).toBe(200);
    });
  });

  // ------------------------------------------------------ preferencias (API)
  describe('preferencias', () => {
    const keysOf = (json: unknown): string[] =>
      arrayAt(json, 'events', 'preferencias').map((event) =>
        stringAt(event, 'key', 'evento'),
      );

    it('cada usuario ve solo los avisos que le corresponden por sus permisos', async () => {
      const get = async (actor: E2eActor) =>
        keysOf(
          ensureStatus(
            await actor.http.get(`${API}/notifications/preferences`),
            [200],
            'preferencias',
          ).json,
        );

      const resident = await get(host);
      expect(resident).toEqual(
        expect.arrayContaining([
          'visit.arrived',
          'intercom.call',
          'account.changed',
        ]),
      );
      expect(resident).not.toContain('vehicle.pending');
      expect(resident).not.toContain('camera.down');

      const gate = await get(conserjeA);
      expect(gate).toEqual(
        expect.arrayContaining([
          'vehicle.pending',
          'plate.read-allowed',
          'guardian.alert',
        ]),
      );
      expect(gate).not.toContain('camera.down');

      const admin = await get(condo.admin);
      expect(admin).toEqual(
        expect.arrayContaining([
          'camera.down',
          'gate-module.offline',
          'vehicle.unauthorized',
        ]),
      );
      expect(admin).not.toContain('vehicle.pending');

      expect(await get(scenario.superAdmin)).toEqual(['system.errors']);
    });

    it('no se puede apagar lo bloqueado, ni una clave que no le corresponde (400 con mensaje claro)', async () => {
      const put = (body: JsonObject) =>
        conserjeA.http.request({
          method: 'PUT',
          path: `${API}/notifications/preferences`,
          body,
        });

      const locked = await put({
        preferences: [{ eventKey: 'vehicle.pending', inApp: false }],
      });
      expect(locked.status).toBe(400);
      expect(locked.text).toContain('no se puede apagar');

      const notYours = await put({
        preferences: [{ eventKey: 'camera.down', push: true }],
      });
      expect(notYours.status).toBe(400);
      expect(notYours.text).toContain('no corresponde a tu cuenta');

      const noPush = await put({
        preferences: [{ eventKey: 'visit.left', push: true }],
      });
      // visit.left se ve (visits.read) y no admite la app cerrada.
      expect(noPush.status).toBe(400);
      expect(noPush.text).toContain('no se envía con la app cerrada');

      const sameTimes = await put({
        doNotDisturb: { enabled: true, from: '08:00', to: '08:00' },
      });
      expect(sameTimes.status).toBe(400);
    });

    it('guarda los cambios, los devuelve con su valor efectivo y los deja auditados sin datos sensibles', async () => {
      const response = ensureStatus(
        await conserjeB.http.request({
          method: 'PUT',
          path: `${API}/notifications/preferences`,
          body: {
            preferences: [{ eventKey: 'plate.read-allowed', inApp: true }],
            doNotDisturb: {
              enabled: true,
              from: '23:00',
              to: '06:00',
              allowUrgent: false,
            },
          },
        }),
        [200],
        'cambiar preferencias',
      );
      const events = arrayAt(response.json, 'events', 'preferencias').map(
        (event) => asObject(event, 'evento'),
      );
      const allowed = events.find(
        (event) => event.key === 'plate.read-allowed',
      );
      expect(asObject(allowed?.inApp, 'inApp').value).toBe(true);
      expect(
        asObject(asObject(response.json, 'p').doNotDisturb, 'dnd'),
      ).toMatchObject({
        enabled: true,
        from: '23:00',
        to: '06:00',
        allowUrgent: false,
        timeZone: 'America/Santiago',
      });

      const read = ensureStatus(
        await conserjeB.http.get(`${API}/notifications/preferences`),
        [200],
        'leer',
      );
      const reread = arrayAt(read.json, 'events', 'p').map((event) =>
        asObject(event, 'e'),
      );
      expect(
        asObject(
          reread.find((event) => event.key === 'plate.read-allowed')?.inApp,
          'i',
        ).value,
      ).toBe(true);

      const audit = await eventually(
        () =>
          withDb(async (client) => {
            const result = await client.query<{
              oldValue: JsonObject | null;
              newValue: JsonObject | null;
            }>(
              `SELECT "oldValue", "newValue" FROM audit_logs
                WHERE module = 'NOTIFICATIONS' AND "entityType" = 'NotificationPreferences' AND "userId" = $1`,
              [conserjeB.id],
            );
            return result.rows;
          }),
        (rows) => rows.length > 0,
        'auditoría del cambio de preferencias',
      );
      expect(JSON.stringify(audit[0].newValue)).toContain('plate.read-allowed');
      expect(
        asObject(audit[0].newValue, 'newValue').doNotDisturb,
      ).toMatchObject({ from: '23:00', allowUrgent: false });
    });
  });

  // ------------------------------------------------- avisos que piden respuesta
  describe('vehículo esperando respuesta (vehicle.pending)', () => {
    it('llega SOLO al personal de portería del condominio; el primero que responde lo resuelve para todos', async () => {
      const conserjeAList0 = await list(conserjeA);
      const { attemptId, plate } = await createPendingVehicleWithPlate();

      const pendingFor = async (actor: E2eActor) =>
        ofEvent(
          (await list(actor, 'needsResponse=true')).notifications,
          'vehicle.pending',
          (notice) => JSON.stringify(notice.data).includes(attemptId),
        );
      const forA = await eventually(
        () => pendingFor(conserjeA),
        (rows) => rows.length === 1,
        'aviso pendiente de A',
      );
      const forB = await pendingFor(conserjeB);
      expect(forB).toHaveLength(1);
      expect(forA[0]).toMatchObject({
        eventKey: 'vehicle.pending',
        topic: 'vehicles-gate',
        urgency: 'needs-response',
        needsResponse: true,
        status: 'pending',
        read: false,
        // Alias del contrato anterior, derivados de las columnas.
        requiresAction: true,
        actionTaken: false,
        targetPath: `/traceability/${attemptId}`,
      });
      expect(typeof forA[0].expiresAt).toBe('string');
      // La patente completa no queda guardada en el aviso (se muestra enmascarada).
      expect(String(forA[0].message)).toMatch(/\*\*/);
      expect(asObject(forA[0].data, 'data').plate).toMatch(
        /^[A-Z]{2}\*+\d{2}$/,
      );

      // Quien decide SÍ puede identificar: el aviso solo lleva lo mínimo, pero
      // el detalle por id (con permiso y auditado) trae la patente completa,
      // el motivo de la espera, la cámara y si hay cuadro.
      const detail = asObject(
        ensureStatus(
          await conserjeA.http.get(
            `${API}/detections/plates/attempts/${attemptId}`,
          ),
          [200],
          'detalle del intento pendiente',
        ).json,
        'intento',
      );
      expect(detail).toMatchObject({ id: attemptId, decision: 'Pendiente' });
      expect(stringAt(detail, 'reason', 'intento').length).toBeGreaterThan(0);
      expect(asObject(detail.requestedByCamera, 'cámara')).toMatchObject({
        id: camera.id,
      });
      const detection = asObject(detail.detection, 'detección');
      expect(stringAt(detection, 'plate', 'detección')).toBe(plate);
      expect(typeof detection.hasFrame).toBe('boolean');
      expect(asObject(forA[0].data, 'data')).toMatchObject({
        attemptId,
        detectionId: detection.id,
      });

      // No les llega a quien no es de portería ni a otros condominios.
      expect(await pendingFor(condo.admin)).toHaveLength(0);
      expect(await pendingFor(host)).toHaveLength(0);
      expect(await pendingFor(conserjeOther)).toHaveLength(0);

      // Contadores reales.
      expect((await summary(conserjeA)).pendingResponses).toBe(
        conserjeAList0.pendingResponseCount + 1,
      );

      // UNA persona responde...
      ensureStatus(
        await conserjeA.http.patch(
          `${API}/detections/pending/${attemptId}/respond`,
          { decision: 'denied' },
        ),
        [200],
        'responder el vehículo pendiente',
      );

      // ...y el aviso queda resuelto para TODOS los destinatarios.
      const resolvedFor = async (actor: E2eActor) =>
        ofEvent(
          (await list(actor)).notifications,
          'vehicle.pending',
          (notice) => JSON.stringify(notice.data).includes(attemptId),
        )[0];
      const asA = await resolvedFor(conserjeA);
      const asB = await resolvedFor(conserjeB);
      expect(asA).toMatchObject({
        status: 'resolved',
        resolution: 'rejected',
        resolvedByMe: true,
        read: true,
      });
      expect(asB).toMatchObject({
        status: 'resolved',
        resolution: 'rejected',
        resolvedByMe: false,
      });
      expect(asObject(asB.resolvedBy, 'resolvedBy').name).toBe(conserjeA.name);
      expect(asB.requiresAction).toBe(false);
      expect(asB.actionTaken).toBe(true);
      // Ya no figura entre los pendientes de nadie.
      expect(await pendingFor(conserjeB)).toHaveLength(0);
      expect((await summary(conserjeB)).pendingResponses).toBe(0);
    });

    it('un aviso vencido deja de estar pendiente aunque nadie haya respondido (se deriva al leer) y sigue en el historial', async () => {
      const attemptId = await createPendingVehicle();
      await eventually(
        async () =>
          (await list(conserjeB, 'needsResponse=true')).notifications.length,
        (count) => count > 0,
        'aviso pendiente de B',
      );
      await withDb((client) =>
        client.query(
          `UPDATE notifications SET "expiresAt" = now() - interval '1 minute'
            WHERE "responseRefId" = $1`,
          [attemptId],
        ),
      );

      const pending = await list(conserjeB, 'needsResponse=true');
      expect(JSON.stringify(pending.notifications)).not.toContain(attemptId);
      const history = ofEvent(
        (await list(conserjeB)).notifications,
        'vehicle.pending',
        (n) => JSON.stringify(n.data).includes(attemptId),
      );
      expect(history).toHaveLength(1);
      expect(history[0]).toMatchObject({
        status: 'expired',
        resolution: 'expired',
        requiresAction: false,
      });
    });
  });

  describe('llaman del citófono (intercom.call)', () => {
    it('llega a la familia; si uno responde, el aviso queda resuelto para el resto (antes seguía pendiente)', async () => {
      const hub = await scenario.createHub(condo.id);
      const request = await requestVisitThroughConcierge({
        hub,
        house: household.house,
        visitorName: `Visita ${uniqueSuffix()}`,
        plate: randomPlate(),
        notifiedResident: host,
      });
      const calls = async (actor: E2eActor) =>
        ofEvent((await list(actor)).notifications, 'intercom.call', (n) =>
          JSON.stringify(n.data).includes(request.sessionId),
        );

      const forHost = await calls(host);
      const forFamily = await eventually(
        () => calls(familyMember),
        (rows) => rows.length === 1,
        'aviso al familiar',
      );
      expect(forHost).toHaveLength(1);
      expect(forFamily[0]).toMatchObject({
        needsResponse: true,
        status: 'pending',
        urgency: 'needs-response',
      });
      // Sin RUT ni teléfono; la patente enmascarada.
      const visitor = asObject(
        asObject(forHost[0].data, 'data').visitor,
        'visitor',
      );
      expect(Object.keys(visitor).sort()).toEqual(['name', 'plate']);
      expect(String(visitor.plate)).toMatch(/\*\*/);
      // La tarjeta de respuesta se abre en /notifications?item=<id> (ruta que existe).
      expect(forHost[0].targetPath).toBe(
        `/notifications?item=${String(forHost[0].id)}`,
      );

      // El residente puede ver nombre y patente completa del visitante por una
      // vía autorizada (nunca RUT ni teléfono); un vecino no.
      const requestDetail = ensureStatus(
        await host.http.get(conciergePath(request.sessionId, 'request')),
        [200],
        'detalle de la solicitud del citófono',
      );
      const requestBody = asObject(requestDetail.json, 'solicitud');
      expect(requestBody).toMatchObject({
        sessionId: request.sessionId,
        visitId: request.visitId,
        awaitingResponse: true,
        visitorName: visitor.name,
        unitIdentifier: household.house,
        // Primera solicitud: no es una insistencia y no lleva mensaje.
        attempt: 1,
        visitorMessage: null,
      });
      expect(stringAt(requestBody, 'plate', 'solicitud')).toMatch(
        /^[A-Z0-9]{6}$/,
      );
      expect(Object.keys(requestBody).sort()).toEqual(
        [
          'sessionId',
          'visitId',
          'awaitingResponse',
          'visitorName',
          'plate',
          'unitIdentifier',
          'requestedAt',
          'expiresAt',
          'serverNow',
          'attempt',
          'visitorMessage',
          'canTalk',
          'visitorWantsToTalk',
        ].sort(),
      );
      // Sin llamada de voz viva (sesión del flujo legacy): no se puede hablar
      // con la visita, y la visita no pidió hablar.
      expect(requestBody.canTalk).toBe(false);
      expect(requestBody.visitorWantsToTalk).toBe(false);
      expect(
        (await neighbor.http.get(conciergePath(request.sessionId, 'request')))
          .status,
      ).toBe(403);
      expect(
        (
          await scenario
            .newClient()
            .get(conciergePath(request.sessionId, 'request'))
        ).status,
      ).toBe(401);

      // El aviso vence EXACTAMENTE cuando vence la solicitud (mismo TTL).
      const created = await withDb((client) =>
        client.query<{ createdAt: Date }>(
          `SELECT "createdAt" FROM visits WHERE id = $1`,
          [request.visitId],
        ),
      );
      const requestExpiry = new Date(
        created.rows[0].createdAt.getTime() + 30 * 60_000,
      ).toISOString();
      expect(forHost[0].expiresAt).toBe(requestExpiry);
      expect(requestBody.expiresAt).toBe(requestExpiry);
      expect(await calls(neighbor)).toHaveLength(0);
      expect(await calls(conserjeA)).toHaveLength(0);

      // El residente responde por el endpoint de siempre (consume el visitId de la notificación).
      ensureStatus(
        await host.http.post(conciergePath(request.sessionId, 'respond'), {
          approved: false,
          visitId: request.visitId,
        }),
        [200, 201],
        'responder al citófono',
      );

      const afterFamily = (await calls(familyMember))[0];
      expect(afterFamily).toMatchObject({
        status: 'resolved',
        resolution: 'rejected',
        resolvedByMe: false,
      });
      expect(asObject(afterFamily.resolvedBy, 'resolvedBy').name).toBe(
        host.name,
      );
      expect((await calls(host))[0]).toMatchObject({
        status: 'resolved',
        resolvedByMe: true,
      });
      expect((await summary(familyMember)).pendingResponses).toBe(0);
    });
  });

  // -------------------------------------------------------------------- visitas
  describe('visitas: anfitrión, familia y portería por permiso', () => {
    it('crear, llegar y salir avisan a quien corresponde; el vecino y el otro condominio no reciben nada', async () => {
      const name = `Visita avisos ${uniqueSuffix()}`;
      const created = ensureStatus(
        await host.http.post(`${API}/visits`, pedestrianVisit(name)),
        [201],
        'crear la visita',
      );
      const visitId = stringAt(created.json, 'id', 'visita');
      const forVisit = (notices: JsonObject[], eventKey: string) =>
        ofEvent(notices, eventKey, (n) =>
          JSON.stringify(n.data).includes(visitId),
        );

      // visit.created: anfitrión y su familia (no portería).
      await eventually(
        async () =>
          forVisit((await list(familyMember)).notifications, 'visit.created')
            .length,
        (count) => count === 1,
        'visit.created en la familia',
      );
      expect(
        forVisit((await list(host)).notifications, 'visit.created'),
      ).toHaveLength(1);
      expect(
        forVisit((await list(conserjeA)).notifications, 'visit.created'),
      ).toHaveLength(0);

      // visit.arrived: anfitrión, familia y conserjes de turno.
      ensureStatus(
        await conserjeA.http.post(`${API}/visits/${visitId}/check-in`, {}),
        [200],
        'check-in',
      );
      for (const actor of [host, familyMember, conserjeA, conserjeB]) {
        await eventually(
          async () =>
            forVisit((await list(actor)).notifications, 'visit.arrived').length,
          (count) => count === 1,
          `visit.arrived para ${actor.email}`,
        );
      }
      // Portería sabe a qué casa llegó la visita: la unidad va en el texto y en los datos.
      const arrivedForGate = forVisit(
        (await list(conserjeA)).notifications,
        'visit.arrived',
      )[0];
      expect(String(arrivedForGate.message)).toContain(
        `Unidad ${household.house}.`,
      );
      expect(asObject(arrivedForGate.data, 'data').unitIdentifier).toBe(
        household.house,
      );
      const arrived = forVisit(
        (await list(host)).notifications,
        'visit.arrived',
      )[0];
      expect(arrived).toMatchObject({
        urgency: 'important',
        topic: 'visits',
        targetPath: `/visits?visit=${visitId}`,
      });

      // visit.left: anfitrión y familia, no los conserjes.
      ensureStatus(
        await conserjeA.http.post(`${API}/visits/${visitId}/check-out`, {}),
        [200],
        'check-out',
      );
      await eventually(
        async () =>
          forVisit((await list(familyMember)).notifications, 'visit.left')
            .length,
        (count) => count === 1,
        'visit.left en la familia',
      );
      expect(
        forVisit((await list(conserjeB)).notifications, 'visit.left'),
      ).toHaveLength(0);

      // Nadie más.
      for (const actor of [neighbor, conserjeOther, condo.admin]) {
        expect(JSON.stringify((await list(actor)).notifications)).not.toContain(
          visitId,
        );
      }
    });
  });

  // ------------------------------------------------ lectura de patente permitida
  describe('lectura de patente permitida (plate.read-allowed)', () => {
    it('viene apagada: solo la recibe quien la activó (en su propio condominio)', async () => {
      const plate = randomPlate();
      ensureStatus(
        await condo.admin.http.post(`${API}/vehicles`, {
          plate,
          ownerId: host.id,
          accessLevel: 'residente',
          vehicleType: 'auto',
        }),
        [201],
        'registrar el vehículo',
      );

      const result = await reportPlate(lpr, camera.id, plate);
      expect(result.decision).toBe('Permitido');

      // conserjeB lo activa (conserjeA no): cada quien elige lo que no es urgente.
      ensureStatus(
        await conserjeB.http.request({
          method: 'PUT',
          path: `${API}/notifications/preferences`,
          body: {
            preferences: [{ eventKey: 'plate.read-allowed', inApp: true }],
          },
        }),
        [200],
        'activar la lectura permitida',
      );
      const allowedFor = async (actor: E2eActor) =>
        ofEvent((await list(actor)).notifications, 'plate.read-allowed');
      const forB = await eventually(
        () => allowedFor(conserjeB),
        (rows) => rows.length === 1,
        'lectura permitida para B',
      );
      expect(await allowedFor(conserjeA)).toHaveLength(0);
      expect(await allowedFor(conserjeOther)).toHaveLength(0);
      expect(JSON.stringify(forB[0])).not.toContain(plate);
    });
  });

  // ------------------------------------------- emisores nuevos (visit.cancelled...)
  describe('visita cancelada o rechazada (visit.cancelled)', () => {
    it('portería sabe a qué casa corresponde: la unidad va en el texto y en los datos', async () => {
      const created = ensureStatus(
        await host.http.post(
          `${API}/visits`,
          pedestrianVisit(`Visita unidad ${uniqueSuffix()}`),
        ),
        [201],
        'crear la visita',
      );
      const visitId = stringAt(created.json, 'id', 'visita');

      ensureStatus(
        await host.http.post(`${API}/visits/${visitId}/cancel`, {}),
        [200, 201],
        'cancelar la visita',
      );

      const forGate = await eventually(
        async () =>
          ofEvent(
            (await list(conserjeA)).notifications,
            'visit.cancelled',
            (n) => JSON.stringify(n.data).includes(visitId),
          ),
        (rows) => rows.length === 1,
        'visit.cancelled en portería',
      );
      expect(String(forGate[0].message)).toContain(
        `Unidad ${household.house}.`,
      );
      expect(asObject(forGate[0].data, 'data').unitIdentifier).toBe(
        household.house,
      );
    });

    it('al cancelar la anfitriona, avisa a portería (no a ella); si cancela portería, avisa a la anfitriona y a la otra portería (no a quien canceló)', async () => {
      const visitIdOf = async (name: string): Promise<string> =>
        stringAt(
          ensureStatus(
            await host.http.post(`${API}/visits`, pedestrianVisit(name)),
            [201],
            'crear la visita',
          ).json,
          'id',
          'visita',
        );
      const cancelled = async (actor: E2eActor, visitId: string) =>
        ofEvent((await list(actor)).notifications, 'visit.cancelled', (n) =>
          JSON.stringify(n.data).includes(visitId),
        );

      // 1) cancela la anfitriona.
      const first = await visitIdOf(
        `Cancelada por la anfitriona ${uniqueSuffix()}`,
      );
      ensureStatus(
        await host.http.post(`${API}/visits/${first}/cancel`, {}),
        [200, 201],
        'cancelar la visita',
      );
      for (const actor of [conserjeA, conserjeB]) {
        await eventually(
          async () => (await cancelled(actor, first)).length,
          (count) => count === 1,
          `visit.cancelled en portería (${actor.email})`,
        );
      }
      expect(await cancelled(host, first)).toHaveLength(0);
      expect(await cancelled(familyMember, first)).toHaveLength(0);
      for (const actor of [neighbor, conserjeOther, condo.admin]) {
        expect(await cancelled(actor, first)).toHaveLength(0);
      }
      const notice = (await cancelled(conserjeA, first))[0];
      expect(notice).toMatchObject({
        topic: 'visits',
        urgency: 'info',
        targetPath: `/visits?visit=${first}`,
      });

      // 2) cancela portería.
      const second = await visitIdOf(
        `Cancelada por portería ${uniqueSuffix()}`,
      );
      ensureStatus(
        await conserjeA.http.post(`${API}/visits/${second}/cancel`, {}),
        [200, 201],
        'cancelar la visita como portería',
      );
      await eventually(
        async () => (await cancelled(host, second)).length,
        (count) => count === 1,
        'visit.cancelled para la anfitriona',
      );
      await eventually(
        async () => (await cancelled(conserjeB, second)).length,
        (count) => count === 1,
        'visit.cancelled para la otra portería',
      );
      expect(await cancelled(conserjeA, second)).toHaveLength(0);
    });
  });

  describe('espera de vehículo vencida (vehicle.pending-expired)', () => {
    it('avisa UNA vez a portería y administración de su condominio, sin patente completa, y dice que el portón no se abrió', async () => {
      const attemptId = await createPendingVehicle();
      await withDb((client) =>
        client.query(
          `UPDATE access_attempts SET "expiresAt" = now() - interval '1 minute' WHERE id = $1`,
          [attemptId],
        ),
      );
      const expiredFor = async (actor: E2eActor) =>
        ofEvent(
          (await list(actor)).notifications,
          'vehicle.pending-expired',
          (n) => JSON.stringify(n.data).includes(attemptId),
        );

      // El listado de pendientes vence los atrasados y avisa.
      ensureStatus(
        await conserjeA.http.get(`${API}/detections/pending`),
        [200],
        'listar pendientes',
      );
      for (const actor of [conserjeA, conserjeB, condo.admin]) {
        await eventually(
          async () => (await expiredFor(actor)).length,
          (count) => count === 1,
          `vehicle.pending-expired para ${actor.email}`,
        );
      }
      const notice = (await expiredFor(condo.admin))[0];
      expect(notice).toMatchObject({
        topic: 'vehicles-gate',
        urgency: 'important',
        targetPath: `/traceability/${attemptId}`,
      });
      expect(String(notice.message)).toContain('el portón no se abrió');
      expect(String(notice.message)).toMatch(/\*\*/);

      // Un segundo listado no repite el aviso.
      await conserjeA.http.get(`${API}/detections/pending`);
      expect(await expiredFor(conserjeA)).toHaveLength(1);

      for (const actor of [host, neighbor, conserjeOther]) {
        expect(await expiredFor(actor)).toHaveLength(0);
      }
    });
  });

  describe('vehículo de residente sin propietario (vehicle.resident-without-owner)', () => {
    it('avisa a administración (no a portería ni como "no autorizado") y portería sigue recibiendo la espera de aprobación', async () => {
      const owner = await scenario.createMember(condo.admin, {
        label: 'Residente que se va',
        roles: ['Residente'],
        familyId: household.familyId,
      });
      const plate = randomPlate();
      ensureStatus(
        await condo.admin.http.post(`${API}/vehicles`, {
          plate,
          ownerId: owner.id,
          accessLevel: 'residente',
          vehicleType: 'auto',
        }),
        [201],
        'registrar el vehículo',
      );
      ensureStatus(
        await condo.admin.http.patch(`${API}/users/${owner.id}/disable`),
        [200],
        'deshabilitar al propietario',
      );

      const result = await reportPlate(lpr, camera.id, plate);
      expect(result.requiresApproval).toBe(true);
      const attemptId = stringAt(
        asObject(result.body?.attempt, 'attempt'),
        'id',
        'intento',
      );

      const withoutOwner = async (actor: E2eActor) =>
        ofEvent(
          (await list(actor)).notifications,
          'vehicle.resident-without-owner',
          (n) => JSON.stringify(n.data).includes(attemptId),
        );
      const forAdmin = await eventually(
        () => withoutOwner(condo.admin),
        (rows) => rows.length === 1,
        'vehicle.resident-without-owner para administración',
      );
      expect(forAdmin[0]).toMatchObject({
        topic: 'vehicles-gate',
        urgency: 'important',
        targetPath: '/vehicles',
      });
      expect(JSON.stringify(forAdmin[0])).not.toContain(plate);
      expect(await withoutOwner(conserjeA)).toHaveLength(0);
      expect(await withoutOwner(conserjeOther)).toHaveLength(0);

      // Portería sigue decidiendo: llega la espera de aprobación.
      await eventually(
        async () =>
          ofEvent(
            (await list(conserjeA)).notifications,
            'vehicle.pending',
            (n) => JSON.stringify(n.data).includes(attemptId),
          ).length,
        (count) => count === 1,
        'vehicle.pending para portería',
      );
      // No se confunde con "no autorizado".
      expect(
        ofEvent(
          (await list(condo.admin)).notifications,
          'vehicle.unauthorized',
          (n) => JSON.stringify(n.data).includes(attemptId),
        ),
      ).toHaveLength(0);
    });
  });

  describe('cambios de cuenta (account.changed)', () => {
    it('cuando un administrador cambia el rol de OTRA persona, a ella le avisa y al administrador no', async () => {
      const target = await scenario.createMember(condo.admin, {
        label: 'Residente cambiado',
        roles: ['Residente'],
        familyId: household.familyId,
      });
      const residentRole = await scenario.roleId('Residente');
      const conserjeRole = await scenario.roleId('Conserje');
      const changedFor = async (actor: E2eActor) =>
        ofEvent((await list(actor)).notifications, 'account.changed', (n) =>
          String(n.message).includes('Conserje'),
        );

      // El rol de más cambiaría quién recibe los avisos de portería en el resto
      // de las pruebas: se devuelve SIEMPRE, aunque una aserción falle (cada
      // caso es independiente de los demás).
      try {
        ensureStatus(
          await condo.admin.http.patch(`${API}/users/${target.id}`, {
            roleIds: [residentRole, conserjeRole],
          }),
          [200],
          'cambiar el rol',
        );

        const forTarget = await eventually(
          () => changedFor(target),
          (rows) => rows.length === 1,
          'account.changed para la persona afectada',
        );
        expect(forTarget[0]).toMatchObject({
          topic: 'account',
          urgency: 'info',
          targetPath: '/my-profile',
        });
        expect(await changedFor(condo.admin)).toHaveLength(0);
        expect(await changedFor(conserjeOther)).toHaveLength(0);
      } finally {
        ensureStatus(
          await condo.admin.http.patch(`${API}/users/${target.id}`, {
            roleIds: [residentRole],
          }),
          [200],
          'devolver el rol',
        );
      }
    });
  });

  // ------------------------------------------------------------- API del centro
  describe('centro de avisos: lista, contadores, borrar y restaurar', () => {
    it('contadores reales aunque se pida una página chica; filtros; cursor', async () => {
      // 4 avisos de prueba para el usuario (límite de tasa: 10 por minuto).
      for (let i = 0; i < 4; i += 1) {
        ensureStatus(
          await conserjeA.http.post(`${API}/notifications/test`, {
            type: 'SYSTEM_INFO',
          }),
          [200],
          'aviso de prueba',
        );
      }
      const page = await list(conserjeA, 'limit=2&unread=true');
      expect(page.notifications).toHaveLength(2);
      expect(page.hasMore).toBe(true);
      expect(page.nextCursor).toEqual(expect.any(String));
      // El conteo no depende de las filas cargadas.
      expect(page.unreadCount).toBeGreaterThan(2);
      expect(page.total).toBe(page.unreadCount);
      expect((await summary(conserjeA)).unread).toBe(page.unreadCount);

      const next = await list(
        conserjeA,
        `limit=2&unread=true&cursor=${page.nextCursor}`,
      );
      const firstIds = new Set(page.notifications.map((n) => n.id));
      expect(next.notifications.every((n) => !firstIds.has(n.id))).toBe(true);
      // Orden: del más nuevo al más antiguo.
      const times = [...page.notifications, ...next.notifications].map((n) =>
        Date.parse(String(n.createdAt)),
      );
      expect([...times].sort((a, b) => b - a)).toEqual(times);

      expect(
        (await list(conserjeA, 'topic=system')).notifications.every(
          (n) => n.topic === 'system',
        ),
      ).toBe(true);
      expect((await list(conserjeA, 'q=%25')).notifications).toHaveLength(0); // comodín literal
      expect(
        (await conserjeA.http.get(`${API}/notifications?cursor=basura`)).status,
      ).toBe(400);
      expect(
        (await conserjeA.http.get(`${API}/notifications?limit=1000`)).status,
      ).toBe(400);
      expect(
        (
          await conserjeA.http.get(
            `${API}/notifications?recipientId=${host.id}`,
          )
        ).status,
      ).toBe(400);
    });

    it('leer, borrar (lógico), deshacer, detalle con "también lo recibieron N" y aislamiento', async () => {
      const attemptId = await createPendingVehicle();
      const mine = await eventually(
        async () =>
          ofEvent(
            (await list(conserjeA)).notifications,
            'vehicle.pending',
            (n) => JSON.stringify(n.data).includes(attemptId),
          ),
        (rows) => rows.length === 1,
        'aviso para el detalle',
      );
      const id = stringAt(mine[0], 'id', 'aviso');

      // Detalle: cuántos más lo recibieron. Los nombres los ve quien puede ver a
      // los usuarios del condominio (`users.read`, como el Conserje), ya NO por
      // `notifications.receive-admin`.
      const detail = asObject(
        ensureStatus(
          await conserjeA.http.get(`${API}/notifications/${id}`),
          [200],
          'detalle',
        ).json,
        'detalle',
      );
      expect(asObject(detail.alsoReceivedBy, 'also')).toEqual({
        count: 1,
        people: [{ id: conserjeB.id, name: conserjeB.name }],
      });
      expect(typeof detail.serverNow).toBe('string');

      // Otro usuario (aun del mismo condominio u otro) no lo ve ni lo toca.
      expect(
        (await conserjeB.http.get(`${API}/notifications/${id}`)).status,
      ).toBe(404);
      expect(
        (await conserjeOther.http.get(`${API}/notifications/${id}`)).status,
      ).toBe(404);
      expect(
        (await conserjeOther.http.delete(`${API}/notifications/${id}`)).status,
      ).toBe(404);
      const foreignRead = ensureStatus(
        await conserjeOther.http.post(`${API}/notifications/mark-as-read`, {
          notificationIds: [id],
        }),
        [200],
        'marcar ajeno',
      );
      expect(asObject(foreignRead.json, 'r').updated).toBe(0);
      expect(
        (await conserjeB.http.post(`${API}/notifications/${id}/restore`, {}))
          .status,
      ).toBe(404);

      // Leer uno.
      const before = (await summary(conserjeA)).unread;
      ensureStatus(
        await conserjeA.http.post(`${API}/notifications/mark-as-read`, {
          notificationIds: [id],
        }),
        [200],
        'leer',
      );
      expect((await summary(conserjeA)).unread).toBe(before - 1);

      // Borrar (lógico) y deshacer.
      expect(
        (await conserjeA.http.delete(`${API}/notifications/${id}`)).status,
      ).toBe(200);
      expect(
        JSON.stringify((await list(conserjeA)).notifications),
      ).not.toContain(id);
      expect(
        (await conserjeA.http.get(`${API}/notifications/${id}`)).status,
      ).toBe(404);
      const deletedRow = await withDb((client) =>
        client.query<{ deletedAt: Date | null }>(
          `SELECT "deletedAt" FROM notifications WHERE id = $1`,
          [id],
        ),
      );
      expect(deletedRow.rows[0].deletedAt).not.toBeNull(); // la fila sigue (borrado lógico)
      const restored = ensureStatus(
        await conserjeA.http.post(`${API}/notifications/${id}/restore`, {}),
        [200],
        'restaurar',
      );
      expect(asObject(restored.json, 'restaurado').id).toBe(id);
      expect(JSON.stringify((await list(conserjeA)).notifications)).toContain(
        id,
      );
    });

    it('quien no puede ver a los usuarios del condominio (el residente) solo ve CUÁNTOS más lo recibieron, nunca sus nombres; y el resumen y la lista traen la hora del servidor', async () => {
      const created = ensureStatus(
        await host.http.post(
          `${API}/visits`,
          pedestrianVisit(`Visita nombres ${uniqueSuffix()}`),
        ),
        [201],
        'crear la visita',
      );
      const visitId = stringAt(created.json, 'id', 'visita');
      const mine = await eventually(
        async () =>
          ofEvent((await list(host)).notifications, 'visit.created', (n) =>
            JSON.stringify(n.data).includes(visitId),
          ),
        (rows) => rows.length === 1,
        'visit.created del anfitrión',
      );

      const detail = asObject(
        ensureStatus(
          await host.http.get(
            `${API}/notifications/${stringAt(mine[0], 'id', 'aviso')}`,
          ),
          [200],
          'detalle',
        ).json,
        'detalle',
      );

      const also = asObject(detail.alsoReceivedBy, 'also');
      expect(Number(also.count)).toBeGreaterThanOrEqual(1); // su familia
      expect(also.people).toBeNull();
      for (const body of [
        detail,
        asObject(
          ensureStatus(
            await host.http.get(`${API}/notifications/summary`),
            [200],
            'resumen',
          ).json,
          'resumen',
        ),
        asObject(
          ensureStatus(
            await host.http.get(`${API}/notifications?limit=1`),
            [200],
            'lista',
          ).json,
          'lista',
        ),
      ]) {
        expect(
          Math.abs(Date.parse(String(body.serverNow)) - Date.now()),
        ).toBeLessThan(60_000);
      }
    });

    it('"eliminar todos" respeta los avisos que siguen pidiendo respuesta', async () => {
      const attemptId = await createPendingVehicle();
      await eventually(
        async () =>
          (await list(conserjeB, 'needsResponse=true')).notifications.length,
        (count) => count > 0,
        'pendiente antes de borrar todo',
      );

      ensureStatus(
        await conserjeB.http.post(`${API}/notifications/delete-all`, {}),
        [200],
        'borrar todo',
      );

      const after = await list(conserjeB);
      const stillPending = after.notifications.filter(
        (n) => n.status === 'pending',
      );
      expect(stillPending.length).toBeGreaterThan(0);
      expect(after.notifications.every((n) => n.status === 'pending')).toBe(
        true,
      );
      // Se resuelve para dejar el estado limpio.
      ensureStatus(
        await conserjeB.http.patch(
          `${API}/detections/pending/${attemptId}/respond`,
          { decision: 'denied' },
        ),
        [200],
        'cerrar el pendiente',
      );
    });
  });

  // ------------------------------------------------- equipos con la app cerrada
  describe('avisos con la app cerrada (Web Push)', () => {
    let pushUser: E2eActor;
    const endpoint = () =>
      `https://fcm.googleapis.com/fcm/send/e2e-${uniqueSuffix()}`;
    const keys = () => ({ p256dh: `B${'a'.repeat(86)}`, auth: 'z'.repeat(22) });
    /** Claves de OTRA suscripción (el navegador de otra persona). */
    const otherKeys = () => ({
      p256dh: `C${'b'.repeat(86)}`,
      auth: 'y'.repeat(22),
    });
    const register = (
      actor: E2eActor,
      ep: string,
      userAgent?: string,
      subscriptionKeys: { p256dh: string; auth: string } = keys(),
    ) =>
      actor.http.request({
        method: 'POST',
        path: `${API}/notifications/push/devices`,
        body: { endpoint: ep, expirationTime: null, keys: subscriptionKeys },
        headers: userAgent ? { 'user-agent': userAgent } : undefined,
      });
    // El endpoint NUNCA va en la URL: la lista no lo recibe y el equipo de ESTE
    // navegador se identifica con `POST /devices/current` (endpoint en el cuerpo).
    const devices = async (actor: E2eActor) =>
      arrayOf(
        ensureStatus(
          await actor.http.get(`${API}/notifications/push/devices`),
          [200],
          'listar equipos',
        ).json,
      );
    const currentDevice = (actor: E2eActor, ep: string) =>
      actor.http.request({
        method: 'POST',
        path: `${API}/notifications/push/devices/current`,
        body: { endpoint: ep },
      });
    const release = (
      client: E2eHttpClient,
      ep: string,
      subscriptionKeys = keys(),
    ) =>
      client.request({
        method: 'POST',
        path: `${API}/notifications/push/devices/release`,
        body: { endpoint: ep, expirationTime: null, keys: subscriptionKeys },
      });
    const arrayOf = (json: unknown): JsonObject[] => {
      if (!Array.isArray(json)) throw new Error('se esperaba un arreglo');
      return json.map((entry) => asObject(entry, 'equipo'));
    };

    beforeAll(async () => {
      // Un residente que NO recibe avisos durante las pruebas (nunca se le envía nada real).
      const solo = await scenario.createHousehold(condo.admin, 'push');
      pushUser = await scenario.createMember(condo.admin, {
        label: 'Residente push',
        roles: ['Residente'],
        familyId: solo.familyId,
      });
    });

    it('config: activado, con la clave pública (nunca la privada)', async () => {
      const response = ensureStatus(
        await pushUser.http.get(`${API}/notifications/push/config`),
        [200],
        'config',
      );
      const body = asObject(response.json, 'config');
      expect(body.enabled).toBe(true);
      expect(String(body.publicKey)).toMatch(/^[A-Za-z0-9_-]{87}$/);
      expect(Object.keys(body).sort()).toEqual(['enabled', 'publicKey']);
    });

    it('alta idempotente, etiqueta del equipo, "este equipo" y nunca el endpoint ni las claves', async () => {
      const ep = endpoint();
      const first = ensureStatus(
        await register(
          pushUser,
          ep,
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        ),
        [201],
        'registrar equipo',
      );
      const second = ensureStatus(
        await register(pushUser, ep),
        [201],
        'registrar de nuevo',
      );
      expect(stringAt(second.json, 'id', 'equipo')).toBe(
        stringAt(first.json, 'id', 'equipo'),
      );
      expect(asObject(first.json, 'equipo')).toMatchObject({
        label: 'Chrome en Windows',
        current: true,
      });

      const mine = await devices(pushUser);
      expect(mine).toHaveLength(1);
      // La lista no marca "este equipo": eso lo hace el endpoint con el cuerpo.
      expect(mine[0]).not.toHaveProperty('current');
      const current = ensureStatus(
        await currentDevice(pushUser, ep),
        [200],
        'identificar este equipo',
      );
      expect(asObject(current.json, 'equipo')).toMatchObject({
        id: stringAt(first.json, 'id', 'equipo'),
        current: true,
      });
      expect((await currentDevice(pushUser, endpoint())).status).toBe(404);
      expect((await currentDevice(host, ep)).status).toBe(404);
      for (const text of [
        first.text,
        second.text,
        current.text,
        JSON.stringify(mine),
      ]) {
        expect(text).not.toContain('fcm.googleapis.com');
        expect(text).not.toContain('e2e-');
        expect(text).not.toContain(keys().p256dh);
        expect(text).not.toContain(keys().auth);
      }

      // Otro usuario no lo ve ni lo puede quitar (404).
      expect(await devices(host)).toHaveLength(0);
      const id = stringAt(first.json, 'id', 'equipo');
      expect(
        (await host.http.delete(`${API}/notifications/push/devices/${id}`))
          .status,
      ).toBe(404);
      expect(
        (
          await host.http.post(
            `${API}/notifications/push/devices/${id}/test`,
            {},
          )
        ).status,
      ).toBe(404);

      // Quitar: baja lógica.
      expect(
        (await pushUser.http.delete(`${API}/notifications/push/devices/${id}`))
          .status,
      ).toBe(204);
      expect(await devices(pushUser)).toHaveLength(0);
      const row = await withDb((client) =>
        client.query<{ deletedAt: Date | null }>(
          `SELECT "deletedAt" FROM push_devices WHERE id = $1`,
          [id],
        ),
      );
      expect(row.rows[0].deletedAt).not.toBeNull();

      // Su alta y su baja quedan auditadas sin el endpoint ni las claves.
      const audits = await eventually(
        () =>
          withDb(async (client) => {
            const result = await client.query<{
              action: string;
              newValue: unknown;
              oldValue: unknown;
              metadata: unknown;
            }>(
              `SELECT action, "newValue", "oldValue", metadata FROM audit_logs
                WHERE module = 'NOTIFICATIONS' AND "entityType" = 'PushDevice' AND "userId" = $1`,
              [pushUser.id],
            );
            return result.rows;
          }),
        (rows) =>
          rows.some((r) => r.action === 'CREATE') &&
          rows.some((r) => r.action === 'DELETE'),
        'auditoría de equipos',
      );
      const serialized = JSON.stringify(audits);
      expect(serialized).not.toContain('fcm.googleapis.com');
      expect(serialized).not.toContain(keys().p256dh);
      expect(serialized).not.toContain(keys().auth);
      expect(serialized).toContain('Chrome en Windows');
    });

    it.each([
      ['http plano', 'http://fcm.googleapis.com/fcm/send/x'],
      ['host de otro dominio', 'https://example.com/push'],
      ['IP interna (SSRF)', 'https://10.0.0.5/push'],
      [
        'metadatos de la nube (SSRF)',
        'https://169.254.169.254/latest/meta-data',
      ],
      ['sufijo engañoso', 'https://fcm.googleapis.com.evil.com/x'],
      ['credenciales en la URL', 'https://u:p@fcm.googleapis.com/x'],
      ['puerto', 'https://fcm.googleapis.com:8443/x'],
    ])(
      'rechaza un endpoint %s (lista blanca de servicios de push)',
      async (_label, ep) => {
        const response = await register(pushUser, ep);
        expect(response.status).toBe(400);
        expect(response.text).not.toContain('Internal');
      },
    );

    it('rechaza claves mal formadas y cuerpos incompletos (400)', async () => {
      const bad = await pushUser.http.post(
        `${API}/notifications/push/devices`,
        {
          endpoint: endpoint(),
          keys: { p256dh: 'corta', auth: 'x' },
        },
      );
      expect(bad.status).toBe(400);
      expect(
        (
          await pushUser.http.post(`${API}/notifications/push/devices`, {
            endpoint: endpoint(),
          })
        ).status,
      ).toBe(400);
    });

    describe('traspaso de un equipo que ya es de OTRA persona (prueba de posesión)', () => {
      let shared: E2eActor;
      let intruder: E2eActor;

      beforeAll(async () => {
        const member = async (label: string) =>
          scenario.createMember(condo.admin, {
            label,
            roles: ['Residente'],
            familyId: (await scenario.createHousehold(condo.admin, 'traspaso'))
              .familyId,
          });
        shared = await member('Residente equipo compartido');
        intruder = await member('Residente intruso');
      });

      it('con las MISMAS claves pasa a la nueva persona (tablet compartida); con claves distintas, 409 sin decir de quién es', async () => {
        const ep = endpoint();
        const first = ensureStatus(
          await register(shared, ep),
          [201],
          'registrar el equipo compartido',
        );
        const id = stringAt(first.json, 'id', 'equipo');

        // Quien solo conoce el endpoint NO se lo quita al dueño.
        const stolen = await register(intruder, ep, undefined, otherKeys());
        expect(stolen.status).toBe(409);
        expect(stolen.text).not.toContain(shared.email);
        expect(stolen.text).not.toContain(shared.id);
        expect(stolen.text).not.toContain(id);
        expect(await devices(shared)).toHaveLength(1);
        expect(await devices(intruder)).toHaveLength(0);

        // Con una sola de las dos claves tampoco.
        const half = await register(intruder, ep, undefined, {
          p256dh: keys().p256dh,
          auth: otherKeys().auth,
        });
        expect(half.status).toBe(409);

        // La misma suscripción (otra persona usa la misma tablet): se traspasa.
        const moved = ensureStatus(
          await register(intruder, ep),
          [201],
          'traspaso con la misma suscripción',
        );
        expect(stringAt(moved.json, 'id', 'equipo')).toBe(id);
        expect(await devices(shared)).toHaveLength(0);
        expect(await devices(intruder)).toHaveLength(1);

        // Y el dueño anterior ya no puede darlo de baja (404): ahora es de otra persona.
        expect(
          (await shared.http.delete(`${API}/notifications/push/devices/${id}`))
            .status,
        ).toBe(404);
        expect(
          (
            await intruder.http.delete(
              `${API}/notifications/push/devices/${id}`,
            )
          ).status,
        ).toBe(204);
      });

      it('la baja por prueba de posesión funciona SIN sesión (la sesión venció): solo con las claves correctas, con límite de tasa', async () => {
        const ep = endpoint();
        ensureStatus(await register(shared, ep), [201], 'registrar');
        const anonymous = scenario.newClient();

        // Claves de otra suscripción: no hace nada y no lo dice.
        expect((await release(anonymous, ep, otherKeys())).status).toBe(204);
        expect(await devices(shared)).toHaveLength(1);
        // Un endpoint que no existe responde igual (no es un oráculo).
        expect((await release(anonymous, endpoint(), keys())).status).toBe(204);
        // Cuerpo inválido: 400.
        expect(
          (
            await anonymous.request({
              method: 'POST',
              path: `${API}/notifications/push/devices/release`,
              body: { endpoint: 'https://example.com/x', keys: keys() },
            })
          ).status,
        ).toBe(400);

        // Con la suscripción correcta se da de baja, sin cookie.
        expect((await release(anonymous, ep)).status).toBe(204);
        expect(await devices(shared)).toHaveLength(0);
        const row = await withDb((client) =>
          client.query<{ deletedAt: Date | null }>(
            `SELECT "deletedAt" FROM push_devices WHERE "userId" = $1 AND endpoint = $2`,
            [shared.id, ep],
          ),
        );
        expect(row.rows[0].deletedAt).not.toBeNull();

        // Límite de tasa por IP: no sirve para probar endpoints sin parar.
        const statuses: number[] = [];
        for (let i = 0; i < 25; i += 1) {
          statuses.push((await release(anonymous, endpoint(), keys())).status);
        }
        expect(statuses).toContain(429);
      });
    });

    it('tope de equipos por usuario (10): el 11 recibe 409; uno ya registrado se actualiza igual', async () => {
      const capped = await scenario.createMember(condo.admin, {
        label: 'Residente tope',
        roles: ['Residente'],
        familyId: (await scenario.createHousehold(condo.admin, 'tope'))
          .familyId,
      });
      const registered: string[] = [];
      for (let i = 0; i < 10; i += 1) {
        const ep = endpoint();
        registered.push(ep);
        ensureStatus(
          await register(capped, ep),
          [201],
          `registrar equipo ${i + 1}`,
        );
      }
      const eleventh = await register(capped, endpoint());
      expect(eleventh.status).toBe(409);
      expect((await register(capped, registered[3])).status).toBe(201);
      for (const device of await devices(capped)) {
        expect(
          (
            await capped.http.delete(
              `${API}/notifications/push/devices/${stringAt(device, 'id', 'equipo')}`,
            )
          ).status,
        ).toBe(204);
      }
    });
  });
});
