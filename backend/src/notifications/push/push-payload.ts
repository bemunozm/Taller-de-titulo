import { createHash } from 'node:crypto';
import type { NotificationEventDefinition } from '../catalog/notification-catalog';
import type { PushSendOptions } from './web-push.client';

/**
 * Lo que recibe el service worker (JSON en el evento `push`). El contenido es
 * GENÉRICO a propósito: la pantalla bloqueada la ve cualquiera, así que nunca
 * lleva patentes, nombres, RUT, teléfonos ni la unidad. El texto sale del
 * catálogo (fijo por evento), jamás del emisor. El detalle se ve al abrir la
 * app, ya autenticado.
 */
export interface PushMessage {
  /** Versión del formato. */
  v: 1;
  title: string;
  body: string;
  /** Agrupa en pantalla los avisos repetidos del mismo hecho (`registration.showNotification({ tag })`). */
  tag: string;
  /** Ruta INTERNA de la app a abrir al tocar el aviso. */
  url: string;
  /** Id del aviso guardado; `null` si el usuario no lo guarda dentro de Vigilia. */
  notificationId: string | null;
  eventKey: string;
  urgency: 'needs-response' | 'important' | 'info';
  /** ISO; cuándo deja de servir (vence la espera). El service worker no debe mostrarlo después. */
  expiresAt: string | null;
  /** ISO; cuándo salió del servidor. */
  sentAt: string;
}

/** Ruta a la que va el aviso si el evento no tiene una propia. */
export const DEFAULT_PUSH_URL = '/notifications';

/** Segundos mínimos de vida que justifican enviar un aviso (si no, ya venció). */
const MIN_USEFUL_TTL_SECONDS = 5;

export interface PushPayloadInput {
  definition: NotificationEventDefinition;
  notificationId: string | null;
  targetPath: string | null;
  expiresAt: Date | null;
  /** Qué hecho colapsa: id de lo que se responde, clave de deduplicación o id del aviso. */
  collapseKey: string;
  now: Date;
}

/** Topic Web Push: base64url de 32 caracteres, estable por evento+hecho. */
export function pushTopicFor(eventKey: string, collapseKey: string): string {
  return createHash('sha256')
    .update(`${eventKey}:${collapseKey}`)
    .digest('base64url')
    .slice(0, 32);
}

/** Etiqueta de pantalla: evento + huella del hecho (nunca el valor crudo). */
function pushTagFor(eventKey: string, collapseKey: string): string {
  const fingerprint = createHash('sha256')
    .update(collapseKey)
    .digest('base64url')
    .slice(0, 16);
  return `${eventKey}:${fingerprint}`;
}

/**
 * Mensaje y opciones del envío, o `null` si no corresponde enviar (el evento
 * no admite el canal, o el aviso ya venció o vence en segundos).
 *
 * TTL: el del catálogo, y para lo que pide respuesta nunca más de lo que
 * falta para que venza la espera. Urgencia `high` solo en lo que pide
 * respuesta.
 */
export function buildPushDelivery(
  input: PushPayloadInput,
): { message: PushMessage; options: PushSendOptions } | null {
  const { definition, now } = input;
  if (!definition.pushCopy) {
    return null;
  }

  let ttlSeconds = definition.pushTtlSeconds;
  if (input.expiresAt) {
    const remaining = Math.floor(
      (input.expiresAt.getTime() - now.getTime()) / 1000,
    );
    ttlSeconds = Math.min(ttlSeconds, remaining);
  }
  if (ttlSeconds < MIN_USEFUL_TTL_SECONDS) {
    return null;
  }

  return {
    message: {
      v: 1,
      title: definition.pushCopy.title,
      body: definition.pushCopy.body,
      tag: pushTagFor(definition.key, input.collapseKey),
      url: input.targetPath ?? DEFAULT_PUSH_URL,
      notificationId: input.notificationId,
      eventKey: definition.key,
      urgency: definition.urgency,
      expiresAt: input.expiresAt ? input.expiresAt.toISOString() : null,
      sentAt: now.toISOString(),
    },
    options: {
      ttlSeconds,
      urgency: definition.urgency === 'needs-response' ? 'high' : 'normal',
      topic: pushTopicFor(definition.key, input.collapseKey),
    },
  };
}

/** Aviso de prueba de `POST /notifications/push/devices/:id/test`. */
export function buildTestPushMessage(now: Date): PushMessage {
  return {
    v: 1,
    title: 'Aviso de prueba',
    body: 'Este equipo recibe los avisos de Vigilia con la app cerrada.',
    tag: 'push-test',
    url: DEFAULT_PUSH_URL,
    notificationId: null,
    eventKey: 'system.test',
    urgency: 'info',
    expiresAt: null,
    sentAt: now.toISOString(),
  };
}

export const TEST_PUSH_OPTIONS: PushSendOptions = {
  ttlSeconds: 60,
  urgency: 'normal',
  topic: pushTopicFor('system.test', 'push-test'),
};
