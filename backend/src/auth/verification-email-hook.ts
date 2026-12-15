import { mailBuildFailure } from '../mail/mail-sender';
import type { MailContext, MailKind, RenderedEmail } from '../mail/mail.types';
import {
  buildAccountVerificationEmail,
  buildAdministrationEmailChangeEmail,
  buildEmailChangeConfirmationEmail,
  buildWelcomeEmail,
} from '../mail/templates/account-emails';
import { currentVerificationPurpose } from './verification-email-context';

/** Lo que los hooks necesitan del exterior (el `pg.Pool` y el transporte de better-auth.ts). */
export interface VerificationHookDeps {
  query: (
    sql: string,
    params: readonly unknown[],
  ) => Promise<{ rows: Array<Record<string, unknown>> }>;
  /** Envía sin relanzar (registra el resultado). */
  sendEmail: (
    kind: MailKind,
    to: string,
    email: RenderedEmail,
  ) => Promise<void>;
  mailContext: MailContext;
  logError: (message: string, stack?: string) => void;
}

/**
 * ¿La cuenta ya se activó alguna vez? Tiene `activatedAt` o ya definió su
 * contraseña (una cuenta activada antes de existir `activatedAt` lo tiene en
 * `NULL`). Una cuenta sin activar es una invitación pendiente; una activada
 * está en uso.
 */
export async function isAccountActivated(
  deps: Pick<VerificationHookDeps, 'query'>,
  userId: string,
): Promise<boolean> {
  const { rows } = await deps.query(
    `SELECT ("activatedAt" IS NOT NULL OR EXISTS (
        SELECT 1 FROM "account" WHERE "userId" = "user"."id" AND "providerId" = 'credential'
      )) AS "activated"
      FROM "user" WHERE "id" = $1`,
    [userId],
  );
  return rows[0]?.activated === true;
}

/**
 * Hook `emailVerification.sendVerificationEmail` de better-auth. Elige el texto
 * según la situación:
 *
 *  - la plataforma cambió el correo de una cuenta en uso (`administration`, lo
 *    fija quien llama): "La administración actualizó el correo de tu cuenta";
 *  - la cuenta ya está en uso (se pidió el enlace sin saber quién cambió el
 *    correo): confirmación NEUTRA, sin nombre;
 *  - cuenta nueva sin confirmar: "Confirma tu cuenta".
 *
 * NO espera al SMTP: arma y envía en segundo plano y devuelve de inmediato. Es
 * lo que usa `POST /auth/request-code`, público, y esperar al SMTP solo cuando
 * la cuenta existe haría medible la diferencia entre una cuenta con correo y
 * una sin él. Ningún flujo depende del resultado de este correo (la persona
 * puede pedirlo de nuevo); el resultado queda en el log.
 */
export function createSendVerificationEmail(deps: VerificationHookDeps) {
  const deliver = async (
    user: { id: string; name: string; email: string },
    url: string,
  ): Promise<void> => {
    const purpose = currentVerificationPurpose();
    let kind: MailKind;
    let email: RenderedEmail;
    try {
      if (purpose === 'administration') {
        kind = 'account-email-change-admin';
        email = buildAdministrationEmailChangeEmail(
          { name: user.name, url },
          deps.mailContext,
        );
      } else if (await isAccountActivated(deps, user.id)) {
        kind = 'account-email-change-confirmation';
        email = buildEmailChangeConfirmationEmail({ url }, deps.mailContext);
      } else {
        kind = 'account-verification';
        email = buildAccountVerificationEmail(
          { name: user.name, url },
          deps.mailContext,
        );
      }
    } catch (error) {
      mailBuildFailure('account-verification', error);
      return;
    }
    await deps.sendEmail(kind, user.email, email);
  };

  return ({
    user,
    url,
  }: {
    user: { id: string; name: string; email: string };
    url: string;
  }): Promise<void> => {
    void deliver(user, url).catch((error: unknown) => {
      deps.logError(
        'Correo de confirmación no enviado (segundo plano)',
        error instanceof Error ? error.name : undefined,
      );
    });
    return Promise.resolve();
  };
}

/**
 * Hook `emailVerification.afterEmailVerification`: la bienvenida sale SOLO en la
 * primera confirmación de una cuenta nueva. Confirmar la dirección nueva de
 * una cuenta que ya estaba en uso (cambio de correo) no es una bienvenida.
 */
export function createAfterEmailVerification(deps: VerificationHookDeps) {
  return async (user: { id: string; name: string; email: string }) => {
    let firstConfirmation: boolean;
    try {
      firstConfirmation = !(await isAccountActivated(deps, user.id));
    } catch (error) {
      // Sin poder saberlo, no se manda: una bienvenida de más es peor que ninguna.
      deps.logError(
        'No se pudo decidir si enviar la bienvenida',
        error instanceof Error ? error.name : undefined,
      );
      return;
    }
    if (!firstConfirmation) {
      return;
    }
    try {
      await deps.sendEmail(
        'account-welcome',
        user.email,
        buildWelcomeEmail({ name: user.name }, deps.mailContext),
      );
    } catch (error) {
      mailBuildFailure('account-welcome', error);
    }
  };
}
