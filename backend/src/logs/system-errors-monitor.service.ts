import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { In, MoreThanOrEqual, Repository } from 'typeorm';
import { errorMessage } from '../common/utils/error-message.util';
import { NotificationsService } from '../notifications/notifications.service';
import { LogLevel, SystemLog } from './entities/system-log.entity';

/** Nombre del cron (lo exige el test de arranque de crons). */
export const SYSTEM_ERRORS_MONITOR_CRON_JOB = 'monitor.system-errors';

/** Ventana que se mira: la última hora. */
export const SYSTEM_ERRORS_WINDOW_MINUTES = 60;

/** Desde cuántos errores (ERROR/FATAL) en la ventana se avisa. */
export const SYSTEM_ERRORS_THRESHOLD = 10;

/** Como máximo un aviso por hora (por super administrador). */
export const SYSTEM_ERRORS_DEDUPE_SECONDS = 60 * 60;

/**
 * Avisa `system.errors` al super administrador de forma AGREGADA: nunca un
 * aviso por error, sino "Hubo N errores en la última hora" cuando los registros
 * de nivel ERROR o FATAL de `system_logs` superan el umbral, y como máximo uno
 * por hora (`dedupe`: sobrevive a un reinicio del servidor porque se apoya en
 * los avisos ya guardados). El texto lleva solo el número: los mensajes de los
 * errores pueden traer datos personales y se leen en la pantalla de registros.
 *
 * Singleton con `@Cron`: un provider con dependencias request-scoped lo
 * perdería en silencio.
 */
@Injectable()
export class SystemErrorsMonitor {
  private readonly logger = new Logger(SystemErrorsMonitor.name);
  private running = false;

  constructor(
    @InjectRepository(SystemLog)
    private readonly logs: Repository<SystemLog>,
    private readonly notifications: NotificationsService,
  ) {}

  @Cron(CronExpression.EVERY_10_MINUTES, {
    name: SYSTEM_ERRORS_MONITOR_CRON_JOB,
  })
  async handleCron(): Promise<void> {
    await this.check();
  }

  /** Una pasada. Nunca lanza. Devuelve cuántos errores contó (0 si no hubo pasada). */
  async check(now: Date = new Date()): Promise<number> {
    if (this.running) {
      return 0;
    }
    this.running = true;
    try {
      const since = new Date(
        now.getTime() - SYSTEM_ERRORS_WINDOW_MINUTES * 60 * 1000,
      );
      const count = await this.logs.count({
        where: {
          level: In([LogLevel.ERROR, LogLevel.FATAL]),
          createdAt: MoreThanOrEqual(since),
        },
      });
      if (count >= SYSTEM_ERRORS_THRESHOLD) {
        await this.notifications.notify({
          eventKey: 'system.errors',
          recipients: {},
          message: `Hubo ${count} errores en la última hora. Revisa los registros del sistema.`,
          data: {
            errorCount: count,
            windowMinutes: SYSTEM_ERRORS_WINDOW_MINUTES,
          },
          dedupe: {
            key: 'system-errors',
            windowSeconds: SYSTEM_ERRORS_DEDUPE_SECONDS,
          },
        });
      }
      return count;
    } catch (error) {
      this.logger.error(
        `No se pudo revisar los errores del sistema: ${errorMessage(error)}`,
      );
      return 0;
    } finally {
      this.running = false;
    }
  }
}
