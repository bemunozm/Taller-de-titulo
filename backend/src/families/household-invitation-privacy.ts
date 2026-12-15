import type { EntityManager } from 'typeorm';
import { cancelPendingInvitations } from './household-invitation-cancellation';

/**
 * Depura los datos personales de las solicitudes de invitación ligadas a una
 * cuenta que se anonimiza (Ley 21.719): las que PIDIÓ (el titular entregó los
 * datos de un tercero) y la que la CREÓ (el invitado). La fila queda (nunca se
 * borra físicamente: quién, cuándo y qué se decidió es auditoría) pero pierde
 * RUT, nombre, correo, teléfono, edad y el motivo del rechazo (texto libre que
 * puede nombrar personas). Una solicitud aún pendiente se cancela (no tiene
 * sentido aprobar una invitación sin datos) y deja su propio registro de
 * auditoría (`cancelPendingInvitations`). Va dentro de la transacción de la
 * anonimización. Idempotente.
 */
export async function purgeInvitationPersonalData(
  manager: Pick<EntityManager, 'query'>,
  userId: string,
): Promise<void> {
  await cancelPendingInvitations(
    (sql, params) => manager.query(sql, params),
    { kind: 'user', userId },
    'privacy-purge',
  );
  await manager.query(
    `UPDATE "household_invitations" SET
        "rut" = NULL, "name" = NULL, "email" = NULL, "phone" = NULL, "age" = NULL,
        "rejectionReason" = NULL,
        "updatedAt" = now()
      WHERE "requestedById" = $1 OR "createdUserId" = $1`,
    [userId],
  );
}
