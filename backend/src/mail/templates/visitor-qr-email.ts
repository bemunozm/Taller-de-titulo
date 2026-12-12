import type { MailContext, RenderedEmail } from '../mail.types';
import { placeNameForMail } from './format';
import { renderEmail } from './layout';

/** Content-ID con el que el HTML referencia el QR adjunto. */
export const VISITOR_QR_CID = 'visit-qr';

export interface VisitorQrEmailParams {
  visitorName: string;
  /** Nombre real del condominio de la visita (`null` si no se pudo leer). */
  condominiumName: string | null;
  visitId: string;
  /** QR en base64 (PNG), sin el prefijo `data:`. */
  qrBase64: string;
  /** Código corto escrito (respaldo del QR), en bloques de 4: `K7M2-X9PQ`. */
  shortCode: string | null;
}

/** Formatea el código corto en bloques de 4 (`K7M2X9PQ` -> `K7M2-X9PQ`). */
export function formatShortCode(shortCode: string): string {
  return `${shortCode.slice(0, 4)}-${shortCode.slice(4)}`;
}

/**
 * Correo del código QR de una visita autorizada. Solo sale con
 * `VISITOR_QR_SMS_ENABLED=true` (ver `SmsService`).
 */
export function buildVisitorQrEmail(
  params: VisitorQrEmailParams,
  ctx: MailContext,
): RenderedEmail {
  const name = params.condominiumName
    ? placeNameForMail(params.condominiumName)
    : null;
  const to = name ? `a ${name}` : 'al condominio';
  const ofPlace = name ? `de ${name}` : 'del condominio';
  return renderEmail(
    {
      subject: name
        ? `Tu visita a ${name} fue autorizada`
        : 'Tu visita fue autorizada',
      preheader:
        'Guarda este código QR: lo necesitas para registrar tu salida.',
      heading: 'Tu visita fue autorizada',
      greetingName: params.visitorName,
      paragraphs: [
        `Tu visita ${to} fue autorizada, así que puedes ingresar directamente. Guarda este código QR: al salir, escanéalo en el punto de control.`,
        'Este código es personal e intransferible.',
      ],
      qr: {
        attachment: {
          filename: `qr-visita-${params.visitId}.png`,
          content: params.qrBase64,
          encoding: 'base64',
          cid: VISITOR_QR_CID,
        },
        shortCode: params.shortCode ? formatShortCode(params.shortCode) : null,
      },
      afterAction: [`Visita: ${params.visitId}`],
      footerReason: `Recibes este mensaje porque un residente ${ofPlace} registró tu visita en Vigilia.`,
    },
    ctx,
  );
}
