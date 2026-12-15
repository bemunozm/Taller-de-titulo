/**
 * Estado por cámara para `GET /cameras/status`: reglas puras (sin E/S) que
 * combinan lo que SI sabe el backend (BD, MediaMTX, manager LPR).
 *
 * Límite conocido: en producción MediaMTX conecta bajo demanda
 * (`sourceOnDemand: yes`), así que `ready` es `true` solo mientras alguien
 * mira. Es evidencia POSITIVA; `ready: false` nunca prueba que la cámara no
 * envíe video, y por eso nunca produce por sí solo un estado de falla.
 */

export type CameraState =
  | 'working'
  | 'degraded'
  | 'idle'
  | 'unregistered'
  | 'disabled';

/** Estado de una función de análisis (patentes o Guardián) en el sistema. */
export type SystemFunctionStatus = 'ok' | 'degraded' | 'down' | 'disabled';

export type VideoSystemStatus = 'ok' | 'down';

/** Estado del manager LPR visto desde el backend. */
export type ManagerState = 'ok' | 'down' | 'disabled';

/**
 * Valor de `worker` cuando el manager SI respondió pero la cámara no tiene
 * worker registrado para esa función.
 */
export const WORKER_MISSING = 'missing';

const HEALTHY_WORKER_STATUSES: ReadonlySet<string> = new Set([
  'running',
  'starting',
  'pending',
]);

const UNHEALTHY_WORKER_STATUSES: ReadonlySet<string> = new Set([
  WORKER_MISSING,
  'restarting',
  'failed',
  'stopped',
  'stopping',
]);

/**
 * Una función de análisis de una cámara. `worker` es el estado del worker en
 * el manager (`running`, `starting`, `pending`, `restarting`, `failed`,
 * `stopped`, `stopping`), `'missing'` si el manager respondió y no hay worker,
 * o `null` si no aplica (función apagada) o no se pudo consultar al manager.
 */
export interface FunctionReport {
  enabled: boolean;
  worker: string | null;
}

export type WorkerVerdict = 'healthy' | 'unhealthy' | 'unknown';

/** `unknown` = sin dato (manager caído o estado desconocido): no cuenta como falla. */
export function judgeWorker(worker: string | null): WorkerVerdict {
  if (worker === null) return 'unknown';
  if (HEALTHY_WORKER_STATUSES.has(worker)) return 'healthy';
  if (UNHEALTHY_WORKER_STATUSES.has(worker)) return 'unhealthy';
  return 'unknown';
}

export interface CameraStateInput {
  active: boolean;
  /**
   * `true` solo cuando `CAMERAS_REGISTER_IN_MEDIAMTX` está activo: si el
   * backend no registra cámaras en MediaMTX, `registeredInMediamtx` no
   * significa nada y "sin registrar" no aplica.
   */
  registrationTracked: boolean;
  registeredInMediamtx: boolean;
  /** `ready` del path en MediaMTX, o `null` si no se pudo consultar. */
  ready: boolean | null;
  plates: FunctionReport;
  guardian: FunctionReport;
}

/**
 * Reglas, en orden de precedencia:
 *  1. `disabled`: la cámara no está activa.
 *  2. `unregistered`: activa, el registro en MediaMTX se rastrea y no está
 *     registrada.
 *  3. `degraded`: alguna función ENCENDIDA tiene su worker en
 *     `restarting|failed|stopped|stopping` o sin worker (`missing`) mientras
 *     el manager sí responde. Con el manager caído (`worker: null`) no se
 *     marca degradada: se informa en `system`, no por cámara.
 *  4. `working`: hay al menos una función encendida y TODAS las encendidas
 *     están en `running|starting|pending`; o bien `ready === true` (alguien
 *     está mirando y llega video).
 *  5. `idle`: el resto (solo video, nadie mirando).
 */
export function deriveCameraState(input: CameraStateInput): CameraState {
  if (!input.active) return 'disabled';
  if (input.registrationTracked && !input.registeredInMediamtx) {
    return 'unregistered';
  }
  const enabled = [input.plates, input.guardian].filter(
    (report) => report.enabled,
  );
  if (enabled.some((report) => judgeWorker(report.worker) === 'unhealthy')) {
    return 'degraded';
  }
  if (
    enabled.length > 0 &&
    enabled.every((report) => judgeWorker(report.worker) === 'healthy')
  ) {
    return 'working';
  }
  if (input.ready === true) return 'working';
  return 'idle';
}

export interface FunctionSummary {
  status: SystemFunctionStatus;
  /** Cámaras activas con la función encendida cuyo worker no corre. */
  stopped: number;
}

/**
 * Resumen de una función para todo el alcance del actor.
 *  - Manager sin configurar -> `disabled`; caído -> `down` (no se sabe cuántas
 *    cámaras fallan: `stopped: 0`).
 *  - Manager sano: sin cámaras activas con la función encendida -> `disabled`;
 *    ninguna con worker caído -> `ok`; todas -> `down`; algunas -> `degraded`.
 * Solo cuentan las cámaras ACTIVAS (una desactivada no debe analizarse).
 */
export function summarizeFunction(
  manager: ManagerState,
  reports: readonly FunctionReport[],
): FunctionSummary {
  if (manager === 'disabled') return { status: 'disabled', stopped: 0 };
  if (manager === 'down') return { status: 'down', stopped: 0 };
  const enabled = reports.filter((report) => report.enabled);
  if (enabled.length === 0) return { status: 'disabled', stopped: 0 };
  const stopped = enabled.filter(
    (report) => judgeWorker(report.worker) === 'unhealthy',
  ).length;
  if (stopped === 0) return { status: 'ok', stopped };
  return { status: stopped === enabled.length ? 'down' : 'degraded', stopped };
}
