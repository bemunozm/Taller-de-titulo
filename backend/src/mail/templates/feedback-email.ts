import { isPlainMailAddress } from '../../config/env.validation';
import type { MailContext, RenderedEmail } from '../mail.types';
import {
  formatMailDateTime,
  freeTextForMail,
  neutralizeLinks,
  personNameForMail,
  placeNameForMail,
  singleLine,
} from './format';
import { renderEmail, type EmailDetail } from './layout';

/**
 * Correo AL EQUIPO de la plataforma con un comentario enviado desde la app
 * ("Enviar comentarios"). Función pura: datos -> `{ subject, html, text }` sobre
 * la plantilla única. Nada del texto de la persona va en el asunto, y todo
 * valor se escapa en la plantilla (`layout.ts`).
 */

/** Tipos de comentario (el mismo conjunto que el contrato `contracts/feedback.json`). */
export const FEEDBACK_CATEGORIES = ['problem', 'idea', 'other'] as const;
export type FeedbackCategory = (typeof FEEDBACK_CATEGORIES)[number];

/** Nombre del tipo en palabras (asunto y cuerpo). */
export const FEEDBACK_CATEGORY_LABELS: Readonly<
  Record<FeedbackCategory, string>
> = {
  problem: 'Algo no funciona',
  idea: 'Una idea',
  other: 'Otro',
};

/** Contexto técnico opcional que manda la app (ya validado por el DTO). */
export interface FeedbackTechnicalContext {
  path?: string;
  viewport?: string;
  userAgent?: string;
  appVersion?: string;
}

export interface FeedbackSender {
  id: string;
  name: string;
  email: string;
  /** Nombres de sus roles. */
  roles: readonly string[];
  condominiumId: string | null;
  condominiumName: string | null;
}

export interface FeedbackEmailParams {
  category: FeedbackCategory;
  message: string;
  sender: FeedbackSender;
  receivedAt: Date;
  context?: FeedbackTechnicalContext;
}

const NOT_AVAILABLE = 'No disponible';

/** Asunto fijo por tipo: nunca lleva texto de la persona. */
export function feedbackSubject(category: FeedbackCategory): string {
  return `Comentario de Vigilia: ${FEEDBACK_CATEGORY_LABELS[category]}`;
}

function technicalContextLines(
  context: FeedbackTechnicalContext | undefined,
): string[] {
  if (!context) {
    return [];
  }
  const entries: Array<[string, string | undefined]> = [
    ['Pantalla', context.path],
    ['Tamaño de ventana', context.viewport],
    ['Navegador', context.userAgent],
    ['Versión de la app', context.appVersion],
  ];
  const lines: string[] = [];
  for (const [label, raw] of entries) {
    const value = raw === undefined ? '' : freeTextForMail(raw);
    if (value !== '') {
      lines.push(`${label}: ${value}`);
    }
  }
  return lines;
}

function senderDetails(sender: FeedbackSender): EmailDetail[] {
  const name = personNameForMail(sender.name) ?? NOT_AVAILABLE;
  const roles = sender.roles
    .map((role) => neutralizeLinks(freeTextForMail(role)))
    .filter((role) => role !== '')
    .join(', ');
  const condominium = sender.condominiumName
    ? (placeNameForMail(sender.condominiumName) ?? NOT_AVAILABLE)
    : 'Sin condominio';
  return [
    { label: 'Enviado por', value: `${name} <${singleLine(sender.email)}>` },
    { label: 'Roles', value: roles || 'Sin roles' },
    { label: 'Condominio', value: condominium },
    {
      label: 'Id del condominio',
      value: sender.condominiumId
        ? singleLine(sender.condominiumId)
        : NOT_AVAILABLE,
    },
  ];
}

/** Arma el correo del comentario (HTML + texto plano). */
export function buildFeedbackEmail(
  params: FeedbackEmailParams,
  ctx: MailContext,
): RenderedEmail {
  const subject = feedbackSubject(params.category);
  const contextLines = technicalContextLines(params.context);
  const details: EmailDetail[] = [
    { label: 'Tipo', value: FEEDBACK_CATEGORY_LABELS[params.category] },
    {
      label: 'Texto escrito por la persona (no verificado)',
      value: neutralizeLinks(
        freeTextForMail(params.message, { multiline: true }),
      ),
      multiline: true,
    },
    ...senderDetails(params.sender),
    {
      label: 'Fecha y hora',
      value: formatMailDateTime(params.receivedAt),
    },
    ...(contextLines.length > 0
      ? [
          {
            label: 'Contexto técnico',
            value: contextLines.join('\n'),
            multiline: true,
          },
        ]
      : []),
  ];
  return renderEmail(
    {
      subject,
      preheader: 'Una persona envió un comentario desde Vigilia.',
      heading: 'Nuevo comentario desde Vigilia',
      paragraphs: [
        isPlainMailAddress(params.sender.email)
          ? 'Una persona envió un comentario desde la app. Puedes responderle directamente: este correo responde a su dirección.'
          : 'Una persona envió un comentario desde la app.',
      ],
      details,
      footerReason:
        'Recibes este correo porque esta dirección está configurada para recibir los comentarios de Vigilia.',
    },
    ctx,
  );
}
