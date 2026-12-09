import type { Agent } from 'node:https';
import { Injectable } from '@nestjs/common';
import * as webpush from 'web-push';
import { PushConfigService } from './push-config.service';

/** Suscripción de un equipo (sensible: ver `PushDevice`). */
export interface PushSubscriptionData {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface PushSendOptions {
  /** Vida del mensaje en el servicio de push si el equipo está sin conexión. */
  ttlSeconds: number;
  /** `high`: intento de entrega inmediata (avisos que piden respuesta). */
  urgency: 'high' | 'normal';
  /** Un mensaje nuevo con el mismo `topic` reemplaza al pendiente (base64url, máx. 32). */
  topic?: string;
}

/**
 * Resultado de un envío, ya clasificado:
 *  - `sent`: el servicio de push lo aceptó (no garantiza que llegue).
 *  - `gone`: 404/410, la suscripción ya no existe; hay que darla de baja.
 *  - `rejected`: el servicio lo rechazó de forma permanente (400/401/403/413...).
 *  - `retry`: falla transitoria (429, 5xx, red); se puede reintentar.
 */
export type PushSendResult =
  | { status: 'sent' }
  | { status: 'gone' }
  | { status: 'rejected'; statusCode: number }
  | {
      status: 'retry';
      statusCode: number | null;
      retryAfterSeconds: number | null;
    };

/** Puerto del envío: la tubería depende de esto, no de la librería. */
export abstract class WebPushClient {
  abstract send(
    subscription: PushSubscriptionData,
    payload: string,
    options: PushSendOptions,
  ): Promise<PushSendResult>;
}

/** Tiempo máximo de espera de una respuesta del servicio de push. */
export const PUSH_REQUEST_TIMEOUT_MS = 10_000;

/** Clasifica una respuesta de error del servicio de push. */
export function classifyPushFailure(
  statusCode: number,
  retryAfterHeader: string | undefined,
): PushSendResult {
  if (statusCode === 404 || statusCode === 410) {
    return { status: 'gone' };
  }
  if (statusCode === 429 || statusCode >= 500) {
    const seconds = Number.parseInt(retryAfterHeader ?? '', 10);
    return {
      status: 'retry',
      statusCode,
      retryAfterSeconds:
        Number.isFinite(seconds) && seconds >= 0 ? seconds : null,
    };
  }
  return { status: 'rejected', statusCode };
}

function isWebPushError(error: unknown): error is webpush.WebPushError {
  return (
    typeof error === 'object' &&
    error !== null &&
    typeof (error as { statusCode?: unknown }).statusCode === 'number'
  );
}

/**
 * Envío real con la librería `web-push` (3.6.7: CommonJS; la 4.x es solo ESM y
 * no corre bajo el build ni Jest de este proyecto). Cifra con `aes128gcm`
 * (RFC 8291) y firma con VAPID (RFC 8292). Las credenciales se pasan en cada
 * llamada (`vapidDetails`): no se toca el estado global de la librería.
 *
 * Nunca registra el endpoint, las claves ni el cuerpo de la respuesta.
 */
@Injectable()
export class LibWebPushClient extends WebPushClient {
  /** Solo para pruebas: un `https.Agent` que acepta el certificado de un servidor falso. */
  private agent: Agent | undefined;

  constructor(private readonly config: PushConfigService) {
    super();
  }

  useAgentForTests(agent: Agent): void {
    this.agent = agent;
  }

  async send(
    subscription: PushSubscriptionData,
    payload: string,
    options: PushSendOptions,
  ): Promise<PushSendResult> {
    const vapid = this.config.vapid;
    if (!vapid) {
      // Sin claves el canal está desactivado: quien llama no debería llegar aquí.
      return { status: 'rejected', statusCode: 0 };
    }
    try {
      await webpush.sendNotification(
        {
          endpoint: subscription.endpoint,
          keys: { p256dh: subscription.p256dh, auth: subscription.auth },
        },
        payload,
        {
          vapidDetails: {
            subject: vapid.subject,
            publicKey: vapid.publicKey,
            privateKey: vapid.privateKey,
          },
          TTL: options.ttlSeconds,
          urgency: options.urgency,
          topic: options.topic,
          contentEncoding: 'aes128gcm',
          timeout: PUSH_REQUEST_TIMEOUT_MS,
          ...(this.agent ? { agent: this.agent } : {}),
        },
      );
      return { status: 'sent' };
    } catch (error) {
      if (isWebPushError(error)) {
        const retryAfter = error.headers?.['retry-after'];
        return classifyPushFailure(
          error.statusCode,
          typeof retryAfter === 'string' ? retryAfter : undefined,
        );
      }
      // Red caída, DNS, tiempo agotado...: transitorio.
      return { status: 'retry', statusCode: null, retryAfterSeconds: null };
    }
  }
}
