import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { firstNumber, rowsOf, type SqlRow } from '../privacy/sql-rows';
import { BIOMETRIC_CONSENT_TEXT_VERSION } from './biometric-consent-version';
import { findEligibleEnrollments } from './face-identification.repository';
import { MIN_POSES } from './biometrics.constants';
import {
  MAX_DUPLICATE_PEOPLE,
  MAX_METRICS_ROWS,
  type FaceAggregation,
  type ReviewOutcome,
  type StoredFaceCrop,
  type StoredIdentificationReason,
} from './face-identification.constants';
import type { ReviewedIdentification } from './face-review-metrics';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Filtros del listado de revisión (todos opcionales). */
export interface ReviewListFilters {
  reviewed?: boolean;
  reason?: StoredIdentificationReason;
  from?: Date;
  to?: Date;
  /** Un solo paso (lo usa la respuesta del PUT). */
  passageId?: string;
  /** Solo los pasos de esta cámara. */
  cameraId?: string;
}

export interface PersonRef {
  id: string;
  name: string;
}

/** Casa y hogar de una persona EN el condominio (null si no tiene familia o su familia no tiene unidad). */
export interface HouseholdRef {
  unit: { id: string; identifier: string } | null;
  family: { id: string; name: string } | null;
}

/** Persona que se puede confirmar en la revisión. */
export interface ReviewPerson extends HouseholdRef {
  userId: string;
  name: string;
}

/**
 * Propuesta del sistema para un paso (lo que la revisión a ciegas oculta
 * hasta que el revisor la pide).
 */
export interface ProposalCrop {
  /** Posición del recorte en el paso (la de `face_shots`). */
  position: number;
  /** A quién se parecía más ese recorte (aunque la decisión final no lo aceptara). */
  top1User: PersonRef | null;
  top1: number | null;
  top2: number | null;
}

export interface ProposalRow {
  passageId: string;
  /** Cómo el worker juntó los cuadros; null si no lo informó. */
  aggregation: FaceAggregation | null;
  /** Resultado por recorte; null si el worker no lo mandó. */
  crops: ProposalCrop[] | null;
  matched: PersonRef | null;
  score: number | null;
  margin: number | null;
  votes: number;
  frames: number;
  reason: StoredIdentificationReason;
  proposalSeenAt: Date | null;
}

/** Unión de la casa y el hogar de `u` (alias del usuario) dentro del condominio `$orgParam`. */
function householdJoins(orgParam: string): string {
  return `LEFT JOIN "families" hf ON hf."id" = u."familyId"
                AND hf."organizationId" = ${orgParam} AND hf."deletedAt" IS NULL
           LEFT JOIN "units" hu ON hu."id" = hf."unit_id" AND hu."deletedAt" IS NULL`;
}

/** Persona confirmada por el revisor, con su casa y hogar en el condominio. */
export interface ConfirmedPersonRef extends PersonRef, HouseholdRef {}

function householdOf(row: SqlRow, prefix?: string): HouseholdRef {
  // Con prefijo las columnas van en camelCase: `confirmedUnitId`, `confirmedFamilyName`...
  const column = (name: string) =>
    prefix ? `${prefix}${name[0].toUpperCase()}${name.slice(1)}` : name;
  const unitId = row[column('unitId')];
  const unitIdentifier = row[column('unitIdentifier')];
  const familyId = row[column('familyId')];
  const familyName = row[column('familyName')];
  return {
    unit:
      typeof unitId === 'string' && typeof unitIdentifier === 'string'
        ? { id: unitId, identifier: unitIdentifier }
        : null,
    family:
      typeof familyId === 'string' && typeof familyName === 'string'
        ? { id: familyId, name: familyName }
        : null,
  };
}

/**
 * Término de búsqueda comparable: minúsculas y sin tildes (misma
 * normalización que `SEARCH_NORMALIZE_SQL`), con `\`, `%` y `_` escapados para
 * que sean literales en un `LIKE ... ESCAPE '\'`.
 */
export function likePattern(term: string): string {
  const normalized = term.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  return `%${normalized.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

/** Misma normalización que `likePattern`, en SQL (sin la extensión `unaccent`). */
function searchNormalizeSql(column: string): string {
  // Las mayúsculas con tilde se pasan antes de `lower` (con un `LC_CTYPE` "C" `lower` no las toca).
  return `lower(translate(${column}, 'áàäâãéèëêíìïîóòöôõúùüûñçÁÀÄÂÃÉÈËÊÍÌÏÎÓÒÖÔÕÚÙÜÛÑÇ', 'aaaaaeeeeiiiiooooouuuuncAAAAAEEEEIIIIOOOOOUUUUNC'))`;
}

/** Metadatos de un recorte de auditoría del paso (sin la imagen ni puntajes contra la galería). */
export interface ReviewShotMeta {
  position: number;
  quality: number;
  detScore: number | null;
  norm: number | null;
  dt: number | null;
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
  /** Recortes de auditoría vivos del paso, por posición. */
  shots: ReviewShotMeta[];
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
  confirmed: ConfirmedPersonRef | null;
  reviewedBy: PersonRef | null;
  reviewedAt: Date | null;
  proposalSeenAt: Date | null;
  /** Fijado al revisar; NULL = pendiente o revisada antes de la migración (se trata como vista). */
  proposalSeen: boolean | null;
}

/** Configuración usada por la identificación más reciente del condominio. */
export interface LatestConfigRow {
  threshold: number;
  minMargin: number;
  model: string;
  usedAt: Date;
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
  unit: HouseholdRef['unit'];
  family: HouseholdRef['family'];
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

function confirmedOf(row: SqlRow): ConfirmedPersonRef | null {
  const base = person(row, 'confirmedUserId', 'confirmedName');
  return base ? { ...base, ...householdOf(row, 'confirmed') } : null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Lee la lista `jsonb` de metadatos de recortes (pg la entrega ya como arreglo). */
function shotsOf(value: unknown): ReviewShotMeta[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((item: unknown) => {
    if (typeof item !== 'object' || item === null) {
      return [];
    }
    const shot = item as Record<string, unknown>;
    const position = numberOrNull(shot.position);
    const quality = numberOrNull(shot.quality);
    if (position === null || quality === null) {
      return [];
    }
    return [
      {
        position,
        quality,
        detScore: numberOrNull(shot.detScore),
        norm: numberOrNull(shot.norm),
        dt: numberOrNull(shot.dt),
      },
    ];
  });
}

/** Lee `crops` (jsonb guardado por la ingesta); lo que no tiene la forma esperada se descarta. */
export function cropsOf(value: unknown): StoredFaceCrop[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  return value.map((item: unknown): StoredFaceCrop => {
    const crop =
      typeof item === 'object' && item !== null
        ? (item as Record<string, unknown>)
        : {};
    const id = crop.top1UserId;
    return {
      top1UserId:
        typeof id === 'string' && UUID_PATTERN.test(id.toLowerCase())
          ? id.toLowerCase()
          : null,
      top1: numberOrNull(crop.top1),
      top2: numberOrNull(crop.top2),
    };
  });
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
    shots: shotsOf(row.shots),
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
    confirmed: confirmedOf(row),
    reviewedBy: person(row, 'reviewedById', 'reviewedByName'),
    reviewedAt: row.reviewedAt instanceof Date ? row.reviewedAt : null,
    proposalSeenAt:
      row.proposalSeenAt instanceof Date ? row.proposalSeenAt : null,
    proposalSeen:
      typeof row.proposalSeen === 'boolean' ? row.proposalSeen : null,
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
    if (filters.cameraId) {
      add((p) => `f."cameraId" = ${p}::uuid`, filters.cameraId);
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
                (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                          'position', s."position", 'quality', s."quality",
                          'detScore', s."detScore", 'norm', s."norm", 'dt', s."dt")
                          ORDER BY s."position"), '[]'::jsonb)
                   FROM "pedestrian_passage_face_shots" s
                  WHERE s."passageId" = f."passageId" AND s."purgeAt" IS NULL) AS "shots",
                f."matchedUserId", mu."name" AS "matchedName",
                f."score", f."margin", f."votes", f."frames", f."reason", f."model",
                f."threshold", f."minMargin", f."createdAt",
                f."reviewOutcome", f."confirmedUserId", xu."name" AS "confirmedName",
                cf."id" AS "confirmedFamilyId", cf."name" AS "confirmedFamilyName",
                cu."id" AS "confirmedUnitId", cu."identifier" AS "confirmedUnitIdentifier",
                f."reviewedById", ru."name" AS "reviewedByName", f."reviewedAt",
                f."proposalSeenAt", f."proposalSeen"
           FROM "face_identifications" f
           JOIN "pedestrian_passages" p ON p."id" = f."passageId"
           LEFT JOIN "camera" cam ON cam."id" = f."cameraId"
           LEFT JOIN "user" mu ON mu."id" = f."matchedUserId"
           LEFT JOIN "user" xu ON xu."id" = f."confirmedUserId"
           LEFT JOIN "user" ru ON ru."id" = f."reviewedById"
           LEFT JOIN "families" cf ON cf."id" = xu."familyId"
                AND cf."organizationId" = $1 AND cf."deletedAt" IS NULL
           LEFT JOIN "units" cu ON cu."id" = cf."unit_id" AND cu."deletedAt" IS NULL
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
                  "reviewedById" = $5, "reviewedAt" = now(),
                  "cameraLearnedAt" = NULL,
                  "proposalSeen" = CASE WHEN "reviewOutcome" IS NULL
                                        THEN ("proposalSeenAt" IS NOT NULL)
                                        ELSE true END
            WHERE "passageId" = $1 AND "organizationId" = $2`,
          [passageId, organizationId, outcome, confirmedUserId, reviewerId],
        );
      }
      return { previous, changed };
    });
  }

  /** Pasos con identificación y sin revisar del condominio (sin filtros ni página). */
  async countPending(organizationId: string): Promise<number> {
    return firstNumber(
      await this.dataSource.query(
        `SELECT count(*)::int AS "total" FROM "face_identifications"
          WHERE "organizationId" = $1 AND "reviewOutcome" IS NULL`,
        [organizationId],
      ),
      'total',
    );
  }

  /**
   * Propuesta del sistema para un paso. Si el paso sigue PENDIENTE, fija
   * `proposalSeenAt = now()` solo si aún es NULL (la primera lectura); las
   * siguientes y las de un paso ya revisado no tocan nada. El `UPDATE` va
   * primero y con las condiciones en su `WHERE`: una revisión concurrente
   * (`saveReview` toma `FOR UPDATE` y lee `proposalSeenAt` bajo el cerrojo)
   * ve la marca o el `UPDATE` no la escribe, nunca una mezcla. `null` si el
   * paso no tiene identificación en ese condominio.
   */
  async readProposal(
    organizationId: string,
    passageId: string,
  ): Promise<ProposalRow | null> {
    return this.dataSource.transaction(async (manager) => {
      await manager.query(
        `UPDATE "face_identifications" SET "proposalSeenAt" = now()
          WHERE "passageId" = $1 AND "organizationId" = $2
            AND "reviewOutcome" IS NULL AND "proposalSeenAt" IS NULL`,
        [passageId, organizationId],
      );
      const [row] = rowsOf(
        await manager.query(
          `SELECT f."passageId", f."matchedUserId", mu."name" AS "matchedName",
                  f."score", f."margin", f."votes", f."frames", f."reason",
                  f."proposalSeenAt", f."aggregation", f."crops"
             FROM "face_identifications" f
             LEFT JOIN "user" mu ON mu."id" = f."matchedUserId"
            WHERE f."passageId" = $1 AND f."organizationId" = $2`,
          [passageId, organizationId],
        ),
      );
      if (!row) {
        return null;
      }
      const crops = cropsOf(row.crops);
      const names = await this.namesOf(
        (sql, params) => manager.query(sql, params),
        organizationId,
        crops,
      );
      return {
        passageId: str(row, 'passageId'),
        aggregation:
          typeof row.aggregation === 'string'
            ? (row.aggregation as FaceAggregation)
            : null,
        crops: crops
          ? crops.map((crop, position) => ({
              position,
              top1User:
                crop.top1UserId !== null
                  ? {
                      id: crop.top1UserId,
                      name: names.get(crop.top1UserId) ?? '',
                    }
                  : null,
              top1: crop.top1,
              top2: crop.top2,
            }))
          : null,
        matched: person(row, 'matchedUserId', 'matchedName'),
        score: num(row, 'score'),
        margin: num(row, 'margin'),
        votes: requiredNum(row, 'votes'),
        frames: requiredNum(row, 'frames'),
        reason: str(row, 'reason') as StoredIdentificationReason,
        proposalSeenAt:
          row.proposalSeenAt instanceof Date ? row.proposalSeenAt : null,
      };
    });
  }

  /** Nombres de las personas citadas en `crops` (una sola consulta). */
  private async namesOf(
    execute: (sql: string, params: unknown[]) => Promise<unknown>,
    organizationId: string,
    crops: readonly StoredFaceCrop[] | null,
  ): Promise<Map<string, string>> {
    const ids = [
      ...new Set(
        (crops ?? [])
          .map((crop) => crop.top1UserId)
          .filter((id): id is string => id !== null),
      ),
    ];
    const names = new Map<string, string>();
    if (ids.length === 0) {
      return names;
    }
    for (const row of rowsOf(
      await execute(
        // Solo personas de ESTE condominio: un id ajeno en `crops` no revela su nombre.
        `SELECT u."id", u."name" FROM "user" u
          WHERE u."id" = ANY($1::uuid[])
            AND EXISTS (SELECT 1 FROM "member" m
                         WHERE m."userId" = u."id" AND m."organizationId" = $2)`,
        [ids, organizationId],
      ),
    )) {
      names.set(str(row, 'id'), typeof row.name === 'string' ? row.name : '');
    }
    return names;
  }

  /**
   * Clave R2 del recorte de auditoría `position` de un paso CON identificación
   * en el condominio (sin ella el paso no es de la revisión). `null` si no
   * existe, ya está marcado para borrar o es de otro condominio. La clave
   * nunca sale en una respuesta.
   */
  async findShotKey(
    organizationId: string,
    passageId: string,
    position: number,
  ): Promise<string | null> {
    const [row] = rowsOf(
      await this.dataSource.query(
        `SELECT s."key" FROM "pedestrian_passage_face_shots" s
           JOIN "face_identifications" f ON f."passageId" = s."passageId"
                AND f."organizationId" = $2
          WHERE s."passageId" = $1 AND s."organizationId" = $2
            AND s."position" = $3 AND s."purgeAt" IS NULL`,
        [passageId, organizationId, position],
      ),
    );
    return row && typeof row.key === 'string' ? row.key : null;
  }

  /**
   * Personas que se pueden CONFIRMAR en la revisión, filtradas por nombre o
   * identificador de unidad (sin tildes ni mayúsculas; `%`, `_` y `\` del
   * término son literales). "Registrada" = misma regla de
   * `findEligibleEnrollments` pero con CUALQUIER modelo (basta uno con
   * consentimiento vigente de la versión actual del texto, cuenta activa, pose
   * `front` y al menos `MIN_POSES` poses de ese modelo). La validación final es
   * la del `PUT`, que exige el modelo de cada identificación. Orden estable
   * por nombre e id.
   */
  async searchConfirmablePeople(
    organizationId: string,
    term: string,
    limit: number,
  ): Promise<ReviewPerson[]> {
    const rows = rowsOf(
      await this.dataSource.query(
        `WITH registered AS (
           SELECT DISTINCT x."userId" FROM (
             SELECT e."userId"
               FROM "face_enrollments" e
               JOIN "biometric_consents" c ON c."id" = e."consentId"
                    AND c."userId" = e."userId" AND c."organizationId" = e."organizationId"
                    AND c."revokedAt" IS NULL AND c."textVersion" = $2
               JOIN "user" eu ON eu."id" = e."userId" AND eu."deletedAt" IS NULL AND eu."anonymizedAt" IS NULL
              WHERE e."organizationId" = $1 AND e."deletedAt" IS NULL AND e."embedding" IS NOT NULL
                AND e."source" = 'selfie'
              GROUP BY e."userId", e."model"
             HAVING bool_or(e."pose" = 'front') AND count(*) >= $3
           ) x
         )
         SELECT u."id" AS "userId", u."name",
                hf."id" AS "familyId", hf."name" AS "familyName",
                hu."id" AS "unitId", hu."identifier" AS "unitIdentifier"
           FROM registered r
           JOIN "user" u ON u."id" = r."userId"
           ${householdJoins('$1')}
          WHERE (${searchNormalizeSql('u."name"')} LIKE $4 ESCAPE '\\'
                 OR ${searchNormalizeSql('hu."identifier"')} LIKE $4 ESCAPE '\\')
          ORDER BY u."name", u."id"
          LIMIT $5`,
        [
          organizationId,
          BIOMETRIC_CONSENT_TEXT_VERSION,
          MIN_POSES,
          likePattern(term),
          limit,
        ],
      ),
    );
    return rows.map((row) => ({
      userId: str(row, 'userId'),
      name: typeof row.name === 'string' ? row.name : '',
      ...householdOf(row),
    }));
  }

  /**
   * Umbral y modelo de la identificación MÁS RECIENTE del condominio (por
   * `createdAt`; sin filtros de rango ni de ciegas). Es el último valor USADO
   * por el worker, no el configurado. Una consulta acotada por el índice
   * (organizationId, createdAt). `null` si no hay ninguna.
   */
  async findLatestConfig(
    organizationId: string,
  ): Promise<LatestConfigRow | null> {
    const [row] = rowsOf(
      await this.dataSource.query(
        `SELECT "threshold", "minMargin", "model", "createdAt"
           FROM "face_identifications"
          WHERE "organizationId" = $1
          ORDER BY "createdAt" DESC, "id" DESC
          LIMIT 1`,
        [organizationId],
      ),
    );
    return row
      ? {
          threshold: requiredNum(row, 'threshold'),
          minMargin: requiredNum(row, 'minMargin'),
          model: str(row, 'model'),
          usedAt: date(row, 'createdAt'),
        }
      : null;
  }

  /** Filas revisadas (lo mínimo para las métricas) y los totales del rango. */
  async loadMetricsInput(
    organizationId: string,
    from: Date | undefined,
    to: Date | undefined,
    blind = false,
  ): Promise<{
    rows: ReviewedIdentification[];
    totals: {
      identifications: number;
      reviewed: number;
      blindReviewed: number;
    };
    truncated: boolean;
  }> {
    const { sql, params } = this.where(organizationId, { from, to });
    const [totals] = rowsOf(
      await this.dataSource.query(
        `SELECT count(*)::int AS "identifications",
                count(*) FILTER (WHERE f."reviewOutcome" IS NOT NULL)::int AS "reviewed",
                count(*) FILTER (WHERE f."reviewOutcome" IS NOT NULL AND f."proposalSeen" = false)::int AS "blindReviewed"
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
          WHERE ${sql} AND f."reviewOutcome" IS NOT NULL${blind ? ' AND f."proposalSeen" = false' : ''}
          ORDER BY p."crossedAt" DESC, f."id" DESC
          LIMIT $${params.length + 1}`,
        [...params, MAX_METRICS_ROWS],
      ),
    );
    const reviewed = Number(totals?.reviewed ?? 0);
    const blindReviewed = Number(totals?.blindReviewed ?? 0);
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
        blindReviewed,
      },
      truncated: (blind ? blindReviewed : reviewed) > MAX_METRICS_ROWS,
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
              AND e."source" = 'selfie'
            GROUP BY e."userId", e."model"
           HAVING bool_or(e."pose" = 'front') AND count(*) >= $3
         ), ranked AS (
           SELECT "userId", "model",
                  row_number() OVER (PARTITION BY "model" ORDER BY "userId") AS rn
             FROM registered
         )
         SELECT e."userId", u."name", e."model", e."embedding",
                hf."id" AS "familyId", hf."name" AS "familyName",
                hu."id" AS "unitId", hu."identifier" AS "unitIdentifier"
           FROM ranked r
           JOIN "face_enrollments" e ON e."userId" = r."userId" AND e."model" = r."model"
                AND e."organizationId" = $1 AND e."deletedAt" IS NULL
                AND e."pose" = 'front' AND e."embedding" IS NOT NULL
                AND e."source" = 'selfie'
           JOIN "user" u ON u."id" = e."userId"
           ${householdJoins('$1')}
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
              ...householdOf(row),
            },
          ]
        : [],
    );
  }
}
