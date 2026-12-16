import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { requiredString, rowsOf, stringOrNull } from '../privacy/sql-rows';
import { invalidateDerived } from './biometrics.repository';
import type { SqlExecutor } from './biometric-purge';
import { MIN_POSES, type EnrollmentPose } from './biometrics.constants';

/** Una selfie activa de la persona (con la clave de su recorte, para derivarla). */
export interface SelfieSource {
  id: string;
  pose: EnrollmentPose;
  photoKey: string;
  quality: number;
}

/** Un vector derivado listo para guardar. */
export interface NewDerivedVector {
  pose: EnrollmentPose;
  embedding: Buffer;
  model: string;
  quality: number;
}

export type ReplaceDerivedOutcome =
  | { kind: 'replaced'; inserted: number; removed: number }
  /** El consentimiento vigente de la versión actual ya no existe. */
  | { kind: 'consent_gone' }
  /** Las selfies cambiaron mientras se calculaba: el resultado ya no vale. */
  | { kind: 'stale' };

/**
 * Acceso a datos de la galería degradada (vectores `selfie_derived`). Mismo
 * orden de bloqueo que el resto del módulo: el consentimiento primero.
 */
@Injectable()
export class FaceDerivedRepository {
  constructor(private readonly dataSource: DataSource) {}

  /**
   * Personas REGISTRADAS del condominio (consentimiento vigente de la versión
   * actual, cuenta activa, selfie `front` y al menos `MIN_POSES` selfies), por
   * id ascendente, a partir de `afterUserId`. Misma regla que la galería.
   */
  async listRegisteredUserIds(
    organizationId: string,
    textVersion: string,
    afterUserId: string | null,
    limit: number,
  ): Promise<string[]> {
    return rowsOf(
      await this.dataSource.query(
        `SELECT e."userId"
           FROM "face_enrollments" e
           JOIN "biometric_consents" c ON c."id" = e."consentId"
                AND c."userId" = e."userId" AND c."organizationId" = e."organizationId"
                AND c."revokedAt" IS NULL AND c."textVersion" = $2
           JOIN "user" u ON u."id" = e."userId" AND u."deletedAt" IS NULL AND u."anonymizedAt" IS NULL
          WHERE e."organizationId" = $1 AND e."deletedAt" IS NULL
            AND e."embedding" IS NOT NULL AND e."source" = 'selfie'
            AND ($3::uuid IS NULL OR e."userId" > $3::uuid)
          GROUP BY e."userId"
         HAVING bool_or(e."pose" = 'front') AND count(*) >= $4
          ORDER BY e."userId"
          LIMIT $5`,
        [organizationId, textVersion, afterUserId, MIN_POSES, limit],
      ),
    ).map((row) => requiredString(row.userId, 'userId'));
  }

  /** Selfies activas de la persona que tienen recorte, por id. */
  async listSelfieSources(
    userId: string,
    organizationId: string,
  ): Promise<SelfieSource[]> {
    return rowsOf(
      await this.dataSource.query(
        `SELECT "id", "pose"::text AS "pose", "photoKey", "quality" FROM "face_enrollments"
          WHERE "userId" = $1 AND "organizationId" = $2 AND "source" = 'selfie'
            AND "deletedAt" IS NULL AND "embedding" IS NOT NULL AND "photoKey" IS NOT NULL
          ORDER BY "id"`,
        [userId, organizationId],
      ),
    ).map((row) => ({
      id: requiredString(row.id, 'id'),
      pose: requiredString(row.pose, 'pose') as EnrollmentPose,
      photoKey: requiredString(row.photoKey, 'photoKey'),
      quality: Number(row.quality),
    }));
  }

  /**
   * ¿La persona está registrada AHORA (misma regla que `listRegisteredUserIds`)?
   * Barato: lo usa el disparo al completar un registro.
   */
  async isRegistered(
    userId: string,
    organizationId: string,
    textVersion: string,
  ): Promise<boolean> {
    const ids = await this.listRegisteredUserIdsFor(
      userId,
      organizationId,
      textVersion,
    );
    return ids.length > 0;
  }

  private async listRegisteredUserIdsFor(
    userId: string,
    organizationId: string,
    textVersion: string,
  ): Promise<string[]> {
    return rowsOf(
      await this.dataSource.query(
        `SELECT e."userId"
           FROM "face_enrollments" e
           JOIN "biometric_consents" c ON c."id" = e."consentId"
                AND c."userId" = e."userId" AND c."organizationId" = e."organizationId"
                AND c."revokedAt" IS NULL AND c."textVersion" = $3
           JOIN "user" u ON u."id" = e."userId" AND u."deletedAt" IS NULL AND u."anonymizedAt" IS NULL
          WHERE e."organizationId" = $2 AND e."userId" = $1 AND e."deletedAt" IS NULL
            AND e."embedding" IS NOT NULL AND e."source" = 'selfie'
          GROUP BY e."userId"
         HAVING bool_or(e."pose" = 'front') AND count(*) >= $4`,
        [userId, organizationId, textVersion, MIN_POSES],
      ),
    ).map((row) => requiredString(row.userId, 'userId'));
  }

  /**
   * Reemplaza TODOS los derivados de la persona por `vectors`, en una
   * transacción: bloquea el consentimiento vigente (de la versión actual),
   * comprueba que las selfies siguen siendo las `expectedSelfieIds` con las que
   * se calcularon (si no, `stale`: se descarta el cálculo), da de baja los
   * derivados anteriores e inserta los nuevos (sin recorte propio).
   */
  async replaceDerived(input: {
    organizationId: string;
    userId: string;
    currentTextVersion: string;
    expectedSelfieIds: readonly string[];
    vectors: readonly NewDerivedVector[];
  }): Promise<ReplaceDerivedOutcome> {
    return this.dataSource.transaction(async (manager) => {
      const query: SqlExecutor = (sql, params) => manager.query(sql, params);
      const [consent] = rowsOf(
        await query(
          `SELECT "id", "textVersion" FROM "biometric_consents"
            WHERE "userId" = $1 AND "organizationId" = $2 AND "revokedAt" IS NULL FOR UPDATE`,
          [input.userId, input.organizationId],
        ),
      );
      if (
        !consent ||
        stringOrNull(consent.textVersion) !== input.currentTextVersion
      ) {
        return { kind: 'consent_gone' };
      }
      const current = rowsOf(
        await query(
          `SELECT "id" FROM "face_enrollments"
            WHERE "userId" = $1 AND "organizationId" = $2 AND "source" = 'selfie'
              AND "deletedAt" IS NULL AND "embedding" IS NOT NULL AND "photoKey" IS NOT NULL
            ORDER BY "id"`,
          [input.userId, input.organizationId],
        ),
      ).map((row) => requiredString(row.id, 'id'));
      const expected = [...input.expectedSelfieIds].sort();
      if (
        current.length !== expected.length ||
        current.some((id, index) => id !== expected[index])
      ) {
        return { kind: 'stale' };
      }
      const removed = await invalidateDerived(
        query,
        input.userId,
        input.organizationId,
      );
      for (const vector of input.vectors) {
        await query(
          `INSERT INTO "face_enrollments"
             ("organizationId", "userId", "consentId", "pose", "embedding", "model",
              "photoKey", "quality", "source")
           VALUES ($1, $2, $3, $4, $5, $6, NULL, $7, 'selfie_derived')`,
          [
            input.organizationId,
            input.userId,
            requiredString(consent.id, 'id'),
            vector.pose,
            vector.embedding,
            vector.model,
            vector.quality,
          ],
        );
      }
      return { kind: 'replaced', inserted: input.vectors.length, removed };
    });
  }
}
