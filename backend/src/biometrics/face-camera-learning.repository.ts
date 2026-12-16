import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  requiredString,
  rowsOf,
  stringOrNull,
  type SqlRow,
} from '../privacy/sql-rows';
import {
  photosOf,
  type PendingPhoto,
  type SqlExecutor,
} from './biometric-purge';
import { MAX_CAMERA_CONFIRMED_PER_PERSON } from './biometrics.constants';
import { compareConsentVersions } from './face-enrollment-flag';
import type { ReviewOutcome } from './face-identification.constants';

/** La confirmación tal como está guardada ahora (se relee antes de aprender). */
export interface LearnCandidate {
  reviewOutcome: ReviewOutcome | null;
  confirmedUserId: string | null;
  reviewedById: string | null;
  model: string;
  cameraLearnedAt: Date | null;
}

/** Un vector de cámara activo, sin el vector ni la imagen. */
export interface CameraVectorSummary {
  id: string;
  createdAt: Date;
  quality: number;
  sourcePassageId: string | null;
}

/** Un recorte guardado del paso. */
export interface StoredShot {
  position: number;
  key: string;
  quality: number;
}

/** Vector nuevo de cámara, con su recorte YA subido a R2. */
export interface NewCameraVector {
  embedding: Buffer;
  model: string;
  photoKey: string;
  quality: number;
}

export type InsertLearnedOutcome =
  | { kind: 'inserted'; added: number; evicted: PendingPhoto[] }
  /** Ya había vectores de este paso para esa persona (idempotencia). */
  | { kind: 'already' }
  /** El consentimiento vigente de la versión actual ya no existe. */
  | { kind: 'consent_gone' }
  /** El consentimiento es de una versión anterior a `minConsentVersion`. */
  | { kind: 'consent_version' }
  /** La decisión del revisor cambió mientras se calculaba: no se aprende. */
  | { kind: 'stale' };

/** Pendientes del barrido: confirmadas recientes de las que aún no se aprendió. */
export interface PendingLearning {
  organizationId: string;
  passageId: string;
}

function dateOrNull(value: unknown): Date | null {
  return value instanceof Date ? value : null;
}

/**
 * Acceso a datos del aprendizaje desde confirmaciones (SQL directo: bloqueos y
 * CTE). Orden de bloqueo: el consentimiento de la persona primero, la fila de
 * identificación después (la revocación bloquea el consentimiento y luego
 * borra la identificación: mismo orden, sin interbloqueo).
 */
@Injectable()
export class FaceCameraLearningRepository {
  constructor(private readonly dataSource: DataSource) {}

  /** Ejecutor SQL suelto (barrido de recortes tras confirmar). */
  readonly execute: SqlExecutor = (sql, params) =>
    this.dataSource.query(sql, params);

  async findCandidate(
    organizationId: string,
    passageId: string,
  ): Promise<LearnCandidate | null> {
    const [row] = rowsOf(
      await this.dataSource.query(
        `SELECT "reviewOutcome", "confirmedUserId", "reviewedById", "model", "cameraLearnedAt"
           FROM "face_identifications"
          WHERE "passageId" = $1 AND "organizationId" = $2`,
        [passageId, organizationId],
      ),
    );
    if (!row) {
      return null;
    }
    return {
      reviewOutcome: stringOrNull(row.reviewOutcome) as ReviewOutcome | null,
      confirmedUserId: stringOrNull(row.confirmedUserId),
      reviewedById: stringOrNull(row.reviewedById),
      model: requiredString(row.model, 'model'),
      cameraLearnedAt: dateOrNull(row.cameraLearnedAt),
    };
  }

  /** Versión del texto del consentimiento vigente de la persona (`null` si no hay). */
  async findConsentTextVersion(
    organizationId: string,
    userId: string,
  ): Promise<string | null> {
    const [row] = rowsOf(
      await this.dataSource.query(
        `SELECT "textVersion" FROM "biometric_consents"
          WHERE "userId" = $1 AND "organizationId" = $2 AND "revokedAt" IS NULL`,
        [userId, organizationId],
      ),
    );
    return row ? stringOrNull(row.textVersion) : null;
  }

  /** Los `limit` recortes de mejor calidad del paso que siguen vivos (sin marca de borrado). */
  async findBestShots(
    organizationId: string,
    passageId: string,
    limit: number,
  ): Promise<StoredShot[]> {
    return rowsOf(
      await this.dataSource.query(
        `SELECT "position", "key", "quality" FROM "pedestrian_passage_face_shots"
          WHERE "passageId" = $1 AND "organizationId" = $2 AND "purgeAt" IS NULL
          ORDER BY "quality" DESC, "position" ASC
          LIMIT $3`,
        [passageId, organizationId, limit],
      ),
    ).map((row: SqlRow) => ({
      position: Number(row.position),
      key: requiredString(row.key, 'key'),
      quality: Number(row.quality),
    }));
  }

  /**
   * Inserta los vectores aprendidos en UNA transacción (ver orden de bloqueo
   * de la clase): consentimiento vigente de la versión actual -> la confirmación
   * sigue siendo la misma -> sin vectores previos de este paso -> tope (los
   * más viejos de la persona se dan de baja) -> inserta -> marca `cameraLearnedAt`.
   */
  async insertLearned(input: {
    organizationId: string;
    passageId: string;
    userId: string;
    currentTextVersion: string;
    /** Versión mínima del texto que habilita aprender (`FACE_CAMERA_LEARNING_MIN_CONSENT_VERSION`). */
    minConsentVersion: string;
    vectors: readonly NewCameraVector[];
  }): Promise<InsertLearnedOutcome> {
    return this.dataSource.transaction(async (manager) => {
      const query: SqlExecutor = (sql, params) => manager.query(sql, params);
      const [consent] = rowsOf(
        await query(
          `SELECT "id", "textVersion" FROM "biometric_consents"
            WHERE "userId" = $1 AND "organizationId" = $2 AND "revokedAt" IS NULL FOR UPDATE`,
          [input.userId, input.organizationId],
        ),
      );
      if (!consent || consent.textVersion !== input.currentTextVersion) {
        return { kind: 'consent_gone' };
      }
      if (
        compareConsentVersions(
          requiredString(consent.textVersion, 'textVersion'),
          input.minConsentVersion,
        ) < 0
      ) {
        return { kind: 'consent_version' };
      }
      const [current] = rowsOf(
        await query(
          `SELECT "reviewOutcome", "confirmedUserId" FROM "face_identifications"
            WHERE "passageId" = $1 AND "organizationId" = $2 FOR UPDATE`,
          [input.passageId, input.organizationId],
        ),
      );
      if (
        !current ||
        current.reviewOutcome !== 'confirmed' ||
        current.confirmedUserId !== input.userId
      ) {
        return { kind: 'stale' };
      }
      const [existing] = rowsOf(
        await query(
          `SELECT count(*)::int AS "total" FROM "face_enrollments"
            WHERE "userId" = $1 AND "organizationId" = $2 AND "source" = 'camera_confirmed'
              AND "sourcePassageId" = $3 AND "deletedAt" IS NULL`,
          [input.userId, input.organizationId, input.passageId],
        ),
      );
      if (Number(existing?.total ?? 0) > 0) {
        await this.markLearnedWith(
          query,
          input.organizationId,
          input.passageId,
        );
        return { kind: 'already' };
      }
      const [active] = rowsOf(
        await query(
          `SELECT count(*)::int AS "total" FROM "face_enrollments"
            WHERE "userId" = $1 AND "organizationId" = $2 AND "source" = 'camera_confirmed'
              AND "deletedAt" IS NULL`,
          [input.userId, input.organizationId],
        ),
      );
      const overflow = Math.max(
        0,
        Number(active?.total ?? 0) +
          input.vectors.length -
          MAX_CAMERA_CONFIRMED_PER_PERSON,
      );
      let evicted: PendingPhoto[] = [];
      if (overflow > 0) {
        // Los más viejos de la persona: baja lógica ya (vector anulado); el
        // recorte se borra de R2 después de confirmar.
        evicted = photosOf(
          rowsOf(
            await query(
              `WITH dropped AS (
                 UPDATE "face_enrollments" SET "embedding" = NULL, "deletedAt" = now(),
                        "purgedAt" = CASE WHEN "photoKey" IS NULL THEN now() ELSE NULL END
                  WHERE "id" IN (
                    SELECT "id" FROM "face_enrollments"
                     WHERE "userId" = $1 AND "organizationId" = $2
                       AND "source" = 'camera_confirmed' AND "deletedAt" IS NULL
                     ORDER BY "createdAt" ASC, "id" ASC LIMIT $3
                  )
                  RETURNING "id", "photoKey"
               ) SELECT "id", "photoKey" FROM dropped`,
              [input.userId, input.organizationId, overflow],
            ),
          ),
        );
      }
      for (const vector of input.vectors) {
        await query(
          `INSERT INTO "face_enrollments"
             ("organizationId", "userId", "consentId", "pose", "embedding", "model",
              "photoKey", "quality", "source", "sourcePassageId")
           VALUES ($1, $2, $3, 'camera', $4, $5, $6, $7, 'camera_confirmed', $8)`,
          [
            input.organizationId,
            input.userId,
            requiredString(consent.id, 'id'),
            vector.embedding,
            vector.model,
            vector.photoKey,
            vector.quality,
            input.passageId,
          ],
        );
      }
      await this.markLearnedWith(query, input.organizationId, input.passageId);
      return { kind: 'inserted', added: input.vectors.length, evicted };
    });
  }

  /** Marca la confirmación como procesada (nada más que aprender de ella). */
  async markLearned(organizationId: string, passageId: string): Promise<void> {
    await this.markLearnedWith(this.execute, organizationId, passageId);
  }

  private async markLearnedWith(
    execute: SqlExecutor,
    organizationId: string,
    passageId: string,
  ): Promise<void> {
    await execute(
      `UPDATE "face_identifications" SET "cameraLearnedAt" = now()
        WHERE "passageId" = $1 AND "organizationId" = $2
          AND "reviewOutcome" = 'confirmed' AND "cameraLearnedAt" IS NULL`,
      [passageId, organizationId],
    );
  }

  /**
   * Retira los vectores de cámara que un paso aportó a `userId` (el revisor
   * corrigió la confirmación). Baja lógica con el vector anulado; devuelve los
   * recortes a borrar de R2.
   */
  async retractForPassage(
    organizationId: string,
    passageId: string,
    userId: string,
  ): Promise<PendingPhoto[]> {
    return photosOf(
      rowsOf(
        await this.dataSource.query(
          `WITH dropped AS (
             UPDATE "face_enrollments" SET "embedding" = NULL, "deletedAt" = now(),
                    "purgedAt" = CASE WHEN "photoKey" IS NULL THEN now() ELSE NULL END
              WHERE "sourcePassageId" = $1 AND "organizationId" = $2 AND "userId" = $3
                AND "source" = 'camera_confirmed' AND "deletedAt" IS NULL
              RETURNING "id", "photoKey"
           ) SELECT "id", "photoKey" FROM dropped`,
          [passageId, organizationId, userId],
        ),
      ),
    );
  }

  /**
   * Vectores de cámara ACTIVOS de una persona (sin vector ni imagen): para que
   * un administrador elija cuál retirar.
   */
  async listCameraVectors(
    organizationId: string,
    userId: string,
  ): Promise<CameraVectorSummary[]> {
    return rowsOf(
      await this.dataSource.query(
        `SELECT "id", "createdAt", "quality", "sourcePassageId" FROM "face_enrollments"
          WHERE "userId" = $1 AND "organizationId" = $2
            AND "source" = 'camera_confirmed' AND "deletedAt" IS NULL
          ORDER BY "createdAt" DESC, "id" DESC`,
        [userId, organizationId],
      ),
    ).map((row) => ({
      id: requiredString(row.id, 'id'),
      createdAt: row.createdAt instanceof Date ? row.createdAt : new Date(0),
      quality: Number(row.quality),
      sourcePassageId: stringOrNull(row.sourcePassageId),
    }));
  }

  /**
   * Da de baja los vectores `camera_confirmed` de una persona en el condominio:
   * todos o uno solo (`enrollmentId`). Baja lógica con el vector anulado; no
   * depende de `face_identifications`. Devuelve los recortes a borrar de R2.
   */
  async retractCameraVectors(
    organizationId: string,
    userId: string,
    enrollmentId: string | null,
  ): Promise<PendingPhoto[]> {
    return photosOf(
      rowsOf(
        await this.dataSource.query(
          `WITH dropped AS (
             UPDATE "face_enrollments" SET "embedding" = NULL, "deletedAt" = now(),
                    "purgedAt" = CASE WHEN "photoKey" IS NULL THEN now() ELSE NULL END
              WHERE "userId" = $1 AND "organizationId" = $2
                AND "source" = 'camera_confirmed' AND "deletedAt" IS NULL
                AND ($3::uuid IS NULL OR "id" = $3::uuid)
              RETURNING "id", "photoKey"
           ) SELECT "id", "photoKey" FROM dropped`,
          [userId, organizationId, enrollmentId],
        ),
      ),
    );
  }

  /** Confirmaciones recientes sin procesar (para el barrido de reintento). */
  async findPending(
    sinceHours: number,
    limit: number,
  ): Promise<PendingLearning[]> {
    return rowsOf(
      await this.dataSource.query(
        `SELECT "organizationId", "passageId" FROM "face_identifications"
          WHERE "reviewOutcome" = 'confirmed' AND "cameraLearnedAt" IS NULL
            AND "reviewedAt" > now() - make_interval(hours => $1::int)
          ORDER BY "reviewedAt" ASC
          LIMIT $2`,
        [sinceHours, limit],
      ),
    ).map((row) => ({
      organizationId: requiredString(row.organizationId, 'organizationId'),
      passageId: requiredString(row.passageId, 'passageId'),
    }));
  }
}
