/**
 * Forma del `GET /health` del manager LPR (`lpr/api/manager.py`) tal como lo
 * normaliza `WorkerNotifierService.getHealth`, y helpers para leerlo sin
 * filtrar datos de otros condominios ni del host.
 *
 * El manager reporta los workers de TODOS los condominios: `workers[]` con un
 * registro por cámara y por función (el Guardián se registra como
 * `<cameraId>_guardia`), más `hosts` (pid, memoria, hilos, ruta de log), que
 * es información de infraestructura y nunca debe llegar a un administrador de
 * condominio.
 */

/** Un worker en el `GET /health` del manager LPR. */
export interface ManagerWorkerHealth {
  cameraId: string;
  alive?: boolean;
  restarts?: number;
  mode?: string;
  status?: string;
  [field: string]: unknown;
}

/** `details` de un health exitoso del manager: `{ ok, running_workers, workers }`. */
export interface ManagerHealthDetails {
  workers: ManagerWorkerHealth[];
  [field: string]: unknown;
}

/** Respuesta de `WorkerNotifierService.getHealth` (el `details` viene del manager). */
export interface WorkerHealthResponse {
  ok?: boolean;
  status?: string | number;
  details?: unknown;
  message?: string;
}

/** Sufijo con el que el manager distingue el worker del Guardián. */
export const GUARDIAN_WORKER_SUFFIX = '_guardia';

export function isManagerHealthDetails(
  value: unknown,
): value is ManagerHealthDetails {
  return (
    typeof value === 'object' &&
    value !== null &&
    'workers' in value &&
    Array.isArray(value.workers) &&
    value.workers.every(
      (worker: unknown) =>
        typeof worker === 'object' &&
        worker !== null &&
        'cameraId' in worker &&
        typeof worker.cameraId === 'string',
    )
  );
}

/** Id de la cámara de un worker (el Guardián usa `<id>_guardia`). */
export function workerCameraId(worker: ManagerWorkerHealth): string {
  return worker.cameraId.replace(GUARDIAN_WORKER_SUFFIX, '');
}

/** Estado reportado por un worker; sin `status` se deduce de `alive`. */
export function workerStatusOf(worker: ManagerWorkerHealth): string {
  if (typeof worker.status === 'string' && worker.status.length > 0) {
    return worker.status.toLowerCase();
  }
  return worker.alive === true ? 'running' : 'stopped';
}

/** Campos de un worker que ve un administrador de condominio (lista blanca). */
const PUBLIC_WORKER_FIELDS = [
  'cameraId',
  'alive',
  'restarts',
  'mode',
  'status',
] as const;

/** Worker tal como lo ve un administrador de condominio. */
export type PublicWorkerHealth = Pick<
  ManagerWorkerHealth,
  (typeof PUBLIC_WORKER_FIELDS)[number]
>;

export interface PublicManagerHealth {
  ok: boolean;
  running_workers: number;
  workers: PublicWorkerHealth[];
}

function toPublicWorker(worker: ManagerWorkerHealth): PublicWorkerHealth {
  const visible: Partial<PublicWorkerHealth> = {};
  for (const field of PUBLIC_WORKER_FIELDS) {
    if (field in worker) {
      Object.assign(visible, { [field]: worker[field] });
    }
  }
  return { ...visible, cameraId: worker.cameraId };
}

/**
 * Salud del manager para quien NO es super-admin: solo los workers de las
 * cámaras de `ownCameraIds` y los tres campos del contrato (`ok`,
 * `running_workers`, `workers`). Descarta `hosts` y cualquier otro campo
 * (lista blanca, no lista negra: un campo nuevo del manager no se filtra solo).
 */
export function scopeManagerHealth(
  details: ManagerHealthDetails,
  ownCameraIds: ReadonlySet<string>,
): PublicManagerHealth {
  const workers = details.workers
    .filter((worker) => ownCameraIds.has(workerCameraId(worker)))
    .map(toPublicWorker);
  return {
    ok: details.ok !== false,
    running_workers: workers.filter((worker) => worker.alive === true).length,
    workers,
  };
}
