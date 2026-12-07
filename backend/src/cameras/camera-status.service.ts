import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { MediamtxService } from '../mediamtx/mediamtx.service';
import { WorkerNotifierService } from '../workers/worker-notifier.service';
import {
  GUARDIAN_WORKER_SUFFIX,
  isManagerHealthDetails,
  workerStatusOf,
  type WorkerHealthResponse,
} from '../workers/manager-health';
import { scopeWhere } from '../common/tenant/tenant-context.util';
import type { TenantContext } from '../common/tenant/tenant-context.types';
import { errorMessage } from '../common/utils/error-message.util';
import { Camera } from './entities/camera.entity';
import {
  WORKER_MISSING,
  deriveCameraState,
  summarizeFunction,
  type CameraState,
  type FunctionReport,
  type ManagerState,
  type SystemFunctionStatus,
  type VideoSystemStatus,
} from './camera-status';

export interface CameraStatusEntry {
  id: string;
  state: CameraState;
  video: { registered: boolean; ready: boolean | null };
  plates: FunctionReport;
  guardian: FunctionReport;
}

export interface CamerasStatusResponse {
  system: {
    video: VideoSystemStatus;
    plates: SystemFunctionStatus;
    guardian: SystemFunctionStatus;
    platesStopped: number;
    guardianStopped: number;
  };
  cameras: CameraStatusEntry[];
}

/** Lo que se sabe de MediaMTX y del manager LPR en un instante (global, no por condominio). */
interface ExternalSnapshot {
  /** `name -> ready` de `/v3/paths/list`, o `null` si MediaMTX no respondió. */
  paths: Map<string, boolean> | null;
  video: VideoSystemStatus;
  manager: ManagerState;
  /** `cameraId` del manager (el Guardián lleva `_guardia`) -> estado del worker. */
  workers: Map<string, string>;
}

const DEFAULT_CACHE_TTL_MS = 5000;

type StatusCamera = Pick<
  Camera,
  | 'id'
  | 'mountPath'
  | 'active'
  | 'registeredInMediamtx'
  | 'enableLpr'
  | 'enableGuardian'
>;

/**
 * `GET /cameras/status`: UNA respuesta para pintar la lista de cámaras.
 *
 * - Las cámaras salen de la BD acotadas al condominio del actor (super-admin:
 *   todas). Lo externo (MediaMTX y el manager LPR) es GLOBAL, así que se
 *   consulta una vez y se comparte entre condominios con un caché muy corto
 *   (`CAMERA_STATUS_CACHE_TTL_MS`, 5 s por defecto): varias pestañas
 *   refrescando no golpean a MediaMTX ni al manager. Las mutaciones de
 *   cámaras lo invalidan (`invalidate`) para que un cambio recién hecho no se
 *   vea con el estado viejo.
 * - NUNCA falla por un servicio caído: lo que no se puede consultar se
 *   informa como `down`/`disabled`/`null`.
 * - No expone nada de infraestructura (hosts, pids, rutas, versiones).
 *
 * Es singleton a propósito (sin `TenantContextService`): el contexto del
 * actor llega por parámetro desde el controller.
 */
@Injectable()
export class CameraStatusService {
  private readonly logger = new Logger(CameraStatusService.name);
  private snapshot: { at: number; promise: Promise<ExternalSnapshot> } | null =
    null;

  constructor(
    @InjectRepository(Camera)
    private readonly cameraRepository: Repository<Camera>,
    private readonly mediamtx: MediamtxService,
    private readonly workerNotifier: WorkerNotifierService,
  ) {}

  /** Descarta el caché de lo externo (tras crear, editar, borrar o registrar una cámara). */
  invalidate(): void {
    this.snapshot = null;
  }

  async getStatus(tenant: TenantContext): Promise<CamerasStatusResponse> {
    const [cameras, external] = await Promise.all([
      this.loadCameras(tenant),
      this.externalSnapshot(),
    ]);
    const registrationTracked =
      (process.env.CAMERAS_REGISTER_IN_MEDIAMTX || '').toLowerCase() === 'true';

    const entries = cameras.map((camera): CameraStatusEntry => {
      const plates = this.functionReport(camera.enableLpr, camera.id, external);
      const guardian = this.functionReport(
        camera.enableGuardian,
        `${camera.id}${GUARDIAN_WORKER_SUFFIX}`,
        external,
      );
      const mount = camera.mountPath || camera.id;
      const ready = external.paths
        ? (external.paths.get(mount) ?? false)
        : null;
      return {
        id: camera.id,
        state: deriveCameraState({
          active: camera.active,
          registrationTracked,
          registeredInMediamtx: camera.registeredInMediamtx,
          ready,
          plates,
          guardian,
        }),
        video: { registered: camera.registeredInMediamtx, ready },
        plates,
        guardian,
      };
    });

    const active = entries.filter((_, index) => cameras[index].active);
    const plates = summarizeFunction(
      external.manager,
      active.map((entry) => entry.plates),
    );
    const guardian = summarizeFunction(
      external.manager,
      active.map((entry) => entry.guardian),
    );
    return {
      system: {
        video: external.video,
        plates: plates.status,
        guardian: guardian.status,
        platesStopped: plates.stopped,
        guardianStopped: guardian.stopped,
      },
      cameras: entries,
    };
  }

  private loadCameras(tenant: TenantContext): Promise<StatusCamera[]> {
    return this.cameraRepository.find({
      where: scopeWhere({}, tenant),
      select: {
        id: true,
        mountPath: true,
        active: true,
        registeredInMediamtx: true,
        enableLpr: true,
        enableGuardian: true,
      },
      order: { name: 'ASC' },
    });
  }

  private functionReport(
    enabled: boolean,
    workerId: string,
    external: ExternalSnapshot,
  ): FunctionReport {
    if (!enabled) return { enabled: false, worker: null };
    if (external.manager !== 'ok') return { enabled: true, worker: null };
    return {
      enabled: true,
      worker: external.workers.get(workerId) ?? WORKER_MISSING,
    };
  }

  private externalSnapshot(): Promise<ExternalSnapshot> {
    const ttl = this.cacheTtlMs();
    const now = Date.now();
    if (this.snapshot && now - this.snapshot.at < ttl) {
      return this.snapshot.promise;
    }
    const promise = this.collectExternal();
    this.snapshot = { at: now, promise };
    return promise;
  }

  private cacheTtlMs(): number {
    const configured = Number(process.env.CAMERA_STATUS_CACHE_TTL_MS);
    return Number.isFinite(configured) && configured >= 0
      ? configured
      : DEFAULT_CACHE_TTL_MS;
  }

  /** Consulta MediaMTX y el manager en paralelo. Nunca lanza. */
  private async collectExternal(): Promise<ExternalSnapshot> {
    const [paths, managerHealth] = await Promise.all([
      this.safe(() => this.mediamtx.listPathReadiness(), null),
      this.safe<WorkerHealthResponse | null>(
        () => this.workerNotifier.getHealth(),
        null,
      ),
    ]);
    const video: VideoSystemStatus = paths
      ? 'ok'
      : await this.videoStatusFromHealth();
    return { paths, video, ...this.readManager(managerHealth) };
  }

  private async videoStatusFromHealth(): Promise<VideoSystemStatus> {
    const health = await this.safe(() => this.mediamtx.getHealth(), null);
    return health?.ok === true ? 'ok' : 'down';
  }

  private readManager(
    health: WorkerHealthResponse | null,
  ): Pick<ExternalSnapshot, 'manager' | 'workers'> {
    const workers = new Map<string, string>();
    if (health?.status === 'disabled') {
      return { manager: 'disabled', workers };
    }
    // Un health sano sin `workers` legible no deja saber el estado de las
    // cámaras: se trata como caído, no como "todas sin worker".
    if (!health?.ok || !isManagerHealthDetails(health.details)) {
      return { manager: 'down', workers };
    }
    for (const worker of health.details.workers) {
      workers.set(worker.cameraId, workerStatusOf(worker));
    }
    return { manager: 'ok', workers };
  }

  private async safe<T>(operation: () => Promise<T>, fallback: T): Promise<T> {
    try {
      return await operation();
    } catch (err) {
      this.logger.warn(
        `No se pudo consultar un servicio para el estado de cámaras: ${errorMessage(err)}`,
      );
      return fallback;
    }
  }
}
