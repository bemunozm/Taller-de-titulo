import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { decryptString } from '../utils/crypto.util';
import { errorMessage } from '../common/utils/error-message.util';
import { GUARDIAN_WORKER_SUFFIX } from '../workers/manager-health';
import { WorkerNotifierService } from '../workers/worker-notifier.service';
import { resolveWorkerStreamUrls } from '../workers/worker-stream-url';
import { CameraStatusService } from './camera-status.service';
import { Camera } from './entities/camera.entity';

/** Nombre del cron (lo exige el test de arranque de crons). */
export const VISION_FLEET_MONITOR_CRON_JOB = 'monitor.vision-fleet';

/**
 * Pasadas seguidas con la flota mal antes de actuar: tras un reinicio los
 * workers tardan en cargar y una sola lectura daría una falsa alarma.
 */
export const VISION_FLEET_DEGRADED_PASSES = 2;

type VisionCamera = Pick<
  Camera,
  'id' | 'mountPath' | 'enableLpr' | 'enableGuardian' | 'encryptedSourceUrl'
>;

/**
 * Detecta un manager LPR que responde pero no está haciendo su trabajo (sin
 * reconciliar, o sin ningún worker habiendo cámaras con análisis encendido),
 * lo avisa UNA vez por transición y le empuja las cámaras que no tiene, por el
 * mismo `register-camera` que usan el alta y la edición.
 *
 * Solo empuja las que NO figuran en su health: así nunca reinicia ni revive un
 * worker existente. Singleton con `@Cron` (por eso no depende de
 * `CamerasService`, que es request-scoped).
 */
@Injectable()
export class VisionFleetMonitor {
  private readonly logger = new Logger(VisionFleetMonitor.name);
  private degradedPasses = 0;
  private running = false;

  constructor(
    @InjectRepository(Camera)
    private readonly cameraRepository: Repository<Camera>,
    private readonly cameraStatus: CameraStatusService,
    private readonly workerNotifier: WorkerNotifierService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE, { name: VISION_FLEET_MONITOR_CRON_JOB })
  async handleCron(): Promise<void> {
    await this.check();
  }

  /** Una pasada del monitor. Nunca lanza. */
  async check(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const fleet = await this.cameraStatus.readVisionFleet();
      // Sin respuesta del manager no se sabe nada: no cambia el estado.
      if (!fleet) return;

      const cameras: VisionCamera[] = await this.cameraRepository.find({
        where: [
          { active: true, enableLpr: true },
          { active: true, enableGuardian: true },
        ],
        select: {
          id: true,
          mountPath: true,
          enableLpr: true,
          enableGuardian: true,
          encryptedSourceUrl: true,
        },
      });
      const degraded =
        fleet.reconciled === false ||
        (fleet.runningWorkers === 0 && cameras.length > 0);

      if (!degraded) {
        if (this.degradedPasses >= VISION_FLEET_DEGRADED_PASSES) {
          this.logger.log('El manager de visión volvió a la normalidad');
        }
        this.degradedPasses = 0;
        return;
      }

      this.degradedPasses += 1;
      if (this.degradedPasses < VISION_FLEET_DEGRADED_PASSES) return;
      if (this.degradedPasses === VISION_FLEET_DEGRADED_PASSES) {
        this.logger.warn(
          `El manager de visión responde pero no está operativo: reconciled=${fleet.reconciled ?? 'desconocido'}, ` +
            `workers en marcha=${fleet.runningWorkers}, cámaras con análisis=${cameras.length}`,
        );
      }
      await this.pushMissing(cameras, fleet.registeredIds);
    } catch (error) {
      this.logger.error(
        `No se pudo revisar el estado del manager de visión: ${errorMessage(error)}`,
      );
    } finally {
      this.running = false;
    }
  }

  private async pushMissing(
    cameras: VisionCamera[],
    registeredIds: ReadonlySet<string>,
  ): Promise<void> {
    let pushed = 0;
    for (const camera of cameras) {
      const guardianId = `${camera.id}${GUARDIAN_WORKER_SUFFIX}`;
      const needsLpr = camera.enableLpr && !registeredIds.has(camera.id);
      const needsGuardian =
        camera.enableGuardian && !registeredIds.has(guardianId);
      if (!needsLpr && !needsGuardian) continue;
      try {
        if (!camera.encryptedSourceUrl) continue;
        const { rtspUrl, subRtspUrl } = resolveWorkerStreamUrls({
          cameraId: camera.id,
          sourceUrl: decryptString(camera.encryptedSourceUrl),
          mount: camera.mountPath || camera.id,
          withSubStream: camera.enableLpr,
        });
        if (needsLpr) {
          await this.workerNotifier.registerCamera(
            camera.id,
            rtspUrl,
            camera.mountPath,
            undefined,
            subRtspUrl,
          );
          pushed += 1;
        }
        if (needsGuardian) {
          await this.workerNotifier.registerCamera(
            guardianId,
            rtspUrl,
            camera.mountPath,
            'guardia',
          );
          pushed += 1;
        }
      } catch {
        // Sin detalle del error: puede incluir la URL o el payload cifrado.
        this.logger.warn(
          `No se pudo empujar la cámara ${camera.id} al manager`,
        );
      }
    }
    if (pushed > 0) {
      this.logger.log(
        `Se pidió al manager registrar ${pushed} worker(s) faltante(s)`,
      );
    }
  }
}
