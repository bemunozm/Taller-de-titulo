import { AuditAction, AuditModule } from '../audit/entities/audit-log.entity';
import { rutKeySql } from '../privacy/privacy-identifiers';

/** Ejecuta una sentencia (`EntityManager.query`, `DataSource.query`...). */
export type InvitationSqlExecutor = (
  sql: string,
  params: unknown[],
) => Promise<unknown>;

/**
 * Por qué el sistema canceló una solicitud pendiente. Es el motivo INTERNO que
 * queda en la auditoría (`newValue.reason`); la API no lo expone.
 */
export type AutoCancelReason =
  /** Quien la pidió dejó de ser titular del hogar. */
  | 'head-changed'
  /** El hogar se eliminó. */
  | 'family-deleted'
  /** Se depuraron o suprimieron datos por privacidad (anonimización o supresión a pedido). */
  | 'privacy-purge';

const REASON_DESCRIPTIONS: Readonly<Record<AutoCancelReason, string>> = {
  'head-changed':
    'Solicitud de invitación cancelada: quien la pidió dejó de ser titular del hogar',
  'family-deleted': 'Solicitud de invitación cancelada: el hogar fue eliminado',
  'privacy-purge':
    'Solicitud de invitación cancelada: se depuraron datos por privacidad',
};

/** Qué solicitudes pendientes se cancelan. */
export type CancelScope =
  | { kind: 'family'; familyId: string }
  | { kind: 'user'; userId: string }
  | { kind: 'rut'; organizationId: string; rutKey: string };

function whereOf(scope: CancelScope): { sql: string; params: unknown[] } {
  switch (scope.kind) {
    case 'family':
      return { sql: `"familyId" = $2`, params: [scope.familyId] };
    case 'user':
      return {
        sql: `("requestedById" = $2 OR "createdUserId" = $2)`,
        params: [scope.userId],
      };
    case 'rut':
      return {
        sql: `"organizationId" = $2 AND ${rutKeySql('"rut"')} = $3`,
        params: [scope.organizationId, scope.rutKey],
      };
  }
}

/**
 * Cancela las solicitudes `pending` del alcance y deja UN registro de
 * auditoría por solicitud (`FAMILIES` / `INVITATION_CANCEL`, sin actor: lo hace
 * el sistema) en la MISMA sentencia, así la cancelación y su rastro nunca se
 * separan. El registro lleva el motivo interno en `newValue.reason` y NINGÚN
 * dato personal del invitado.
 *
 * Va dentro de la transacción del cambio que la provoca (el titular que deja
 * de serlo, la familia que se elimina, los datos que se depuran): si esa
 * transacción se revierte, la solicitud sigue pendiente. Devuelve cuántas
 * canceló. Idempotente: lo que ya no está pendiente no se toca.
 */
export async function cancelPendingInvitations(
  execute: InvitationSqlExecutor,
  scope: CancelScope,
  reason: AutoCancelReason,
): Promise<number> {
  const where = whereOf(scope);
  // `$1` = motivo; el alcance usa `$2...`.
  const result = await execute(
    `WITH moved AS (
       UPDATE "household_invitations"
          SET "status" = 'cancelled', "decidedAt" = now(), "updatedAt" = now()
        WHERE "status" = 'pending' AND ${where.sql}
        RETURNING "id", "organizationId", "familyId", "requestedById"
     ), logged AS (
       INSERT INTO "audit_logs"
         ("organizationId", "module", "action", "entityId", "entityType", "newValue", "description")
       SELECT m."organizationId", '${AuditModule.FAMILIES}', '${AuditAction.INVITATION_CANCEL}',
              m."id"::text, 'HouseholdInvitation',
              jsonb_build_object(
                'id', m."id", 'organizationId', m."organizationId", 'familyId', m."familyId",
                'requestedById', m."requestedById", 'status', 'cancelled', 'reason', $1::text),
              $${where.params.length + 2}::text
         FROM moved m
       RETURNING 1
     ) SELECT count(*)::int AS "cancelled" FROM logged`,
    [reason, ...where.params, REASON_DESCRIPTIONS[reason]],
  );
  return cancelledCount(result);
}

/**
 * Filas canceladas según la sentencia (`[{ cancelled: n }]`). Tolerante: el
 * conteo es informativo y esta función corre dentro de transacciones ajenas
 * (titular, familia, anonimización), que no deben fallar por no poder leerlo.
 */
function cancelledCount(result: unknown): number {
  const first: unknown = Array.isArray(result) ? result[0] : undefined;
  const value =
    typeof first === 'object' && first !== null
      ? (first as { cancelled?: unknown }).cancelled
      : undefined;
  const count = Number(value ?? 0);
  return Number.isFinite(count) ? count : 0;
}
