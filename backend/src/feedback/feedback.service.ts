import {
  BadGatewayException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { parseFeedbackEmailTo } from '../config/env.validation';
import { MailService } from '../mail/mail.service';
import type {
  FeedbackCategory,
  FeedbackTechnicalContext,
} from '../mail/templates/feedback-email';
import { UsersService } from '../users/users.service';
import {
  FEEDBACK_GLOBAL_MAX_PER_WINDOW,
  FEEDBACK_GLOBAL_WINDOW_MS,
  SlidingWindowCap,
} from './feedback-global-cap';

/** Mensaje del 429, el mismo para el límite por persona y el total (contrato: contracts/feedback.json). */
export const FEEDBACK_RATE_LIMIT_MESSAGE =
  'Enviaste varios comentarios seguidos. Inténtalo de nuevo más tarde.';
export const FEEDBACK_UNAVAILABLE_MESSAGE =
  'El envío de comentarios no está disponible.';
export const FEEDBACK_SEND_FAILED_MESSAGE =
  'No pudimos enviar tu comentario. Inténtalo de nuevo en unos minutos.';

/** Quién envía el comentario (la sesión, nunca el cuerpo de la request). */
export interface FeedbackSubmitter {
  id: string;
  name: string;
  email: string;
  /** Nombres de sus roles. */
  roles: readonly string[];
  /** Condominio de la sesión (`null`: sin condominio, p. ej. la plataforma). */
  organizationId: string | null;
}

export interface FeedbackInput {
  category: FeedbackCategory;
  message: string;
  context?: FeedbackTechnicalContext;
}

/**
 * "Enviar comentarios": manda el comentario por correo al equipo de la
 * plataforma (`FEEDBACK_EMAIL_TO`). NO guarda nada en la base de datos ni en el
 * log: el log solo dice que un comentario salió o no, con su tipo, sin el texto,
 * sin la dirección de destino y sin la de la persona.
 */
@Injectable()
export class FeedbackService {
  private readonly logger = new Logger(FeedbackService.name);

  /** Tope total por hora para todo el sistema (además del límite por persona). */
  private readonly globalCap = new SlidingWindowCap(
    FEEDBACK_GLOBAL_MAX_PER_WINDOW,
    FEEDBACK_GLOBAL_WINDOW_MS,
  );

  constructor(
    private readonly config: ConfigService,
    private readonly mail: MailService,
    private readonly users: UsersService,
  ) {}

  /** Dirección del equipo, o `null` si la función está apagada (vacía o inválida). */
  private recipient(): string | null {
    return parseFeedbackEmailTo(this.config.get<string>('FEEDBACK_EMAIL_TO'));
  }

  /** ¿Está encendida la función? (hay una dirección de destino válida). */
  isEnabled(): boolean {
    return this.recipient() !== null;
  }

  /**
   * Envía el comentario. 503 si la función está apagada; 502 si el correo no
   * sale (el detalle ya quedó en el log del módulo de correo, sin datos
   * personales).
   */
  async send(
    submitter: FeedbackSubmitter,
    input: FeedbackInput,
  ): Promise<void> {
    const to = this.recipient();
    if (to === null) {
      throw new ServiceUnavailableException(FEEDBACK_UNAVAILABLE_MESSAGE);
    }
    // Cuenta solo cuando de verdad se intenta enviar: ya validado y encendido.
    if (!this.globalCap.tryAcquire()) {
      throw new HttpException(
        FEEDBACK_RATE_LIMIT_MESSAGE,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    try {
      const condominiumName = submitter.organizationId
        ? await this.users.findOrganizationName(submitter.organizationId)
        : null;
      await this.mail.sendFeedback(to, {
        category: input.category,
        message: input.message,
        receivedAt: new Date(),
        ...(input.context ? { context: input.context } : {}),
        sender: {
          id: submitter.id,
          name: submitter.name,
          email: submitter.email,
          roles: submitter.roles,
          condominiumId: submitter.organizationId,
          condominiumName,
        },
      });
    } catch {
      // El motivo (código SMTP, sin direcciones) ya lo registró `mail-sender`.
      this.logger.warn(`Comentario no enviado (tipo: ${input.category})`);
      throw new BadGatewayException(FEEDBACK_SEND_FAILED_MESSAGE);
    }
    this.logger.log(`Comentario enviado (tipo: ${input.category})`);
  }
}
