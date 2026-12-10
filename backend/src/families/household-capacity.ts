import type { EntityManager } from 'typeorm';
import { rowsOf } from '../privacy/sql-rows';

/** Postgres: lock no disponible (`NOWAIT` o `lock_timeout`). */
export function isLockNotAvailable(error: unknown): boolean {
  const code = (error as { code?: unknown; driverError?: { code?: unknown } })
    ?.code;
  const driverCode = (error as { driverError?: { code?: unknown } })
    ?.driverError?.code;
  return code === '55P03' || driverCode === '55P03';
}

/** Lo que ocupa un hogar frente a su tope (`FAMILY_MAX_MEMBERS`). */
export interface HouseholdOccupancy {
  /** Miembros vigentes: activos y pendientes de activación (NO los deshabilitados). */
  members: number;
  /** Solicitudes de invitación `pending` (ocupan cupo hasta que se resuelven). */
  pendingInvitations: number;
}

/** Tope efectivo: `members + pendingInvitations` (el mismo cálculo en todo el backend). */
export function occupiedSlots(occupancy: HouseholdOccupancy): number {
  return occupancy.members + occupancy.pendingInvitations;
}

/** Quién cuenta como miembro vigente (único lugar donde se define; lo usan todas las consultas de ocupación). */
const LIVE_MEMBER_FILTER = `"deletedAt" IS NULL AND "anonymizedAt" IS NULL`;
/** Solo las solicitudes `pending` ocupan cupo. */
const PENDING_INVITATION_FILTER = `"status" = 'pending'`;

/**
 * Ocupación de una familia. Una sola consulta (dos subconsultas), para usarla
 * dentro de la transacción que ya tiene la fila de la familia bloqueada: así
 * dos solicitudes o aprobaciones simultáneas no superan el tope.
 */
export async function countHouseholdOccupancy(
  manager: Pick<EntityManager, 'query'>,
  familyId: string,
): Promise<HouseholdOccupancy> {
  const [row] = rowsOf(
    await manager.query(
      `SELECT
         (SELECT count(*)::int FROM "user"
           WHERE "familyId" = $1 AND ${LIVE_MEMBER_FILTER}) AS "members",
         (SELECT count(*)::int FROM "household_invitations"
           WHERE "familyId" = $1 AND ${PENDING_INVITATION_FILTER}) AS "pending"`,
      [familyId],
    ),
  );
  return {
    members: Number(row?.members ?? 0),
    pendingInvitations: Number(row?.pending ?? 0),
  };
}

/**
 * Ocupación de VARIAS familias en una sola consulta (listados: sin N+1). Mismo
 * criterio que `countHouseholdOccupancy`. Toda familia pedida aparece en el
 * mapa (con ceros si no tiene miembros ni solicitudes).
 */
export async function countHouseholdOccupancies(
  manager: Pick<EntityManager, 'query'>,
  familyIds: readonly string[],
): Promise<Map<string, HouseholdOccupancy>> {
  const result = new Map<string, HouseholdOccupancy>();
  const ids = [...new Set(familyIds)];
  if (ids.length === 0) {
    return result;
  }
  const rows = rowsOf(
    await manager.query(
      `SELECT f."id" AS "familyId",
         (SELECT count(*)::int FROM "user"
           WHERE "familyId" = f."id" AND ${LIVE_MEMBER_FILTER}) AS "members",
         (SELECT count(*)::int FROM "household_invitations"
           WHERE "familyId" = f."id" AND ${PENDING_INVITATION_FILTER}) AS "pending"
        FROM unnest($1::uuid[]) AS f("id")`,
      [ids],
    ),
  );
  for (const row of rows) {
    if (typeof row.familyId === 'string') {
      result.set(row.familyId, {
        members: Number(row.members ?? 0),
        pendingInvitations: Number(row.pending ?? 0),
      });
    }
  }
  return result;
}

/** Lo que se lee de la familia al bloquearla. */
export interface LockedHousehold {
  /** Titular vigente (`null` si la familia no tiene). */
  headUserId: string | null;
  /** `families.active`: una familia desactivada no admite aprobaciones. */
  active: boolean;
}

/**
 * Bloquea la fila de la familia dentro de una transacción para serializar
 * solicitudes y aprobaciones del mismo hogar, y lee su titular bajo ese lock.
 * `null` si la familia no existe, está eliminada o no es del condominio
 * indicado.
 *
 * Es `FOR NO KEY UPDATE` y NO `FOR UPDATE` a propósito: mientras dura el lock,
 * `approve` crea la cuenta por OTRA conexión del pool, y ese `INSERT` en `user`
 * con `familyId` toma `FOR KEY SHARE` sobre esta fila (FK). `FOR UPDATE` choca
 * con `FOR KEY SHARE`: la transacción esperaría a la inserción y la inserción a
 * la transacción, sin que Postgres lo detecte como deadlock (uno de los dos
 * está esperando en JavaScript) y con dos conexiones retenidas por intento.
 * `FOR NO KEY UPDATE` sigue chocando consigo mismo (serializa solicitudes y
 * aprobaciones entre sí) y con `FOR UPDATE`, pero no con `FOR KEY SHARE`.
 *
 * `wait: false` agrega `NOWAIT`: si otra transacción tiene la familia, lanza
 * 55P03 en vez de esperar (la aprobación no debe retener una conexión del pool
 * mientras espera).
 */
export async function lockHouseholdFamily(
  manager: Pick<EntityManager, 'query'>,
  familyId: string,
  organizationId: string,
  options: { wait?: boolean } = {},
): Promise<LockedHousehold | null> {
  const [row] = rowsOf(
    await manager.query(
      `SELECT "headUserId", "active" FROM "families"
        WHERE "id" = $1 AND "organizationId" = $2 AND "deletedAt" IS NULL
        FOR NO KEY UPDATE${options.wait === false ? ' NOWAIT' : ''}`,
      [familyId, organizationId],
    ),
  );
  if (!row) {
    return null;
  }
  return {
    headUserId: typeof row.headUserId === 'string' ? row.headUserId : null,
    active: row.active !== false,
  };
}
