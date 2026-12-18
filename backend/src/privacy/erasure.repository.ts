import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  ANONYMIZED_MARKER,
  plateKeySql,
  rutKeySql,
} from './privacy-identifiers';
import {
  anonymizeDetectionsWith,
  DETECTION_HAS_PENDING_ATTEMPT_SQL,
  type AnonymizedDetections,
  type ClearedDetectionKeys,
  type SqlExecutor,
} from './retention.repository';
import {
  ANONYMIZE_HOUSEHOLD_INVITATION_SET_SQL,
  ANONYMIZE_SESSION_SET_SQL,
  anonymizeVisitSetSql,
  orphanVisitorVehicleSql,
  TERMINAL_SESSION_STATUSES,
  TERMINAL_VISIT_STATUSES,
} from './retention-sql';
import { MASKED_PLATE } from './privacy-identifiers';
import { firstNumber, requiredString, rowsOf, stringOrNull } from './sql-rows';
import type { SubjectErasureRequest } from './erasure-request';
import { VehicleAccessLevel } from '../vehicles/vehicle-access';
import { cancelPendingInvitations } from '../families/household-invitation-cancellation';
import {
  revokeAndPurgeBiometrics,
  type PendingPhoto,
} from '../biometrics/biometric-purge';

/**
 * Qué parte de las coincidencias se pide: las que se pueden suprimir ya
 * (`erasable`: visitas y sesiones terminales, detecciones sin intento
 * pendiente, vehículos de visita huérfanos) o las vigentes (`kept`), que no
 * se tocan y solo se informan.
 */
export type MatchScope = 'erasable' | 'kept';

/** Registro que coincide con el titular. */
export interface MatchedRecord {
  id: string;
}

/** Sesión del conserje que coincide (con su `sessionId`, que usan las notificaciones). */
export interface MatchedSession extends MatchedRecord {
  sessionKey: string;
}

/** Detección que coincide con la patente. */
export interface MatchedDetection extends MatchedRecord {
  /** Claves de las imágenes en R2 (la supresión las borra por clave). */
  plateCropKey: string | null;
  fullFrameKey: string | null;
}

/** Cruce de vehículo cuya foto o patente corresponde al titular. */
export interface MatchedCrossing extends MatchedRecord {
  /** Claves de las imágenes en R2 (la supresión las borra por clave). */
  snapshotKey: string | null;
  frameKey: string | null;
}

/**
 * Claves de R2 de cruces ya borradas (o inexistentes) que se pueden vaciar,
 * por separado (un fallo en una conserva solo su referencia). `read` son las
 * claves LEÍDAS: el UPDATE se condiciona a ellas.
 */
export interface ClearedCrossingKeys {
  read: readonly MatchedCrossing[];
  snapshotIds: readonly string[];
  frameIds: readonly string[];
}

/** Vínculos de una notificación con registros (en `data`). */
export interface NotificationLinks {
  visitIds: readonly string[];
  sessionKeys: readonly string[];
  detectionIds: readonly string[];
}

/** Operaciones de la supresión dentro de UNA transacción. */
export interface ErasureTransaction {
  findVisits: (
    request: SubjectErasureRequest,
    scope: MatchScope,
    limit: number,
  ) => Promise<MatchedRecord[]>;
  anonymizeVisits: (ids: readonly string[]) => Promise<number>;
  findSessions: (
    request: SubjectErasureRequest,
    visitIds: readonly string[],
    scope: MatchScope,
    limit: number,
  ) => Promise<MatchedSession[]>;
  anonymizeSessions: (ids: readonly string[]) => Promise<number>;
  findDetections: (
    request: SubjectErasureRequest,
    scope: MatchScope,
    limit: number,
  ) => Promise<MatchedDetection[]>;
  anonymizeDetections: (
    ids: readonly string[],
    cleared: ClearedDetectionKeys,
  ) => Promise<AnonymizedDetections>;
  /**
   * Cruces de vehículo (solo por patente) cuya patente emitida, o la de la
   * pasada a la que se enlazaron, es la del titular: su foto muestra el
   * vehículo. Debe correr ANTES de `anonymizePassages` (que enmascara la
   * patente por la que se encuentran los cruces enlazados).
   */
  findCrossings: (
    request: SubjectErasureRequest,
    limit: number,
  ) => Promise<MatchedCrossing[]>;
  /** Enmascara la patente y vacía las claves de R2 ya borradas; devuelve cuántos. */
  anonymizeCrossings: (cleared: ClearedCrossingKeys) => Promise<number>;
  /**
   * Enmascara SIEMPRE (sin la excepción de ventana de la retención) las
   * pasadas (`vehicle_passages`) de esa patente, salvo las que esperan al
   * conserje. Solo para solicitudes por patente.
   */
  anonymizePassages: (request: SubjectErasureRequest) => Promise<number>;
  findVisitorVehicles: (
    request: SubjectErasureRequest,
    scope: MatchScope,
    limit: number,
  ) => Promise<MatchedRecord[]>;
  deleteVisitorVehicles: (ids: readonly string[]) => Promise<number>;
  deleteNotifications: (
    request: SubjectErasureRequest,
    erased: NotificationLinks,
    kept: NotificationLinks,
    limit: number,
  ) => Promise<number>;
  deletePendingActions: (
    organizationId: string,
    sessionKeys: readonly string[],
    limit: number,
  ) => Promise<number>;
  /**
   * Solicitudes de invitación del hogar (`household_invitations`) del
   * condominio cuyo RUT coincide (solo solicitudes por RUT): cancela las
   * pendientes (con su registro de auditoría de sistema) y depura los datos
   * del invitado de todas; la fila se conserva. Devuelve cuántas depuró.
   */
  purgeHouseholdInvitations: (
    request: SubjectErasureRequest,
  ) => Promise<number>;
  /**
   * Biometría (módulo `biometrics`): solo solicitudes por RUT. Revoca el
   * consentimiento vigente (`erasure`) y purga las poses de las cuentas del
   * condominio con ese RUT, dentro de esta misma transacción. Los recortes en
   * R2 los borra el servicio DESPUÉS de confirmar (`photos`).
   */
  purgeBiometrics: (request: SubjectErasureRequest) => Promise<{
    consentsRevoked: number;
    posesPurged: number;
    photos: PendingPhoto[];
    /** Cuentas alcanzadas (para barrer sus recortes huérfanos en R2). */
    userIds: string[];
  }>;
}

/**
 * Coincidencia de una visita con el titular (alias `v`; patente: también la
 * del vehículo asociado, alias `ve`). `$1` = condominio, `$2` = clave.
 */
const VISIT_MATCH_SQL: Record<SubjectErasureRequest['kind'], string> = {
  rut: `${rutKeySql('v."visitorRut"')} = $2`,
  plate: `(${plateKeySql('v."requestedPlate"')} = $2 OR ${plateKeySql('ve."plate"')} = $2)`,
};

/** Coincidencia de una sesión del conserje (alias `s`). */
const SESSION_MATCH_SQL: Record<SubjectErasureRequest['kind'], string> = {
  rut: `${rutKeySql('s."visitorRut"')} = $2`,
  plate: `${plateKeySql('s."vehiclePlate"')} = $2`,
};

/**
 * Coincidencia directa de una notificación por los datos del visitante que
 * copia en `data` (alias `n`; la clave va en `$5`).
 */
const NOTIFICATION_MATCH_SQL: Record<SubjectErasureRequest['kind'], string> = {
  rut: `${rutKeySql(`n."data" -> 'visitor' ->> 'rut'`)} = $5`,
  plate: `(${plateKeySql(`n."data" ->> 'plate'`)} = $5 OR ${plateKeySql(`n."data" -> 'visitor' ->> 'plate'`)} = $5)`,
};

/** Detección "vigente": un intento (propio o de su pasada) espera la decisión del conserje. */
const DETECTION_PENDING_SQL = DETECTION_HAS_PENDING_ATTEMPT_SQL;

/** `$n::text[]` de estados terminales: `= ANY` (erasable) o `<> ALL` (kept). */
function statusFilter(
  column: string,
  scope: MatchScope,
  param: string,
): string {
  return scope === 'erasable'
    ? `${column}::text = ANY(${param}::text[])`
    : `${column}::text <> ALL(${param}::text[])`;
}

/**
 * Fase 4 · P7.R (docs/modulos/privacidad-ley-21719.md §4): consultas de la
 * supresión por RUT o patente (`POST /privacy/erasure`). Todo va acotado al
 * condominio (`organizationId`); las filas sin condominio no se tocan. Los
 * identificadores se comparan normalizados (privacy-identifiers.ts). Cada
 * consulta lleva un `LIMIT`: la supresión procesa un lote acotado por
 * request (corrección P7, cyber B7).
 */
@Injectable()
export class ErasureRepository {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /** Ejecutor suelto, fuera de transacción (borrado de recortes tras confirmar). */
  readonly execute: SqlExecutor = (sql, params) =>
    this.dataSource.query(sql, params);

  /** Corre `work` en una transacción con las operaciones de la supresión. */
  async inTransaction<T>(
    work: (tx: ErasureTransaction) => Promise<T>,
  ): Promise<T> {
    return this.dataSource.transaction((manager) =>
      work(
        createErasureTransaction((sql, params) => manager.query(sql, params)),
      ),
    );
  }
}

/** Operaciones de la supresión sobre un ejecutor (exportada para los tests de SQL). */
export function createErasureTransaction(
  execute: SqlExecutor,
): ErasureTransaction {
  const affected = async (sql: string, params: unknown[]): Promise<number> =>
    firstNumber(await execute(sql, params), 'affected');
  const ids = async (sql: string, params: unknown[]): Promise<string[]> =>
    rowsOf(await execute(sql, params)).map((row) =>
      requiredString(row.id, 'id'),
    );

  return {
    async findVisits(request, scope, limit) {
      const found = await ids(
        `SELECT v."id"
         FROM "visits" v LEFT JOIN "vehicles" ve ON ve."id" = v."vehicleId"
         WHERE v."organizationId" = $1 AND v."anonymizedAt" IS NULL AND ${VISIT_MATCH_SQL[request.kind]}
           AND ${statusFilter('v."status"', scope, '$3')}
         ORDER BY v."createdAt" LIMIT $4`,
        [
          request.organizationId,
          request.key,
          [...TERMINAL_VISIT_STATUSES],
          limit,
        ],
      );
      return found.map((id) => ({ id }));
    },

    async anonymizeVisits(visitIds) {
      if (visitIds.length === 0) {
        return 0;
      }
      return affected(
        `WITH affected AS (
           UPDATE "visits" t SET ${anonymizeVisitSetSql('$3')}
           WHERE t."id" = ANY($1::uuid[]) AND t."status"::text = ANY($2::text[])
           RETURNING 1
         ) SELECT count(*)::int AS "affected" FROM affected`,
        [[...visitIds], [...TERMINAL_VISIT_STATUSES], ANONYMIZED_MARKER],
      );
    },

    async findSessions(request, visitIds, scope, limit) {
      const rows = rowsOf(
        await execute(
          `SELECT s."id", s."sessionId"
           FROM "concierge_sessions" s
           WHERE s."organizationId" = $1 AND s."anonymizedAt" IS NULL
             AND (${SESSION_MATCH_SQL[request.kind]} OR s."createdVisitId" = ANY($3::uuid[]))
             AND ${statusFilter('s."status"', scope, '$4')}
           ORDER BY s."createdAt" LIMIT $5`,
          [
            request.organizationId,
            request.key,
            [...visitIds],
            [...TERMINAL_SESSION_STATUSES],
            limit,
          ],
        ),
      );
      return rows.map((row) => ({
        id: requiredString(row.id, 'id'),
        sessionKey: requiredString(row.sessionId, 'sessionId'),
      }));
    },

    async anonymizeSessions(sessionIds) {
      if (sessionIds.length === 0) {
        return 0;
      }
      return affected(
        `WITH affected AS (
           UPDATE "concierge_sessions" t SET ${ANONYMIZE_SESSION_SET_SQL}
           WHERE t."id" = ANY($1::uuid[]) AND t."status"::text = ANY($2::text[])
           RETURNING 1
         ) SELECT count(*)::int AS "affected" FROM affected`,
        [[...sessionIds], [...TERMINAL_SESSION_STATUSES]],
      );
    },

    async findDetections(request, scope, limit) {
      if (request.kind !== 'plate') {
        return [];
      }
      const rows = rowsOf(
        await execute(
          `SELECT d."id", d."plateCropKey", d."fullFrameKey"
           FROM "plate_detections" d
           WHERE d."organizationId" = $1 AND d."anonymizedAt" IS NULL
             AND (${plateKeySql('d."plate"')} = $2 OR ${plateKeySql('d."plate_raw"')} = $2
               OR (d."meta" ->> 'plate_variant_of_passage') IS NOT NULL AND d."passageId" IN (
                 SELECT p."id" FROM "vehicle_passages" p
                 WHERE p."organizationId" = $1 AND ${plateKeySql('p."plate"')} = $2)
             )
             AND ${scope === 'erasable' ? 'NOT ' : ''}${DETECTION_PENDING_SQL}
           ORDER BY d."createdAt" LIMIT $3`,
          [request.organizationId, request.key, limit],
        ),
      );
      return rows.map((row) => ({
        id: requiredString(row.id, 'id'),
        plateCropKey: stringOrNull(row.plateCropKey),
        fullFrameKey: stringOrNull(row.fullFrameKey),
      }));
    },

    async anonymizeDetections(detectionIds, cleared) {
      if (detectionIds.length === 0) {
        return { detections: 0, accessAttempts: 0 };
      }
      // Supresión: las pasadas de las detecciones se enmascaran aunque estén
      // dentro de su ventana (el derecho del titular no espera).
      return anonymizeDetectionsWith(execute, detectionIds, cleared, {
        ignorePassageWindow: true,
      });
    },

    async findCrossings(request, limit) {
      if (request.kind !== 'plate') {
        return [];
      }
      const rows = rowsOf(
        await execute(
          `SELECT c."id", c."snapshotKey", c."frameKey"
           FROM "vehicle_crossings" c
           WHERE c."organizationId" = $1 AND c."anonymizedAt" IS NULL
             AND (${plateKeySql('c."plate"')} = $2
               OR c."passageId" IN (
                 SELECT p."id" FROM "vehicle_passages" p
                 WHERE p."organizationId" = $1 AND ${plateKeySql('p."plate"')} = $2))
           ORDER BY c."crossedAt" LIMIT $3`,
          [request.organizationId, request.key, limit],
        ),
      );
      return rows.map((row) => ({
        id: requiredString(row.id, 'id'),
        snapshotKey: stringOrNull(row.snapshotKey),
        frameKey: stringOrNull(row.frameKey),
      }));
    },

    async anonymizeCrossings(cleared) {
      if (cleared.read.length === 0) {
        return 0;
      }
      const [row] = rowsOf(
        await execute(
          `WITH updated AS (
             UPDATE "vehicle_crossings" c
             SET "plate" = CASE WHEN c."plate" IS NULL THEN NULL ELSE $1 END,
                 "snapshotKey" = CASE WHEN c."id" = ANY($2::uuid[]) THEN NULL ELSE c."snapshotKey" END,
                 "frameKey" = CASE WHEN c."id" = ANY($3::uuid[]) THEN NULL ELSE c."frameKey" END,
                 "anonymizedAt" = now()
             FROM unnest($4::uuid[], $5::text[], $6::text[]) AS r("rowId", "rowSnapshot", "rowFrame")
             WHERE c."id" = r."rowId" AND c."anonymizedAt" IS NULL
               AND c."snapshotKey" IS NOT DISTINCT FROM r."rowSnapshot"
               AND c."frameKey" IS NOT DISTINCT FROM r."rowFrame"
             RETURNING 1
           ) SELECT count(*)::int AS "affected" FROM updated`,
          [
            MASKED_PLATE,
            [...cleared.snapshotIds],
            [...cleared.frameIds],
            cleared.read.map((c) => c.id),
            cleared.read.map((c) => c.snapshotKey),
            cleared.read.map((c) => c.frameKey),
          ],
        ),
      );
      return firstNumber([row], 'affected');
    },

    async anonymizePassages(request) {
      if (request.kind !== 'plate') {
        return 0;
      }
      return affected(
        `WITH affected AS (
           UPDATE "vehicle_passages" p SET "plate" = $3, "anonymizedAt" = now()
           WHERE p."organizationId" = $1 AND p."anonymizedAt" IS NULL
             AND ${plateKeySql('p."plate"')} = $2
             AND NOT EXISTS (SELECT 1 FROM "access_attempts" a WHERE a."passageId" = p."id" AND a."decision" = 'Pendiente')
             -- Mientras queden lecturas variante sin anonimizar (solicitud truncada
             -- por el tope por categoría) la pasada sigue en claro: es lo que
             -- permite encontrarlas en la siguiente corrida.
             AND NOT EXISTS (SELECT 1 FROM "plate_detections" d WHERE d."passageId" = p."id" AND d."anonymizedAt" IS NULL AND (d."meta" ->> 'plate_variant_of_passage') IS NOT NULL)
           RETURNING 1
         ) SELECT count(*)::int AS "affected" FROM affected`,
        [request.organizationId, request.key, MASKED_PLATE],
      );
    },

    async findVisitorVehicles(request, scope, limit) {
      if (request.kind !== 'plate') {
        return [];
      }
      // `erasable`: huérfano (ninguna visita lo usa); `kept`: lo usa una
      // visita (vigente, o fuera del lote de este request).
      const usage =
        scope === 'erasable'
          ? orphanVisitorVehicleSql('ve')
          : `ve."ownerId" IS NULL AND EXISTS (SELECT 1 FROM "visits" vv WHERE vv."vehicleId" = ve."id")`;
      const found = await ids(
        `SELECT ve."id" FROM "vehicles" ve
         WHERE ve."organizationId" = $1 AND ${plateKeySql('ve."plate"')} = $2
           AND ve."accessLevel" = $3 AND ${usage}
         ORDER BY ve."createdAt" LIMIT $4`,
        [
          request.organizationId,
          request.key,
          VehicleAccessLevel.VISITOR,
          limit,
        ],
      );
      return found.map((id) => ({ id }));
    },

    async deleteVisitorVehicles(vehicleIds) {
      if (vehicleIds.length === 0) {
        return 0;
      }
      // Revalida que siga huérfano (una visita pudo tomarlo entre medio).
      return affected(
        `WITH affected AS (
           DELETE FROM "vehicles" ve
           WHERE ve."id" = ANY($1::uuid[]) AND ${orphanVisitorVehicleSql('ve')}
           RETURNING 1
         ) SELECT count(*)::int AS "affected" FROM affected`,
        [[...vehicleIds]],
      );
    },

    async deleteNotifications(request, erased, kept, limit) {
      // Se borran las que apuntan a un registro ya anonimizado o copian el
      // identificador, salvo las de un registro vigente que se omitió (p. ej.
      // la solicitud que el residente todavía tiene que aprobar).
      return affected(
        `WITH candidates AS (
           SELECT n."id" FROM "notifications" n
           WHERE n."organizationId" = $1
             AND (
               n."data" ->> 'visitId' = ANY($2::text[])
               OR n."data" ->> 'sessionId' = ANY($3::text[])
               OR n."data" ->> 'detectionId' = ANY($4::text[])
               OR ${NOTIFICATION_MATCH_SQL[request.kind]}
             )
             AND NOT (
               coalesce(n."data" ->> 'visitId', '') = ANY($6::text[])
               OR coalesce(n."data" ->> 'sessionId', '') = ANY($7::text[])
               OR coalesce(n."data" ->> 'detectionId', '') = ANY($8::text[])
             )
           LIMIT $9
         ), affected AS (
           DELETE FROM "notifications" t USING candidates c WHERE t."id" = c."id"
           RETURNING 1
         ) SELECT count(*)::int AS "affected" FROM affected`,
        [
          request.organizationId,
          [...erased.visitIds],
          [...erased.sessionKeys],
          [...erased.detectionIds],
          request.key,
          [...kept.visitIds],
          [...kept.sessionKeys],
          [...kept.detectionIds],
          limit,
        ],
      );
    },

    async purgeHouseholdInvitations(request) {
      // Solo el RUT identifica a la persona en una solicitud (su patente no se pide).
      if (request.kind !== 'rut') {
        return 0;
      }
      await cancelPendingInvitations(
        execute,
        {
          kind: 'rut',
          organizationId: request.organizationId,
          rutKey: request.key,
        },
        'privacy-purge',
      );
      return affected(
        `WITH affected AS (
           UPDATE "household_invitations" t SET ${ANONYMIZE_HOUSEHOLD_INVITATION_SET_SQL}
           WHERE t."organizationId" = $1 AND ${rutKeySql('t."rut"')} = $2
           RETURNING 1
         ) SELECT count(*)::int AS "affected" FROM affected`,
        [request.organizationId, request.key],
      );
    },

    async purgeBiometrics(request) {
      // Solo el RUT identifica a una cuenta (la patente no).
      if (request.kind !== 'rut') {
        return { consentsRevoked: 0, posesPurged: 0, photos: [], userIds: [] };
      }
      const userIds = await ids(
        `SELECT DISTINCT c."userId" AS "id"
           FROM "biometric_consents" c JOIN "user" u ON u."id" = c."userId"
          WHERE c."organizationId" = $1 AND ${rutKeySql('u."rut"')} = $2`,
        [request.organizationId, request.key],
      );
      const outcome = await revokeAndPurgeBiometrics(
        execute,
        userIds,
        'erasure',
        null,
      );
      return {
        consentsRevoked: outcome.consentIds.length,
        posesPurged: outcome.enrollmentsPurged,
        photos: outcome.photos,
        userIds: outcome.userIds,
      };
    },

    async deletePendingActions(organizationId, sessionKeys, limit) {
      if (sessionKeys.length === 0) {
        return 0;
      }
      // Todas las de esas sesiones (ya terminales: ninguna se puede ejecutar).
      return affected(
        `WITH candidates AS (
           SELECT p."id" FROM "pending_actions" p
           WHERE p."tenantId" = $1 AND p."sessionId"::text = ANY($2::text[])
           LIMIT $3
         ), affected AS (
           DELETE FROM "pending_actions" t USING candidates c WHERE t."id" = c."id"
           RETURNING 1
         ) SELECT count(*)::int AS "affected" FROM affected`,
        [organizationId, [...sessionKeys], limit],
      );
    },
  };
}
