import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { rowsOf, type SqlRow } from '../privacy/sql-rows';
import {
  evidenceRetentionDays,
  revokeAndPurgeBiometrics,
  photosOf,
  type BiometricPurgeOutcome,
  type PendingPhoto,
  type SqlExecutor,
} from './biometric-purge';
import { cosineSimilarity } from './face-similarity';
import {
  CONSENT_IP_MAX_LENGTH,
  CONSENT_USER_AGENT_MAX_LENGTH,
  MAX_ENROLLMENTS,
  MIN_POSES,
  type EnrollmentSource,
  type FacePose,
  type RevokeReason,
} from './biometrics.constants';

/** Consentimiento tal como lo lee el servicio (sin relaciones). */
/** Cuántos vectores aprendidos tiene la persona y cuándo se creó el último. */
export interface LearnedVectorsGroup {
  count: number;
  lastAt: Date | null;
}

/** Lo que la persona ve de los vectores que NO subió ella. */
export interface LearnedVectorsSummary {
  cameraConfirmed: LearnedVectorsGroup;
  derived: LearnedVectorsGroup;
}

export interface ConsentRecord {
  id: string;
  organizationId: string;
  userId: string;
  textVersion: string;
  textSha256: string;
  adultDeclared: boolean;
  ageAtGrant: number | null;
  grantedAt: Date;
  revokedAt: Date | null;
  revokedById: string | null;
  revokeReason: RevokeReason | null;
}

/** Pose registrada, sin vector ni clave del objeto. */
export interface EnrollmentRecord {
  id: string;
  organizationId: string;
  userId: string;
  consentId: string;
  pose: FacePose;
  model: string;
  quality: number;
  source: EnrollmentSource;
  createdAt: Date;
}

export interface NewEnrollment {
  organizationId: string;
  userId: string;
  pose: FacePose;
  embedding: Buffer;
  model: string;
  photoKey: string;
  quality: number;
  source: EnrollmentSource;
  /** Versión vigente del texto: el consentimiento debe tenerla. */
  currentTextVersion: string;
  /** Similitud coseno mínima con las demás poses para aceptar que es la misma persona. */
  minSimilarity: number;
}

export interface ConsentedUserRow {
  userId: string;
  name: string;
  consentId: string;
  /** Condominio del consentimiento (el consentimiento es por persona Y condominio). */
  organization: { id: string; name: string };
  /** Unidad (casa o departamento) de la familia vigente de la persona EN ese condominio. */
  unit: { id: string; identifier: string } | null;
  /** Familia (hogar) de la persona EN ese condominio. */
  family: { id: string; name: string } | null;
  consentGrantedAt: Date;
  activePoses: number;
  enrolled: boolean;
}

/** El consentimiento vigente (de la versión actual) desapareció entre la lectura y la escritura. */
export class ConsentGoneError extends Error {
  constructor() {
    super('No hay un consentimiento biométrico vigente');
    this.name = 'ConsentGoneError';
  }
}

/** Se intenta guardar otra pose sin una pose `front` activa. */
export class FrontRequiredError extends Error {
  constructor() {
    super('Falta la pose frontal');
    this.name = 'FrontRequiredError';
  }
}

/** El vector no corresponde a la misma persona que las poses ya registradas. */
export class DifferentPersonError extends Error {
  constructor() {
    super('El rostro no coincide con el ya registrado');
    this.name = 'DifferentPersonError';
  }
}

/** Ya hay `MAX_ENROLLMENTS` poses activas. */
export class EnrollmentLimitError extends Error {
  constructor() {
    super('Se alcanzó el máximo de poses registradas');
    this.name = 'EnrollmentLimitError';
  }
}

const PG_UNIQUE_VIOLATION = '23505';
const PG_CHECK_VIOLATION = '23514';

/** Código SQLSTATE de un error del driver, si lo trae. */
export function sqlStateOf(error: unknown): string | null {
  if (typeof error !== 'object' || error === null) {
    return null;
  }
  const direct = (error as { code?: unknown }).code;
  if (typeof direct === 'string') {
    return direct;
  }
  const driver = (error as { driverError?: { code?: unknown } }).driverError;
  return typeof driver?.code === 'string' ? driver.code : null;
}

export const isUniqueViolation = (error: unknown): boolean =>
  sqlStateOf(error) === PG_UNIQUE_VIOLATION;
export const isCheckViolation = (error: unknown): boolean =>
  sqlStateOf(error) === PG_CHECK_VIOLATION;

const CONSENT_COLUMNS = `"id", "organizationId", "userId", "textVersion", "textSha256", "adultDeclared", "ageAtGrant", "grantedAt", "revokedAt", "revokedById", "revokeReason"`;
const ENROLLMENT_COLUMNS = `"id", "organizationId", "userId", "consentId", "pose", "model", "quality", "source", "createdAt"`;

function str(row: SqlRow, column: string): string {
  const value = row[column];
  if (typeof value !== 'string') {
    throw new Error(`Resultado SQL inesperado: "${column}" no es texto`);
  }
  return value;
}

function date(row: SqlRow, column: string): Date {
  const value = row[column];
  if (!(value instanceof Date)) {
    throw new Error(`Resultado SQL inesperado: "${column}" no es una fecha`);
  }
  return value;
}

function consentOf(row: SqlRow): ConsentRecord {
  return {
    id: str(row, 'id'),
    organizationId: str(row, 'organizationId'),
    userId: str(row, 'userId'),
    textVersion: str(row, 'textVersion'),
    textSha256: str(row, 'textSha256'),
    adultDeclared: row.adultDeclared === true,
    ageAtGrant: typeof row.ageAtGrant === 'number' ? row.ageAtGrant : null,
    grantedAt: date(row, 'grantedAt'),
    revokedAt: row.revokedAt instanceof Date ? row.revokedAt : null,
    revokedById: typeof row.revokedById === 'string' ? row.revokedById : null,
    revokeReason:
      typeof row.revokeReason === 'string'
        ? (row.revokeReason as RevokeReason)
        : null,
  };
}

function enrollmentOf(row: SqlRow): EnrollmentRecord {
  const quality = row.quality;
  if (typeof quality !== 'number') {
    throw new Error('Resultado SQL inesperado: "quality" no es numérico');
  }
  return {
    id: str(row, 'id'),
    organizationId: str(row, 'organizationId'),
    userId: str(row, 'userId'),
    consentId: str(row, 'consentId'),
    pose: str(row, 'pose') as FacePose,
    model: str(row, 'model'),
    quality,
    source: str(row, 'source') as EnrollmentSource,
    createdAt: date(row, 'createdAt'),
  };
}

/**
 * Da de baja los vectores derivados (`selfie_derived`) de la persona: salen de
 * sus selfies, así que cuando una selfie cambia o se borra dejan de valer. No
 * tienen recorte propio (`photoKey` NULL): quedan purgados en el acto.
 * Devuelve cuántos se descartaron.
 */
export async function invalidateDerived(
  execute: SqlExecutor,
  userId: string,
  organizationId: string,
): Promise<number> {
  const rows = rowsOf(
    await execute(
      `WITH dropped AS (
         UPDATE "face_enrollments" SET "embedding" = NULL, "deletedAt" = now(), "purgedAt" = now()
          WHERE "userId" = $1 AND "organizationId" = $2 AND "source" = 'selfie_derived'
            AND "deletedAt" IS NULL
          RETURNING 1
       ) SELECT count(*)::int AS "dropped" FROM dropped`,
      [userId, organizationId],
    ),
  );
  return Number(rows[0]?.dropped ?? 0);
}

/**
 * Acceso a datos del módulo `biometrics` (SQL directo: bloqueos de fila,
 * CTE y transacciones que el servicio no debe conocer). Las transacciones que
 * tocan el consentimiento lo BLOQUEAN primero (`FOR UPDATE`): así serializan
 * entre sí las subidas de un mismo residente, y una revocación espera a una
 * subida en curso (y la barre) o gana y la subida ve el consentimiento
 * revocado.
 */
@Injectable()
export class BiometricsRepository {
  constructor(private readonly dataSource: DataSource) {}

  /** Ejecutor SQL suelto (barrido de recortes tras confirmar). */
  readonly execute: SqlExecutor = (sql, params) =>
    this.dataSource.query(sql, params);

  /** `undefined` = la cuenta no existe; `null` = no registra edad. */
  async findUserAge(userId: string): Promise<number | null | undefined> {
    const [row] = rowsOf(
      await this.dataSource.query(`SELECT "age" FROM "user" WHERE "id" = $1`, [
        userId,
      ]),
    );
    if (!row) {
      return undefined;
    }
    return typeof row.age === 'number' ? row.age : null;
  }

  async findActiveConsent(
    userId: string,
    organizationId: string,
  ): Promise<ConsentRecord | null> {
    const [row] = rowsOf(
      await this.dataSource.query(
        `SELECT ${CONSENT_COLUMNS} FROM "biometric_consents"
          WHERE "userId" = $1 AND "organizationId" = $2 AND "revokedAt" IS NULL`,
        [userId, organizationId],
      ),
    );
    return row ? consentOf(row) : null;
  }

  async listActiveEnrollments(
    userId: string,
    organizationId: string,
  ): Promise<EnrollmentRecord[]> {
    return rowsOf(
      await this.dataSource.query(
        `SELECT ${ENROLLMENT_COLUMNS} FROM "face_enrollments"
          WHERE "userId" = $1 AND "organizationId" = $2 AND "deletedAt" IS NULL
            AND "source" = 'selfie'
          ORDER BY "createdAt", "id"`,
        [userId, organizationId],
      ),
    ).map(enrollmentOf);
  }

  /**
   * Resumen de los vectores APRENDIDOS de la persona (cámara confirmada y
   * derivados de sus selfies): solo cuántos hay activos y la fecha del último.
   * Sin ids, vectores ni imágenes: es lo que la persona ve de sí misma.
   */
  async summarizeLearnedVectors(
    userId: string,
    organizationId: string,
  ): Promise<LearnedVectorsSummary> {
    const rows = rowsOf(
      await this.dataSource.query(
        `SELECT "source"::text AS "source", count(*)::int AS "total", max("createdAt") AS "lastAt"
           FROM "face_enrollments"
          WHERE "userId" = $1 AND "organizationId" = $2 AND "deletedAt" IS NULL
            AND "source"::text IN ('camera_confirmed', 'selfie_derived')
          GROUP BY "source"`,
        [userId, organizationId],
      ),
    );
    const pick = (source: string): LearnedVectorsGroup => {
      const row = rows.find((candidate) => candidate.source === source);
      return {
        count: row ? Number(row.total) : 0,
        lastAt: row?.lastAt instanceof Date ? row.lastAt : null,
      };
    };
    return {
      cameraConfirmed: pick('camera_confirmed'),
      derived: pick('selfie_derived'),
    };
  }

  /**
   * Da el consentimiento (por persona Y condominio). Con uno vigente de la
   * MISMA versión no cambia nada (`changed: false`). Con uno vigente de OTRA
   * versión lo revoca (`text_changed`), crea el nuevo y traspasa al nuevo las
   * poses activas (el texto cambió, la persona lo aceptó de nuevo: no se
   * purga). El consentimiento de OTRO condominio de la misma persona no se
   * toca. Dos primeras aceptaciones simultáneas: el índice único deja pasar una
   * y la otra relee el vigente.
   */
  async grantConsent(input: {
    userId: string;
    organizationId: string;
    textVersion: string;
    textSha256: string;
    adultDeclared: boolean;
    ageAtGrant: number | null;
    ip: string | null;
    userAgent: string | null;
  }): Promise<{ consent: ConsentRecord; changed: boolean }> {
    const ip = input.ip?.slice(0, CONSENT_IP_MAX_LENGTH) ?? null;
    const userAgent =
      input.userAgent?.slice(0, CONSENT_USER_AGENT_MAX_LENGTH) ?? null;
    try {
      return await this.dataSource.transaction(async (manager) => {
        const [existing] = rowsOf(
          await manager.query(
            `SELECT ${CONSENT_COLUMNS} FROM "biometric_consents"
              WHERE "userId" = $1 AND "organizationId" = $2 AND "revokedAt" IS NULL FOR UPDATE`,
            [input.userId, input.organizationId],
          ),
        );
        if (existing) {
          const current = consentOf(existing);
          if (current.textVersion === input.textVersion) {
            return { consent: current, changed: false };
          }
          await manager.query(
            `UPDATE "biometric_consents" SET "revokedAt" = now(), "revokedById" = NULL,
                    "revokeReason" = 'text_changed', "updatedAt" = now(),
                    "ip" = CASE WHEN $2::int = 0 THEN NULL ELSE "ip" END,
                    "userAgent" = CASE WHEN $2::int = 0 THEN NULL ELSE "userAgent" END
              WHERE "id" = $1`,
            [current.id, evidenceRetentionDays()],
          );
        }
        const [created] = rowsOf(
          await manager.query(
            `INSERT INTO "biometric_consents"
               ("organizationId", "userId", "textVersion", "textSha256", "adultDeclared", "ageAtGrant", "ip", "userAgent")
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${CONSENT_COLUMNS}`,
            [
              input.organizationId,
              input.userId,
              input.textVersion,
              input.textSha256,
              input.adultDeclared,
              input.ageAtGrant,
              ip,
              userAgent,
            ],
          ),
        );
        const consent = consentOf(created);
        if (existing) {
          await manager.query(
            `UPDATE "face_enrollments" SET "consentId" = $1
              WHERE "consentId" = $2 AND "deletedAt" IS NULL`,
            [consent.id, str(existing, 'id')],
          );
        }
        return { consent, changed: true };
      });
    } catch (error) {
      if (!isUniqueViolation(error)) {
        throw error;
      }
      const current = await this.findActiveConsent(
        input.userId,
        input.organizationId,
      );
      if (!current) {
        throw error;
      }
      return { consent: current, changed: false };
    }
  }

  /**
   * Revoca el consentimiento vigente y purga las poses (una transacción).
   * `organizationId` acota al condominio (revocación propia o de
   * administración); `null` = todos (deshabilitar, edad, inactividad).
   */
  async revokeAndPurge(
    userIds: readonly string[],
    reason: RevokeReason,
    revokedById: string | null,
    organizationId: string | null = null,
  ): Promise<BiometricPurgeOutcome> {
    return this.dataSource.transaction((manager) =>
      revokeAndPurgeBiometrics(
        (sql, params) => manager.query(sql, params),
        userIds,
        reason,
        revokedById,
        organizationId,
      ),
    );
  }

  /**
   * Guarda una pose: bloquea el consentimiento vigente (que debe ser de la
   * versión actual), comprueba que sea la MISMA persona que las demás poses
   * (similitud coseno de los vectores; exige una pose `front` activa para
   * cualquier otra pose y, al reemplazar `front`, que coincida con las demás),
   * da de baja la pose anterior del mismo tipo, comprueba el tope y inserta.
   * Devuelve los recortes reemplazados (a borrar tras confirmar). Los
   * vectores se leen y comparan acá dentro y no salen de esta función.
   */
  async storeEnrollment(
    input: NewEnrollment,
  ): Promise<{ enrollment: EnrollmentRecord; replaced: PendingPhoto[] }> {
    try {
      return await this.dataSource.transaction(async (manager) => {
        const [locked] = rowsOf(
          await manager.query(
            `SELECT "id", "textVersion" FROM "biometric_consents"
              WHERE "userId" = $1 AND "organizationId" = $2 AND "revokedAt" IS NULL FOR UPDATE`,
            [input.userId, input.organizationId],
          ),
        );
        if (!locked || locked.textVersion !== input.currentTextVersion) {
          throw new ConsentGoneError();
        }
        await this.assertSamePerson(
          (sql, params) => manager.query(sql, params),
          input,
        );
        const replaced = photosOf(
          rowsOf(
            await manager.query(
              `WITH replaced AS (
                 UPDATE "face_enrollments" SET "embedding" = NULL, "deletedAt" = now()
                  WHERE "userId" = $1 AND "organizationId" = $3 AND "pose" = $2 AND "deletedAt" IS NULL
                    AND "source" = 'selfie'
                  RETURNING "id", "photoKey"
               ) SELECT "id", "photoKey" FROM replaced`,
              [input.userId, input.pose, input.organizationId],
            ),
          ),
        );
        // Los derivados salen de las selfies: al cambiar una, se descartan todos
        // (se regeneran aparte). No tienen recorte propio que borrar.
        await invalidateDerived(
          (sql, params) => manager.query(sql, params),
          input.userId,
          input.organizationId,
        );
        const [counted] = rowsOf(
          await manager.query(
            `SELECT count(*)::int AS "active" FROM "face_enrollments"
              WHERE "userId" = $1 AND "organizationId" = $2 AND "deletedAt" IS NULL
                AND "source" = 'selfie'`,
            [input.userId, input.organizationId],
          ),
        );
        if (Number(counted?.active ?? 0) >= MAX_ENROLLMENTS) {
          throw new EnrollmentLimitError();
        }
        const [created] = rowsOf(
          await manager.query(
            `INSERT INTO "face_enrollments"
               ("organizationId", "userId", "consentId", "pose", "embedding", "model", "photoKey", "quality", "source")
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             RETURNING ${ENROLLMENT_COLUMNS}`,
            [
              input.organizationId,
              input.userId,
              str(locked, 'id'),
              input.pose,
              input.embedding,
              input.model,
              input.photoKey,
              input.quality,
              input.source,
            ],
          ),
        );
        return { enrollment: enrollmentOf(created), replaced };
      });
    } catch (error) {
      // El trigger de la base rechazó una fila activa sin consentimiento vigente.
      if (isCheckViolation(error)) {
        throw new ConsentGoneError();
      }
      throw error;
    }
  }

  /**
   * Exige que el vector nuevo sea de la misma persona que las poses activas
   * (mismo modelo). Cualquier pose distinta de `front` necesita una `front`
   * activa; al guardar `front` se compara contra TODAS las demás. Va dentro de
   * la transacción que ya bloqueó el consentimiento: nadie más escribe poses de
   * esta persona y condominio mientras tanto.
   */
  private async assertSamePerson(
    execute: SqlExecutor,
    input: NewEnrollment,
  ): Promise<void> {
    const active = rowsOf(
      await execute(
        `SELECT "pose", "model", "embedding" FROM "face_enrollments"
          WHERE "userId" = $1 AND "organizationId" = $2 AND "deletedAt" IS NULL
            AND "source" = 'selfie'`,
        [input.userId, input.organizationId],
      ),
    );
    if (input.pose !== 'front' && !active.some((row) => row.pose === 'front')) {
      throw new FrontRequiredError();
    }
    const references =
      input.pose === 'front'
        ? active.filter((row) => row.pose !== 'front')
        : active.filter((row) => row.pose === 'front');
    for (const row of references) {
      // Vectores de otro modelo no son comparables: se ignoran.
      if (row.model !== input.model || !Buffer.isBuffer(row.embedding)) {
        continue;
      }
      if (
        cosineSimilarity(input.embedding, row.embedding) < input.minSimilarity
      ) {
        throw new DifferentPersonError();
      }
    }
  }

  /**
   * Cuenta una foto rechazada en el consentimiento vigente (ventana móvil de
   * `windowHours`) y devuelve el contador. Solo un número: nada de la imagen.
   * `null` si ya no hay consentimiento vigente.
   */
  async recordRejection(
    userId: string,
    organizationId: string,
    windowHours: number,
  ): Promise<{ consentId: string; rejectedCount: number } | null> {
    const [row] = rowsOf(
      await this.dataSource.query(
        `WITH counted AS (
         UPDATE "biometric_consents" SET
           "rejectedCount" = CASE WHEN "rejectedWindowStartedAt" IS NULL
                 OR "rejectedWindowStartedAt" < now() - make_interval(hours => $3::int)
               THEN 1 ELSE "rejectedCount" + 1 END,
           "rejectedWindowStartedAt" = CASE WHEN "rejectedWindowStartedAt" IS NULL
                 OR "rejectedWindowStartedAt" < now() - make_interval(hours => $3::int)
               THEN now() ELSE "rejectedWindowStartedAt" END,
           "lastRejectedAt" = now()
         WHERE "userId" = $1 AND "organizationId" = $2 AND "revokedAt" IS NULL
         RETURNING "id", "rejectedCount"
       ) SELECT "id", "rejectedCount" FROM counted`,
        [userId, organizationId, windowHours],
      ),
    );
    return row
      ? { consentId: str(row, 'id'), rejectedCount: Number(row.rejectedCount) }
      : null;
  }

  /** Da de baja una pose propia. `null` si no existe, no es suya o ya no está activa. */
  async deleteEnrollment(
    id: string,
    userId: string,
    organizationId: string,
  ): Promise<{ enrollment: EnrollmentRecord; photos: PendingPhoto[] } | null> {
    return this.dataSource.transaction(async (manager) => {
      const [row] = rowsOf(
        await manager.query(
          `WITH purged AS (
             UPDATE "face_enrollments" SET
               "embedding" = NULL,
               "deletedAt" = now(),
               "purgedAt" = CASE WHEN "photoKey" IS NULL THEN now() ELSE NULL END
             WHERE "id" = $1 AND "userId" = $2 AND "organizationId" = $3 AND "deletedAt" IS NULL
               AND "source" = 'selfie'
             RETURNING ${ENROLLMENT_COLUMNS}, "photoKey"
           ) SELECT * FROM purged`,
          [id, userId, organizationId],
        ),
      );
      if (row) {
        await invalidateDerived(
          (sql, params) => manager.query(sql, params),
          userId,
          organizationId,
        );
      }
      return row
        ? { enrollment: enrollmentOf(row), photos: photosOf([row]) }
        : null;
    });
  }

  /** Clave del recorte de una pose activa propia (nunca sale en una respuesta). */
  async findOwnPhotoKey(
    id: string,
    userId: string,
    organizationId: string,
  ): Promise<string | null> {
    const [row] = rowsOf(
      await this.dataSource.query(
        `SELECT "photoKey" FROM "face_enrollments"
          WHERE "id" = $1 AND "userId" = $2 AND "organizationId" = $3
            AND "deletedAt" IS NULL AND "photoKey" IS NOT NULL
            AND "source" = 'selfie'`,
        [id, userId, organizationId],
      ),
    );
    return row && typeof row.photoKey === 'string' ? row.photoKey : null;
  }

  /** Personas con consentimiento vigente (sin imágenes ni vectores). */
  async listConsentedUsers(
    organizationId: string | null,
    currentTextVersion: string,
    limit: number,
    offset: number,
    userId?: string,
  ): Promise<{ items: ConsentedUserRow[]; total: number }> {
    const scope: string[] = organizationId === null ? [] : [organizationId];
    const clauses = [`c."revokedAt" IS NULL`];
    if (organizationId !== null) {
      clauses.push(`c."organizationId" = $1`);
    }
    if (userId !== undefined) {
      scope.push(userId);
      clauses.push(`c."userId" = $${scope.length}::uuid`);
    }
    const where = clauses.join(' AND ');
    const [count] = rowsOf(
      await this.dataSource.query(
        `SELECT count(*)::int AS "total" FROM "biometric_consents" c WHERE ${where}`,
        scope,
      ),
    );
    const rows = rowsOf(
      await this.dataSource.query(
        `SELECT c."userId", u."name", c."id" AS "consentId", c."grantedAt",
                c."organizationId", o."name" AS "organizationName",
                f."id" AS "familyId", f."name" AS "familyName",
                un."id" AS "unitId", un."identifier" AS "unitIdentifier",
                p."active" AS "activePoses",
                (c."textVersion" = $${scope.length + 1} AND p."hasFront" AND p."active" >= ${MIN_POSES}) AS "enrolled"
           FROM "biometric_consents" c
           JOIN "user" u ON u."id" = c."userId"
           LEFT JOIN "organization" o ON o."id" = c."organizationId"
           LEFT JOIN "families" f ON f."id" = u."familyId"
                AND f."organizationId" = c."organizationId" AND f."deletedAt" IS NULL
           LEFT JOIN "units" un ON un."id" = f."unit_id" AND un."deletedAt" IS NULL
           CROSS JOIN LATERAL (
             SELECT count(*)::int AS "active", COALESCE(bool_or(e."pose" = 'front'), false) AS "hasFront"
               FROM "face_enrollments" e
              WHERE e."userId" = c."userId" AND e."organizationId" = c."organizationId" AND e."deletedAt" IS NULL
                AND e."source" = 'selfie'
           ) p
          WHERE ${where}
          ORDER BY c."grantedAt" DESC, c."id"
          LIMIT $${scope.length + 2} OFFSET $${scope.length + 3}`,
        [...scope, currentTextVersion, limit, offset],
      ),
    );
    return {
      total: Number(count?.total ?? 0),
      items: rows.map((row) => ({
        userId: str(row, 'userId'),
        name: typeof row.name === 'string' ? row.name : '',
        consentId: str(row, 'consentId'),
        organization: {
          id: str(row, 'organizationId'),
          name:
            typeof row.organizationName === 'string'
              ? row.organizationName
              : '',
        },
        unit:
          typeof row.unitId === 'string' &&
          typeof row.unitIdentifier === 'string'
            ? { id: row.unitId, identifier: row.unitIdentifier }
            : null,
        family:
          typeof row.familyId === 'string' && typeof row.familyName === 'string'
            ? { id: row.familyId, name: row.familyName }
            : null,
        consentGrantedAt: date(row, 'grantedAt'),
        activePoses: Number(row.activePoses ?? 0),
        enrolled: row.enrolled === true,
      })),
    };
  }

  /**
   * Alcance de una revocación de administración: el consentimiento (vigente o
   * no) más reciente de la persona en el condominio. `null` si la persona no
   * tiene ninguno ahí (404: no se revela si existe en otro condominio).
   */
  async findLatestConsent(
    userId: string,
    organizationId: string | null,
  ): Promise<ConsentRecord | null> {
    const [row] = rowsOf(
      await this.dataSource.query(
        organizationId === null
          ? `SELECT ${CONSENT_COLUMNS} FROM "biometric_consents"
              WHERE "userId" = $1 ORDER BY "grantedAt" DESC LIMIT 1`
          : `SELECT ${CONSENT_COLUMNS} FROM "biometric_consents"
              WHERE "userId" = $1 AND "organizationId" = $2 ORDER BY "grantedAt" DESC LIMIT 1`,
        organizationId === null ? [userId] : [userId, organizationId],
      ),
    );
    return row ? consentOf(row) : null;
  }
}
