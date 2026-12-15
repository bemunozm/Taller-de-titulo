import {
  judgeWorker,
  type SystemFunctionStatus,
} from '../cameras/camera-status';
import type {
  CameraStatusEntry,
  CamerasStatusResponse,
} from '../cameras/camera-status.service';
import type { AccessPointStatus } from '../hub/access-point-status.service';
import type { IntercomConnection } from '../hub/access-point-status.service';
import type { GateSafetyStatus } from '../gate-safety/gate-safety.types';
import type { Health, SystemStatus } from './home.types';

/** Lo que se lee de las fuentes del sistema para armar `system` y `attention`. */
export interface SystemInputs {
  status: CamerasStatusResponse;
  accessPoints: AccessPointStatus[];
  passage: GateSafetyStatus;
  intercom: IntercomConnection | null;
  /** Última sesión del citófono (cuándo empezó), `null` sin llamadas. */
  lastCallAt: Date | null;
}

/** Cámaras activas (las desactivadas no se analizan ni cuentan como falla). */
export function activeCameras(
  status: CamerasStatusResponse,
): CameraStatusEntry[] {
  return status.cameras.filter((camera) => camera.state !== 'disabled');
}

function healthOfFunction(
  status: SystemFunctionStatus,
  enabled: number,
): Health {
  if (enabled === 0) return 'unknown';
  switch (status) {
    case 'ok':
      return 'ok';
    case 'degraded':
      return 'degraded';
    case 'down':
      return 'down';
    default:
      return 'unknown';
  }
}

/** Cámaras activas con la función encendida, y cuántas tienen su worker sano. */
export function functionCounts(
  cameras: CameraStatusEntry[],
  pick: (camera: CameraStatusEntry) => CameraStatusEntry['plates'],
): { enabled: number; healthy: number } {
  const enabled = cameras.filter((camera) => pick(camera).enabled);
  return {
    enabled: enabled.length,
    healthy: enabled.filter(
      (camera) => judgeWorker(pick(camera).worker) === 'healthy',
    ).length,
  };
}

/**
 * Estado del sistema para Inicio. Todo sale de lo que el backend sabe de forma
 * fiable: "video" combina MediaMTX (caído o no) con cámaras sin registrar
 * (`unregistered`: la única evidencia de video que no depende de que alguien
 * esté mirando); `ready: false` nunca se trata como falla (MediaMTX conecta
 * bajo demanda).
 */
export function buildSystemStatus(inputs: SystemInputs): SystemStatus {
  const { status } = inputs;
  const cameras = activeCameras(status);
  const unregistered = cameras.filter(
    (camera) => camera.state === 'unregistered',
  ).length;
  const total = cameras.length;

  let videoHealth: Health = 'ok';
  if (status.system.video === 'down') videoHealth = 'down';
  else if (total === 0) videoHealth = 'unknown';
  else if (unregistered > 0) videoHealth = 'degraded';

  const plates = functionCounts(cameras, (camera) => camera.plates);
  const guardian = functionCounts(cameras, (camera) => camera.guardian);

  return {
    video: { health: videoHealth, registered: total - unregistered, total },
    plates: {
      health: healthOfFunction(status.system.plates, plates.enabled),
      reading: plates.healthy,
      enabled: plates.enabled,
    },
    guardian: {
      health: healthOfFunction(status.system.guardian, guardian.enabled),
      watching: guardian.healthy,
      enabled: guardian.enabled,
    },
    accessPoints: inputs.accessPoints.map((point) => ({
      id: point.id,
      name: point.name,
      kind: point.kind,
      connected: point.connected,
      since: point.since,
    })),
    passage: inputs.passage,
    intercom: inputs.intercom
      ? {
          connected: inputs.intercom.connected,
          lastCallAt: inputs.lastCallAt
            ? inputs.lastCallAt.toISOString()
            : null,
        }
      : null,
  };
}
