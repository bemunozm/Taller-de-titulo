import type { DataSource } from 'typeorm';
import { BACKFILL_SQL } from '../media-backfill/media-backfill.service';
import { assertSqlParams } from '../test-utils/sql-params';
import { createErasureTransaction } from './erasure.repository';
import type { SubjectErasureRequest } from './erasure-request';
import { RetentionRepository } from './retention.repository';
import {
  SET_BASED_SWEEPS,
  batchStatement,
  countStatement,
  mediaApplyStatement,
  mediaBatchStatement,
} from './retention-sql';

/**
 * Contrato de parámetros del SQL crudo de esta rama: cada sentencia, con sus
 * parámetros REALES, tiene la numeración `$n` completa y valores del tipo del
 * cast. No reemplaza a una BD real (un `unnest(4::uuid[])` pasó los tests de
 * strings y falló en Postgres), pero habría atrapado ese error.
 */
const ORG = '0b5d6d35-2f6a-4f53-9d16-5b8f3e3c0a01';
const ID1 = '11111111-2222-4333-8444-555555555551';
const ID2 = '11111111-2222-4333-8444-555555555552';
const KEY = `org/${ORG}/plates/2026/12/04/${ID1}-crop.jpg`;

const READ = [
  { id: ID1, plateCropKey: KEY, fullFrameKey: null },
  { id: ID2, plateCropKey: null, fullFrameKey: `${KEY}-frame` },
];
const CLEARED = { cropIds: [ID1], frameIds: [ID2], read: READ };

/** Una fila con todas las columnas que alguna consulta lee. */
const ROW = {
  count: 0,
  affected: 0,
  id: ID1,
  mediaKey: null,
  plateCropKey: null,
  fullFrameKey: null,
  sessionKey: 's1',
  sessionId: 's1',
  detections: 0,
  accessAttempts: 0,
};

describe('SQL crudo: numeración y tipos de parámetros', () => {
  describe('retención (RetentionRepository con un DataSource que registra)', () => {
    it('toda sentencia que emite el repositorio es coherente', async () => {
      const seen: Array<{ sql: string; params: unknown[] }> = [];
      const dataSource = {
        query: (sql: string, params: unknown[]) => {
          seen.push({ sql, params });
          return Promise.resolve([ROW]);
        },
      } as unknown as DataSource;
      const repository = new RetentionRepository(dataSource);

      for (const sweep of SET_BASED_SWEEPS) {
        await repository.countSetBased(sweep, 30);
        await repository.runSetBasedBatch(sweep, 30, 500);
        if (sweep.mediaKeyColumn) {
          await repository.findMediaBatch(sweep, 30, 500, [ID1]);
          await repository.applyMediaBatch(sweep, [
            { id: ID1, mediaKey: KEY },
            { id: ID2, mediaKey: null },
          ]);
        }
      }
      await repository.countDetectionImages(30);
      await repository.findDetectionImageBatch(30, 500, [ID1]);
      await repository.clearDetectionImages([ID1, ID2], CLEARED);
      await repository.countDetectionsToAnonymize(90);
      await repository.findDetectionsToAnonymize(90, 500);
      await repository.anonymizeDetections([ID1, ID2], CLEARED);
      await repository.anonymizeStalePassages();
      await repository.countDisabledUsersToAnonymize(30);
      await repository.findDisabledUsersToAnonymize(30, 50, [ID1]);

      expect(seen.length).toBeGreaterThan(30);
      seen.forEach(({ sql, params }, index) =>
        assertSqlParams(sql, params, `retención #${index}`),
      );
    });

    it('las sentencias de retention-sql (lote, conteo, medios) con parámetros reales', () => {
      for (const sweep of SET_BASED_SWEEPS) {
        const count = countStatement(sweep, 30);
        assertSqlParams(count.sql, count.params, `count ${sweep.category}`);
        const batch = batchStatement(sweep, 30, 500);
        assertSqlParams(batch.sql, batch.params, `batch ${sweep.category}`);
        if (sweep.mediaKeyColumn) {
          const find = mediaBatchStatement(sweep, 30, 500, [ID1]);
          assertSqlParams(
            find.sql,
            find.params,
            `mediaBatch ${sweep.category}`,
          );
          const apply = mediaApplyStatement(sweep, [
            { id: ID1, mediaKey: KEY },
          ]);
          assertSqlParams(
            apply.sql,
            apply.params,
            `mediaApply ${sweep.category}`,
          );
        }
      }
    });
  });

  describe('supresión (transacción con un ejecutor que registra)', () => {
    it('toda sentencia es coherente, por RUT y por patente', async () => {
      const seen: Array<{ sql: string; params: unknown[] }> = [];
      const tx = createErasureTransaction((sql, params) => {
        seen.push({ sql, params });
        return Promise.resolve([ROW]);
      });
      const requests: SubjectErasureRequest[] = [
        { kind: 'rut', key: '123456785', organizationId: ORG },
        { kind: 'plate', key: 'BBCD12', organizationId: ORG },
      ];
      const links = {
        visitIds: [ID1],
        sessionKeys: ['s1'],
        detectionIds: [ID2],
      };

      for (const request of requests) {
        for (const scope of ['erasable', 'kept'] as const) {
          await tx.findVisits(request, scope, 501);
          await tx.findSessions(request, [ID1], scope, 501);
          await tx.findDetections(request, scope, 501);
          await tx.findVisitorVehicles(request, scope, 501);
        }
        await tx.anonymizePassages(request);
        await tx.deleteNotifications(request, links, links, 500);
      }
      await tx.anonymizeVisits([ID1]);
      await tx.anonymizeSessions([ID1]);
      await tx.anonymizeDetections([ID1, ID2], CLEARED);
      await tx.deleteVisitorVehicles([ID1]);
      await tx.deletePendingActions(ORG, ['s1'], 500);

      expect(seen.length).toBeGreaterThan(15);
      seen.forEach(({ sql, params }, index) =>
        assertSqlParams(sql, params, `supresión #${index}`),
      );
    });
  });

  describe('traspaso (media-backfill)', () => {
    it('lecturas y UPDATE condicionados con sus parámetros', () => {
      const cursor = '00000000-0000-0000-0000-000000000000';
      for (const [name, task] of Object.entries(BACKFILL_SQL.IMAGE_TASKS)) {
        assertSqlParams(task.select, [cursor, 10], `${name} select`);
        assertSqlParams(task.set, [KEY, ID1], `${name} set`);
        assertSqlParams(task.clear, [ID1], `${name} clear`);
      }
      assertSqlParams(BACKFILL_SQL.FULL_FRAME_CLEAR_SQL, [], 'full_frame');
      assertSqlParams(
        BACKFILL_SQL.PROFILE_SELECT,
        [cursor, 10],
        'perfil select',
      );
      assertSqlParams(
        BACKFILL_SQL.PROFILE_SET,
        [KEY, ID1, 'https://res.cloudinary.com/x.jpg'],
        'perfil set',
      );
    });
  });
});
