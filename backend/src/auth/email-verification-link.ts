import { createEmailVerificationToken } from 'better-auth/api';
import { VERIFICATION_LINK_TTL_HOURS } from '../mail/templates/account-emails';

/** Lo que se usa del contexto de better-auth (`auth.$context`). */
export interface EmailVerificationContext {
  /** Secreto con el que better-auth firma y verifica el token (`BETTER_AUTH_SECRET`). */
  secret: string;
  /** URL base del handler de better-auth, con el `basePath` (`.../api/auth`). */
  baseURL: string;
}

/**
 * Enlace de verificación de correo de better-auth para `email`, con el mismo
 * formato que arma el endpoint `send-verification-email`
 * (`<baseURL>/verify-email?token=...&callbackURL=...`) y la misma vigencia
 * (`emailVerification.expiresIn`). Existe porque ese endpoint no envía nada a
 * una cuenta cuyo correo ya figura como verificado, y el cambio del correo
 * PROPIO no desmarca la verificación (ver docs/modulos/correos.md): hay que
 * firmar el token directamente. `GET /verify-email` está en la lista blanca de
 * la superficie HTTP de better-auth.
 */
export async function buildEmailVerificationUrl(
  context: EmailVerificationContext,
  email: string,
  callbackURL: string,
): Promise<string> {
  const token = await createEmailVerificationToken(
    context.secret,
    email,
    undefined,
    VERIFICATION_LINK_TTL_HOURS * 60 * 60,
  );
  return `${context.baseURL}/verify-email?token=${token}&callbackURL=${encodeURIComponent(callbackURL)}`;
}
