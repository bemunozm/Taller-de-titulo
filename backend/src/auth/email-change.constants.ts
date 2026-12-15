/**
 * Constantes del cambio de correo PROPIO (`EmailChangeService`). Viven aparte
 * para que `UsersService` y `AuthService` las compartan sin depender del
 * servicio.
 */

/** Vigencia del enlace de confirmación (la misma que el correo: "1 hora"). */
export { VERIFICATION_LINK_TTL_HOURS as EMAIL_CHANGE_LINK_TTL_HOURS } from '../mail/templates/account-emails';

/** Cambios de correo que una cuenta puede pedir por ventana (con la contraseña correcta). */
export const EMAIL_CHANGE_REQUESTS_PER_WINDOW = 3;

/** Ventana (ms) del tope de pedidos: una hora. */
export const EMAIL_CHANGE_REQUEST_WINDOW_MS = 60 * 60 * 1000;

/** Ruta del frontend a la que lleva el enlace de confirmación. */
export const EMAIL_CHANGE_CONFIRM_PATH = '/auth/confirm-email-change';

/**
 * `POST /auth/profile` y `PATCH /users/:id` (sobre la propia cuenta) rechazan un
 * correo distinto del actual con este mensaje: el cambio del correo propio pasa
 * por `POST /auth/email-change`.
 */
export const OWN_EMAIL_CHANGE_VIA_PROFILE_MESSAGE =
  'Para cambiar tu correo usa "Cambiar correo" en Mi perfil: se confirma con tu contraseña y con un enlace que enviamos a la dirección nueva.';

export const EMAIL_CHANGE_WRONG_PASSWORD_MESSAGE =
  'La contraseña no es correcta.';

export const EMAIL_CHANGE_NO_PASSWORD_MESSAGE =
  'Tu cuenta aún no tiene contraseña. Actívala antes de cambiar el correo.';

export const EMAIL_CHANGE_SAME_EMAIL_MESSAGE =
  'La dirección nueva es la misma que tu correo actual.';

export const EMAIL_CHANGE_TOO_MANY_REQUESTS_MESSAGE =
  'Pediste demasiados cambios de correo. Inténtalo de nuevo más tarde.';

/** Mismo mensaje para un token inexistente, usado, vencido o cuya dirección quedó tomada. */
export const EMAIL_CHANGE_INVALID_LINK_MESSAGE =
  'El enlace no es válido o ya venció. Pide el cambio de correo otra vez desde Mi perfil.';

export const EMAIL_CHANGE_REQUESTED_MESSAGE =
  'Te enviamos un enlace de confirmación a la dirección nueva. Tu correo no cambia hasta que lo abras.';

export const EMAIL_CHANGE_CONFIRMED_MESSAGE =
  'Tu correo se cambió. Desde ahora inicia sesión con la dirección nueva.';

export const EMAIL_CHANGE_CANCELLED_MESSAGE =
  'Cancelamos el cambio de correo pendiente.';

/** `DELETE /auth/email-change` sin nada que cancelar (idempotente: sigue siendo 200). */
export const EMAIL_CHANGE_NOTHING_TO_CANCEL_MESSAGE =
  'No había un cambio de correo pendiente.';

export const EMAIL_CHANGE_SESSIONS_FAILED_MESSAGE =
  'No se pudieron cerrar las demás sesiones abiertas. Cambia tu contraseña para cerrarlas.';
