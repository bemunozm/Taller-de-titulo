import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { firstNumber, rowsOf, type SqlRow } from '../privacy/sql-rows';
import { BIOMETRIC_CONSENT_TEXT_VERSION } from './biometric-consent-version';
import { findEligibleEnrollments } from './face-identification.repository';
import { MIN_POSES } from './biometrics.constants';
import {
  MAX_DUPLICATE_PEOPLE,
  MAX_METRICS_ROWS,
  type ReviewOutcome,
  type StoredIdentificationReason,
} from './face-identification.constants';
import type { ReviewedIdentification } from './face-review-metrics';

/** Filtros del listado de revisión (todos opcionales). */
export interface ReviewListFilters {
  reviewed?: boolean;
  reason?: StoredIdentificationReason;
  from?: Date;
  to?: Date;
  /** Un solo paso (lo usa la respuesta del PUT). */
  passageId?: string;
}

export interface PersonRef {
  id: string;
  name: string;
}

/** Una fila de revisión: el paso (sin imágenes) y su identificación en sombra. */
export interface ReviewRow {
  passageId: string;
  cameraId: string;
  cameraName: string | null;
  direction: string;
  crossedAt: Date;
  hasFace: boolean;
  hasSnapshot: boolean;
  matched: PersonRef | null;
  score: number | null;
  margin: number | null;
  votes: number;
  frames: number;
  reason: StoredIdentificationReason;
  model: string;
  threshold: number;
  minMargin: number;
  createdAt: Date;
  reviewOutcome: ReviewOutcome | null;
  confirmed: PersonRef | null;
  reviewedBy: PersonRef | null;
  reviewedAt: Date | null;
}

export interface ReviewState {
  reviewOutcome: ReviewOutcome | null;
  confirmedUserId: string | null;
}

/** Un vector de la pose `front` (nunca sale de este módulo hacia una respuesta). */
export interface FrontVectorRow {
  userId: string;
  name: string;
  model: string;
  embedding: Buffer;
}

function str(row: SqlRow, column: string): string {
  const value = row[column];
  if (typeof value !== 'string') {
    throw new Error(`Resultado SQL inesperado: "${column}" no es texto`);
  }
  return value;
}

function num(row: SqlRow, column: string): number | null {
  const value = row[column];
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'number') {
    throw new Error(`Resultado SQL inesperado: "${column}" no es numérico`);
  }
  return value;
}

function requiredNum(row: SqlRow, column: string): number {
  const value = num(row, column);
  if (value === null) {
    throw new Error(`Resultado SQL inesperado: falta "${column}"`);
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

function person(row: SqlRow, idColumn: string, nameColumn: string) {
  const id = row[idColumn];
  if (typeof id !== 'string') {
    return null;
  }
  const name = row[nameColumn];
  return { id, name: typeof name === 'string' ? name : '' };
}

function reviewRowOf(row: SqlRow): ReviewRow {
  const outcome = row.reviewOutcome;
  return {
    passageId: str(row, 'passageId'),
    cameraId: str(row, 'cameraId'),
    cameraName: typeof row.cameraName === 'string' ? row.cameraName : null,
    direction: str(row, 'direction'),
    crossedAt: date(row, 'crossedAt'),
    hasFace: row.hasFace === true,
    hasSnapshot: row.hasSnapshot === true,
    matched: person(row, 'matchedUserId', 'matchedName'),
    score: num(row, 'score'),
    margin: num(row, 'margin'),
    votes: requiredNum(row, 'votes'),
    frames: requiredNum(row, 'frames'),
    reason: str(row, 'reason') as StoredIdentificationReason,
    model: str(row, 'model'),
    threshold: requiredNum(row, 'threshold'),
    minMargin: requiredNum(row, 'minMargin'),
    createdAt: date(row, 'createdAt'),
    reviewOutcome:
      typeof outcome === 'string' ? (outcome as ReviewOutcome) : null,
    confirmed: person(row, 'confirmedUserId', 'confirmedName'),
    reviewedBy: person(row, 'reviewedById', 'reviewedByName'),
    reviewedAt: row.reviewedAt instanceof Date ? row.reviewedAt : null,
  };
}

/**
 * Acceso a datos de la revisión de la identificación en sombra (SQL directo:
 * una sola consulta con los nombres unidos, sin N+1). SIEMPRE acotado a un
 * condominio (`organizationId`): la revisión nunca cruza condominios.
 */
@Injectable()
export class FaceReviewRepository {
  constructor(private readonly dataSource: DataSource) {}

  /** `WHERE` y parámetros del listado; `$1` es el condominio. */
  private where(
    organizationId: string,
    filters: ReviewListFilters,
  ): { sql: string; params: unknown[] } {
    const params: unknown[] = [organizationId];
    const clauses = [`f."organizationId" = $1`];
    const add = (clause: (placeholder: string) => string, value: unknown) => {
      params.push(value);
      clauses.push(clause(`$${params.length}`));
    };
    if (filters.reviewed === true) {
      clauses.push(`f."reviewOutcome" IS NOT NULL`);
    } else if (filters.reviewed === false) {
      clauses.push(`f."reviewOutcome" IS NULL`);
    }
    if (filters.reason) {
      add((p) => `f."reason" = ${p}`, filters.reason);
    }
    if (filters.from) {
      add((p) => `p."crossedAt" >= ${p}`, filters.from);
    }
    if (filters.to) {
      add((p) => `p."crossedAt" <= ${p}`, filters.to);
    }
    if (filters.passageId) {
      add((p) => `f."passageId" = ${p}::uuid`, filters.passageId);
    }
    return { sql: clauses.join(' AND '), params };
  }

  /** Una página de pasos con identificación, del más nuevo al más antiguo. */
  async listReviewRows(
    organizationId: string,
    filters: ReviewListFilters,
    limit: number,
    offset: number,
  ): Promise<{ rows: ReviewRow[]; total: number }> {
    const { sql, params } = this.where(organizationId, filters);
    const [count, rows] = await Promise.all<unknown>([
      this.dataSource.query(
        `SELECT count(*)::int AS "total"
           FROM "face_identifications" f
           JOIN "pedestrian_passages" p ON p."id" = f."passageId"
          WHERE ${sql}`,
        params,
      ),
      this.dataSource.query(
        `SELECT f."passageId", f."cameraId", cam."name" AS "cameraName",
                p."direction", p."crossedAt",
                (p."faceKey" IS NOT NULL) AS "hasFace",
                (p."snapshotKey" IS NOT NULL OR p."snapshotJpegB64" IS NOT NULL) AS "hasSnapshot",
                f."matchedUserId", mu."name" AS "matchedName",
                f."score", f."margin", f."votes", f."frames", f."reason", f."model",
                f."threshold", f."minMargin", f."createdAt",
                f."reviewOutcome", f."confirmedUserId", xu."name" AS "confirmedName",
                f."reviewedById", ru."name" AS "reviewedByName", f."reviewedAt"
           FROM "face_identifications" f
           JOIN "pedestrian_passages" p ON p."id" = f."passageId"
           LEFT JOIN "camera" cam ON cam."id" = f."cameraId"
           LEFT JOIN "user" mu ON mu."id" = f."matchedUserId"
           LEFT JOIN "user" xu ON xu."id" = f."confirmedUserId"
           LEFT JOIN "user" ru ON ru."id" = f."reviewedById"
          WHERE ${sql}
          ORDER BY p."crossedAt" DESC, f."id" DESC
          LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset],
      ),
    ]);
    return {
      total: firstNumber(count, 'total'),
      rows: rowsOf(rows).map(reviewRowOf),
    };
  }

  /**
   * ¿`userId` está REGISTRADA (misma regla de `findEligibleEnrollments`:
   * consentimiento vigente de la versión actual del texto, cuenta activa, pose
   * `front` y al menos `MIN_POSES` poses activas) con el modelo de esta
   * identificación? `null` si el paso no tiene identificación en ese
   * condominio.
   */
  async isRegisteredForPassage(
    organizationId: string,
    passageId: string,
    userId: string,
  ): Promise<boolean | null> {
    const [identification] = rowsOf(
      await this.dataSource.query(
        `SELECT "model" FROM "face_identifications"
          WHERE "passageId" = $1 AND "organizationId" = $2`,
        [passageId, organizationId],
      ),
    );
    if (!identification) {
      return null;
    }
    const eligible = await findEligibleEnrollments(
      (sql, params) => this.dataSource.query(sql, params),
      {
        organizationId,
        textVersion: BIOMETRIC_CONSENT_TEXT_VERSION,
        model: str(identification, 'model'),
        userIds: [userId],
        maxPeople: 1,
        withVectors: false,
      },
    );
    return eligible.length > 0;
  }

  /**
   * Guarda la decisión del revisor. `null` si el paso no tiene identificación
   * en ese condominio. Devuelve el estado anterior (para la auditoría).
   * Idempotente: repetir la misma decisión del mismo revisor no cambia nada
   * (ni la fecha de revisión).
   */
  async saveReview(
    organizationId: string,
    passageId: string,
    outcome: ReviewOutcome,
    confirmedUserId: string | null,
    reviewerId: string,
  ): Promise<{ previous: ReviewState; changed: boolean } | null> {
    return this.dataSource.transaction(async (manager) => {
      const [current] = rowsOf(
        await manager.query(
          `SELECT "reviewOutcome", "confirmedUserId", "reviewedById"
             FROM "face_identifications"
            WHERE "passageId" = $1 AND "organizationId" = $2 FOR UPDATE`,
          [passageId, organizationId],
        ),
      );
      if (!current) {
        return null;
      }
      const previous: ReviewState = {
        reviewOutcome:
          typeof current.reviewOutcome === 'string'
            ? (current.reviewOutcome as ReviewOutcome)
            : null,
        confirmedUserId:
          typeof current.confirmedUserId === 'string'
            ? current.confirmedUserId
            : null,
      };
      const changed =
        previous.reviewOutcome !== outcome ||
        previous.confirmedUserId !== confirmedUserId ||
        current.reviewedById !== reviewerId;
      if (changed) {
        await manager.query(
          `UPDATE "face_identifications"
              SET "reviewOutcome" = $3, "confirmedUserId" = $4,
                  "reviewedById" = $5, "reviewedAt" = now()
            WHERE "passageId" = $1 AND "organizationId" = $2`,
          [passageId, organizationId, outcome, confirmedUserId, reviewerId],
        );
      }
      return { previous, changed };
    });
  }

  /** Filas revisadas (lo mínimo para las métricas) y los totales del rango. */
  async loadMetricsInput(
    organizationId: string,
    from: Date | undefined,
    to: Date | undefined,
  ): Promise<{
    rows: ReviewedIdentification[];
    totals: { identifications: number; reviewed: number };
    truncated: boolean;
  }> {
    const { sql, params } = this.where(organizationId, { from, to });
    const [totals] = rowsOf(
      await this.dataSource.query(
        `SELECT count(*)::int AS "identifications",
                count(*) FILTER (WHERE f."reviewOutcome" IS NOT NULL)::int AS "reviewed"
           FROM "face_identifications" f
           JOIN "pedestrian_passages" p ON p."id" = f."passageId"
          WHERE ${sql}`,
        params,
      ),
    );
    const rows = rowsOf(
      await this.dataSource.query(
        `SELECT f."reviewOutcome", f."matchedUserId", f."confirmedUserId",
                f."score", f."margin", f."minMargin", f."reason"
           FROM "face_identifications" f
           JOIN "pedestrian_passages" p ON p."id" = f."passageId"
          WHERE ${sql} AND f."reviewOutcome" IS NOT NULL
          ORDER BY p."crossedAt" DESC, f."id" DESC
          LIMIT $${params.length + 1}`,
        [...params, MAX_METRICS_ROWS],
      ),
    );
    const reviewed = Number(totals?.reviewed ?? 0);
    return {
      rows: rows.map((row) => ({
        reviewOutcome: str(row, 'reviewOutcome') as ReviewOutcome,
        matchedUserId:
          typeof row.matchedUserId === 'string' ? row.matchedUserId : null,
        confirmedUserId:
          typeof row.confirmedUserId === 'string' ? row.confirmedUserId : null,
        score: num(row, 'score'),
        margin: num(row, 'margin'),
        minMargin: requiredNum(row, 'minMargin'),
        reason: str(row, 'reason'),
      })),
      totals: {
        identifications: Number(totals?.identifications ?? 0),
        reviewed,
      },
      truncated: reviewed > MAX_METRICS_ROWS,
    };
  }

  /**
   * Vectores de la pose `front` de las personas REGISTRADAS del condominio
   * (misma regla que la galería: consentimiento vigente de la versión actual
   * del texto, cuenta activa y al menos `MIN_POSES` poses activas del modelo,
   * una de ellas `front`). Acotado EN SQL: a lo sumo `MAX_DUPLICATE_PEOPLE` + 1
   * personas por modelo (la de más permite avisar del recorte). SOLO para
   * comparar entre sí dentro del servicio: el vector nunca se devuelve ni se
   * registra.
   */
  async loadFrontVectors(organizationId: string): Promise<FrontVectorRow[]> {
    return rowsOf(
      await this.dataSource.query(
        `WITH registered AS (
           SELECT e."userId", e."model"
             FROM "face_enrollments" e
             JOIN "biometric_consents" c ON c."id" = e."consentId"
                  AND c."userId" = e."userId" AND c."organizationId" = e."organizationId"
                  AND c."revokedAt" IS NULL AND c."textVersion" = $2
             JOIN "user" u ON u."id" = e."userId" AND u."deletedAt" IS NULL AND u."anonymizedAt" IS NULL
            WHERE e."organizationId" = $1 AND e."deletedAt" IS NULL AND e."embedding" IS NOT NULL
            GROUP BY e."userId", e."model"
           HAVING bool_or(e."pose" = 'front') AND count(*) >= $3
         ), ranked AS (
           SELECT "userId", "model",
                  row_number() OVER (PARTITION BY "model" ORDER BY "userId") AS rn
             FROM registered
         )
         SELECT e."userId", u."name", e."model", e."embedding"
           FROM ranked r
           JOIN "face_enrollments" e ON e."userId" = r."userId" AND e."model" = r."model"
                AND e."organizationId" = $1 AND e."deletedAt" IS NULL
                AND e."pose" = 'front' AND e."embedding" IS NOT NULL
           JOIN "user" u ON u."id" = e."userId"
          WHERE r.rn <= $4
          ORDER BY e."model", e."userId"`,
        [
          organizationId,
          BIOMETRIC_CONSENT_TEXT_VERSION,
          MIN_POSES,
          MAX_DUPLICATE_PEOPLE + 1,
        ],
      ),
    ).flatMap((row) =>
      Buffer.isBuffer(row.embedding)
        ? [
            {
              userId: str(row, 'userId'),
              name: typeof row.name === 'string' ? row.name : '',
              model: str(row, 'model'),
              embedding: row.embedding,
            },
          ]
        : [],
    );
  }
}
