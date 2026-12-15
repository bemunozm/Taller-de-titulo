import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, LessThan, Repository } from 'typeorm';
import { MediaOutboxItem } from './entities/media-outbox-item.entity';
import { MEDIA_OUTBOX_ALERT_ROWS } from './media.service';
import { StorageService } from './storage.service';
import { describe } from './storage.types';

/** Cada cuánto corre el drenado y retraso inicial tras el arranque. */
export const OUTBOX_DRAIN_INTERVAL_MS = 30_000;
const OUTBOX_DRAIN_INITIAL_DELAY_MS = 10_000;
/** Imágenes por ciclo (cada una pesa hasta ~2,2 MB en memoria). */
export const OUTBOX_DRAIN_BATCH = 10;
/** Arriendo: mientras una instancia sube, otra no la toma. */
const LEASE_MS = 5 * 60_000;
const BACKOFF_BASE_MS = 30_000;
const BACKOFF_MAX_MS = 60 * 60_000;
/** Una imagen en cola más vieja que esto ya no sirve (la retención la borraría). */
export const OUTBOX_MAX_AGE_MS = 30 * 24 * 60 * 60_000;

/** Espera antes del intento `attempts` (1-based): exponencial con tope. */
export function outboxBackoffMs(attempts: number): number {
  return Math.min(
    BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1),
    BACKOFF_MAX_MS,
  );
}

export interface DrainReport {
  uploaded: number;
  failed: number;
  expired: number;
  /** Subidas cuya fila ya no estaba en la cola (se borró el objeto). */
  discarded: number;
}

/**
 * Job que vacía `media_outbox`: sube a R2 lo que la ingesta no pudo, con
 * reintentos y backoff. Seguro con varias instancias (`FOR UPDATE SKIP
 * LOCKED` + arriendo por `nextAttemptAt`). Usa `setTimeout` + `unref`, no
 * `@Cron` (un `@Cron` en un provider con deps request-scoped se descarta).
 */
@Injectable()
export class MediaOutboxDrainer
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(MediaOutboxDrainer.name);
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(
    private readonly storage: StorageService,
    @InjectRepository(MediaOutboxItem)
    private readonly outbox: Repository<MediaOutboxItem>,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  onApplicationBootstrap(): void {
    this.schedule(OUTBOX_DRAIN_INITIAL_DELAY_MS);
  }

  onModuleDestroy(): void {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private schedule(delayMs: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      void this.drainOnce()
        .catch((error: unknown) => {
          this.logger.warn(
            `Falló el drenado de la cola de imágenes: ${describe(error)}`,
          );
        })
        .finally(() => this.schedule(OUTBOX_DRAIN_INTERVAL_MS));
    }, delayMs);
    this.timer.unref();
  }

  /** Toma (con arriendo) las filas vencidas. */
  private async claim(now: Date): Promise<MediaOutboxItem[]> {
    return await this.dataSource.transaction(async (manager) => {
      const items = await manager
        .getRepository(MediaOutboxItem)
        .createQueryBuilder('item')
        .setLock('pessimistic_write')
        .setOnLocked('skip_locked')
        .where('item.nextAttemptAt <= :now', { now })
        .orderBy('item.createdAt', 'ASC')
        .limit(OUTBOX_DRAIN_BATCH)
        .getMany();
      if (items.length > 0) {
        await manager
          .getRepository(MediaOutboxItem)
          .createQueryBuilder()
          .update()
          .set({ nextAttemptAt: new Date(now.getTime() + LEASE_MS) })
          .whereInIds(items.map((item) => item.id))
          .execute();
      }
      return items;
    });
  }

  private async discardOrphan(key: string): Promise<void> {
    try {
      await this.storage.delete(key);
    } catch (error) {
      this.logger.warn(
        `No se pudo borrar un objeto subido tras una supresión concurrente: ${describe(error)}`,
      );
    }
  }

  /** Un ciclo: descarta lo vencido, sube un lote y reprograma los fallos. */
  async drainOnce(now: Date = new Date()): Promise<DrainReport> {
    const report: DrainReport = {
      uploaded: 0,
      failed: 0,
      expired: 0,
      discarded: 0,
    };

    const expired = await this.outbox.delete({
      createdAt: LessThan(new Date(now.getTime() - OUTBOX_MAX_AGE_MS)),
    });
    report.expired = expired.affected ?? 0;
    if (report.expired > 0) {
      this.logger.error(
        `${report.expired} imagen(es) llevaban más de 30 días en la cola de respaldo y se descartaron`,
      );
    }

    const items = await this.claim(now);
    for (const item of items) {
      try {
        await this.storage.put(item.objectKey, item.body, item.contentType);
        // Confirma que la fila SEGUÍA en la cola: si una supresión/retención la
        // borró mientras se subía (borró la fila y un objeto que aún no existía),
        // el objeto recién subido quedaría huérfano y sin referencia.
        const removed = await this.outbox.delete({ id: item.id });
        if (!removed.affected) {
          report.discarded += 1;
          await this.discardOrphan(item.objectKey);
        } else {
          report.uploaded += 1;
        }
      } catch (error) {
        report.failed += 1;
        const attempts = item.attempts + 1;
        await this.outbox.update(
          { id: item.id },
          {
            attempts,
            lastError: describe(error).slice(0, 128),
            nextAttemptAt: new Date(now.getTime() + outboxBackoffMs(attempts)),
          },
        );
      }
    }

    if (report.uploaded > 0 || report.failed > 0 || report.discarded > 0) {
      const remaining = await this.outbox.count();
      const message = `Cola de imágenes: ${report.uploaded} subida(s), ${report.failed} con error, ${remaining} pendiente(s)`;
      if (remaining >= MEDIA_OUTBOX_ALERT_ROWS) this.logger.error(message);
      else if (report.failed > 0) this.logger.warn(message);
      else this.logger.log(message);
    }
    return report;
  }
}
