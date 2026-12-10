import { judgeWorker } from '../cameras/camera-status';
import { maskPlate } from '../common/privacy/pii-mask';
import { activeCameras, type SystemInputs } from './home-system';
import type { AttentionItem, AttentionKind } from './home.types';

/** Cuánto lleva caído un módulo antes de pedir atención (igual que el aviso `gate-module.offline`). */
export const ACCESS_POINT_OFFLINE_GRACE_MS = 3 * 60 * 1000;

/** Días que una cuenta invitada puede seguir sin activar antes de pedir atención. */
export const ACCOUNT_ACTIVATION_GRACE_DAYS = 3;

/** Tope de ítems por tipo cuando hay uno por cosa (intentos, visitas): los más antiguos primero. */
export const ATTENTION_ITEMS_PER_KIND = 10;

const SEVERITY: Readonly<Record<AttentionKind, AttentionItem['severity']>> = {
  'vehicle-pending': 'critical',
  'visit-awaiting': 'critical',
  'access-point-offline': 'critical',
  'passage-no-signal': 'warning',
  'camera-no-video': 'warning',
  'plates-stopped': 'warning',
  'guardian-stopped': 'warning',
  'intercom-offline': 'warning',
  'anomalies-open': 'warning',
  'accounts-not-activated': 'info',
  'units-without-family': 'info',
  'families-without-unit': 'info',
};

const SEVERITY_RANK: Readonly<Record<AttentionItem['severity'], number>> = {
  critical: 0,
  warning: 1,
  info: 2,
};

export interface PendingAttemptRow {
  id: string;
  createdAt: Date;
  expiresAt: Date | null;
  /** Patente leída (completa); se enmascara si el actor no puede verla. */
  plate: string | null;
}

export interface AwaitingVisitRow {
  id: string;
  createdAt: Date;
  visitorName: string | null;
  /** Identificador de la unidad destino (`Casa 22`), si se conoce. */
  unit: string | null;
}

export interface AttentionInputs {
  now: Date;
  /** Instante en que arrancó este proceso (el estado de los módulos vive en memoria). */
  processStartedAt: Date;
  /** `detections.read`: ver la patente completa; sin él, enmascarada. */
  canSeePlates: boolean;
  /** `visits.read`: ver el nombre del visitante. */
  canSeeVisitors: boolean;
  pendingAttempts: PendingAttemptRow[];
  awaitingVisits: AwaitingVisitRow[];
  system: SystemInputs;
  cameraNames: ReadonlyMap<string, string>;
  openAnomalies: { count: number; since: Date | null };
  inactiveAccounts: { count: number; since: Date | null };
  unitsWithoutFamily: number;
  familiesWithoutUnit: number;
}

function iso(date: Date | null): string | null {
  return date ? date.toISOString() : null;
}

/**
 * ¿Lleva caído lo bastante como para pedir atención? Con fecha de caída: más
 * de 3 minutos. Sin fecha (el proceso se reinició y aún no lo vio conectado):
 * solo cuando el proceso ya lleva esos 3 minutos arriba, para no avisar a los
 * pocos segundos de cada reinicio mientras los módulos se reconectan.
 */
function offlineLongEnough(
  since: string | null,
  now: Date,
  processStartedAt: Date,
): boolean {
  const reference = since ? new Date(since) : processStartedAt;
  return now.getTime() - reference.getTime() >= ACCESS_POINT_OFFLINE_GRACE_MS;
}

function item(
  kind: AttentionKind,
  fields: Omit<AttentionItem, 'kind' | 'severity'>,
): AttentionItem {
  return { kind, severity: SEVERITY[kind], ...fields };
}

/**
 * Lista "Requiere tu atención", ordenada por gravedad (crítico, aviso,
 * informativo) y, dentro de cada una, la más antigua primero (sin fecha al
 * final). El servidor entrega solo tipo y datos; el texto lo arma el frontend.
 *
 * Decisiones sobre datos que no son 100 % fiables (ver los docstrings de
 * `camera-status.ts`):
 *  - `camera-no-video` por cámara activa sin registrar en MediaMTX;
 *    `ready: false` nunca cuenta (MediaMTX conecta bajo demanda). Si MediaMTX
 *    mismo está caído: UN ítem sin `ref` con `count` = cámaras activas.
 *  - `plates-stopped` / `guardian-stopped` van por cámara cuando el manager
 *    responde; si el manager mismo está caído se emite UN ítem sin `ref`, con
 *    `count` = cámaras con la función encendida.
 */
export function buildAttention(inputs: AttentionInputs): AttentionItem[] {
  const { now, system } = inputs;
  const items: AttentionItem[] = [];

  for (const attempt of inputs.pendingAttempts.slice(
    0,
    ATTENTION_ITEMS_PER_KIND,
  )) {
    const plate = attempt.plate
      ? inputs.canSeePlates
        ? attempt.plate
        : maskPlate(attempt.plate)
      : undefined;
    items.push(
      item('vehicle-pending', {
        since: iso(attempt.createdAt),
        ref: attempt.id,
        ...(plate ? { label: plate } : {}),
        ...(attempt.expiresAt
          ? { expiresAt: attempt.expiresAt.toISOString() }
          : {}),
      }),
    );
  }

  for (const visit of inputs.awaitingVisits.slice(
    0,
    ATTENTION_ITEMS_PER_KIND,
  )) {
    items.push(
      item('visit-awaiting', {
        since: iso(visit.createdAt),
        ref: visit.id,
        ...(inputs.canSeeVisitors && visit.visitorName
          ? { label: visit.visitorName }
          : {}),
        ...(inputs.canSeeVisitors && visit.unit ? { unit: visit.unit } : {}),
      }),
    );
  }

  for (const point of system.accessPoints) {
    if (
      !point.connected &&
      offlineLongEnough(point.since, now, inputs.processStartedAt)
    ) {
      items.push(
        item('access-point-offline', {
          since: point.since,
          ref: point.id,
          label: point.name,
        }),
      );
    }
  }

  if (system.passage === 'no-signal') {
    items.push(item('passage-no-signal', { since: null }));
  }

  const cameras = activeCameras(system.status);
  const videoDown = system.status.system.video === 'down';
  if (videoDown && cameras.length > 0) {
    // MediaMTX caído: UN ítem para todas las cámaras (no uno por cámara).
    items.push(item('camera-no-video', { since: null, count: cameras.length }));
  }
  for (const camera of cameras) {
    if (!videoDown && camera.state === 'unregistered') {
      items.push(
        item('camera-no-video', {
          since: null,
          ref: camera.id,
          ...labelOf(inputs.cameraNames, camera.id),
        }),
      );
    }
  }
  items.push(
    ...functionStopped(
      'plates-stopped',
      cameras,
      (camera) => camera.plates,
      system.status.system.plates === 'down' &&
        system.status.system.platesStopped === 0,
      inputs.cameraNames,
    ),
    ...functionStopped(
      'guardian-stopped',
      cameras,
      (camera) => camera.guardian,
      system.status.system.guardian === 'down' &&
        system.status.system.guardianStopped === 0,
      inputs.cameraNames,
    ),
  );

  if (
    system.intercom &&
    !system.intercom.connected &&
    offlineLongEnough(system.intercom.since, now, inputs.processStartedAt)
  ) {
    items.push(item('intercom-offline', { since: system.intercom.since }));
  }

  if (inputs.openAnomalies.count > 0) {
    items.push(
      item('anomalies-open', {
        since: iso(inputs.openAnomalies.since),
        count: inputs.openAnomalies.count,
      }),
    );
  }
  if (inputs.inactiveAccounts.count > 0) {
    items.push(
      item('accounts-not-activated', {
        since: iso(inputs.inactiveAccounts.since),
        count: inputs.inactiveAccounts.count,
      }),
    );
  }
  if (inputs.unitsWithoutFamily > 0) {
    items.push(
      item('units-without-family', {
        since: null,
        count: inputs.unitsWithoutFamily,
      }),
    );
  }
  if (inputs.familiesWithoutUnit > 0) {
    items.push(
      item('families-without-unit', {
        since: null,
        count: inputs.familiesWithoutUnit,
      }),
    );
  }

  return sortAttention(items);
}

function labelOf(
  names: ReadonlyMap<string, string>,
  cameraId: string,
): { label?: string } {
  const name = names.get(cameraId);
  return name ? { label: name } : {};
}

function functionStopped(
  kind: 'plates-stopped' | 'guardian-stopped',
  cameras: ReturnType<typeof activeCameras>,
  pick: (camera: ReturnType<typeof activeCameras>[number]) => {
    enabled: boolean;
    worker: string | null;
  },
  managerDown: boolean,
  names: ReadonlyMap<string, string>,
): AttentionItem[] {
  const enabled = cameras.filter((camera) => pick(camera).enabled);
  if (managerDown) {
    return enabled.length > 0
      ? [item(kind, { since: null, count: enabled.length })]
      : [];
  }
  return enabled
    .filter((camera) => judgeWorker(pick(camera).worker) === 'unhealthy')
    .map((camera) =>
      item(kind, { since: null, ref: camera.id, ...labelOf(names, camera.id) }),
    );
}

/** Crítico, aviso, informativo; dentro de cada nivel la más antigua primero (sin fecha al final). */
export function sortAttention(items: AttentionItem[]): AttentionItem[] {
  return [...items].sort((a, b) => {
    const bySeverity = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (bySeverity !== 0) return bySeverity;
    if (a.since === b.since) return 0;
    if (a.since === null) return 1;
    if (b.since === null) return -1;
    return new Date(a.since).getTime() - new Date(b.since).getTime();
  });
}

/** Cámaras de las que hay que mostrar el nombre en la lista de atención. */
export function camerasNeedingNames(system: SystemInputs): string[] {
  return activeCameras(system.status)
    .filter(
      (camera) =>
        camera.state === 'unregistered' ||
        (camera.plates.enabled &&
          judgeWorker(camera.plates.worker) === 'unhealthy') ||
        (camera.guardian.enabled &&
          judgeWorker(camera.guardian.worker) === 'unhealthy'),
    )
    .map((camera) => camera.id);
}
