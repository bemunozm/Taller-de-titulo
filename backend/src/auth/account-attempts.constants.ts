import {
  EMAIL_CHANGE_REQUESTS_PER_WINDOW,
  EMAIL_CHANGE_REQUEST_WINDOW_MS,
  EMAIL_CHANGE_TOO_MANY_REQUESTS_MESSAGE,
} from './email-change.constants';

/**
 * Políticas de los contadores de intentos por cuenta (`AccountAttemptsService`).
 * Los mensajes son parte del contrato con el frontend
 * (contracts/account-email-change.json).
 */

/** Una política: `limit` intentos de la clase `kind` por ventana de `windowMs`. */
export interface AttemptPolicy {
  readonly kind: string;
  readonly limit: number;
  readonly windowMs: number;
  /** Mensaje del 429 cuando se agota. */
  readonly message: string;
}

export const WRONG_PASSWORD_LOCKED_MESSAGE =
  'Ingresaste una contraseña incorrecta demasiadas veces. Por seguridad, espera unos minutos antes de volver a intentarlo.';

/**
 * Contraseñas incorrectas de UNA cuenta: 5 en 15 minutos, compartidas por
 * `POST /auth/email-change`, `POST /auth/update-password` y
 * `POST /auth/check-password`. Un acierto no borra los fallos previos (alternar
 * rutas o intercalar el acierto no da intentos gratis).
 */
export const WRONG_PASSWORD_ATTEMPTS: AttemptPolicy = {
  kind: 'wrong-password',
  limit: 5,
  windowMs: 15 * 60 * 1000,
  message: WRONG_PASSWORD_LOCKED_MESSAGE,
};

/** Cambios de correo pedidos (con la contraseña correcta): 3 por hora y cuenta. */
export const EMAIL_CHANGE_REQUEST_ATTEMPTS: AttemptPolicy = {
  kind: 'email-change-request',
  limit: EMAIL_CHANGE_REQUESTS_PER_WINDOW,
  windowMs: EMAIL_CHANGE_REQUEST_WINDOW_MS,
  message: EMAIL_CHANGE_TOO_MANY_REQUESTS_MESSAGE,
};
