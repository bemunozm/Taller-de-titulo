import { PendingActionStatus } from '../agent/entities/pending-action.entity';
import { SessionStatus } from '../digital-concierge/entities/concierge-session.entity';
import { VisitStatus } from '../visits/entities/visit.entity';
import { ANONYMIZED_MARKER } from './privacy-identifiers';
import {
  batchStatement,
  countStatement,
  DELETABLE_PENDING_ACTION_STATUSES,
  VISIT_CLOSED_AT_SQL,
  RATE_LIMIT_MAX_AGE_MS,
  SET_BASED_SWEEPS,
  type SetBasedCategory,
  type SetBasedSweep,
  TERMINAL_SESSION_STATUSES,
  TERMINAL_VISIT_STATUSES,
  mediaApplyStatement,
  mediaBatchStatement,
} from './retention-sql';

function sweep(category: SetBasedCategory): SetBasedSweep {
  const found = SET_BASED_SWEEPS.find((entry) => entry.category === category);
  if (!found) {
    throw new Error(category);
  }
  return found;
}

/**
 * Fase 4 · P7.R: el SQL de las categorías set-based de la retención. La
 * ejecución real contra Postgres se verificó con la sonda de la P7.R; acá se
 * fijan las reglas que no se pueden romper (estados, plazos, lotes).
 */
describe('retention-sql (Fase 4 · P7.R)', () => {
  it('cada categoría tiene su plazo de la tabla del §3 (o vencimiento propio)', () => {
    expect(
      Object.fromEntries(SET_BASED_SWEEPS.map((s) => [s.category, s.period])),
    ).toEqual({
      anomalyImages: 'RETENTION_IMAGES_DAYS',
      vehicleCrossingImages: 'RETENTION_IMAGES_DAYS',
      pedestrianPassageImages: 'RETENTION_IMAGES_DAYS',
      pedestrianPassageFaceShots: 'RETENTION_IMAGES_DAYS',
      faceIdentifications: 'RETENTION_IMAGES_DAYS',
      visits: 'RETENTION_VISITS_DAYS',
      conciergeSessions: 'RETENTION_VISITS_DAYS',
      visitorVehicles: 'RETENTION_VISITS_DAYS',
      vehicleCrossingsAnonymize: 'RETENTION_ACCESS_LOG_DAYS',
      anomalies: 'RETENTION_ANOMALIES_DAYS',
      pedestrianPassages: 'RETENTION_ANOMALIES_DAYS',
      householdInvitationsClosed: 'RETENTION_INVITATIONS_CLOSED_DAYS',
      householdInvitationsApproved: 'RETENTION_INVITATIONS_APPROVED_DAYS',
      notifications: 'RETENTION_NOTIFICATIONS_DAYS',
      pushDevices: null,
      faceCameraLearnedExpired: 'FACE_CAMERA_LEARNED_TTL_DAYS',
      faceEnrollmentsPurge: null,
      pedestrianPassageFaceShotsPurge: null,
      biometricConsentEvidence: 'RETENTION_BIOMETRIC_EVIDENCE_DAYS',
      pendingActions: 'RETENTION_PENDING_ACTIONS_DAYS',
      auditLogs: 'RETENTION_AUDIT_DAYS',
      systemLogs: 'RETENTION_SYSTEM_LOGS_DAYS',
      authSessions: null,
      authVerifications: null,
      pendingEmailChanges: null,
      authRateLimits: null,
    });
  });

  it('acciones: imágenes se purgan, visitas y sesiones se anonimizan, el resto se borra', () => {
    expect(
      Object.fromEntries(SET_BASED_SWEEPS.map((s) => [s.category, s.action])),
    ).toEqual({
      anomalyImages: 'purge-images',
      vehicleCrossingImages: 'purge-images',
      pedestrianPassageImages: 'purge-images',
      pedestrianPassageFaceShots: 'delete',
      faceIdentifications: 'delete',
      visits: 'anonymize',
      conciergeSessions: 'anonymize',
      visitorVehicles: 'delete',
      vehicleCrossingsAnonymize: 'anonymize',
      anomalies: 'delete',
      pedestrianPassages: 'delete',
      householdInvitationsClosed: 'anonymize',
      householdInvitationsApproved: 'anonymize',
      notifications: 'delete',
      pushDevices: 'delete',
      faceCameraLearnedExpired: 'anonymize',
      faceEnrollmentsPurge: 'purge-images',
      pedestrianPassageFaceShotsPurge: 'delete',
      biometricConsentEvidence: 'anonymize',
      pendingActions: 'delete',
      auditLogs: 'delete',
      systemLogs: 'delete',
      authSessions: 'delete',
      authVerifications: 'delete',
      pendingEmailChanges: 'delete',
      authRateLimits: 'delete',
    });
  });

  it('RETENTION_ENABLED solo gobierna los datos personales: la limpieza técnica es push_devices, system_logs y better-auth', () => {
    expect(
      SET_BASED_SWEEPS.filter((s) => s.kind === 'technical').map(
        (s) => s.category,
      ),
    ).toEqual([
      'pushDevices',
      'faceEnrollmentsPurge',
      'pedestrianPassageFaceShotsPurge',
      'systemLogs',
      'authSessions',
      'authVerifications',
      'pendingEmailChanges',
      'authRateLimits',
    ]);
    expect(
      SET_BASED_SWEEPS.filter((s) => s.kind === 'personal').map(
        (s) => s.category,
      ),
    ).toEqual([
      'anomalyImages',
      'vehicleCrossingImages',
      'pedestrianPassageImages',
      'pedestrianPassageFaceShots',
      'faceIdentifications',
      'visits',
      'conciergeSessions',
      'visitorVehicles',
      'vehicleCrossingsAnonymize',
      'anomalies',
      'pedestrianPassages',
      'householdInvitationsClosed',
      'householdInvitationsApproved',
      'notifications',
      'faceCameraLearnedExpired',
      'biometricConsentEvidence',
      'pendingActions',
      'auditLogs',
    ]);
  });

  describe('evidencia del consentimiento biométrico revocado (IP y user-agent)', () => {
    const evidence = SET_BASED_SWEEPS.find(
      (s) => s.category === 'biometricConsentEvidence',
    );

    it('solo toca consentimientos REVOCADOS vencidos y con algo que anular; nunca uno vigente', () => {
      expect(evidence?.kind).toBe('personal');
      expect(evidence?.where).toContain('"revokedAt" IS NOT NULL');
      expect(evidence?.where).toContain(
        '"revokedAt" < now() - make_interval(days => $1::int)',
      );
      expect(evidence?.where).toContain(
        '("ip" IS NOT NULL OR "userAgent" IS NOT NULL)',
      );
      expect(evidence?.table).toBe('biometric_consents');
    });

    it('anula solo IP y user-agent: la fila y el hash del texto se conservan', () => {
      expect(evidence?.set).toContain('"ip" = NULL');
      expect(evidence?.set).toContain('"userAgent" = NULL');
      for (const kept of [
        'textVersion',
        'textSha256',
        'ageAtGrant',
        'revokedAt',
        'revokeReason',
        'grantedAt',
      ]) {
        expect(evidence?.set).not.toContain(kept);
      }
      expect(evidence?.action).toBe('anonymize');
      expect(evidence?.mediaKeyColumn).toBeUndefined();
    });

    it('el lote lo actualiza (no lo borra) con el plazo como primer parámetro', () => {
      const statement = batchStatement(evidence as SetBasedSweep, 365, 500);
      expect(statement.sql).toContain('UPDATE "biometric_consents" t SET');
      expect(statement.sql).not.toContain('DELETE FROM');
      expect(statement.params).toEqual([365, 500]);
    });
  });

  describe('solicitudes de invitación del hogar: datos del invitado a NULL, la fila se conserva', () => {
    const closed = SET_BASED_SWEEPS.find(
      (s) => s.category === 'householdInvitationsClosed',
    );
    const approved = SET_BASED_SWEEPS.find(
      (s) => s.category === 'householdInvitationsApproved',
    );

    it('rechazadas, canceladas y vencidas (90 días); aprobadas aparte (30 días); NUNCA las pendientes', () => {
      expect(closed?.where).toContain(
        `"status"::text IN ('rejected', 'cancelled', 'expired')`,
      );
      expect(approved?.where).toContain(`"status"::text = 'approved'`);
      for (const sweep of [closed, approved]) {
        expect(sweep?.where).not.toContain('pending');
        expect(sweep?.where).toContain('COALESCE("decidedAt", "updatedAt")');
        expect(sweep?.action).toBe('anonymize');
        expect(sweep?.kind).toBe('personal');
      }
    });

    it('el SET pone en NULL rut, name, email, phone, age y rejectionReason y no borra la fila', () => {
      for (const sweep of [closed, approved]) {
        for (const column of [
          'rut',
          'name',
          'email',
          'phone',
          'age',
          'rejectionReason',
        ]) {
          expect(sweep?.set).toContain(`"${column}" = NULL`);
        }
        expect(sweep?.action).not.toBe('delete');
      }
    });

    it('es idempotente: solo toma filas que aún conservan algún dato personal', () => {
      for (const sweep of [closed, approved]) {
        expect(sweep?.where).toContain('"rut" IS NOT NULL');
        expect(sweep?.where).toContain('"rejectionReason" IS NOT NULL');
      }
    });
  });

  describe('visitas: solo terminales, nunca las vigentes', () => {
    it('los estados terminales son exactamente COMPLETED/CANCELLED/EXPIRED/DENIED', () => {
      expect([...TERMINAL_VISIT_STATUSES].sort()).toEqual(
        [
          VisitStatus.CANCELLED,
          VisitStatus.COMPLETED,
          VisitStatus.DENIED,
          VisitStatus.EXPIRED,
        ].sort(),
      );
      for (const vigente of [
        VisitStatus.AWAITING_APPROVAL,
        VisitStatus.PENDING,
        VisitStatus.ACTIVE,
        VisitStatus.READY_FOR_REENTRY,
      ]) {
        expect(TERMINAL_VISIT_STATUSES).not.toContain(vigente);
      }
    });

    it('cierre = COALESCE(exitTime, LEAST(validUntil, updatedAt)) (una cancelada cierra al cancelarse); excluye lo ya anonimizado', () => {
      expect(VISIT_CLOSED_AT_SQL).toBe(
        'COALESCE("exitTime", LEAST("validUntil", "updatedAt"))',
      );
      const { sql, params } = countStatement(sweep('visits'), 90);
      expect(sql).toContain('"anonymizedAt" IS NULL');
      expect(sql).toContain('"status"::text = ANY($2::text[])');
      expect(sql).toContain(
        'COALESCE("exitTime", LEAST("validUntil", "updatedAt")) < now() - make_interval(days => $1::int)',
      );
      expect(params).toEqual([90, [...TERMINAL_VISIT_STATUSES]]);
    });

    it('borrado lógico: el barrido NO filtra por deletedAt (una visita eliminada igual se anonimiza al vencer el plazo)', () => {
      const count = countStatement(sweep('visits'), 90);
      const batch = batchStatement(sweep('visits'), 90, 500);
      expect(count.sql).not.toContain('deletedAt');
      expect(batch.sql).not.toContain('deletedAt');
    });

    it('el lote anonimiza con el marcador y fija anonymizedAt', () => {
      const { sql, params } = batchStatement(sweep('visits'), 90, 500);
      expect(sql).toContain('FOR UPDATE SKIP LOCKED');
      expect(sql).toContain('LIMIT $3');
      expect(sql).toContain('"visitorName" = $4');
      for (const column of [
        '"visitorRut" = NULL',
        '"visitorPhone" = NULL',
        '"requestedPlate" = NULL',
        '"reason" = NULL',
        '"qrCode" = NULL',
        '"shortCode" = NULL',
        // La patente vive en `vehicles`: la visita suelta su vehículo.
        '"vehicleId" = NULL',
        '"anonymizedAt" = COALESCE(t."anonymizedAt", now())',
      ]) {
        expect(sql).toContain(column);
      }
      expect(params).toEqual([
        90,
        [...TERMINAL_VISIT_STATUSES],
        500,
        ANONYMIZED_MARKER,
      ]);
    });
  });

  describe('sesiones del conserje: nunca una ACTIVE', () => {
    it('terminales = COMPLETED/CANCELLED/TIMEOUT', () => {
      expect([...TERMINAL_SESSION_STATUSES].sort()).toEqual(
        [
          SessionStatus.CANCELLED,
          SessionStatus.COMPLETED,
          SessionStatus.TIMEOUT,
        ].sort(),
      );
      expect(TERMINAL_SESSION_STATUSES).not.toContain(SessionStatus.ACTIVE);
    });

    it('anonimiza datos, nombres de residentsNotified (conserva ids) y transcript/functionCalls', () => {
      const { sql, params } = batchStatement(
        sweep('conciergeSessions'),
        90,
        500,
      );
      expect(sql).toContain('"anonymizedAt" IS NULL');
      expect(sql).toContain('COALESCE("endTime", "updatedAt") < now()');
      for (const column of [
        '"visitorName" = NULL',
        '"visitorRut" = NULL',
        '"visitorPhone" = NULL',
        '"vehiclePlate" = NULL',
        '"visitReason" = NULL',
        `"transcript" = '[]'::jsonb`,
        `"functionCalls" = '[]'::jsonb`,
      ]) {
        expect(sql).toContain(column);
      }
      expect(sql).toContain(
        `jsonb_build_object('id', e.value -> 'id', 'name', NULL)`,
      );
      expect(params).toEqual([90, [...TERMINAL_SESSION_STATUSES], 500]);
    });
  });

  it('acciones pendientes: se borran TODAS al cumplir el plazo, también PENDING (no son ejecutables pasados 15 min)', () => {
    expect(DELETABLE_PENDING_ACTION_STATUSES).toContain(
      PendingActionStatus.PENDING,
    );
    expect([...DELETABLE_PENDING_ACTION_STATUSES].sort()).toEqual(
      Object.values(PendingActionStatus).sort(),
    );
    const { sql, params } = batchStatement(sweep('pendingActions'), 90, 500);
    expect(sql).toBe(
      `WITH candidates AS (SELECT "id" FROM "pending_actions" WHERE "createdAt" < now() - make_interval(days => $1::int) ORDER BY "createdAt" LIMIT $2 FOR UPDATE SKIP LOCKED), affected AS (DELETE FROM "pending_actions" t USING candidates c WHERE t."id" = c."id" RETURNING 1) SELECT count(*)::int AS "affected" FROM affected`,
    );
    expect(params).toEqual([90, 500]);
  });

  it('vehículos de visita: solo huérfanos (visitante, sin dueño, sin visitas) y viejos', () => {
    const { sql, params } = batchStatement(sweep('visitorVehicles'), 90, 500);
    expect(sql).toContain(
      'FROM "vehicles" WHERE "updatedAt" < now() - make_interval(days => $1::int)',
    );
    expect(sql).toContain(`"vehicles"."accessLevel" = 'visitante'`);
    expect(sql).toContain('"vehicles"."ownerId" IS NULL');
    expect(sql).toContain(
      'NOT EXISTS (SELECT 1 FROM "visits" vv WHERE vv."vehicleId" = "vehicles"."id")',
    );
    expect(sql).toContain('DELETE FROM "vehicles" t USING candidates');
    expect(params).toEqual([90, 500]);
  });

  it.each([
    ['anomalies', 'anomaly_events', '"timestamp"'],
    ['pedestrianPassages', 'pedestrian_passages', '"crossedAt"'],
    ['notifications', 'notifications', '"createdAt"'],
    ['auditLogs', 'audit_logs', '"createdAt"'],
    ['systemLogs', 'system_logs', '"created_at"'],
  ] as const)(
    '%s: borra de %s por %s con el plazo como parámetro',
    (category, table, column) => {
      const { sql, params } = batchStatement(sweep(category), 45, 500);
      expect(sql).toBe(
        `WITH candidates AS (SELECT "id" FROM "${table}" WHERE ${column} < now() - make_interval(days => $1::int) ORDER BY ${column} LIMIT $2 FOR UPDATE SKIP LOCKED), affected AS (DELETE FROM "${table}" t USING candidates c WHERE t."id" = c."id" RETURNING 1) SELECT count(*)::int AS "affected" FROM affected`,
      );
      expect(params).toEqual([45, 500]);
    },
  );

  it('imágenes de anomalías: vacía la clave de R2 y la columna legacy, la fila sigue', () => {
    const { sql } = batchStatement(sweep('anomalyImages'), 30, 500);
    expect(sql).toContain(
      'UPDATE "anomaly_events" t SET "snapshotKey" = NULL, "snapshotJpegB64" = NULL',
    );
    expect(sql).toContain(
      '("snapshotKey" IS NOT NULL OR "snapshotJpegB64" IS NOT NULL)',
    );
  });

  it('bitácora peatonal: la foto se vacía a RETENTION_IMAGES_DAYS y la fila sigue (por crossedAt)', () => {
    const { sql, params } = batchStatement(
      sweep('pedestrianPassageImages'),
      30,
      500,
    );
    expect(sql).toContain(
      'UPDATE "pedestrian_passages" t SET "snapshotKey" = NULL, "snapshotJpegB64" = NULL, "faceKey" = NULL, "faceQuality" = NULL',
    );
    expect(sql).toContain(
      'FROM "pedestrian_passages" WHERE ("snapshotKey" IS NOT NULL OR "snapshotJpegB64" IS NOT NULL OR "faceKey" IS NOT NULL) AND "crossedAt" < now() - make_interval(days => $1::int)',
    );
    expect(sql).toContain('ORDER BY "crossedAt" LIMIT $2');
    expect(params).toEqual([30, 500]);
  });

  describe('categorías con imagen en R2 (mediaKeyColumn)', () => {
    it('solo anomalías, cruces de vehículo, pasos (imágenes y filas), sus recortes de auditoría y los recortes biométricos dados de baja llevan la columna de la clave', () => {
      expect(
        SET_BASED_SWEEPS.filter((s) => s.mediaKeyColumn).map((s) => s.category),
      ).toEqual([
        'anomalyImages',
        'vehicleCrossingImages',
        'pedestrianPassageImages',
        'pedestrianPassageFaceShots',
        'anomalies',
        'pedestrianPassages',
        'faceEnrollmentsPurge',
        'pedestrianPassageFaceShotsPurge',
      ]);
    });

    it('recortes de auditoría: la FILA y el objeto vencen con RETENTION_IMAGES_DAYS, corren antes que el borrado de los pasos y borran el objeto primero', () => {
      const shots = sweep('pedestrianPassageFaceShots');
      expect(shots.kind).toBe('personal');
      expect(shots.action).toBe('delete');
      expect(shots.table).toBe('pedestrian_passage_face_shots');
      expect(shots.mediaKeyColumn).toBe('key');
      const batch = mediaBatchStatement(shots, 30, 500, []);
      expect(batch.sql).toBe(
        'SELECT "id", "key" AS "mediaKey" FROM "pedestrian_passage_face_shots" WHERE "createdAt" < now() - make_interval(days => $1::int) AND NOT ("id" = ANY($2::uuid[])) ORDER BY "createdAt" LIMIT $3',
      );
      const apply = mediaApplyStatement(shots, [
        { id: 's1', mediaKey: 'k/s1.jpg' },
      ]);
      // Condicionado a la clave leída: si cambió entretanto, la fila no se toca.
      expect(apply.sql).toContain(
        'DELETE FROM "pedestrian_passage_face_shots" t USING unnest($1::uuid[], $2::text[]) AS k("rowId", "rowKey") WHERE t."id" = k."rowId" AND t."key" IS NOT DISTINCT FROM k."rowKey"',
      );
      const order = SET_BASED_SWEEPS.map((s) => s.category);
      expect(order.indexOf('pedestrianPassageFaceShots')).toBeLessThan(
        order.indexOf('pedestrianPassages'),
      );
    });

    it('recortes marcados al revocar: barrido TÉCNICO sin plazo (corre aunque RETENTION_ENABLED sea false) sobre purgeAt, con margen de 10 minutos', () => {
      const purge = sweep('pedestrianPassageFaceShotsPurge');
      expect(purge.kind).toBe('technical');
      expect(purge.period).toBeNull();
      expect(purge.where).toContain('"purgeAt" IS NOT NULL');
      expect(purge.where).toContain("interval '10 minutes'");
      expect(purge.mediaKeyColumn).toBe('key');
    });

    it('faceEnrollmentsPurge: solo poses ya dadas de baja con su recorte, técnica y sin plazo; vacía la clave y fija purgedAt', () => {
      const face = sweep('faceEnrollmentsPurge');
      expect(face.kind).toBe('technical');
      expect(face.period).toBeNull();
      expect(face.table).toBe('face_enrollments');
      expect(face.where).toContain('"deletedAt" IS NOT NULL');
      expect(face.where).toContain('"photoKey" IS NOT NULL');
      expect(face.set).toBe('"photoKey" = NULL, "purgedAt" = now()');
      // El vector se anula al dar de baja: el barrido NO lo toca ni lo necesita.
      expect(face.set).not.toContain('embedding');
      const { sql, params } = mediaApplyStatement(face, [
        { id: 'e1', mediaKey: 'users/u/face/e1.jpg' },
      ]);
      expect(sql).toContain(
        'UPDATE "face_enrollments" t SET "photoKey" = NULL',
      );
      // Condicionado a la clave leída: si cambió entretanto, la fila no se toca.
      expect(sql).toContain('t."photoKey" IS NOT DISTINCT FROM k."rowKey"');
      expect(params).toEqual([['e1'], ['users/u/face/e1.jpg']]);
    });

    it('el lote lee id + clave, excluye lo que falló y respeta el orden y el LIMIT', () => {
      const { sql, params } = mediaBatchStatement(sweep('anomalies'), 90, 500, [
        'x1',
      ]);
      expect(sql).toBe(
        'SELECT "id", "snapshotKey" AS "mediaKey" FROM "anomaly_events" WHERE "timestamp" < now() - make_interval(days => $1::int) AND NOT ("id" = ANY($2::uuid[])) ORDER BY "timestamp" LIMIT $3',
      );
      expect(params).toEqual([90, ['x1'], 500]);
    });

    it('imágenes: vacía clave y legacy de las filas con el objeto borrado', () => {
      const { sql, params } = mediaApplyStatement(
        sweep('pedestrianPassageImages'),
        [{ id: 'p1', mediaKey: 'k/p1.jpg' }],
      );
      expect(sql).toContain(
        'UPDATE "pedestrian_passages" t SET "snapshotKey" = NULL, "snapshotJpegB64" = NULL, "faceKey" = NULL, "faceQuality" = NULL FROM unnest($1::uuid[], $2::text[], $3::text[]) AS k("rowId", "rowKey", "rowExtra0") WHERE t."id" = k."rowId" AND t."snapshotKey" IS NOT DISTINCT FROM k."rowKey" AND t."faceKey" IS NOT DISTINCT FROM k."rowExtra0"',
      );
      expect(
        sql.endsWith('SELECT count(*)::int AS "affected" FROM affected'),
      ).toBe(true);
      expect(params).toEqual([['p1'], ['k/p1.jpg'], [null]]);
    });

    it('filas: borra la fila SOLO si su clave sigue siendo la leída (sin clave = NULL)', () => {
      const { sql, params } = mediaApplyStatement(sweep('anomalies'), [
        { id: 'a1', mediaKey: null },
      ]);
      expect(sql).toContain(
        'DELETE FROM "anomaly_events" t USING unnest($1::uuid[], $2::text[]) AS k("rowId", "rowKey") WHERE t."id" = k."rowId" AND t."snapshotKey" IS NOT DISTINCT FROM k."rowKey"',
      );
      expect(params).toEqual([['a1'], [null]]);
    });

    it('los pasos peatonales borran también faceKey y los cruces de vehículo frameKey, y nadie más lo hace', () => {
      expect(
        SET_BASED_SWEEPS.filter((s) => s.extraMediaKeyColumns).map((s) => [
          s.category,
          s.extraMediaKeyColumns,
        ]),
      ).toEqual([
        ['vehicleCrossingImages', ['frameKey']],
        ['pedestrianPassageImages', ['faceKey']],
        ['pedestrianPassages', ['faceKey']],
      ]);
    });

    it('el lote de pasos lee también la clave del rostro (extraKey0)', () => {
      const { sql, params } = mediaBatchStatement(
        sweep('pedestrianPassages'),
        90,
        500,
        [],
      );
      expect(sql).toBe(
        'SELECT "id", "snapshotKey" AS "mediaKey", "faceKey" AS "extraKey0" FROM "pedestrian_passages" WHERE "crossedAt" < now() - make_interval(days => $1::int) AND NOT ("id" = ANY($2::uuid[])) ORDER BY "crossedAt" LIMIT $3',
      );
      expect(params).toEqual([90, [], 500]);
    });

    it('filas de pasos: se borran SOLO si la clave del rostro sigue siendo la leída', () => {
      const { sql, params } = mediaApplyStatement(sweep('pedestrianPassages'), [
        { id: 'p1', mediaKey: 'k/p1.jpg', extraKeys: ['k/p1-face.jpg'] },
        { id: 'p2', mediaKey: null, extraKeys: [null] },
      ]);
      expect(sql).toContain(
        'DELETE FROM "pedestrian_passages" t USING unnest($1::uuid[], $2::text[], $3::text[]) AS k("rowId", "rowKey", "rowExtra0") WHERE t."id" = k."rowId" AND t."snapshotKey" IS NOT DISTINCT FROM k."rowKey" AND t."faceKey" IS NOT DISTINCT FROM k."rowExtra0"',
      );
      expect(params).toEqual([
        ['p1', 'p2'],
        ['k/p1.jpg', null],
        ['k/p1-face.jpg', null],
      ]);
    });

    it('una categoría sin extras mantiene el SQL de siempre (anomalías)', () => {
      const { sql } = mediaApplyStatement(sweep('anomalies'), [
        { id: 'a', mediaKey: 'k' },
      ]);
      expect(sql).not.toContain('rowExtra');
    });

    it('una categoría sin mediaKeyColumn no admite estos lotes', () => {
      expect(() =>
        mediaBatchStatement(sweep('notifications'), 90, 500, []),
      ).toThrow('mediaKeyColumn');
      expect(() =>
        mediaApplyStatement(sweep('notifications'), [
          { id: 'n', mediaKey: null },
        ]),
      ).toThrow('mediaKeyColumn');
    });
  });

  it('las imágenes de la bitácora peatonal corren antes que el borrado de sus filas', () => {
    const order = SET_BASED_SWEEPS.map((s) => s.category);
    expect(order.indexOf('pedestrianPassageImages')).toBeLessThan(
      order.indexOf('pedestrianPassages'),
    );
  });

  it('better-auth: sesiones y verificaciones vencidas; rateLimit de más de 1 día (ms)', () => {
    expect(countStatement(sweep('authSessions'), 0).sql).toContain(
      'FROM "session" WHERE "expiresAt" < now()',
    );
    expect(countStatement(sweep('authVerifications'), 0).sql).toContain(
      'FROM "verification" WHERE "expiresAt" < now()',
    );
    const rateLimit = countStatement(sweep('authRateLimits'), 0);
    expect(rateLimit.sql).toContain(
      '"lastRequest" < (extract(epoch from now()) * 1000)::bigint - $1::bigint',
    );
    expect(rateLimit.params).toEqual([RATE_LIMIT_MAX_AGE_MS]);
    expect(RATE_LIMIT_MAX_AGE_MS).toBe(86_400_000);
  });

  it('un lote siempre devuelve "affected" (CTE) y nunca toma filas bloqueadas', () => {
    for (const entry of SET_BASED_SWEEPS) {
      const { sql } = batchStatement(entry, 10, 500);
      expect(sql).toMatch(/^WITH candidates AS \(SELECT "id" FROM /);
      expect(sql).toContain('FOR UPDATE SKIP LOCKED');
      expect(sql).toMatch(
        /SELECT count\(\*\)::int AS "affected" FROM affected$/,
      );
    }
  });
});
