import { Logger } from '@nestjs/common';
import { parseRetentionDays } from '../config/env.validation';
import {
  requiredString,
  rowsOf,
  stringOrNull,
  type SqlRow,
} from '../privacy/sql-rows';
import { faceEnrollmentPrefix } from '../storage/object-keys';
import type { RevokeReason } from './biometrics.constants';

/**
 * Plazo (días) de conservación de la evidencia de un consentimiento revocado.
 * Se lee del entorno en cada revocación (igual que `LPR_PASSAGE_WINDOW_SECONDS`
 * en el repositorio de retención): `validateEnv` ya rechaza un valor inválido
 * al arrancar y acá un valor inválido lanza (fail-closed).
 */
export function evidenceRetentionDays(): number {
  return parseRetentionDays(
    'RETENTION_BIOMETRIC_EVIDENCE_DAYS',
    process.env.RETENTION_BIOMETRIC_EVIDENCE_DAYS,
  );
}

/** Ejecuta una sentencia parametrizada (`manager.query` o `dataSource.query`). */
export type SqlExecutor = (sql: string, params: unknown[]) => Promise<unknown>;

/** Un recorte dado de baja cuyo objeto en R2 falta por borrar. */
export interface PendingPhoto {
  id: string;
  photoKey: string;
}

export interface BiometricPurgeOutcome {
  /** Ids de los consentimientos vigentes que se revocaron. */
  consentIds: string[];
  /** Enrolamientos activos que se dieron de baja (vector anulado). */
  enrollmentsPurged: number;
  /** Recortes cuyo objeto de R2 hay que borrar DESPUÉS de confirmar la transacción. */
  photos: PendingPhoto[];
  /** Personas alcanzadas por la purga (para barrer sus objetos huérfanos en R2). */
  userIds: string[];
}

/**
 * Bloquea (`FOR UPDATE`) los consentimientos vigentes de las personas, en
 * orden de id. ORDEN DE BLOQUEO ÚNICO de todo el módulo: primero el
 * consentimiento, después la fila de la persona (`user`) y las poses. Una
 * subida (`storeEnrollment`) bloquea el consentimiento y recién después toma
 * el `FOR KEY SHARE` de `user` al insertar la pose; quien necesite bloquear
 * `user` en una transacción que también purga (la anonimización) debe llamar
 * antes a esta función, o las dos transacciones pueden interbloquearse.
 */
export async function lockBiometricConsents(
  execute: SqlExecutor,
  userIds: readonly string[],
  organizationId: string | null = null,
): Promise<void> {
  if (userIds.length === 0) {
    return;
  }
  await execute(
    `SELECT "id" FROM "biometric_consents"
      WHERE "userId" = ANY($1::uuid[]) AND "revokedAt" IS NULL
        AND ($2::uuid IS NULL OR "organizationId" = $2::uuid)
      ORDER BY "id" FOR UPDATE`,
    [[...userIds], organizationId],
  );
}

/**
 * Revoca el consentimiento vigente de las personas y purga TODOS sus
 * enrolamientos, en las sentencias que recibe `execute` (va DENTRO de la
 * transacción donde ya ocurre la baja, la anonimización o la supresión).
 * Idempotente: sin consentimiento vigente ni filas activas no hace nada.
 *
 * `organizationId`: con valor, solo el consentimiento y las poses de ESE
 * condominio (revocación propia o de administración: el consentimiento es por
 * persona y condominio). `null` = todos los condominios (deshabilitar,
 * anonimizar, suprimir, edad < 18, inactividad).
 *
 * Orden (el mismo que usa el servicio al revocar, para no chocar con una
 * subida concurrente): (1) bloquea el consentimiento vigente (una subida en
 * curso espera a que esta transacción termine y entonces ve el consentimiento
 * revocado), (2) da de baja los enrolamientos (anula el vector y deja
 * `deletedAt`; `purgedAt` solo si no quedaba objeto), (3) revoca. El trigger de
 * la base rechaza revocar con enrolamientos activos, por eso el orden importa.
 *
 * Con motivo `erasure` también se borran la IP y el user-agent que quedaron
 * como evidencia en TODOS los consentimientos de la persona (el hash del
 * texto no es un dato personal y se conserva). Con cualquier otro motivo la
 * evidencia de lo revocado se conserva `RETENTION_BIOMETRIC_EVIDENCE_DAYS`
 * desde `revokedAt` (el barrido `biometricConsentEvidence` la anula después);
 * con ese plazo en 0 se anula acá mismo, al revocar.
 *
 * El objeto de R2 NO se borra acá: lo hace `releasePurgedPhotos` al confirmar
 * (un fallo del almacenamiento no debe deshacer la revocación) y, si falla, el
 * barrido de retención (`faceEnrollmentsPurge`).
 */
export async function revokeAndPurgeBiometrics(
  execute: SqlExecutor,
  userIds: readonly string[],
  reason: RevokeReason,
  revokedById: string | null,
  organizationId: string | null = null,
): Promise<BiometricPurgeOutcome> {
  if (userIds.length === 0) {
    return { consentIds: [], enrollmentsPurged: 0, photos: [], userIds: [] };
  }
  const ids = [...userIds];
  // Antes de escribir nada: un plazo inválido en el entorno corta la operación.
  const evidenceDays = evidenceRetentionDays();
  await lockBiometricConsents(execute, ids, organizationId);
  const purged = rowsOf(
    await execute(
      `WITH purged AS (
         UPDATE "face_enrollments" SET
           "embedding" = NULL,
           "deletedAt" = COALESCE("deletedAt", now()),
           "purgedAt" = CASE WHEN "photoKey" IS NULL THEN COALESCE("purgedAt", now()) ELSE "purgedAt" END
         WHERE "userId" = ANY($1::uuid[]) AND ("deletedAt" IS NULL OR "embedding" IS NOT NULL)
           AND ($2::uuid IS NULL OR "organizationId" = $2::uuid)
         RETURNING "id", "photoKey"
       ) SELECT "id", "photoKey" FROM purged`,
      [ids, organizationId],
    ),
  );
  const revoked = rowsOf(
    await execute(
      `WITH revoked AS (
         UPDATE "biometric_consents" SET
           "revokedAt" = now(), "revokedById" = $2, "revokeReason" = $3, "updatedAt" = now()
         WHERE "userId" = ANY($1::uuid[]) AND "revokedAt" IS NULL
           AND ($4::uuid IS NULL OR "organizationId" = $4::uuid)
         RETURNING "id"
       ) SELECT "id" FROM revoked`,
      [ids, revokedById, reason, organizationId],
    ),
  );
  // Identificación en sombra (entrega 3.C): los resultados donde la persona fue
  // identificada o confirmada se BORRAN EN LA MISMA transacción, con el mismo
  // alcance (condominio o todos). Con `erasure` (anonimizar la cuenta o
  // suprimir por RUT) también se suelta a quien revisó.
  await purgeFaceIdentifications(execute, ids, organizationId, reason);
  const consentIds = revoked.map((row) => requiredString(row.id, 'id'));
  if (reason === 'erasure') {
    await execute(
      `UPDATE "biometric_consents" SET "ip" = NULL, "userAgent" = NULL
        WHERE "userId" = ANY($1::uuid[]) AND ("ip" IS NOT NULL OR "userAgent" IS NOT NULL)`,
      [ids],
    );
  } else if (consentIds.length > 0 && evidenceDays === 0) {
    // Plazo 0: la evidencia de lo que se acaba de revocar no se conserva. Con
    // un plazo mayor la anula el barrido `biometricConsentEvidence`.
    await execute(
      `UPDATE "biometric_consents" SET "ip" = NULL, "userAgent" = NULL
        WHERE "id" = ANY($1::uuid[]) AND ("ip" IS NOT NULL OR "userAgent" IS NOT NULL)`,
      [consentIds],
    );
  }
  return {
    consentIds,
    enrollmentsPurged: purged.length,
    photos: photosOf(purged),
    userIds: ids,
  };
}

/**
 * BORRA de `face_identifications` las filas donde la persona es
 * `matchedUserId` o `confirmedUserId` (revocar borra de verdad: no queda
 * ningún resultado asociado a ella) y, con `reason = erasure`, deja en NULL
 * `reviewedById` donde la persona fue quien revisó. Mismo alcance que la
 * revocación (`organizationId` o todos). Idempotente.
 *
 * Además (precisión facial):
 *  - Los recortes de auditoría (`pedestrian_passage_face_shots`) de esos pasos
 *    (los de la persona identificada o confirmada Y los de cualquier paso cuyo
 *    `crops` la cite como `top1UserId`, aunque la fila sobreviva) se MARCAN con `purgeAt`: el objeto de R2 y la fila se borran al
 *    confirmar la transacción (`releasePurgedPhotos`) o, si falla, por el
 *    barrido técnico `pedestrianPassageFaceShotsPurge`.
 *  - En las filas que SOBREVIVEN (otras personas), cada recorte de `crops`
 *    cuya "más parecida" era esta persona queda con `top1UserId` en null: no
 *    puede quedar rastro de a quién se parecía alguien.
 */
export async function purgeFaceIdentifications(
  execute: SqlExecutor,
  userIds: readonly string[],
  organizationId: string | null,
  reason: RevokeReason,
): Promise<void> {
  const ids = [...userIds];
  // Primero los recortes (después de borrar la fila ya no se sabría de quién eran).
  await execute(
    `UPDATE "pedestrian_passage_face_shots" s SET "purgeAt" = COALESCE(s."purgeAt", now())
      WHERE s."passageId" IN (
        SELECT f."passageId" FROM "face_identifications" f
         WHERE (f."matchedUserId" = ANY($1::uuid[]) OR f."confirmedUserId" = ANY($1::uuid[])
                OR CASE WHEN jsonb_typeof(f."crops") = 'array' THEN EXISTS (
                      SELECT 1 FROM jsonb_array_elements(f."crops") ce
                       WHERE lower(ce->>'top1UserId') = ANY($3::text[])
                    ) ELSE false END)
           AND ($2::uuid IS NULL OR f."organizationId" = $2::uuid)
      )`,
    [ids, organizationId, ids.map((id) => id.toLowerCase())],
  );
  await execute(
    `DELETE FROM "face_identifications"
      WHERE ("matchedUserId" = ANY($1::uuid[]) OR "confirmedUserId" = ANY($1::uuid[]))
        AND ($2::uuid IS NULL OR "organizationId" = $2::uuid)`,
    [ids, organizationId],
  );
  await execute(
    `UPDATE "face_identifications" f SET "crops" = (
         SELECT COALESCE(jsonb_agg(
                  CASE WHEN lower(c.elem->>'top1UserId') = ANY($1::text[])
                       THEN jsonb_set(c.elem, '{top1UserId}', 'null'::jsonb)
                       ELSE c.elem END
                  ORDER BY c.ord), '[]'::jsonb)
           FROM jsonb_array_elements(f."crops") WITH ORDINALITY AS c(elem, ord)
       )
      WHERE ($2::uuid IS NULL OR f."organizationId" = $2::uuid)
        AND CASE WHEN jsonb_typeof(f."crops") = 'array' THEN EXISTS (
          SELECT 1 FROM jsonb_array_elements(f."crops") e
           WHERE lower(e->>'top1UserId') = ANY($1::text[])
        ) ELSE false END`,
    [ids.map((id) => id.toLowerCase()), organizationId],
  );
  if (reason === 'erasure') {
    await execute(
      `UPDATE "face_identifications" SET "reviewedById" = NULL WHERE "reviewedById" = ANY($1::uuid[])`,
      [ids],
    );
  }
}

/** Recortes con objeto pendiente de las filas devueltas por una purga. */
export function photosOf(rows: readonly SqlRow[]): PendingPhoto[] {
  const photos: PendingPhoto[] = [];
  for (const row of rows) {
    const photoKey = stringOrNull(row.photoKey);
    if (photoKey) {
      photos.push({ id: requiredString(row.id, 'id'), photoKey });
    }
  }
  return photos;
}

/** Lo que `releasePurgedPhotos` necesita del almacenamiento. */
export interface PhotoDeleter {
  deleteImages(keys: readonly string[]): Promise<{ failed: readonly string[] }>;
  /** Claves bajo un prefijo (para barrer huérfanos). Sin esto no se barre. */
  listKeys?(prefix: string): Promise<string[]>;
}

const logger = new Logger('BiometricPurge');

/**
 * Borra de R2 los objetos `users/{id}/face/*` de las personas que NO tienen
 * ninguna fila que los referencie (recortes huérfanos: el proceso murió entre
 * `storage.put` y el INSERT, o el borrado compensatorio falló). Nunca lanza:
 * los fallos se loguean (solo conteos; las claves no son datos personales pero
 * tampoco se necesitan en el log).
 */
export async function sweepOrphanFaceObjects(
  deleter: PhotoDeleter,
  execute: SqlExecutor,
  userIds: readonly string[],
): Promise<number> {
  if (!deleter.listKeys || userIds.length === 0) {
    return 0;
  }
  let deleted = 0;
  for (const userId of new Set(userIds)) {
    try {
      const listed = await deleter.listKeys(faceEnrollmentPrefix(userId));
      if (listed.length === 0) {
        continue;
      }
      const known = new Set(
        rowsOf(
          await execute(
            `SELECT "photoKey" FROM "face_enrollments"
              WHERE "userId" = $1 AND "photoKey" IS NOT NULL`,
            [userId],
          ),
        )
          .map((row) => stringOrNull(row.photoKey))
          .filter((key): key is string => key !== null),
      );
      const orphans = listed.filter((key) => !known.has(key));
      if (orphans.length === 0) {
        continue;
      }
      const { failed } = await deleter.deleteImages(orphans);
      deleted += orphans.length - failed.length;
      if (failed.length > 0) {
        logger.warn(
          `${failed.length} recortes biométricos huérfanos no se pudieron borrar de R2`,
        );
      }
    } catch (error) {
      logger.warn(
        `No se pudo barrer el prefijo de recortes de una persona: ${error instanceof Error ? error.name : 'error desconocido'}`,
      );
    }
  }
  return deleted;
}

/**
 * Borra en R2 los recortes de enrolamientos ya dados de baja y, SOLO de los
 * que se pudieron borrar, deja `photoKey = NULL` y `purgedAt = now()`
 * (condicionado a la clave leída). Los que fallan conservan la clave: el
 * barrido de retención los reintenta. Después barre los objetos huérfanos del
 * prefijo de cada persona (`userIds`). Nunca lanza. Devuelve cuántos recortes
 * con fila quedaron pendientes.
 */
export async function releasePurgedPhotos(
  deleter: PhotoDeleter,
  execute: SqlExecutor,
  photos: readonly PendingPhoto[],
  userIds: readonly string[] = [],
): Promise<number> {
  let pending = 0;
  if (photos.length > 0) {
    try {
      const { failed } = await deleter.deleteImages(
        photos.map((photo) => photo.photoKey),
      );
      const failedKeys = new Set(failed);
      const done = photos.filter((photo) => !failedKeys.has(photo.photoKey));
      if (done.length > 0) {
        await execute(
          `UPDATE "face_enrollments" t SET "photoKey" = NULL, "purgedAt" = now()
             FROM unnest($1::uuid[], $2::text[]) AS k("rowId", "rowKey")
            WHERE t."id" = k."rowId" AND t."photoKey" = k."rowKey" AND t."deletedAt" IS NOT NULL`,
          [done.map((p) => p.id), done.map((p) => p.photoKey)],
        );
      }
      pending = photos.length - done.length;
    } catch (error) {
      // El barrido de retención lo reintenta (la fila conserva `photoKey`).
      logger.error(
        `No se pudieron liberar ${photos.length} recortes biométricos: ${error instanceof Error ? error.message : 'error desconocido'}`,
      );
      pending = photos.length;
    }
  }
  await sweepOrphanFaceObjects(deleter, execute, userIds);
  await releasePurgedShots(deleter, execute);
  return pending;
}

/** Recortes de auditoría marcados para borrar por revocar a la persona de su paso. */
const SHOT_PURGE_BATCH = 500;

/**
 * Borra de R2 los recortes de auditoría marcados con `purgeAt` (revocación de
 * la persona identificada o confirmada en el paso) y, SOLO de los que se
 * pudieron borrar, elimina la fila (condicionado a la clave leída). Los que
 * fallan conservan fila y clave: el barrido técnico
 * `pedestrianPassageFaceShotsPurge` los reintenta. Nunca lanza.
 */
export async function releasePurgedShots(
  deleter: PhotoDeleter,
  execute: SqlExecutor,
): Promise<void> {
  try {
    const rows = rowsOf(
      await execute(
        `SELECT "id", "key" FROM "pedestrian_passage_face_shots"
          WHERE "purgeAt" IS NOT NULL ORDER BY "purgeAt" LIMIT $1`,
        [SHOT_PURGE_BATCH],
      ),
    );
    const shots = rows.flatMap((row) => {
      const key = stringOrNull(row.key);
      return key ? [{ id: requiredString(row.id, 'id'), key }] : [];
    });
    if (shots.length === 0) {
      return;
    }
    const { failed } = await deleter.deleteImages(shots.map((s) => s.key));
    const failedKeys = new Set(failed);
    const done = shots.filter((shot) => !failedKeys.has(shot.key));
    if (done.length > 0) {
      await execute(
        `DELETE FROM "pedestrian_passage_face_shots" t
          USING unnest($1::uuid[], $2::text[]) AS k("rowId", "rowKey")
          WHERE t."id" = k."rowId" AND t."key" = k."rowKey"`,
        [done.map((s) => s.id), done.map((s) => s.key)],
      );
    }
    if (failed.length > 0) {
      logger.warn(
        `${failed.length} recortes de auditoría no se pudieron borrar de R2 (los reintenta la retención)`,
      );
    }
  } catch (error) {
    logger.warn(
      `No se pudieron liberar los recortes de auditoría: ${error instanceof Error ? error.name : 'error desconocido'}`,
    );
  }
}
