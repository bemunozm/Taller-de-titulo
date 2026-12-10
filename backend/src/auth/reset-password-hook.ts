import {
  currentActivationInviter,
  markActivationEmailFailed,
} from './activation-email-context';
import { buildPasswordResetEmailHtml } from './templates/better-auth-email.templates';

/** Vigencia (horas) del enlace de "olvidé mi contraseña": la global de better-auth. */
export const PASSWORD_RESET_LINK_TTL_HOURS = 1;

/** Lo que el hook necesita del exterior (el `pg.Pool` y el transporte de correo de better-auth.ts). */
export interface ResetPasswordHookDeps {
  query: (
    sql: string,
    params: readonly unknown[],
  ) => Promise<{
    rows: Array<Record<string, unknown>>;
    rowCount: number | null;
  }>;
  sendEmail: (to: string, subject: string, html: string) => Promise<void>;
  /** Vigencia del enlace de ACTIVACIÓN de una cuenta nueva (`ACTIVATION_LINK_TTL_HOURS`). */
  activationTtlHours: number;
  logError: (message: string, stack?: string) => void;
}

/**
 * Hook `emailAndPassword.sendResetPassword` de better-auth, extraído para
 * poder probarlo sin cargar better-auth (ESM puro).
 *
 * `requestPasswordReset` guarda la fila `verification` (identifier
 * `reset-password:<token>`, vigencia global de 1 hora) ANTES de llamar a este
 * hook. Si la cuenta es NUEVA (sin credencial todavía) este hook extiende SOLO
 * ese token a \`activationTtlHours\` con un UPDATE acotado a su identifier: el
 * resto de los enlaces (restablecimiento de contraseña) quedan en 1 hora.
 * Si la extensión falla, el correo NO sale: un enlace que vence en 1 hora con
 * un texto que promete 7 días sería peor que no mandarlo (se pide otro).
 *
 * Los fallos (extensión del enlace o envío) se REGISTRAN, se avisan con
 * `markActivationEmailFailed()` (así `UsersService.sendActivationEmail`
 * devuelve `false` y la respuesta de aprobar lleva `activationEmailSent:
 * false`) y además se LANZAN. El lanzamiento solo sirve de registro:
 * better-auth ejecuta este hook con `runInBackgroundOrAwait`, que captura y
 * descarta el error (`requestPasswordReset` responde igual, a propósito, para
 * no revelar si el correo existe), de modo que NO llega a quien lo llamó; por
 * eso existe el canal `markActivationEmailFailed`.
 */
export function createSendResetPassword(deps: ResetPasswordHookDeps) {
  return async ({
    user,
    url,
    token,
  }: {
    user: { id: string; name: string; email: string };
    url: string;
    token: string;
  }): Promise<void> => {
    const { rows } = await deps.query(
      `SELECT EXISTS(SELECT 1 FROM account WHERE "userId" = $1 AND "providerId" = 'credential') AS exists`,
      [user.id],
    );
    const isNewAccount = !rows[0]?.exists;
    if (isNewAccount && !(await extendActivationToken(deps, token))) {
      const message = `Enlace de activación no extendido para la cuenta ${user.id}: no se envía el correo`;
      deps.logError(message);
      markActivationEmailFailed();
      throw new Error(message);
    }
    const html = buildPasswordResetEmailHtml(user.name, url, isNewAccount, {
      ttlHours: isNewAccount
        ? deps.activationTtlHours
        : PASSWORD_RESET_LINK_TTL_HOURS,
      inviter: isNewAccount ? currentActivationInviter() : null,
    });
    const subject = isNewAccount
      ? '🎉 Establece tu contraseña - Vigilia'
      : '🔐 Restablece tu contraseña - Vigilia';
    try {
      await deps.sendEmail(user.email, subject, html);
    } catch (error) {
      // Solo cuenta para el envío de activación en curso (si lo hay).
      markActivationEmailFailed();
      throw error;
    }
  };
}

async function extendActivationToken(
  deps: ResetPasswordHookDeps,
  token: string,
): Promise<boolean> {
  try {
    const result = await deps.query(
      `UPDATE "verification" SET "expiresAt" = now() + make_interval(hours => $2) WHERE "identifier" = $1`,
      [`reset-password:${token}`, deps.activationTtlHours],
    );
    return result.rowCount === 1;
  } catch (error) {
    deps.logError(
      'No se pudo extender la vigencia del enlace de activación',
      error instanceof Error ? error.stack : String(error),
    );
    return false;
  }
}
