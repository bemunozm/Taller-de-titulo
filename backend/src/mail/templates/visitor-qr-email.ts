import { RETENTION_PERIODS } from '../../config/env.validation';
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
  /**
   * Días después de terminada la visita en que se anonimizan sus datos
   * (`RETENTION_VISITS_DAYS`). Quien llama pasa el efectivo; sin valor, el por defecto.
   */
  retentionDays?: number;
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
  const retentionDays =
    params.retentionDays ?? RETENTION_PERIODS.RETENTION_VISITS_DAYS.defaultDays;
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
      footerReason: `Recibes este mensaje porque diste tus datos en el acceso ${ofPlace} para registrar tu visita en Vigilia y un residente la autorizó.`,
      // Los datos los dio la propia persona a la asistente virtual del acceso
      // (digital-concierge); se informa igual responsable, finalidad, plazo y
      // derechos (docs legales 06 §E.1).
      dataNotice: `Tus datos (nombre, RUT, teléfono, patente y motivo) los trata la comunidad ${ofPlace}, como responsable, solo para gestionar tu ingreso, y se anonimizan ${retentionDays} días después de terminada la visita. Al ingresar, las cámaras captan tu imagen y la patente de tu vehículo. Puedes ejercer tus derechos de acceso, rectificación, supresión u oposición ante la administración del condominio.`,
    },
    ctx,
  );
}
