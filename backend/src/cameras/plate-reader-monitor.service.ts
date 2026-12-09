import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import {
  OutageTracker,
  type OutageReading,
} from '../common/monitoring/outage-tracker';
import { errorMessage } from '../common/utils/error-message.util';
import { NotificationsService } from '../notifications/notifications.service';
import { CameraStatusService } from './camera-status.service';

/** Nombre del cron (lo exige el test de arranque de crons). */
export const PLATE_READER_MONITOR_CRON_JOB = 'monitor.plate-readers';

/** Un lector detenido se avisa recién cuando lleva este tiempo seguido caído. */
export const PLATE_READER_DOWN_GRACE_MS = 3 * 60 * 1000;

/** Un mismo lector no vuelve a avisar dentro de esta ventana (también tras un reinicio del servidor). */
export const PLATE_READER_DEDUPE_SECONDS = 30 * 60;

/**
 * Avisa `camera.down` (a administración) cuando el LECTOR DE PATENTES de una
 * cámara lleva más de 3 minutos detenido.
 *
 * Señal fiable y única: el estado del worker de la cámara según el manager LPR
 * (`CameraStatusService.readPlateReaders`). El video NO se usa: MediaMTX
 * conecta bajo demanda, así que "no hay video" no se distingue de "nadie está
 * mirando" y daría falsas alarmas. Si el manager no responde no se avisa nada
 * (no se sabe qué cayó).
 *
 * Una caída = un aviso (`OutageTracker`); tras un reinicio del servidor el
 * conteo parte de cero y `dedupe` evita repetir un aviso reciente. Singleton
 * con `@Cron`: un provider con dependencias request-scoped lo perdería en
 * silencio.
 */
@Injectable()
export class PlateReaderMonitor {
  private readonly logger = new Logger(PlateReaderMonitor.name);
  private readonly tracker = new OutageTracker(PLATE_READER_DOWN_GRACE_MS);
  private running = false;

  constructor(
    private readonly cameraStatus: CameraStatusService,
    private readonly notifications: NotificationsService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE, { name: PLATE_READER_MONITOR_CRON_JOB })
  async handleCron(): Promise<void> {
    await this.check();
  }

  /** Una pasada del monitor. Nunca lanza. Devuelve cuántos avisos intentó. */
  async check(now: number = Date.now()): Promise<number> {
    if (this.running) {
      return 0;
    }
    this.running = true;
    try {
      const readings = await this.cameraStatus.readPlateReaders();
      if (readings === null) {
        // Sin lectura fiable no se avanza ni se avisa.
        return 0;
      }
      const byCamera = new Map(
        readings.map((reading) => [reading.cameraId, reading]),
      );
      const states = new Map<string, OutageReading>(
        readings.map((reading) => [reading.cameraId, reading.state]),
      );
      const due = this.tracker.observe(states, now);
      for (const cameraId of due) {
        const camera = byCamera.get(cameraId);
        if (camera) {
          await this.notifyDown(camera);
        }
      }
      return due.length;
    } catch (error) {
      this.logger.error(
        `No se pudo revisar el estado de los lectores de patentes: ${errorMessage(error)}`,
      );
      return 0;
    } finally {
      this.running = false;
    }
  }

  private async notifyDown(camera: {
    cameraId: string;
    cameraName: string;
    organizationId: string;
  }): Promise<void> {
    await this.notifications.notify({
      eventKey: 'camera.down',
      recipients: { organizationId: camera.organizationId },
      title: 'Lector de patentes detenido',
      message: `El lector de patentes de la cámara "${camera.cameraName}" lleva más de 3 minutos detenido. Revisa la cámara.`,
      data: { cameraId: camera.cameraId, cameraName: camera.cameraName },
      dedupe: {
        key: `camera-down:${camera.cameraId}`,
        windowSeconds: PLATE_READER_DEDUPE_SECONDS,
      },
    });
  }
}
