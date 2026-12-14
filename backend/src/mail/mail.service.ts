import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { EmailChangeNoticeLimiter } from './email-change-notice-limiter';
import {
  mailBuildFailure,
  sendMailOrThrow,
  sendMailQuietly,
} from './mail-sender';
import type {
  MailContext,
  MailKind,
  MailRecipient,
  MailSender,
  MailTarget,
  RenderedEmail,
} from './mail.types';
import { buildEmailChangeConfirmationEmail } from './templates/account-emails';
import {
  buildFeedbackEmail,
  type FeedbackEmailParams,
} from './templates/feedback-email';
import { maskEmailForNotice } from './templates/format';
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
  type FaceConsentRevokedBy,
} from './templates/notice-emails';
import {
  buildVisitorQrEmail,
  type VisitorQrEmailParams,
} from './templates/visitor-qr-email';

/** Token de inyección del remitente SMTP (ver `MailModule`). */
export const MAIL_SENDER = Symbol('MAIL_SENDER');

const DEFAULT_FRONTEND_URL = 'http://localhost:5173';

/** Aviso al correo ANTERIOR cuando cambia el correo de una cuenta. */
export interface PreviousEmailNotice {
  /** Cuenta (para el tope de avisos por cuenta). */
  userId: string;
  previousEmail: string;
  newEmail: string;
  name: string;
  /**
   * La dirección anterior estaba confirmada o la cuenta ya estaba activada ANTES
   * del cambio. Si no, nadie la usó nunca y el aviso iría a una dirección que
   * alguien pudo escribir mal: no se envía.
   */
  previousWasConfirmed: boolean;
}

/**
 * Servicio de correo de Vigilia. Junto con `mail-sender.ts` (que arma el
 * transporte SMTP) es el único camino por el que sale un correo del backend.
 *
 * Dos clases de métodos:
 *  - Avisos (`passwordChanged`, `accountDisabled`, `faceConsentGranted`, ...):
 *    NUNCA lanzan ni rechazan la promesa. Pensados para llamarse DESPUÉS de
 *    que la operación quedó confirmada en la base de datos (nunca dentro de
 *    una transacción) y sin `await` que retrase la respuesta (`void`). Sin
 *    SMTP o con un envío fallido solo registran el tipo de correo y el
 *    resultado, sin el destinatario ni datos personales.
 *  - `sendOrThrow` / `sendVisitorQr`: relanzan el error de envío; para quien
 *    decide qué hacer si el correo no sale.
 *
 * Los correos de los hooks de better-auth (activación, restablecer contraseña,
 * confirmar cuenta, bienvenida) no pasan por acá (better-auth se construye
 * fuera del contenedor de Nest) pero sí por el mismo remitente
 * (`getDefaultMailSender`) y las mismas plantillas.
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private readonly emailChangeLimiter = new EmailChangeNoticeLimiter();

  constructor(
    @Inject(MAIL_SENDER) private readonly sender: MailSender,
    private readonly configService: ConfigService,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  /** Datos del entorno que las plantillas necesitan (enlaces y logo). */
  private get context(): MailContext {
    const frontendUrl =
      this.configService.get<string>('FRONTEND_URL') || DEFAULT_FRONTEND_URL;
    return { frontendUrl: frontendUrl.replace(/\/+$/, '') };
  }

  // ---------------------------------------------------------------------
  // Envío genérico
  // ---------------------------------------------------------------------

  /** Envía un correo ya armado. Relanza el error de envío (se registra antes). */
  async sendOrThrow(
    kind: MailKind,
    to: string,
    email: RenderedEmail,
  ): Promise<void> {
    await sendMailOrThrow(this.sender, kind, { to, ...email });
  }

  /** Correo del QR de la visita (apagado por defecto, ver `SmsService`). Relanza si falla. */
  async sendVisitorQr(to: string, params: VisitorQrEmailParams): Promise<void> {
    await this.sendOrThrow(
      'visitor-qr',
      to,
      buildVisitorQrEmail(params, this.context),
    );
  }

  /**
   * Comentario de una persona al equipo de la plataforma ("Enviar comentarios").
   * El `Reply-To` es la dirección de quien lo escribe (el remitente sigue siendo
   * `MAIL_FROM`: no se suplanta). Relanza si el envío falla.
   */
  async sendFeedback(to: string, params: FeedbackEmailParams): Promise<void> {
    await sendMailOrThrow(this.sender, 'feedback', {
      to,
      replyTo: params.sender.email,
      ...buildFeedbackEmail(params, this.context),
    });
  }

  // ---------------------------------------------------------------------
  // Avisos de seguridad y de cuenta (nunca lanzan)
  // ---------------------------------------------------------------------

  /** Correo 5: la contraseña cambió (por enlace o con sesión). */
  async passwordChanged(target: MailTarget): Promise<void> {
    await this.notice('password-changed', target, (recipient, now) =>
      buildPasswordChangedEmail(
        { name: recipient.name, occurredAt: now },
        this.context,
      ),
    );
  }

  /**
   * Correo 6: aviso al correo ANTERIOR de que el correo de la cuenta cambió.
   * Solo si esa dirección estaba confirmada o la cuenta ya estaba activada; con
   * la dirección nueva enmascarada (usuario y dominio). Con tope por cuenta
   * (`EmailChangeNoticeLimiter`): quien cambia el correo una y otra vez no
   * puede usar esto para llenar una bandeja.
   */
  async emailChangedPrevious(input: PreviousEmailNotice): Promise<void> {
    if (!input.previousWasConfirmed || !input.previousEmail) {
      return;
    }
    if (!this.emailChangeLimiter.tryAcquire(input.userId)) {
      this.logger.warn(
        'Correo "account-email-changed-previous" no enviado: tope por cuenta',
      );
      return;
    }
    await this.notice(
      'account-email-changed-previous',
      { email: input.previousEmail, name: input.name },
      (recipient, now) =>
        buildEmailChangedPreviousEmail(
          {
            name: recipient.name,
            occurredAt: now,
            maskedNewEmail: maskEmailForNotice(input.newEmail),
          },
          this.context,
        ),
    );
  }

  /**
   * Correo 6b: aviso a la dirección ACTUAL de que se PIDIÓ cambiar el correo de
   * la cuenta (todavía no cambió), con la dirección nueva enmascarada. Solo si
   * esa dirección estaba confirmada o la cuenta ya estaba activada. Mismo tope
   * por cuenta que los demás avisos de cambio de correo.
   */
  async emailChangeRequested(input: PreviousEmailNotice): Promise<void> {
    if (!input.previousWasConfirmed || !input.previousEmail) {
      return;
    }
    if (!this.emailChangeLimiter.tryAcquire(`requested:${input.userId}`)) {
      this.logger.warn(
        'Correo "account-email-change-requested" no enviado: tope por cuenta',
      );
      return;
    }
    await this.notice(
      'account-email-change-requested',
      { email: input.previousEmail, name: input.name },
      (recipient, now) =>
        buildEmailChangeRequestedEmail(
          {
            name: recipient.name,
            occurredAt: now,
            maskedNewEmail: maskEmailForNotice(input.newEmail),
          },
          this.context,
        ),
    );
  }

  /**
   * Correo 3b: confirmación NEUTRA (sin nombre ni texto del usuario) para la
   * dirección NUEVA cuando la propia persona cambia el correo de su cuenta.
   * `url` es el enlace de verificación de better-auth. Mismo tope por cuenta.
   */
  async emailChangeConfirmation(input: {
    userId: string;
    newEmail: string;
    url: string;
  }): Promise<void> {
    if (!this.emailChangeLimiter.tryAcquire(`confirmation:${input.userId}`)) {
      this.logger.warn(
        'Correo "account-email-change-confirmation" no enviado: tope por cuenta',
      );
      return;
    }
    await this.notice(
      'account-email-change-confirmation',
      { email: input.newEmail, name: '' },
      () => buildEmailChangeConfirmationEmail({ url: input.url }, this.context),
    );
  }

  /**
   * Correo 7a: la cuenta fue deshabilitada. El destinatario va explícito: una
   * cuenta deshabilitada ya no se resuelve por id (baja lógica).
   */
  async accountDisabled(recipient: MailRecipient): Promise<void> {
    await this.notice('account-disabled', recipient, (to) =>
      buildAccountDisabledEmail({ name: to.name }, this.context),
    );
  }

  /**
   * Correo 7b: la cuenta fue habilitada de nuevo. Quien llama decide si la
   * cuenta alguna vez se activó (una cuenta que nunca se activó no recibe
   * este aviso).
   */
  async accountEnabled(recipient: MailRecipient): Promise<void> {
    await this.notice('account-enabled', recipient, (to) =>
      buildAccountEnabledEmail({ name: to.name }, this.context),
    );
  }

  /**
   * Correo 8: los datos de la cuenta fueron eliminados. `recipient` es la
   * dirección que la cuenta tenía ANTES de borrarla: quien llama la captura
   * antes de la operación y no se guarda en ninguna parte. `photosPending`: la
   * foto de perfil todavía no se borró del almacenamiento (se reintenta), así que
   * el correo no afirma que ya se eliminó.
   */
  async accountDataErased(
    recipient: MailRecipient,
    options: { photosPending?: boolean } = {},
  ): Promise<void> {
    await this.notice('account-data-erased', recipient, (to) =>
      buildAccountDataErasedEmail(
        { name: to.name, photosPending: options.photosPending === true },
        this.context,
      ),
    );
  }

  /** Correo 9: la persona descargó una copia de sus datos. */
  async dataExported(target: MailTarget): Promise<void> {
    await this.notice('data-export-downloaded', target, (to, now) =>
      buildDataExportedEmail({ name: to.name, occurredAt: now }, this.context),
    );
  }

  /**
   * Correo 10: la administración no aprobó la solicitud para unirse a un hogar.
   * Solo necesita la dirección: el texto es fijo (sin nombres, sin motivo y sin
   * decir si la dirección tiene una cuenta).
   */
  async householdRequestNotApproved(input: { email: string }): Promise<void> {
    await this.notice(
      'household-request-not-approved',
      { email: input.email, name: '' },
      () => buildHouseholdRequestNotApprovedEmail(this.context),
    );
  }

  // ---------------------------------------------------------------------
  // Registro de rostro (los enganches viven en el módulo de biometría)
  // ---------------------------------------------------------------------

  /**
   * Correo 11a: la persona autorizó el registro de su rostro. Resuelve el
   * destinatario por `userId`; nunca lanza; puede llamarse tras el commit.
   */
  async faceConsentGranted(userId: string): Promise<void> {
    await this.notice('face-consent-granted', { userId }, (to, now) =>
      buildFaceConsentGrantedEmail(
        { name: to.name, occurredAt: now },
        this.context,
      ),
    );
  }

  /**
   * Correo 11b: el registro de rostro fue eliminado (`by`: la propia persona,
   * la administración a pedido suyo o la retención por inactividad). Resuelve
   * el destinatario por `userId`; nunca lanza; puede llamarse tras el commit.
   */
  async faceConsentRevoked(
    userId: string,
    by: FaceConsentRevokedBy,
  ): Promise<void> {
    await this.notice('face-consent-revoked', { userId }, (to, now) =>
      buildFaceConsentRevokedEmail(
        { name: to.name, occurredAt: now, by },
        this.context,
      ),
    );
  }

  // ---------------------------------------------------------------------
  // Internos
  // ---------------------------------------------------------------------

  /**
   * Resuelve el destinatario, arma el correo y lo envía. Todo en un solo
   * `try`: nada de esto puede fallar hacia el flujo de negocio.
   */
  private async notice(
    kind: MailKind,
    target: MailTarget,
    build: (recipient: MailRecipient, now: Date) => RenderedEmail,
  ): Promise<void> {
    try {
      const recipient = await this.resolve(target);
      if (!recipient) {
        this.logger.warn(`Correo "${kind}" no enviado: sin destinatario`);
        return;
      }
      await sendMailQuietly(this.sender, kind, {
        to: recipient.email,
        ...build(recipient, new Date()),
      });
    } catch (error) {
      // Armar el correo o resolver al destinatario falló (p. ej. enlace de la
      // acción inválido): mismo registro que un fallo de envío, sin datos personales.
      mailBuildFailure(kind, error);
    }
  }

  /** Destinatario por id: cuenta vigente (no deshabilitada ni anonimizada). */
  private async resolve(target: MailTarget): Promise<MailRecipient | null> {
    if ('email' in target) {
      return target.email ? target : null;
    }
    const rows: unknown = await this.dataSource.query(
      `SELECT "email", "name" FROM "user"
        WHERE "id" = $1 AND "deletedAt" IS NULL AND "anonymizedAt" IS NULL`,
      [target.userId],
    );
    const row: unknown = Array.isArray(rows) ? rows[0] : undefined;
    if (
      typeof row === 'object' &&
      row !== null &&
      'email' in row &&
      'name' in row &&
      typeof row.email === 'string' &&
      typeof row.name === 'string' &&
      row.email.length > 0
    ) {
      return { email: row.email, name: row.name };
    }
    return null;
  }
}
