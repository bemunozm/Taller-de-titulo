import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { Camera } from '../cameras/entities/camera.entity';
import { errorMessage } from '../common/utils/error-message.util';
import { VehicleCrossing } from './entities/vehicle-crossing.entity';
import { VehicleCrossingsService } from './vehicle-crossings.service';

/** Cruces que se cargan por vuelta del recálculo. */
export const RECOUNT_BATCH_SIZE = 200;

export interface RecountResult {
  /** Cruces que pasaron a `counted = true`. */
  counted: number;
  /** Cruces que fallaron y quedan sin contar (se reintentan en el próximo recálculo). */
  failed: number;
}

/** Qué cruces no anonimizados de una cámara recorre una vuelta. */
type CrossingSelection = 'uncounted' | 'unlinked';

const SELECTION_CONDITIONS: Record<CrossingSelection, string> = {
  uncounted: 'crossing.counted = false',
  unlinked: 'crossing.counted = true AND crossing.passageId IS NULL',
};

/**
 * Recálculo de los cruces de una cámara que cuenta (`lprSettings.countsTraffic`).
 *
 * Regla: mientras una cámara cuenta, TODOS sus cruces no anonimizados deben
 * estar contados. `counted` se fija al ingerir, así que los cruces anteriores a
 * encender la bandera quedan fuera hasta recalcularlos. Se dispara al guardar
 * la configuración LPR con la bandera encendida y al arrancar (despliegue,
 * reinicio a mitad de un recálculo, o un cruce que llegó mientras se
 * encendía). Al APAGAR la bandera no se toca el histórico: solo los cruces
 * nuevos dejan de contar.
 *
 * Idempotente y reanudable: un cruce se marca `counted` DESPUÉS de vincularlo,
 * así que lo que no alcanzó a procesarse sigue siendo `counted = false`.
 *
 * Además, una vez por arranque, reintenta vincular los cruces YA contados que
 * siguen sin pasada (p. ej. tras cambiar la ventana de vinculación).
 */
@Injectable()
export class CrossingRecountService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(CrossingRecountService.name);
  /** Los recálculos van de a uno (evita dos pasadas sobre los mismos cruces). */
  private queue: Promise<void> = Promise.resolve();
  private stopping = false;

  constructor(
    @InjectRepository(Camera)
    private readonly cameras: Repository<Camera>,
    @InjectRepository(VehicleCrossing)
    private readonly crossings: Repository<VehicleCrossing>,
    private readonly linker: VehicleCrossingsService,
  ) {}

  /** En segundo plano: el arranque no espera. */
  onApplicationBootstrap(): void {
    this.enqueue('arranque', async () => {
      const cameras = await this.cameras.find({
        select: { id: true, lprSettings: true },
      });
      for (const camera of cameras) {
        if (camera.lprSettings?.countsTraffic !== true) continue;
        try {
          await this.recountCamera(camera.id);
          await this.relinkCamera(camera.id);
        } catch (error: unknown) {
          // Una cámara fallida no deja sin recalcular a las siguientes.
          this.logger.error(
            `Recálculo de cruces de la cámara ${camera.id} falló`,
            error instanceof Error ? error.stack : String(error),
          );
        }
      }
    });
  }

  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    await this.flush();
  }

  /** Encola el recálculo de una cámara sin bloquear al llamador. */
  schedule(cameraId: string): void {
    this.enqueue(`cámara ${cameraId}`, async () => {
      await this.recountCamera(cameraId);
    });
  }

  /** Espera los recálculos encolados (cierre ordenado y tests). */
  async flush(): Promise<void> {
    await this.queue;
  }

  async recountCamera(cameraId: string): Promise<RecountResult> {
    const result: RecountResult = { counted: 0, failed: 0 };
    const camera = await this.countingCamera(cameraId);
    if (!camera) return result;
    const failed = new Set<string>();

    // 1º los que traen patente: enlazan su pasada antes de que un cruce sin
    // patente (anterior en el tiempo) pueda tomarla.
    await this.forEachCrossing(camera, 'uncounted', async (crossing) => {
      if (crossing.plate === null || crossing.passageId !== null) return;
      try {
        await this.linker.linkCrossing(crossing, camera);
      } catch (error) {
        failed.add(crossing.id);
        this.logFailure(crossing.id, error);
      }
    });

    // 2º en orden cronológico: los sin patente enlazan y todos se marcan.
    await this.forEachCrossing(camera, 'uncounted', async (crossing) => {
      if (failed.has(crossing.id)) return;
      try {
        if (crossing.plate === null && crossing.passageId === null) {
          await this.linker.linkCrossing(crossing, camera);
        }
        const update = await this.crossings.update(
          { id: crossing.id, counted: false, anonymizedAt: IsNull() },
          { counted: true },
        );
        result.counted += update.affected ?? 0;
      } catch (error) {
        failed.add(crossing.id);
        this.logFailure(crossing.id, error);
      }
    });

    result.failed = failed.size;
    if (result.counted > 0 || result.failed > 0) {
      this.logger.log(
        `Recálculo de cruces de la cámara ${cameraId}: ${result.counted} contados, ${result.failed} con error`,
      );
    }
    return result;
  }

  /**
   * Reintenta vincular los cruces contados sin pasada de una cámara que cuenta:
   * primero los que traen patente y luego el resto, en orden cronológico.
   * Devuelve cuántos recorrió sin error (se enlacen o no).
   */
  async relinkCamera(cameraId: string): Promise<number> {
    const camera = await this.countingCamera(cameraId);
    if (!camera) return 0;
    let retried = 0;
    for (const withPlate of [true, false]) {
      await this.forEachCrossing(camera, 'unlinked', async (crossing) => {
        if ((crossing.plate !== null) !== withPlate) return;
        try {
          await this.linker.linkCrossing(crossing, camera);
          retried += 1;
        } catch (error) {
          this.logFailure(crossing.id, error);
        }
      });
    }
    if (retried > 0) {
      this.logger.log(
        `Re-vinculación de cruces de la cámara ${cameraId}: ${retried} sin pasada reintentados`,
      );
    }
    return retried;
  }

  /**
   * Recorre los cruces seleccionados (no anonimizados) del más antiguo al más
   * nuevo, por lotes con cursor (un cruce con error no se repite). Se detiene si
   * la cámara deja de contar o el proceso se está cerrando.
   */
  private async forEachCrossing(
    camera: Camera,
    selection: CrossingSelection,
    handle: (crossing: VehicleCrossing) => Promise<void>,
  ): Promise<void> {
    let after: VehicleCrossing | null = null;
    for (;;) {
      if (this.stopping || !(await this.countingCamera(camera.id))) return;
      const qb = this.crossings
        .createQueryBuilder('crossing')
        .where('crossing.organizationId = :organizationId', {
          organizationId: camera.organizationId,
        })
        .andWhere('crossing.cameraId = :cameraId', { cameraId: camera.id })
        .andWhere(SELECTION_CONDITIONS[selection])
        .andWhere('crossing.anonymizedAt IS NULL')
        .orderBy('crossing.crossedAt', 'ASC')
        .addOrderBy('crossing.id', 'ASC')
        .take(RECOUNT_BATCH_SIZE);
      if (after) {
        qb.andWhere(
          '(crossing.crossedAt > :at OR (crossing.crossedAt = :at AND crossing.id > :id))',
          { at: after.crossedAt, id: after.id },
        );
      }
      const batch = await qb.getMany();
      for (const crossing of batch) {
        if (this.stopping) return;
        await handle(crossing);
      }
      if (batch.length < RECOUNT_BATCH_SIZE) return;
      after = batch[batch.length - 1];
    }
  }

  private async countingCamera(cameraId: string): Promise<Camera | null> {
    const camera = await this.cameras.findOne({ where: { id: cameraId } });
    return camera?.lprSettings?.countsTraffic === true ? camera : null;
  }

  private enqueue(label: string, work: () => Promise<void>): void {
    this.queue = this.queue.then(work).catch((error: unknown) => {
      this.logger.error(
        `Falló el recálculo de cruces (${label}): ${errorMessage(error)}`,
      );
    });
  }

  private logFailure(crossingId: string, error: unknown): void {
    this.logger.error(
      `No se pudo recalcular el cruce ${crossingId}: ${errorMessage(error)}`,
    );
  }
}
