import { NotFoundException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { cancelPendingInvitations } from './household-invitation-cancellation';

/**
 * Titular del hogar (`families.headUserId`). Funciones sueltas sobre un
 * `EntityManager` para que las compartan `UsersService` (alta con
 * `isHouseholdHead`, deshabilitar, anonimizar, cambiar de familia),
 * `FamiliesService` (quitar un miembro, eliminar la familia) y
 * `HouseholdService` (`PATCH /families/:id/head`) sin dependerse entre sí.
 */

/**
 * Deja a `userId` (o a nadie, con `null`) como titular de la familia y
 * devuelve el titular anterior. Bloquea la fila de la familia (`FOR NO KEY
 * UPDATE`, el mismo lock que `lockHouseholdFamily`: no choca con el `FOR KEY
 * SHARE` de las FK de otras conexiones): dos cambios simultáneos se serializan
 * y cada uno ve el titular que realmente reemplaza. 404 si la familia no existe
 * o está eliminada.
 *
 * Si el titular CAMBIA, las solicitudes pendientes del hogar se cancelan (y
 * quedan auditadas): las pidió quien ya no es el titular.
 */
export async function setFamilyHead(
  manager: EntityManager,
  familyId: string,
  userId: string | null,
): Promise<{ previousHeadUserId: string | null }> {
  const rows = await manager.query<Array<{ headUserId: string | null }>>(
    `SELECT "headUserId" FROM "families" WHERE "id" = $1 AND "deletedAt" IS NULL FOR NO KEY UPDATE`,
    [familyId],
  );
  const current = rows[0];
  if (!current) {
    throw new NotFoundException(`Familia con ID ${familyId} no encontrada`);
  }
  if (current.headUserId !== userId) {
    await manager.query(
      `UPDATE "families" SET "headUserId" = $2, "updatedAt" = now() WHERE "id" = $1`,
      [familyId, userId],
    );
    await cancelPendingInvitations(
      (sql, params) => manager.query(sql, params),
      { kind: 'family', familyId },
      'head-changed',
    );
  }
  return { previousHeadUserId: current.headUserId };
}

/**
 * Quita a `userId` como titular de toda familia donde lo sea (salvo
 * `exceptFamilyId`, la familia a la que sigue perteneciendo). Se usa cuando la
 * persona sale de la familia, se deshabilita o se anonimiza. Idempotente. Las
 * solicitudes pendientes de cada hogar que queda sin titular se cancelan (y
 * quedan auditadas).
 */
export async function clearHeadOfUser(
  manager: EntityManager,
  userId: string,
  exceptFamilyId: string | null = null,
): Promise<void> {
  const cleared = await manager.query<Array<{ id: string }>>(
    `WITH cleared AS (
       UPDATE "families" SET "headUserId" = NULL, "updatedAt" = now()
        WHERE "headUserId" = $1 AND ($2::uuid IS NULL OR "id" <> $2::uuid)
        RETURNING "id"
     ) SELECT "id" FROM cleared`,
    [userId, exceptFamilyId],
  );
  for (const { id } of cleared) {
    await cancelPendingInvitations(
      (sql, params) => manager.query(sql, params),
      { kind: 'family', familyId: id },
      'head-changed',
    );
  }
}
