import type { Logger } from '@nestjs/common';
import { errorMessage } from '../common/utils/error-message.util';
import type { Section } from './home.types';

/**
 * Convierte el resultado de una fuente (`Promise.allSettled`) en la sección
 * que viaja al cliente: `{ ok: true, data }` o `{ ok: false }`. Una fuente
 * caída se registra con el logger del servicio (nombre de la sección y el
 * error) y nunca se disfraza de cero ni tumba el resto de la respuesta.
 */
export function toSection<T>(
  logger: Logger,
  name: string,
  result: PromiseSettledResult<T>,
): Section<T> {
  if (result.status === 'fulfilled') {
    return { ok: true, data: result.value };
  }
  logger.error(
    `Inicio: falló la sección "${name}": ${errorMessage(result.reason)}`,
    result.reason instanceof Error ? result.reason.stack : undefined,
  );
  return { ok: false };
}

/** Evita "unhandled rejection" en una promesa compartida que quizá ninguna sección espere. */
export function shared<T>(promise: Promise<T>): Promise<T> {
  promise.catch(() => undefined);
  return promise;
}
