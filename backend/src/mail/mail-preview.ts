import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { MailContext, RenderedEmail } from './mail.types';
import {
  buildAccountVerificationEmail,
  buildActivationEmail,
  buildAdministrationEmailChangeEmail,
  buildEmailChangeConfirmationEmail,
  buildPasswordResetEmail,
  buildWelcomeEmail,
} from './templates/account-emails';
import {
  buildAccountDataErasedEmail,
  buildAccountDisabledEmail,
  buildAccountEnabledEmail,
  buildDataExportedEmail,
  buildEmailChangedPreviousEmail,
  buildEmailChangeRequestedEmail,
  buildFaceConsentGrantedEmail,
  buildFaceConsentRevokedEmail,
  buildHouseholdRequestNotApprovedEmail,
  buildPasswordChangedEmail,
} from './templates/notice-emails';
import { buildFeedbackEmail } from './templates/feedback-email';
import { maskEmailForNotice } from './templates/format';
import { buildVisitorQrEmail } from './templates/visitor-qr-email';

/**
 * Previsualización de los correos SIN enviar nada: `npm run mail:preview
 * [carpeta]` escribe cada correo con datos de ejemplo como `.html` y `.txt`.
 * Por defecto escribe en `mail-preview/` (ignorada por git). Las muestras
 * también las usan las pruebas de las plantillas.
 */

export interface PreviewEmail {
  /** Nombre del archivo (sin extensión). */
  name: string;
  email: RenderedEmail;
}

export const PREVIEW_CONTEXT: MailContext = {
  frontendUrl: 'https://vigilia.example',
};

/** PNG 1x1 transparente (stand-in del QR en la previsualización). */
const SAMPLE_QR_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

const SAMPLE_WHEN = new Date('2026-12-11T18:42:00.000Z');

/** Un correo de cada tipo con datos de ejemplo. */
export function buildPreviewEmails(
  ctx: MailContext = PREVIEW_CONTEXT,
): PreviewEmail[] {
  const name = 'María José Pérez';
  const when = { name, occurredAt: SAMPLE_WHEN };
  return [
    {
      name: '01-activation',
      email: buildActivationEmail(
        {
          name,
          url: 'https://api.vigilia.example/api/auth/reset-password/tok123?callbackURL=https%3A%2F%2Fvigilia.example%2Fauth%2Fnew-password%3Fintent%3Dactivate',
          ttlHours: 168,
          inviter: {
            name: 'Pedro Soto',
            condominiumName: 'Condominio San Lorenzo',
          },
        },
        ctx,
      ),
    },
    {
      name: '02-password-reset',
      email: buildPasswordResetEmail(
        {
          name,
          url: 'https://api.vigilia.example/api/auth/reset-password/tok456?callbackURL=https%3A%2F%2Fvigilia.example%2Fauth%2Fnew-password',
          ttlHours: 1,
        },
        ctx,
      ),
    },
    {
      name: '03-account-verification',
      email: buildAccountVerificationEmail(
        {
          name,
          url: 'https://api.vigilia.example/api/auth/verify-email?token=eyJhbGciOi.payload.firma&callbackURL=https%3A%2F%2Fvigilia.example%2Fauth%2Fconfirm-account',
        },
        ctx,
      ),
    },
    {
      name: '03b-email-change-confirmation',
      email: buildEmailChangeConfirmationEmail(
        {
          url: 'https://vigilia.example/auth/confirm-email-change?token=Zk3pQ9vX1mT7aB2cD4eF6gH8iJ0kL5nO-qRsTuVwXyZ',
        },
        ctx,
      ),
    },
    {
      name: '03c-email-change-administration',
      email: buildAdministrationEmailChangeEmail(
        {
          name,
          url: 'https://api.vigilia.example/api/auth/verify-email?token=eyJhbGciOi.payload.firma&callbackURL=https%3A%2F%2Fvigilia.example%2Fauth%2Fconfirm-account',
        },
        ctx,
      ),
    },
    { name: '04-welcome', email: buildWelcomeEmail({ name }, ctx) },
    {
      name: '05-password-changed',
      email: buildPasswordChangedEmail(when, ctx),
    },
    {
      name: '06a-email-changed-previous',
      email: buildEmailChangedPreviousEmail(
        { ...when, maskedNewEmail: maskEmailForNotice('mario@gmail.com') },
        ctx,
      ),
    },
    {
      name: '06b-email-change-requested',
      email: buildEmailChangeRequestedEmail(
        { ...when, maskedNewEmail: maskEmailForNotice('mario@gmail.com') },
        ctx,
      ),
    },
    {
      name: '07a-account-disabled',
      email: buildAccountDisabledEmail({ name }, ctx),
    },
    {
      name: '07b-account-enabled',
      email: buildAccountEnabledEmail({ name }, ctx),
    },
    {
      name: '08-data-erased',
      email: buildAccountDataErasedEmail({ name, photosPending: false }, ctx),
    },
    {
      name: '08b-data-erased-photos-pending',
      email: buildAccountDataErasedEmail({ name, photosPending: true }, ctx),
    },
    { name: '09-data-exported', email: buildDataExportedEmail(when, ctx) },
    {
      name: '10-household-not-approved',
      email: buildHouseholdRequestNotApprovedEmail(ctx),
    },
    {
      name: '11a-face-consent-granted',
      email: buildFaceConsentGrantedEmail(when, ctx),
    },
    {
      name: '11b-face-consent-revoked-self',
      email: buildFaceConsentRevokedEmail({ ...when, by: 'self' }, ctx),
    },
    {
      name: '11c-face-consent-revoked-administration',
      email: buildFaceConsentRevokedEmail(
        { ...when, by: 'administration' },
        ctx,
      ),
    },
    {
      name: '11d-face-consent-revoked-expired',
      email: buildFaceConsentRevokedEmail({ ...when, by: 'expired' }, ctx),
    },
    {
      name: '12-visitor-qr',
      email: buildVisitorQrEmail(
        {
          visitorName: 'Juan Pérez',
          condominiumName: 'Condominio San Lorenzo',
          visitId: '7d2f1c3a-5b6e-4f70-8a91-b2c3d4e5f607',
          qrBase64: SAMPLE_QR_BASE64,
          shortCode: 'K7M2X9PQ',
        },
        ctx,
      ),
    },
    {
      name: '13-feedback',
      email: buildFeedbackEmail(
        {
          category: 'problem',
          message:
            'Hola, equipo.\nAl abrir la pantalla de cámaras desde mi celular el video se queda cargando.\n\nGracias.',
          receivedAt: SAMPLE_WHEN,
          context: {
            path: '/cameras',
            viewport: '390x844',
            userAgent:
              'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 Version/18.2 Mobile/15E148 Safari/604.1',
            appVersion: '1.4.0',
          },
          sender: {
            id: '3f6b1a52-8d0e-4c1f-9a3b-2e7c5d4f1b08',
            name,
            email: 'maria.perez@example.com',
            roles: ['Residente'],
            condominiumId: '9a2d7c14-5e3b-4f68-b1a0-6c8e2f4d7a31',
            condominiumName: 'Condominio San Lorenzo',
          },
        },
        ctx,
      ),
    },
  ];
}

/** Escribe cada correo como `<nombre>.html` y `<nombre>.txt` en `outputDir`. */
export function writePreviewFiles(
  outputDir: string,
  ctx: MailContext = PREVIEW_CONTEXT,
): string[] {
  mkdirSync(outputDir, { recursive: true });
  const written: string[] = [];
  for (const { name, email } of buildPreviewEmails(ctx)) {
    const base = join(outputDir, name);
    writeFileSync(`${base}.html`, email.html, 'utf8');
    writeFileSync(
      `${base}.txt`,
      `Asunto: ${email.subject}\n\n${email.text}\n`,
      'utf8',
    );
    written.push(`${base}.html`, `${base}.txt`);
  }
  return written;
}

/**
 * Entrada de `npm run mail:preview [carpeta] [urlDelFrontend]`. Con
 * `urlDelFrontend` el logo se carga desde esa URL (p. ej. un servidor local
 * que sirva `frontend/public`).
 */
function main(): void {
  const [outArg, frontendArg] = process.argv.slice(2);
  const outputDir = resolve(outArg ?? 'mail-preview');
  const ctx: MailContext = frontendArg
    ? { frontendUrl: frontendArg.replace(/\/+$/, '') }
    : PREVIEW_CONTEXT;
  const files = writePreviewFiles(outputDir, ctx);
  process.stdout.write(`${files.length} archivos escritos en ${outputDir}\n`);
}

if (require.main === module) {
  main();
}
