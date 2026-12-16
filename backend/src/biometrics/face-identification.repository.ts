import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { rowsOf, type SqlRow } from '../privacy/sql-rows';
import type { SqlExecutor } from './biometric-purge';
import {
  EMBEDDING_BYTES,
  MIN_POSES,
  type EnrollmentSource,
} from './biometrics.constants';
import type {
  FaceAggregation,
  StoredFaceCrop,
  WorkerIdentificationReason,
} from './face-identification.constants';

/** Una pose activa de una persona elegible (con el vector solo si se pidió). */
export interface EligibleEnrollmentRow {
  id: string;
  userId: string;
  createdAt: Date;
  /** Origen del vector (solo las fuentes pedidas en `sources`). */
  source: EnrollmentSource;
  /** Solo con `withVectors`. NUNCA sale del backend salvo por la galería del worker. */
  embedding?: Buffer;
}

export interface EligibleEnrollmentQuery {
  organizationId: string;
  /** Versión VIGENTE del texto: el consentimiento debe ser de esa versión. */
  textVersion: string;
  /** Solo se consideran las poses de este modelo, exactamente. */
  model: string;
  /** `null` = todas las personas del condominio; con ids, solo esas. */
  userIds: readonly string[] | null;
  /** Tope de personas (orden estable por id). */
  maxPeople: number;
  withVectors: boolean;
  /**
   * Fuentes de vectores que se DEVUELVEN (default `['selfie']`). Quién está
   * "registrada" se decide SIEMPRE solo con las selfies: los vectores de cámara
   * y los derivados no cuentan para `front` ni para `MIN_POSES`, solo se suman
   * a lo que se entrega de una persona ya registrada.
   */
  sources?: readonly EnrollmentSource[];
}

/**
 * Personas "registradas" para la identificación en sombra y sus poses.
 *
 * REGLA ÚNICA (la usan la galería del worker y la ingesta del paso, así que
 * no pueden discrepar): consentimiento VIGENTE con la versión de texto ACTUAL,
 * cuenta activa (ni deshabilitada ni anonimizada), pose `front` y al menos
 * `MIN_POSES` poses activas, contando SOLO las poses del modelo pedido (un
 * vector de otro modelo no se puede comparar, así que no cuenta). Es la misma
 * regla de `enrolled` de `GET /biometrics/me`, acotada a un modelo.
 *
 * Las poses salen ordenadas por persona e id; una persona nunca devuelve más
 * de lo que su tope de poses permite (el índice único parcial ya lo impide).
 *
 * Regla de "registrada" = SOLO filas `source = 'selfie'` (ver `sources`).
 */
export async function findEligibleEnrollments(
  execute: SqlExecutor,
  query: EligibleEnrollmentQuery,
): Promise<EligibleEnrollmentRow[]> {
  const rows = rowsOf(
    await execute(
      `WITH eligible AS (
         SELECT e."userId"
           FROM "face_enrollments" e
           JOIN "biometric_consents" c ON c."id" = e."consentId"
                AND c."userId" = e."userId" AND c."organizationId" = e."organizationId"
                AND c."revokedAt" IS NULL AND c."textVersion" = $2
           JOIN "user" u ON u."id" = e."userId" AND u."deletedAt" IS NULL AND u."anonymizedAt" IS NULL
          WHERE e."organizationId" = $1 AND e."deletedAt" IS NULL
            AND e."embedding" IS NOT NULL AND e."model" = $3
            AND e."source" = 'selfie'
            AND ($4::uuid[] IS NULL OR e."userId" = ANY($4::uuid[]))
          GROUP BY e."userId"
         HAVING bool_or(e."pose" = 'front') AND count(*) >= $5
          ORDER BY e."userId"
          LIMIT $6
       )
       SELECT e."id", e."userId", e."createdAt", e."source"::text AS "source"${query.withVectors ? ', e."embedding"' : ''}
         FROM "face_enrollments" e
         JOIN eligible x ON x."userId" = e."userId"
        WHERE e."organizationId" = $1 AND e."deletedAt" IS NULL
          AND e."embedding" IS NOT NULL AND e."model" = $3
          AND e."source"::text = ANY($7::text[])
        ORDER BY e."userId", e."id"`,
      [
        query.organizationId,
        query.textVersion,
        query.model,
        query.userIds === null ? null : [...query.userIds],
        MIN_POSES,
        query.maxPeople,
        [...(query.sources ?? ['selfie'])],
      ],
    ),
  );
  const result: EligibleEnrollmentRow[] = [];
  for (const row of rows) {
    const parsed = eligibleRowOf(row, query.withVectors);
    if (parsed) {
      result.push(parsed);
    }
  }
  return result;
}

function eligibleRowOf(
  row: SqlRow,
  withVectors: boolean,
): EligibleEnrollmentRow | null {
  const { id, userId, createdAt, embedding, source } = row;
  if (
    typeof id !== 'string' ||
    typeof userId !== 'string' ||
    !(createdAt instanceof Date) ||
    typeof source !== 'string'
  ) {
    throw new Error('Resultado SQL inesperado en la galería de rostros');
  }
  const origin = source as EnrollmentSource;
  if (!withVectors) {
    return { id, userId, createdAt, source: origin };
  }
  // Un vector que no mide lo debido no se entrega (la base ya lo impide con un trigger).
  if (!Buffer.isBuffer(embedding) || embedding.length !== EMBEDDING_BYTES) {
    return null;
  }
  return { id, userId, createdAt, source: origin, embedding };
}

/** Identidad tal como llega del worker (todavía sin depurar). */
export interface IncomingIdentity {
  userId: string | null;
  score: number | null;
  margin: number | null;
  votes: number;
  frames: number;
  reason: WorkerIdentificationReason;
  model: string;
  galleryVersion: string;
  threshold: number;
  minMargin: number;
  /** Cómo juntó los cuadros el worker (opcional). */
  aggregation?: FaceAggregation | null;
  /** Resultado por recorte (opcional); `top1UserId` se depura al guardar. */
  crops?: StoredFaceCrop[] | null;
}

/**
 * Guarda el resultado de la identificación de un paso (una fila por paso).
 *
 * Defensa ante una revocación: la persona identificada debe seguir
 * "registrada" (misma regla que la galería) EN ESTE MOMENTO; si no, NO se
 * inserta ninguna fila (no queda rastro de quien revocó). Una
 * transacción lo garantiza: primero toma `FOR SHARE` los consentimientos
 * vigente de la persona identificada (mismo orden de bloqueo que la purga: el consentimiento
 * antes que nada), así una revocación en curso espera a que esta transacción
 * confirme y, al correr, borra las filas recién escritas; y una revocación
 * ya confirmada se ve acá y no deja fila. Idempotente por paso.
 */
@Injectable()
export class FaceIdentificationRepository {
  constructor(private readonly dataSource: DataSource) {}

  async record(
    organizationId: string,
    passageId: string,
    cameraId: string,
    identity: IncomingIdentity,
    textVersion: string,
  ): Promise<boolean> {
    // La persona identificada Y las que aparecen como "más parecida" de algún
    // recorte: todas pasan por la misma defensa ante una revocación.
    const wanted = [
      ...new Set(
        [
          identity.userId,
          ...(identity.crops ?? []).map((crop) => crop.top1UserId),
        ].filter((id): id is string => id !== null),
      ),
    ];
    return this.dataSource.transaction(async (manager) => {
      const execute: SqlExecutor = (sql, params) => manager.query(sql, params);
      let enrolled = new Set<string>();
      if (wanted.length > 0) {
        await execute(
          `SELECT "id" FROM "biometric_consents"
            WHERE "userId" = ANY($1::uuid[]) AND "organizationId" = $2 AND "revokedAt" IS NULL
            ORDER BY "id" FOR SHARE`,
          [wanted, organizationId],
        );
        const eligible = await findEligibleEnrollments(execute, {
          organizationId,
          textVersion,
          model: identity.model,
          userIds: wanted,
          maxPeople: wanted.length,
          withVectors: false,
        });
        enrolled = new Set(eligible.map((row) => row.userId));
      }
      if (identity.userId !== null && !enrolled.has(identity.userId)) {
        // Quien se identificó ya no está registrado: no se guarda NADA.
        return false;
      }
      const matched = identity.userId;
      // Un recorte cuya "más parecida" ya no está registrada (revocó entre la
      // galería y el paso) no deja rastro de quién era: queda en null.
      const crops = identity.crops
        ? identity.crops.map((crop) => ({
            ...crop,
            top1UserId:
              crop.top1UserId !== null && enrolled.has(crop.top1UserId)
                ? crop.top1UserId
                : null,
          }))
        : null;
      await execute(
        `INSERT INTO "face_identifications"
           ("organizationId", "passageId", "cameraId", "matchedUserId",
            "score", "margin", "votes", "frames", "reason", "model", "galleryVersion",
            "threshold", "minMargin", "aggregation", "crops")
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::jsonb)
         ON CONFLICT ("passageId") DO NOTHING`,
        [
          organizationId,
          passageId,
          cameraId,
          matched,
          identity.score,
          identity.margin,
          identity.votes,
          identity.frames,
          identity.reason,
          identity.model,
          identity.galleryVersion,
          identity.threshold,
          identity.minMargin,
          identity.aggregation ?? null,
          crops === null ? null : JSON.stringify(crops),
        ],
      );
      return true;
    });
  }
}
