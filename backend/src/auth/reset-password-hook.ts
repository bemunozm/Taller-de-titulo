import {
  currentActivationInviter,
  isActivationEmailRun,
  markActivationEmailFailed,
} from './activation-email-context';
import { MailSendError, mailBuildFailure } from '../mail/mail-sender';
import {
  buildActivationEmail,
  buildPasswordResetEmail,
} from '../mail/templates/account-emails';
import type { MailContext, MailKind, RenderedEmail } from '../mail/mail.types';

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
  sendEmail: (
    kind: MailKind,
    to: string,
    email: RenderedEmail,
  ) => Promise<void>;
  /** Vigencia del enlace de ACTIVACIÓN de una cuenta nueva (`ACTIVATION_LINK_TTL_HOURS`). */
  activationTtlHours: number;
  /** Datos del entorno para las plantillas (URL pública del frontend). */
  mailContext: MailContext;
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
 *
 * Quién espera al SMTP: SOLO el envío de activación (`runWithActivationEmail`:
 * Usuarios, Solicitudes, reenvíos), que necesita saber si el correo salió para
 * responder `activationEmailSent`. "Olvidé mi contraseña" (público) no espera:
 * el correo se envía en segundo plano y el hook devuelve de inmediato, así que
 * el tiempo de respuesta no distingue una cuenta con correo de una sin él. Su
 * resultado queda en el log (tipo de correo y código de fallo).
 */
export function createSendResetPassword(deps: ResetPasswordHookDeps) {
  const deliver = async ({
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
      const message =
        'Enlace de activación no extendido: no se envía el correo';
      deps.logError(message);
      markActivationEmailFailed();
      throw new Error(message);
    }
    const kind: MailKind = isNewAccount
      ? 'account-activation'
      : 'password-reset';
    let email: RenderedEmail;
    try {
      email = isNewAccount
        ? buildActivationEmail(
            {
              name: user.name,
              url,
              ttlHours: deps.activationTtlHours,
              inviter: currentActivationInviter(),
            },
            deps.mailContext,
          )
        : buildPasswordResetEmail(
            { name: user.name, url, ttlHours: PASSWORD_RESET_LINK_TTL_HOURS },
            deps.mailContext,
          );
    } catch (error) {
      // Enlace de la acción inválido: es un fallo de envío (el correo no sale
      // sin botón), registrado igual que uno.
      markActivationEmailFailed();
      throw mailBuildFailure(kind, error);
    }
    try {
      await deps.sendEmail(kind, user.email, email);
    } catch (error) {
      // Solo cuenta para el envío de activación en curso (si lo hay).
      markActivationEmailFailed();
      throw error;
    }
  };

  return async (input: {
    user: { id: string; name: string; email: string };
    url: string;
    token: string;
  }): Promise<void> => {
    if (isActivationEmailRun()) {
      await deliver(input);
      return;
    }
    // Camino público ("olvidé mi contraseña"): no se espera al SMTP.
    void deliver(input).catch((error: unknown) => {
      // Un fallo de envío o de armado ya quedó registrado (tipo de correo y
      // código); lo demás (p. ej. la consulta a la BD) se registra acá, sin
      // el mensaje original.
      if (!(error instanceof MailSendError)) {
        deps.logError(
          'Correo de restablecimiento no enviado (segundo plano)',
          error instanceof Error ? error.name : undefined,
        );
      }
    });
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
