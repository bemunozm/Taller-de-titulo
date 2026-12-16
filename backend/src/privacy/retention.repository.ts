import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  revokeAndPurgeBiometrics,
  type BiometricPurgeOutcome,
} from '../biometrics/biometric-purge';
import { parseLprPassageWindowSeconds } from '../config/env.validation';
import { MASKED_PLATE } from './privacy-identifiers';
import {
  batchStatement,
  countStatement,
  mediaApplyStatement,
  mediaBatchStatement,
  type SetBasedSweep,
} from './retention-sql';
import {
  firstNumber,
  requiredString,
  rowsOf,
  stringOrNull,
  type SqlStatement,
} from './sql-rows';

/** Detección con imágenes por purgar (o por anonimizar). */
export interface DetectionMediaRow {
  id: string;
  /** Clave en R2 del recorte de la patente. */
  plateCropKey: string | null;
  /** Clave en R2 del cuadro completo. */
  fullFrameKey: string | null;
}

/** Fila de una categoría con imagen en R2 (anomalías, pasos peatonales). */
export interface MediaRow {
  id: string;
  /** Clave en R2; null si la fila solo tenía la columna legacy. */
  mediaKey: string | null;
  /** Claves de las columnas extra de la categoría (p. ej. `faceKey`), si las tiene. */
  extraKeys?: (string | null)[];
}

/**
 * Claves de R2 ya borradas (o inexistentes) que se pueden vaciar: el recorte
 * y el cuadro se vacían por separado, así un fallo en uno conserva solo su
 * referencia.
 */
export interface ClearedDetectionKeys {
  cropIds: readonly string[];
  frameIds: readonly string[];
  /**
   * Las claves que se LEYERON de cada fila. El UPDATE se condiciona a ellas
   * (`IS NOT DISTINCT FROM`): si el traspaso (u otro) cambió una clave entre la
   * lectura y la escritura, la fila no se toca (vaciarla dejaría huérfano el
   * objeto nuevo) y se reprocesa con su clave actual.
   */
  read: readonly DetectionMediaRow[];
}

/** Sentencia `unnest` con las claves leídas (parámetros `first`..`first+2`). */
function readKeysSource(first: number, alias: string): string {
  return `unnest($${first}::uuid[], $${first + 1}::text[], $${first + 2}::text[]) AS ${alias}("rowId", "rowCrop", "rowFrame")`;
}

function readKeysParams(cleared: ClearedDetectionKeys): unknown[] {
  return [
    cleared.read.map((row) => row.id),
    cleared.read.map((row) => row.plateCropKey),
    cleared.read.map((row) => row.fullFrameKey),
  ];
}

/** Usuario deshabilitado pendiente de anonimizar (o con fotos por borrar). */
export interface DisabledUserRow {
  id: string;
}

/** Resultado de anonimizar un lote de detecciones. */
export interface AnonymizedDetections {
  detections: number;
  accessAttempts: number;
}

/**
 * Clave del advisory lock de Postgres que serializa las corridas de
 * retención (también entre instancias, aunque hoy se despliega una sola).
 */
const RETENTION_LOCK_SQL = `SELECT pg_try_advisory_lock(hashtext('vigilia.privacy.retention')) AS "locked"`;
const RETENTION_UNLOCK_SQL = `SELECT pg_advisory_unlock(hashtext('vigilia.privacy.retention')) AS "unlocked"`;

/** Detecciones con alguna imagen (recorte en `meta` o frame completo). */
const HAS_DETECTION_IMAGE_SQL = `("plateCropKey" IS NOT NULL OR "fullFrameKey" IS NOT NULL OR "full_frame_path" IS NOT NULL OR (jsonb_typeof("meta") = 'object' AND "meta" ? 'snapshot_jpeg_b64'))`;

/** Quita el recorte legacy en base64 (y un cuadro en base64) de `meta`, si es un objeto. */
const META_WITHOUT_SNAPSHOT_SQL = `CASE WHEN jsonb_typeof("meta") = 'object' THEN "meta" - 'snapshot_jpeg_b64' - 'full_frame_jpeg_b64' ELSE "meta" END`;

/**
 * Detección "vigente": tiene un intento esperando la decisión del conserje,
 * propio o de su PASADA (las lecturas de otras cámaras son evidencia del mismo
 * intento pendiente). No se anonimiza hasta que se resuelva o expire
 * (ExpirationService).
 */
export const DETECTION_HAS_PENDING_ATTEMPT_SQL = `(EXISTS (SELECT 1 FROM "access_attempts" a WHERE a."detectionId" = d."id" AND a."decision" = 'Pendiente') OR (d."passageId" IS NOT NULL AND EXISTS (SELECT 1 FROM "access_attempts" ap WHERE ap."passageId" = d."passageId" AND ap."decision" = 'Pendiente')))`;

/**
 * Imágenes por purgar: vencidas (plazo de imágenes) o de una detección ya
 * anonimizada cuyo objeto en R2 no se pudo borrar (la clave se conservó para
 * reintentar).
 */
const DETECTION_IMAGES_WHERE = `("createdAt" < now() - make_interval(days => $1::int) OR "anonymizedAt" IS NOT NULL) AND ${HAS_DETECTION_IMAGE_SQL}`;
const DETECTIONS_TO_ANONYMIZE_WHERE = `d."anonymizedAt" IS NULL AND d."createdAt" < now() - make_interval(days => $1::int) AND NOT ${DETECTION_HAS_PENDING_ATTEMPT_SQL}`;
/**
 * Cuentas deshabilitadas por anonimizar (pasado el plazo) o ya anonimizadas
 * con la foto de R2 pendiente de borrar (el borrado remoto falló antes y se
 * conservó la clave para reintentar).
 */
const DISABLED_USERS_WHERE = `"deletedAt" IS NOT NULL AND (("anonymizedAt" IS NULL AND "deletedAt" < now() - make_interval(days => $1::int)) OR ("anonymizedAt" IS NOT NULL AND ("profilePictureKey" IS NOT NULL OR "profilePicture" IS NOT NULL OR "image" IS NOT NULL)))`;

/**
 * Fase 4 · P7.R: acceso a la BD del barrido de retención
 * (`RetentionService`). Las categorías set-based ejecutan el SQL de
 * retention-sql.ts; las que borran objetos en R2 (imágenes de anomalías,
 * pasos y detecciones, fotos de usuarios) leen primero el lote y escriben
 * después, con los ids cuyo objeto ya se pudo borrar.
 */
@Injectable()
export class RetentionRepository {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /**
   * Corre `work` con el advisory lock de retención tomado en una conexión
   * dedicada. Si otra corrida lo tiene, devuelve `null` sin correr nada.
   */
  async withRunLock<T>(work: () => Promise<T>): Promise<T | null> {
    const runner = this.dataSource.createQueryRunner();
    await runner.connect();
    try {
      const [row] = rowsOf(await runner.query(RETENTION_LOCK_SQL));
      if (row?.locked !== true) {
        return null;
      }
      try {
        return await work();
      } finally {
        await runner.query(RETENTION_UNLOCK_SQL);
      }
    } finally {
      await runner.release();
    }
  }

  async countSetBased(sweep: SetBasedSweep, days: number): Promise<number> {
    return this.number(countStatement(sweep, days), 'count');
  }

  async runSetBasedBatch(
    sweep: SetBasedSweep,
    days: number,
    limit: number,
  ): Promise<number> {
    return this.number(batchStatement(sweep, days, limit), 'affected');
  }

  // --- Categorías con imagen en R2 (anomalías, pasos peatonales) -----------

  /** Lote con la clave de R2 de cada fila (ver `mediaBatchStatement`). */
  async findMediaBatch(
    sweep: SetBasedSweep,
    days: number,
    limit: number,
    excludeIds: readonly string[],
  ): Promise<MediaRow[]> {
    const statement = mediaBatchStatement(sweep, days, limit, excludeIds);
    const rows = rowsOf(
      await this.dataSource.query(statement.sql, [...statement.params]),
    );
    const extraCount = sweep.extraMediaKeyColumns?.length ?? 0;
    return rows.map((row) => ({
      id: requiredString(row.id, 'id'),
      mediaKey: stringOrNull(row.mediaKey),
      ...(extraCount > 0
        ? {
            extraKeys: Array.from({ length: extraCount }, (_unused, index) =>
              stringOrNull(row[`extraKey${index}`]),
            ),
          }
        : {}),
    }));
  }

  /** Vacía (`purge-images`) o borra (`delete`) las filas `ids` (objeto ya borrado). */
  async applyMediaBatch(
    sweep: SetBasedSweep,
    rows: readonly MediaRow[],
  ): Promise<number> {
    if (rows.length === 0) {
      return 0;
    }
    return this.number(mediaApplyStatement(sweep, rows), 'affected');
  }

  // --- Imágenes de detecciones (RETENTION_IMAGES_DAYS) ---------------------

  async countDetectionImages(days: number): Promise<number> {
    return this.number(
      {
        sql: `SELECT count(*)::int AS "count" FROM "plate_detections" WHERE ${DETECTION_IMAGES_WHERE}`,
        params: [days],
      },
      'count',
    );
  }

  /**
   * Lote de detecciones con imágenes vencidas. `excludeIds`: las que en esta
   * corrida no se pudieron borrar de R2 (conservan la clave para reintentar
   * en la próxima).
   */
  async findDetectionImageBatch(
    days: number,
    limit: number,
    excludeIds: readonly string[],
  ): Promise<DetectionMediaRow[]> {
    const rows = rowsOf(
      await this.dataSource.query(
        `SELECT "id", "plateCropKey", "fullFrameKey" FROM "plate_detections" WHERE ${DETECTION_IMAGES_WHERE} AND NOT ("id" = ANY($2::uuid[])) ORDER BY "createdAt" LIMIT $3`,
        [days, [...excludeIds], limit],
      ),
    );
    return rows.map(toDetectionMediaRow);
  }

  /**
   * Quita las columnas LEGACY de `ids` (recorte base64 de `meta` y
   * `full_frame_path`: ya no hay nada remoto que borrar) y las claves de R2
   * solo donde el objeto ya se borró (`cleared`). Devuelve cuántas filas
   * cambiaron.
   */
  async clearDetectionImages(
    ids: readonly string[],
    cleared: ClearedDetectionKeys,
  ): Promise<number> {
    if (ids.length === 0) {
      return 0;
    }
    return this.number(
      {
        sql: `WITH affected AS (UPDATE "plate_detections" d SET "meta" = ${META_WITHOUT_SNAPSHOT_SQL}, "full_frame_path" = NULL, "plateCropKey" = CASE WHEN d."id" = ANY($2::uuid[]) THEN NULL ELSE d."plateCropKey" END, "fullFrameKey" = CASE WHEN d."id" = ANY($3::uuid[]) THEN NULL ELSE d."fullFrameKey" END FROM ${readKeysSource(4, 'r')} WHERE d."id" = ANY($1::uuid[]) AND d."id" = r."rowId" AND d."plateCropKey" IS NOT DISTINCT FROM r."rowCrop" AND d."fullFrameKey" IS NOT DISTINCT FROM r."rowFrame" RETURNING 1) SELECT count(*)::int AS "affected" FROM affected`,
        params: [
          [...ids],
          [...cleared.cropIds],
          [...cleared.frameIds],
          ...readKeysParams(cleared),
        ],
      },
      'affected',
    );
  }

  // --- Detecciones e intentos (RETENTION_ACCESS_LOG_DAYS) ------------------

  async countDetectionsToAnonymize(days: number): Promise<number> {
    return this.number(
      {
        sql: `SELECT count(*)::int AS "count" FROM "plate_detections" d WHERE ${DETECTIONS_TO_ANONYMIZE_WHERE}`,
        params: [days],
      },
      'count',
    );
  }

  async findDetectionsToAnonymize(
    days: number,
    limit: number,
  ): Promise<DetectionMediaRow[]> {
    const rows = rowsOf(
      await this.dataSource.query(
        `SELECT d."id", d."plateCropKey", d."fullFrameKey" FROM "plate_detections" d WHERE ${DETECTIONS_TO_ANONYMIZE_WHERE} ORDER BY d."createdAt" LIMIT $2`,
        [days, limit],
      ),
    );
    return rows.map(toDetectionMediaRow);
  }

  /**
   * Anonimiza las detecciones `ids` (patente enmascarada, `plate_raw` y
   * columnas legacy a null; claves de R2 a null solo donde el objeto ya se
   * borró, `cleared`) y, en sus intentos, `reason` y el residente. Revalida en
   * el UPDATE que sigan sin anonimizar y sin intentos pendientes.
   */
  async anonymizeDetections(
    ids: readonly string[],
    cleared: ClearedDetectionKeys,
  ): Promise<AnonymizedDetections> {
    if (ids.length === 0) {
      return { detections: 0, accessAttempts: 0 };
    }
    return anonymizeDetectionsWith(
      (sql, params) => this.dataSource.query(sql, params),
      ids,
      cleared,
    );
  }

  /**
   * Enmascara la patente de las pasadas que ya salieron de su ventana y cuyas
   * detecciones ya están todas anonimizadas (o no tienen ninguna), para no
   * dejar pasadas huérfanas en claro (p. ej. una supresión o una corrida que
   * las pilló dentro de la ventana). Respeta las pasadas con un intento
   * pendiente del conserje. Devuelve cuántas enmascaró.
   */
  async anonymizeStalePassages(): Promise<number> {
    return this.number(
      {
        sql: `WITH affected AS (
          UPDATE "vehicle_passages" p SET "plate" = $1, "anonymizedAt" = now()
          WHERE p."anonymizedAt" IS NULL
            AND p."lastSeenAt" < now() - make_interval(secs => $2::int)
            AND NOT EXISTS (SELECT 1 FROM "plate_detections" d WHERE d."passageId" = p."id" AND d."anonymizedAt" IS NULL)
            AND NOT EXISTS (SELECT 1 FROM "access_attempts" a WHERE a."passageId" = p."id" AND a."decision" = 'Pendiente')
          RETURNING 1
        ) SELECT count(*)::int AS "affected" FROM affected`,
        params: [
          MASKED_PLATE,
          parseLprPassageWindowSeconds(process.env.LPR_PASSAGE_WINDOW_SECONDS),
        ],
      },
      'affected',
    );
  }

  // --- Usuarios deshabilitados (RETENTION_DISABLED_USERS_DAYS) -------------

  async countDisabledUsersToAnonymize(days: number): Promise<number> {
    return this.number(
      {
        sql: `SELECT count(*)::int AS "count" FROM "user" WHERE ${DISABLED_USERS_WHERE}`,
        params: [days],
      },
      'count',
    );
  }

  async findDisabledUsersToAnonymize(
    days: number,
    limit: number,
    excludeIds: readonly string[],
  ): Promise<DisabledUserRow[]> {
    const rows = rowsOf(
      await this.dataSource.query(
        `SELECT "id" FROM "user" WHERE ${DISABLED_USERS_WHERE} AND NOT ("id" = ANY($2::uuid[])) ORDER BY "deletedAt" LIMIT $3`,
        [days, [...excludeIds], limit],
      ),
    );
    return rows.map((row) => ({ id: requiredString(row.id, 'id') }));
  }

  // --- Biometría inactiva (RETENTION_BIOMETRICS_INACTIVE_DAYS) -------------

  /**
   * Consentimientos biométricos vigentes cuya persona no registra actividad
   * hace más de `days`. NO existe una columna fiable de «último acceso»
   * (better-auth borra la sesión al vencer: `authSessions`), así que la
   * actividad es la más reciente de: el consentimiento, la última pose
   * registrada en ese condominio y la última escritura de una sesión que aún
   * exista. En la práctica: sin sesión viva ni nuevas tomas, el rostro caduca
   * `days` días después de consentirlo (o de su última toma).
   */
  private static readonly INACTIVE_BIOMETRICS_WHERE = `c."revokedAt" IS NULL AND
    GREATEST(
      c."grantedAt",
      COALESCE((SELECT max(e."createdAt") FROM "face_enrollments" e WHERE e."userId" = c."userId" AND e."organizationId" = c."organizationId" AND e."source" = 'selfie'), c."grantedAt"),
      COALESCE((SELECT max(s."updatedAt") FROM "session" s WHERE s."userId" = c."userId"), c."grantedAt")
    ) < now() - make_interval(days => $1::int)`;

  async countInactiveBiometricConsents(days: number): Promise<number> {
    return this.number(
      {
        sql: `SELECT count(*)::int AS "count" FROM "biometric_consents" c WHERE ${RetentionRepository.INACTIVE_BIOMETRICS_WHERE}`,
        params: [days],
      },
      'count',
    );
  }

  async findInactiveBiometricConsents(
    days: number,
    limit: number,
    excludeIds: readonly string[],
  ): Promise<Array<{ id: string; userId: string; organizationId: string }>> {
    const rows = rowsOf(
      await this.dataSource.query(
        `SELECT c."id", c."userId", c."organizationId" FROM "biometric_consents" c
          WHERE ${RetentionRepository.INACTIVE_BIOMETRICS_WHERE} AND NOT (c."id" = ANY($2::uuid[]))
          ORDER BY c."grantedAt" LIMIT $3`,
        [days, [...excludeIds], limit],
      ),
    );
    return rows.map((row) => ({
      id: requiredString(row.id, 'id'),
      userId: requiredString(row.userId, 'userId'),
      organizationId: requiredString(row.organizationId, 'organizationId'),
    }));
  }

  /** Revoca (`inactive`) y purga la biometría de la persona en ESE condominio. */
  async revokeInactiveBiometrics(
    userId: string,
    organizationId: string,
  ): Promise<BiometricPurgeOutcome> {
    return this.dataSource.transaction((manager) =>
      revokeAndPurgeBiometrics(
        (sql, params) => manager.query(sql, params),
        [userId],
        'inactive',
        null,
        organizationId,
      ),
    );
  }

  /** Ejecutor SQL suelto (borrado de recortes tras confirmar). */
  readonly execute = (sql: string, params: unknown[]): Promise<unknown> =>
    this.dataSource.query(sql, params);

  private async number(
    statement: SqlStatement,
    column: string,
  ): Promise<number> {
    return firstNumber(
      await this.dataSource.query(statement.sql, [...statement.params]),
      column,
    );
  }
}

/** Ejecuta una sentencia y devuelve sus filas (DataSource o EntityManager). */
export type SqlExecutor = (sql: string, params: unknown[]) => Promise<unknown>;

/**
 * Anonimización de detecciones compartida por la retención y la supresión
 * (`ErasureRepository`, dentro de su transacción). Ver
 * `RetentionRepository.anonymizeDetections`. Enmascara también la patente de
 * las pasadas (`vehicle_passages`) de las detecciones anonimizadas, salvo las
 * que siguen dentro de su ventana (`LPR_PASSAGE_WINDOW_SECONDS`).
 */
export async function anonymizeDetectionsWith(
  execute: SqlExecutor,
  ids: readonly string[],
  cleared: ClearedDetectionKeys,
  options: { ignorePassageWindow?: boolean } = {},
): Promise<AnonymizedDetections> {
  const [row] = rowsOf(
    await execute(
      `WITH updated AS (
        UPDATE "plate_detections" d
        SET "plate" = $3, "plate_raw" = NULL, "meta" = ${META_WITHOUT_SNAPSHOT_SQL},
            "full_frame_path" = NULL,
            "plateCropKey" = CASE WHEN d."id" = ANY($2::uuid[]) THEN NULL ELSE d."plateCropKey" END,
            "fullFrameKey" = CASE WHEN d."id" = ANY($5::uuid[]) THEN NULL ELSE d."fullFrameKey" END,
            "anonymizedAt" = now()
        FROM ${readKeysSource(6, 'r')}
        WHERE d."id" = ANY($1::uuid[]) AND d."anonymizedAt" IS NULL AND NOT ${DETECTION_HAS_PENDING_ATTEMPT_SQL}
          AND d."id" = r."rowId"
          AND d."plateCropKey" IS NOT DISTINCT FROM r."rowCrop"
          AND d."fullFrameKey" IS NOT DISTINCT FROM r."rowFrame"
        RETURNING d."id", d."passageId", ((d."meta" ->> 'plate_variant_of_passage') IS NOT NULL) AS "isVariant"
      ), passages AS (
        UPDATE "vehicle_passages" p SET "plate" = $3, "anonymizedAt" = now()
        WHERE p."anonymizedAt" IS NULL
          AND ($4::int = 0 OR p."lastSeenAt" < now() - make_interval(secs => $4::int))
          AND p."id" IN (
            SELECT u."passageId" FROM updated u
            -- Supresión ($4 = 0): anonimizar una lectura VARIANTE no enmascara la
            -- pasada, cuya patente puede ser de otra persona. La pasada del
            -- titular se enmascara por sus propias lecturas y por anonymizePassages.
            WHERE u."passageId" IS NOT NULL AND ($4::int > 0 OR NOT u."isVariant")
          )
          -- Supresión: tampoco si quedan lecturas variante por anonimizar (las
          -- de esta misma sentencia no cuentan: ya vienen en updated).
          AND ($4::int > 0 OR NOT EXISTS (
            SELECT 1 FROM "plate_detections" v
            WHERE v."passageId" = p."id" AND v."anonymizedAt" IS NULL
              AND (v."meta" ->> 'plate_variant_of_passage') IS NOT NULL
              AND v."id" NOT IN (SELECT u2."id" FROM updated u2)
          ))
        RETURNING 1
      ), attempts AS (
        UPDATE "access_attempts" a SET "reason" = NULL, "residente_id" = NULL
        FROM updated u WHERE a."detectionId" = u."id"
        RETURNING 1
      )
      SELECT (SELECT count(*) FROM updated)::int AS "detections", (SELECT count(*) FROM attempts)::int AS "accessAttempts"`,
      [
        [...ids],
        [...cleared.cropIds],
        MASKED_PLATE,
        // Retención: una pasada aún dentro de su ventana puede recibir lecturas y
        // no se enmascara. La SUPRESIÓN (derecho del titular) la enmascara
        // siempre (0 = sin excepción de ventana).
        options.ignorePassageWindow
          ? 0
          : parseLprPassageWindowSeconds(
              process.env.LPR_PASSAGE_WINDOW_SECONDS,
            ),
        [...cleared.frameIds],
        ...readKeysParams(cleared),
      ],
    ),
  );
  return {
    detections: firstNumber([row], 'detections'),
    accessAttempts: firstNumber([row], 'accessAttempts'),
  };
}

function toDetectionMediaRow(row: Record<string, unknown>): DetectionMediaRow {
  return {
    id: requiredString(row.id, 'id'),
    plateCropKey: stringOrNull(row.plateCropKey),
    fullFrameKey: stringOrNull(row.fullFrameKey),
  };
}
