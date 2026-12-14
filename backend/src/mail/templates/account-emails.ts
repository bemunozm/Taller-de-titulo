import type { MailContext, RenderedEmail } from '../mail.types';
import {
  formatLinkTtl,
  GENERIC_HOUSEHOLD_MEMBER,
  personNameOr,
  placeNameForMail,
} from './format';
import { renderEmail } from './layout';

/**
 * Correos de los que DEPENDE un flujo de la cuenta (los dispara better-auth,
 * ver `auth/better-auth.ts`): activación, restablecer contraseña, confirmar
 * cuenta y bienvenida. Funciones puras; los avisos de seguridad y de datos
 * viven en `notice-emails.ts`.
 */

/** Vigencia (horas) del enlace de confirmar cuenta: `emailVerification.expiresIn` (better-auth.ts). */
export const VERIFICATION_LINK_TTL_HOURS = 1;

/** Quién agregó a la persona a su hogar (solo en la activación). */
export interface ActivationInviterInfo {
  name: string;
  condominiumName: string | null;
}

export interface ActivationEmailParams {
  name: string;
  /** Enlace de better-auth que lleva a `/auth/new-password?intent=activate&token=...`. */
  url: string;
  /** Vigencia real del enlace, en horas (`ACTIVATION_LINK_TTL_HOURS`). */
  ttlHours: number;
  inviter?: ActivationInviterInfo | null;
}

/**
 * Quien invita y el condominio los escribió otra persona: se sanean
 * (`personNameOr`/`placeNameForMail`) y, si no sirven, van genéricos.
 */
function activationIntro(inviter: ActivationInviterInfo | null): string {
  if (!inviter) {
    return 'Un administrador creó una cuenta para ti en Vigilia.';
  }
  const place =
    (inviter.condominiumName
      ? placeNameForMail(inviter.condominiumName)
      : null) ?? 'Vigilia';
  const who = personNameOr(inviter.name, GENERIC_HOUSEHOLD_MEMBER);
  return `${who} te agregó a su hogar en ${place}.`;
}

/** Correo 1: "Activa tu cuenta" (cuenta nueva sin contraseña). */
export function buildActivationEmail(
  params: ActivationEmailParams,
  ctx: MailContext,
): RenderedEmail {
  return renderEmail(
    {
      subject: 'Activa tu cuenta de Vigilia',
      preheader: 'Crea tu contraseña para empezar a usar tu cuenta.',
      heading: 'Activa tu cuenta',
      greetingName: params.name,
      paragraphs: [
        activationIntro(params.inviter ?? null),
        'Para empezar a usarla, crea tu contraseña con el botón de abajo.',
      ],
      action: { label: 'Crear mi contraseña', url: params.url },
      afterAction: [
        `Este enlace es válido por ${formatLinkTtl(params.ttlHours)} y solo se puede usar una vez.`,
      ],
      footerReason:
        'Recibes este correo porque la administración del condominio creó tu cuenta en Vigilia, el sistema de control de acceso del condominio, o porque el titular de tu hogar pidió sumarte y la administración lo aprobó.',
      // Fuente de los datos y responsable (docs legales 06 §E.2).
      dataNotice:
        'Tus datos los trata la comunidad del condominio como responsable, para administrar a los residentes y el acceso. Antes de usar la aplicación podrás leer la política de privacidad y las condiciones de uso.',
      ifNotYou:
        'Si no esperabas esta invitación, ignora este correo: mientras no crees tu contraseña, la cuenta no se activa.',
    },
    ctx,
  );
}

export interface PasswordResetEmailParams {
  name: string;
  url: string;
  /** Vigencia real del enlace, en horas (`PASSWORD_RESET_LINK_TTL_HOURS`). */
  ttlHours: number;
}

/** Correo 2: "Restablece tu contraseña". */
export function buildPasswordResetEmail(
  params: PasswordResetEmailParams,
  ctx: MailContext,
): RenderedEmail {
  return renderEmail(
    {
      subject: 'Restablece tu contraseña',
      preheader: 'Elige una contraseña nueva para tu cuenta de Vigilia.',
      heading: 'Restablece tu contraseña',
      greetingName: params.name,
      paragraphs: [
        'Recibimos una solicitud para restablecer la contraseña de tu cuenta de Vigilia. Usa el botón para elegir una nueva.',
      ],
      action: { label: 'Restablecer contraseña', url: params.url },
      afterAction: [
        `Este enlace es válido por ${formatLinkTtl(params.ttlHours)} y solo se puede usar una vez.`,
      ],
      footerReason:
        'Recibes este correo porque alguien pidió restablecer la contraseña de la cuenta asociada a esta dirección.',
      ifNotYou:
        'Si no fuiste tú, ignora este correo: tu contraseña seguirá igual.',
    },
    ctx,
  );
}

export interface AccountVerificationEmailParams {
  name: string;
  url: string;
}

/** Correo 3: "Confirma tu cuenta" (cuenta nueva sin confirmar). */
export function buildAccountVerificationEmail(
  params: AccountVerificationEmailParams,
  ctx: MailContext,
): RenderedEmail {
  return renderEmail(
    {
      subject: 'Confirma tu cuenta de Vigilia',
      preheader:
        'Confirma que este correo es tuyo para terminar de activar tu cuenta.',
      heading: 'Confirma tu cuenta',
      greetingName: params.name,
      paragraphs: [
        'Confirma que este correo es tuyo para terminar de activar tu cuenta de Vigilia.',
      ],
      action: { label: 'Confirmar mi cuenta', url: params.url },
      afterAction: [
        `Este enlace es válido por ${formatLinkTtl(VERIFICATION_LINK_TTL_HOURS)} y solo se puede usar una vez.`,
      ],
      footerReason:
        'Recibes este correo porque se pidió confirmar la cuenta de Vigilia asociada a esta dirección.',
      ifNotYou:
        'Si no fuiste tú, ignora este correo: la cuenta no se confirma sin este enlace.',
    },
    ctx,
  );
}

export interface WelcomeEmailParams {
  name: string;
}

/** Correo 4: bienvenida tras confirmar la cuenta. */
export function buildWelcomeEmail(
  params: WelcomeEmailParams,
  ctx: MailContext,
): RenderedEmail {
  return renderEmail(
    {
      subject: 'Te damos la bienvenida a Vigilia',
      preheader: 'Tu cuenta quedó confirmada. Ya puedes iniciar sesión.',
      heading: 'Te damos la bienvenida',
      greetingName: params.name,
      paragraphs: [
        'Tu cuenta de Vigilia quedó confirmada. Ya puedes iniciar sesión.',
      ],
      action: { label: 'Iniciar sesión', url: `${ctx.frontendUrl}/auth/login` },
      footerReason:
        'Recibes este correo porque confirmaste tu cuenta de Vigilia.',
    },
    ctx,
  );
}

export interface EmailChangeConfirmationParams {
  /** Enlace de verificación de better-auth (`/verify-email?token=...`). */
  url: string;
}

/**
 * Correo 3b: confirmación NEUTRA para la dirección NUEVA cuando la propia
 * persona cambia el correo de su cuenta (o cuando alguien pide el enlace de
 * una cuenta ya en uso sin que se sepa quién cambió el correo). Va a una
 * dirección que todavía no se confirmó, así que NO lleva el nombre ni ningún
 * texto que haya escrito el usuario: nadie debe poder usar a Vigilia para
 * mandarle un mensaje a un tercero.
 */
export function buildEmailChangeConfirmationEmail(
  params: EmailChangeConfirmationParams,
  ctx: MailContext,
): RenderedEmail {
  return renderEmail(
    {
      subject: 'Confirma este correo para tu cuenta de Vigilia',
      preheader: 'Alguien indicó esta dirección como el correo de una cuenta.',
      heading: 'Confirma este correo',
      paragraphs: [
        'Alguien indicó esta dirección como el correo de una cuenta de Vigilia. Si fuiste tú, confírmala con el botón.',
        'Confirmar asocia esta dirección a una cuenta de Vigilia. Si no pediste este cambio, no confirmes: no pasará nada.',
      ],
      action: { label: 'Confirmar este correo', url: params.url },
      afterAction: [
        `Este enlace es válido por ${formatLinkTtl(VERIFICATION_LINK_TTL_HOURS)} y solo se puede usar una vez.`,
      ],
      footerReason:
        'Recibes este correo porque alguien indicó esta dirección en una cuenta de Vigilia.',
      ifNotYou: 'Si no fuiste tú, ignora este mensaje.',
    },
    ctx,
  );
}

export interface AdministrationEmailChangeParams {
  name: string;
  url: string;
}

/**
 * Correo 3c: confirmación de la dirección NUEVA cuando la administración de la
 * plataforma cambió el correo de una cuenta que ya está en uso. No es una
 * cuenta nueva: no dice "activa" ni "bienvenida".
 */
export function buildAdministrationEmailChangeEmail(
  params: AdministrationEmailChangeParams,
  ctx: MailContext,
): RenderedEmail {
  return renderEmail(
    {
      subject: 'Confirma el nuevo correo de tu cuenta de Vigilia',
      preheader: 'La administración actualizó el correo de tu cuenta.',
      heading: 'Confirma el nuevo correo de tu cuenta',
      greetingName: params.name,
      paragraphs: [
        'La administración actualizó el correo de tu cuenta. Confirma esta dirección para seguir recibiendo los avisos.',
      ],
      action: { label: 'Confirmar este correo', url: params.url },
      afterAction: [
        `Este enlace es válido por ${formatLinkTtl(VERIFICATION_LINK_TTL_HOURS)} y solo se puede usar una vez.`,
      ],
      footerReason:
        'Recibes este correo porque la administración cambió el correo de tu cuenta de Vigilia.',
      ifNotYou:
        'Si no esperabas este cambio, contacta a la administración de tu condominio.',
    },
    ctx,
  );
}
