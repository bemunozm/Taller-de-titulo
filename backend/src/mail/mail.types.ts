/**
 * Tipos compartidos del módulo de correo (`src/mail/`).
 *
 * Todo correo de Vigilia nace como un `RenderedEmail` (lo arma una función
 * pura de `templates/`) y sale por un `MailSender`, el único lugar que habla
 * SMTP (`mail-sender.ts`).
 */

/**
 * Tipo de correo. Es lo único que se registra en el log (nunca el destinatario
 * ni datos personales), así que cada correo nuevo agrega su valor acá.
 */
export type MailKind =
  | 'account-activation'
  | 'password-reset'
  | 'account-verification'
  | 'account-welcome'
  | 'password-changed'
  | 'account-email-changed-previous'
  | 'account-email-change-requested'
  | 'account-email-change-confirmation'
  | 'account-email-change-admin'
  | 'account-disabled'
  | 'account-enabled'
  | 'account-data-erased'
  | 'data-export-downloaded'
  | 'household-request-not-approved'
  | 'face-consent-granted'
  | 'face-consent-revoked'
  | 'visitor-qr'
  | 'feedback';

/** Adjunto en línea (`cid:`), p. ej. el QR de la visita. */
export interface MailAttachment {
  filename: string;
  /** Contenido en base64. */
  content: string;
  encoding: 'base64';
  /** Content-ID con el que el HTML lo referencia (`cid:<cid>`). */
  cid: string;
}

/** Un correo ya armado: lo que producen las plantillas. */
export interface RenderedEmail {
  subject: string;
  html: string;
  /** Versión de texto plano (obligatoria: todo correo sale con las dos). */
  text: string;
  attachments?: readonly MailAttachment[];
}

/** Un correo listo para el transporte (`RenderedEmail` + destinatario). */
export interface OutgoingMail extends RenderedEmail {
  to: string;
  /**
   * Dirección a la que responde quien conteste el correo (opcional). Debe ser
   * una dirección simple (`usuario@dominio.ext`): `mail-sender.ts` la valida y,
   * si no lo es, NO pone el encabezado (el correo sale igual).
   */
  replyTo?: string;
}

/** Quien envía de verdad. Lanza si el envío falla. */
export interface MailSender {
  send(mail: OutgoingMail): Promise<void>;
}

/** Datos que las plantillas necesitan del entorno. */
export interface MailContext {
  /** URL pública del frontend (`FRONTEND_URL`), sin `/` final. Base de enlaces y del logo. */
  frontendUrl: string;
}

/** Persona a la que se le escribe. */
export interface MailRecipient {
  email: string;
  name: string;
}

/** Destinatario por id de usuario (se resuelve al enviar) o ya conocido. */
export type MailTarget = { userId: string } | MailRecipient;
