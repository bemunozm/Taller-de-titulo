import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Quién invita a la cuenta cuyo correo de activación se está enviando. Lo fija
 * `UsersService.sendActivationEmail` alrededor de
 * `auth.api.requestPasswordReset`; el hook `sendResetPassword` de
 * better-auth (que no recibe nada más que `{ user, url, token }`) lo lee para
 * nombrar al titular del hogar en el correo.
 */
export interface ActivationInviter {
  /** Nombre del titular que agregó a la persona a su hogar. */
  name: string;
  /** Condominio donde queda la cuenta (`null` si no se pudo leer). */
  condominiumName: string | null;
}

/** Estado de UN envío de activación: quién invita y si el correo no pudo salir. */
interface ActivationEmailRun {
  inviter: ActivationInviter | null;
  failed: boolean;
}

const storage = new AsyncLocalStorage<ActivationEmailRun>();

/**
 * Corre `work` con `inviter` visible para el hook de correo y devuelve, junto
 * con su resultado, si el correo SALIÓ (`delivered`).
 *
 * Por qué un canal aparte y no una excepción: better-auth ejecuta
 * `sendResetPassword` con `runInBackgroundOrAwait`, que captura y solo registra
 * cualquier error del hook (`requestPasswordReset` responde igual, a propósito,
 * para no revelar si el correo existe). Un `throw` en el hook NUNCA llega a
 * quien llamó a `requestPasswordReset`. El hook (y el envío SMTP) avisan su
 * fallo con `markActivationEmailFailed()`.
 *
 * Se usa `AsyncLocalStorage` (y no un mapa por correo) porque el contexto viaja con la
 * propia cadena de promesas, incluida la tarea en segundo plano con la que better-auth
 * podría disparar `sendResetPassword`: no hay estado global que limpiar ni
 * que pueda filtrarse a otra solicitud.
 */
export async function runWithActivationEmail<T>(
  inviter: ActivationInviter | null,
  work: () => Promise<T>,
): Promise<{ result: T; delivered: boolean }> {
  const run: ActivationEmailRun = { inviter, failed: false };
  const result = await storage.run(run, work);
  return { result, delivered: !run.failed };
}

/** Igual que `runWithActivationEmail`, solo con el resultado (sin saber si el correo salió). */
export async function runWithActivationInviter<T>(
  inviter: ActivationInviter | null,
  work: () => Promise<T>,
): Promise<T> {
  return (await runWithActivationEmail(inviter, work)).result;
}

/**
 * El correo de activación en curso NO salió (no se extendió el enlace o falló
 * el envío). Sin un envío de activación en curso (p. ej. "olvidé mi contraseña")
 * no hace nada: ese flujo no revela ni cambia su respuesta.
 */
export function markActivationEmailFailed(): void {
  const run = storage.getStore();
  if (run) {
    run.failed = true;
  }
}

/** Invitador de la solicitud en curso, o `null` (alta por un administrador o "olvidé mi contraseña"). */
export function currentActivationInviter(): ActivationInviter | null {
  return storage.getStore()?.inviter ?? null;
}

/**
 * ¿Hay un envío de activación en curso (`runWithActivationEmail`)? Ese camino
 * ESPERA el resultado del correo (para responder `activationEmailSent`); los
 * demás (p. ej. "olvidé mi contraseña", público) no esperan al SMTP.
 */
export function isActivationEmailRun(): boolean {
  return storage.getStore() !== undefined;
}
