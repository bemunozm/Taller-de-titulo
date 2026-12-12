import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Para qué se pide el correo de confirmación de better-auth. El hook
 * `sendVerificationEmail` solo recibe `{ user, url, token }`, así que quien
 * llama (server-side) deja acá el motivo y el hook lo lee, igual que
 * `activation-email-context.ts` con el invitador.
 *
 *  - `administration`: la plataforma cambió el correo de una cuenta en uso y la
 *    dirección nueva debe confirmarse ("La administración actualizó el correo
 *    de tu cuenta...").
 *  - sin motivo: la persona pidió el enlace (`POST /auth/request-code`).
 */
export type VerificationPurpose = 'administration';

const storage = new AsyncLocalStorage<VerificationPurpose>();

/** Corre `work` con el motivo visible para el hook de correo. */
export function runWithVerificationPurpose<T>(
  purpose: VerificationPurpose,
  work: () => Promise<T>,
): Promise<T> {
  return storage.run(purpose, work);
}

/** Motivo de la solicitud en curso, o `undefined`. */
export function currentVerificationPurpose(): VerificationPurpose | undefined {
  return storage.getStore();
}
