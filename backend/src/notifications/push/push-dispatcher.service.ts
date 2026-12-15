import { Injectable, Logger } from '@nestjs/common';
import { errorMessage } from '../../common/utils/error-message.util';
import type {
  NotificationEventDefinition,
  PushCopy,
} from '../catalog/notification-catalog';
import { PushConfigService } from './push-config.service';
import {
  TEST_PUSH_OPTIONS,
  buildPushDelivery,
  buildTestPushMessage,
  type PushMessage,
} from './push-payload';
import {
  PushDevicesService,
  type DeliverableDevice,
} from './push-devices.service';
import {
  WebPushClient,
  type PushSendOptions,
  type PushSendResult,
} from './web-push.client';

/** Envío con la app cerrada que la tubería encola para UN destinatario. */
export interface PushJob {
  recipientId: string;
  definition: NotificationEventDefinition;
  /** Aviso guardado dentro de Vigilia; `null` si ese canal está apagado. */
  notificationId: string | null;
  /** Condominio del hecho (`null`: aviso de plataforma, sin condominio). */
  organizationId: string | null;
  targetPath: string | null;
  expiresAt: Date | null;
  collapseKey: string;
  /** Texto del emisor (solo eventos con `senderPushCopy`); si no, el del catálogo. */
  pushCopy?: PushCopy | null;
}

/** Envíos concurrentes a servicios de push. */
export const PUSH_CONCURRENCY = 4;
/**
 * Trabajos en espera; sobre ese tope se descartan primero los informativos más
 * antiguos y solo si no queda ninguno, los urgentes más antiguos (con aviso en
 * el log).
 */
export const PUSH_MAX_BACKLOG = 500;
/** Tope de envíos INFORMATIVOS por usuario y por minuto. */
export const PUSH_MAX_PER_USER_PER_MINUTE = 30;
/**
 * Tope aparte para lo URGENTE (avisos que piden respuesta y los bloqueados,
 * como la alerta del Guardián): el ruido informativo no se lo come.
 */
export const PUSH_MAX_URGENT_PER_USER_PER_MINUTE = 30;
/** Pausas entre los reintentos de una falla transitoria (hasta 2 reintentos). */
export const PUSH_RETRY_DELAYS_MS: readonly number[] = [1_000, 3_000];
/** Una pausa pedida por `Retry-After` solo se respeta hasta aquí. */
const MAX_RETRY_AFTER_MS = 5_000;
const MINUTE_MS = 60_000;

/** Resultado de un envío de prueba (`POST .../devices/:id/test`). */
export type PushTestOutcome =
  | 'sent'
  | 'device-expired'
  | 'failed'
  | 'disabled'
  | 'rate-limited';

/** Tiempo y espera inyectables (las pruebas los reemplazan). */
export interface PushDispatcherClock {
  now(): Date;
  sleep(ms: number): Promise<void>;
}

const REAL_CLOCK: PushDispatcherClock = {
  now: () => new Date(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/**
 * Lo urgente: avisos que piden respuesta y los que no se pueden apagar dentro
 * de Vigilia (alerta del Guardián). Tienen cupo propio y se envían primero.
 */
export function isUrgentPush(definition: NotificationEventDefinition): boolean {
  return (
    definition.urgency === 'needs-response' || definition.inApp === 'always'
  );
}

/**
 * Cola en memoria de los envíos con la app cerrada. `enqueue` NUNCA bloquea ni
 * lanza: la operación que originó el aviso (un check-in, una detección...) no
 * puede depender de un servicio de push externo.
 *
 * Garantías y límites (a propósito, "mejor esfuerzo"):
 *  - Los trabajos viven en la memoria del proceso: un reinicio los pierde. El
 *    aviso dentro de Vigilia (BD + socket) ya está guardado.
 *  - Reintentos acotados (2) solo en fallas transitorias (red, timeout, 5xx,
 *    429) y mientras el aviso no haya vencido; esas fallas NO suman al
 *    contador de baja del equipo. 404/410 dan de baja el equipo; los rechazos
 *    permanentes (400/401/403...) cuentan y al llegar a 8 seguidos el equipo se
 *    da de baja.
 *  - Tope de 30 envíos informativos y 30 urgentes por usuario por minuto
 *    (todos sus equipos cuentan por el mismo tope). Lo urgente sale primero y
 *    es lo último que la cola descarta.
 */
@Injectable()
export class PushDispatcher {
  private readonly logger = new Logger(PushDispatcher.name);
  private readonly queue: PushJob[] = [];
  private running = 0;
  private readonly sentByUser = new Map<string, number[]>();
  private idleWaiters: Array<() => void> = [];
  private clock: PushDispatcherClock = REAL_CLOCK;
  private retryDelays: readonly number[] = PUSH_RETRY_DELAYS_MS;

  constructor(
    private readonly config: PushConfigService,
    private readonly devices: PushDevicesService,
    private readonly client: WebPushClient,
  ) {}

  /** Solo pruebas: reloj y pausas controlables. */
  configureForTests(options: {
    clock?: PushDispatcherClock;
    retryDelaysMs?: readonly number[];
  }): void {
    this.clock = options.clock ?? this.clock;
    this.retryDelays = options.retryDelaysMs ?? this.retryDelays;
  }

  /** Encola y vuelve de inmediato. Sin claves VAPID no hace nada. */
  enqueue(jobs: readonly PushJob[]): void {
    if (!this.config.enabled || jobs.length === 0) {
      return;
    }
    for (const job of jobs) {
      this.queue.push(job);
    }
    this.trimBacklog();
    this.pump();
  }

  /** Descarta primero los informativos más antiguos; los urgentes solo si no queda otra. */
  private trimBacklog(): void {
    let overflow = this.queue.length - PUSH_MAX_BACKLOG;
    if (overflow <= 0) {
      return;
    }
    let droppedInfo = 0;
    for (let index = 0; index < this.queue.length && overflow > 0; ) {
      if (isUrgentPush(this.queue[index].definition)) {
        index += 1;
        continue;
      }
      this.queue.splice(index, 1);
      overflow -= 1;
      droppedInfo += 1;
    }
    let droppedUrgent = 0;
    if (overflow > 0) {
      this.queue.splice(0, overflow);
      droppedUrgent = overflow;
    }
    this.logger.warn(
      `Cola de avisos con la app cerrada llena: se descartaron ${droppedInfo} envíos informativos y ${droppedUrgent} urgentes antiguos`,
    );
  }

  /** El siguiente trabajo: el urgente más antiguo y, si no hay, el más antiguo. */
  private takeNext(): PushJob | undefined {
    const urgentIndex = this.queue.findIndex((job) =>
      isUrgentPush(job.definition),
    );
    return this.queue.splice(urgentIndex === -1 ? 0 : urgentIndex, 1)[0];
  }

  /** Espera a que no quede nada en cola ni en curso (pruebas y cierre ordenado). */
  async whenIdle(): Promise<void> {
    if (this.running === 0 && this.queue.length === 0) {
      return;
    }
    await new Promise<void>((resolve) => this.idleWaiters.push(resolve));
  }

  /**
   * Aviso de prueba a UN equipo propio. Va directo (no por la cola) y devuelve
   * qué pasó. Cuenta para el tope por usuario.
   */
  async sendTest(
    userId: string,
    device: DeliverableDevice,
  ): Promise<PushTestOutcome> {
    if (!this.config.enabled) {
      return 'disabled';
    }
    if (!this.takeUserSlot(userId, false)) {
      return 'rate-limited';
    }
    const message = buildTestPushMessage(this.clock.now());
    const result = await this.sendWithRetry(
      device,
      message,
      TEST_PUSH_OPTIONS,
      null,
    );
    await this.recordOutcome(device, result);
    if (result.status === 'sent') {
      return 'sent';
    }
    return result.status === 'gone' ? 'device-expired' : 'failed';
  }

  private pump(): void {
    while (this.running < PUSH_CONCURRENCY && this.queue.length > 0) {
      const job = this.takeNext();
      if (!job) {
        break;
      }
      this.running += 1;
      void this.process(job)
        .catch((error: unknown) => {
          this.logger.error(
            `Falló el envío con la app cerrada al usuario ${job.recipientId}: ${errorMessage(error)}`,
          );
        })
        .finally(() => {
          this.running -= 1;
          this.pump();
          this.notifyIdle();
        });
    }
  }

  private notifyIdle(): void {
    if (this.running === 0 && this.queue.length === 0) {
      const waiters = this.idleWaiters;
      this.idleWaiters = [];
      for (const resolve of waiters) {
        resolve();
      }
    }
  }

  private async process(job: PushJob): Promise<void> {
    const now = this.clock.now();
    const delivery = buildPushDelivery({
      definition: job.definition,
      notificationId: job.notificationId,
      targetPath: job.targetPath,
      expiresAt: job.expiresAt,
      collapseKey: job.collapseKey,
      pushCopy: job.pushCopy,
      now,
    });
    if (!delivery) {
      return;
    }
    // El destinatario y el condominio se comprueban AL ENVIAR (no en una
    // limpieza): deshabilitado o cambiado de condominio = sin equipos.
    const devices = await this.devices.findDeliverableDevices(
      job.recipientId,
      job.organizationId,
    );
    if (devices.length === 0) {
      return;
    }
    const urgent = isUrgentPush(job.definition);
    if (!this.takeUserSlot(job.recipientId, urgent)) {
      this.logger.warn(
        `Tope de avisos ${urgent ? 'urgentes' : 'informativos'} por minuto alcanzado para el usuario ${job.recipientId}: se omite el envío con la app cerrada`,
      );
      return;
    }
    // Los equipos de un mismo aviso se envían en paralelo: un servicio de push
    // lento no hace esperar al resto. Cada uno cuenta su resultado por
    // separado (`recordOutcome` no lanza), igual que en serie.
    await Promise.allSettled(
      devices.map(async (device) => {
        // El primer envío también respeta el vencimiento (la consulta de
        // equipos pudo tardar): un aviso vencido ya no sirve.
        if (
          job.expiresAt &&
          this.clock.now().getTime() >= job.expiresAt.getTime()
        ) {
          return;
        }
        const result = await this.sendWithRetry(
          device,
          delivery.message,
          delivery.options,
          job.expiresAt,
        );
        await this.recordOutcome(device, result);
      }),
    );
  }

  /** Reintenta solo lo transitorio, con pausas cortas y mientras el aviso siga vigente. */
  private async sendWithRetry(
    device: DeliverableDevice,
    message: PushMessage,
    options: PushSendOptions,
    expiresAt: Date | null,
  ): Promise<PushSendResult> {
    const payload = JSON.stringify(message);
    let result = await this.client.send(device, payload, options);
    for (const delay of this.retryDelays) {
      if (result.status !== 'retry') {
        return result;
      }
      const wait =
        result.retryAfterSeconds !== null
          ? result.retryAfterSeconds * 1000
          : delay;
      if (wait > MAX_RETRY_AFTER_MS) {
        // El servicio pide esperar más de lo razonable: no se le insiste.
        return result;
      }
      if (
        expiresAt &&
        this.clock.now().getTime() + wait >= expiresAt.getTime()
      ) {
        return result;
      }
      await this.clock.sleep(wait);
      result = await this.client.send(device, payload, options);
    }
    return result;
  }

  private async recordOutcome(
    device: DeliverableDevice,
    result: PushSendResult,
  ): Promise<void> {
    try {
      switch (result.status) {
        case 'sent':
          await this.devices.recordSuccess(device.id);
          return;
        case 'gone':
          this.logger.log(
            `Equipo ${device.id}: el servicio de push respondió que la suscripción ya no existe; se da de baja`,
          );
          await this.devices.deactivate(device.id);
          return;
        case 'rejected':
          this.logger.warn(
            `Equipo ${device.id}: el servicio de push rechazó el aviso (HTTP ${result.statusCode})`,
          );
          await this.devices.recordRejection(device.id);
          return;
        case 'retry':
          // Falla transitoria (red, timeout, 5xx, 429): se registra pero NO
          // cuenta para la baja del equipo.
          this.logger.warn(
            `Equipo ${device.id}: el envío falló tras los reintentos (${result.statusCode ?? 'sin respuesta'}); el equipo se mantiene`,
          );
          return;
      }
    } catch (error) {
      this.logger.error(
        `No se pudo registrar el resultado del envío al equipo ${device.id}: ${errorMessage(error)}`,
      );
    }
  }

  /**
   * Reserva un envío del usuario en la ventana de un minuto; `false` si ya
   * llegó al tope. Lo urgente y lo informativo llevan cupos separados.
   */
  private takeUserSlot(userId: string, urgent: boolean): boolean {
    const nowMs = this.clock.now().getTime();
    const bucket = `${urgent ? 'u' : 'n'}:${userId}`;
    const limit = urgent
      ? PUSH_MAX_URGENT_PER_USER_PER_MINUTE
      : PUSH_MAX_PER_USER_PER_MINUTE;
    const recent = (this.sentByUser.get(bucket) ?? []).filter(
      (at) => nowMs - at < MINUTE_MS,
    );
    if (recent.length >= limit) {
      this.sentByUser.set(bucket, recent);
      return false;
    }
    recent.push(nowMs);
    this.sentByUser.set(bucket, recent);
    this.pruneIdleUsers(nowMs);
    return true;
  }

  /** Evita que el mapa crezca sin límite con usuarios que ya no envían. */
  private pruneIdleUsers(nowMs: number): void {
    if (this.sentByUser.size < 1_000) {
      return;
    }
    for (const [userId, stamps] of this.sentByUser) {
      if (stamps.every((at) => nowMs - at >= MINUTE_MS)) {
        this.sentByUser.delete(userId);
      }
    }
  }
}
