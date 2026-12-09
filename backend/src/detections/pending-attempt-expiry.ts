import { In, type Repository } from 'typeorm';
import { Logger } from '@nestjs/common';
import { errorMessage } from '../common/utils/error-message.util';
import { maskPlate } from '../common/privacy/pii-mask';
import type { NotificationsService } from '../notifications/notifications.service';
import { AccessAttempt } from './entities/access-attempt.entity';

const logger = new Logger('PendingAttemptExpiry');

/** Ventana del aviso de espera vencida: un solo aviso por intento. */
export const PENDING_EXPIRED_DEDUPE_SECONDS = 24 * 60 * 60;

/** Marca que solo necesita el aviso (`NotificationsService.notify`). */
type Notifier = Pick<NotificationsService, 'notify'>;

/**
 * Avisa `vehicle.pending-expired` (portería y administración) de cada intento
 * cuya espera venció sin respuesta, indicando que el portón NO se abrió.
 *
 * Es la única puerta de salida de ese aviso: el barrido de 5 minutos, el
 * listado de pendientes y la respuesta tardía de un conserje terminan acá. Un
 * solo aviso por intento (`dedupe` por id, así que dos caminos que cierran el
 * mismo intento no lo repiten). NUNCA lanza: el intento ya quedó vencido y esa
 * transición no se revierte por un aviso. La patente sale enmascarada.
 */
export async function notifyPendingAttemptsExpired(
  attempts: Repository<AccessAttempt>,
  notifications: Notifier,
  attemptIds: readonly string[],
): Promise<void> {
  if (attemptIds.length === 0) {
    return;
  }
  try {
    const rows = await attempts.find({
      where: { id: In([...attemptIds]) },
      relations: { detection: true },
    });
    for (const attempt of rows) {
      if (!attempt.organizationId) {
        continue;
      }
      const plate = attempt.detection?.plate
        ? maskPlate(attempt.detection.plate)
        : null;
      await notifications.notify({
        eventKey: 'vehicle.pending-expired',
        recipients: { organizationId: attempt.organizationId },
        message: `Nadie respondió a tiempo por ${plate ? `el vehículo con patente ${plate}` : 'un vehículo que esperaba'} y el portón no se abrió. Revisa lo que pasó.`,
        data: {
          attemptId: attempt.id,
          ...(attempt.detection?.id
            ? { detectionId: attempt.detection.id }
            : {}),
          ...(plate ? { plate } : {}),
          ...(attempt.requestedByCameraId
            ? { cameraId: attempt.requestedByCameraId }
            : {}),
        },
        routeParams: { attemptId: attempt.id },
        dedupe: {
          key: `pending-expired:${attempt.id}`,
          windowSeconds: PENDING_EXPIRED_DEDUPE_SECONDS,
        },
      });
    }
  } catch (error) {
    logger.warn(
      `No se pudo avisar la espera vencida de ${attemptIds.length} intento(s): ${errorMessage(error)}`,
    );
  }
}

/**
 * Igual que `notifyPendingAttemptsExpired` pero SIN esperar: para los caminos
 * de lectura y de respuesta (listado de pendientes, verificación de estado,
 * respuesta tardía), donde el aviso no debe demorar la respuesta al usuario.
 * Los errores quedan capturados y registrados (nunca una promesa suelta sin
 * `catch`).
 */
export function fireAndForgetPendingAttemptsExpired(
  attempts: Repository<AccessAttempt>,
  notifications: Notifier,
  attemptIds: readonly string[],
): void {
  notifyPendingAttemptsExpired(attempts, notifications, attemptIds).catch(
    (error: unknown) => {
      logger.warn(
        `No se pudo avisar en segundo plano la espera vencida de ${attemptIds.length} intento(s): ${errorMessage(error)}`,
      );
    },
  );
}

/**
 * Marca como `Expirado` los intentos `Pendiente` sin `expiresAt` o con la
 * espera vencida (en TODOS los condominios: es mantenimiento idempotente) y
 * avisa de cada uno que acaba de vencer. Devuelve cuántos venció.
 *
 * Un solo `UPDATE ... RETURNING id`: solo avisa los que ESTA llamada hizo
 * vencer (si el barrido y un listado corren a la vez, cada intento lo vence
 * uno solo).
 */
export async function expirePendingAttempts(
  attempts: Repository<AccessAttempt>,
  notifications: Notifier,
  options: {
    now: Date;
    reason: string;
    touchUpdatedAt?: boolean;
    /** Avisar en segundo plano (caminos de lectura); por defecto se espera. */
    background?: boolean;
  },
): Promise<number> {
  const result = await attempts
    .createQueryBuilder()
    .update(AccessAttempt)
    .set({
      decision: 'Expirado',
      reason: options.reason,
      ...(options.touchUpdatedAt ? { updatedAt: options.now } : {}),
    })
    .where('decision = :decision', { decision: 'Pendiente' })
    // Un pendiente sin `expiresAt` nunca se puede responder
    // (`respondToPendingDetection`): también se vence, no queda vivo.
    .andWhere('("expiresAt" IS NULL OR "expiresAt" < :now)', {
      now: options.now,
    })
    .returning(['id'])
    .execute();

  const ids = idsOf(result.raw);
  if (options.background) {
    fireAndForgetPendingAttemptsExpired(attempts, notifications, ids);
  } else {
    await notifyPendingAttemptsExpired(attempts, notifications, ids);
  }
  return result.affected ?? ids.length;
}

function idsOf(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.flatMap((row: unknown) => {
    const id = (row as { id?: unknown } | null)?.id;
    return typeof id === 'string' ? [id] : [];
  });
}
