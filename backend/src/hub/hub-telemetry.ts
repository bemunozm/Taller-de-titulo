/**
 * Telemetría que el firmware ESP32 manda en cada `hub:heartbeat` (cada 60 s).
 * En un equipo sellado es la única forma de ver fugas de memoria, bucles de
 * reinicio o la versión tras un OTA. Todo llega de un dispositivo: cada campo
 * se valida por tipo y rango y lo desconocido o fuera de rango se ignora.
 */
/** Valores que emite el firmware (gate::configStorageName): ok, legacy_table (tabla de particiones antigua) y error. */
export const CFG_STORAGE_VALUES = ['ok', 'legacy_table', 'error'] as const;
export type CfgStorage = (typeof CFG_STORAGE_VALUES)[number];

/** De dónde cargó el módulo su aprovisionamiento (`gate::configSourceName`): la zona propia (`cfg`) o la que el core puede borrar (`legacy`). */
export const CFG_SOURCE_VALUES = ['cfg', 'legacy'] as const;
export type CfgSource = (typeof CFG_SOURCE_VALUES)[number];

export interface HubTelemetry {
  firmwareVersion?: string;
  /** Versión mínima que el módulo acepta instalar (anti-rollback). */
  versionFloor?: string;
  /** Tamaño del slot OTA, en bytes. */
  otaSlotBytes?: number;
  /** Estado del almacenamiento de credenciales del módulo. */
  cfgStorage?: CfgStorage;
  /** Origen de las credenciales cargadas en este arranque. */
  cfgSource?: CfgSource;
  /** Copias completas de las credenciales tras la reparación de arranque (0, 1 o 2). */
  cfgCopies?: number;
  /** Mínimo de stack libre observado, en bytes. */
  minStackFree?: number;
  freeHeap?: number;
  minFreeHeap?: number;
  maxAllocHeap?: number;
  rssi?: number;
  resetReason?: string;
  timeSynced?: boolean;
  cryptoSelfTest?: boolean;
  /** Milisegundos desde el arranque. */
  uptime?: number;
  /** Cuándo la recibió el backend (epoch ms). */
  receivedAt: number;
}

const MAX_HEAP_BYTES = 16 * 1024 * 1024;
const MAX_UPTIME_MS = 10 * 365 * 24 * 3_600_000;
const MAX_SLOT_BYTES = 64 * 1024 * 1024;
const MAX_STACK_BYTES = 1024 * 1024;
const SEMVER_PATTERN = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;
const VERSION_PATTERN = /^[0-9A-Za-z.+-]{1,32}$/;
const RESET_REASON_PATTERN = /^[0-9A-Za-z_ .-]{1,32}$/;

function field(source: unknown, key: string): unknown {
  return typeof source === 'object' && source !== null
    ? (source as Record<string, unknown>)[key]
    : undefined;
}

function intInRange(
  value: unknown,
  min: number,
  max: number,
): number | undefined {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
    ? value
    : undefined;
}

function patterned(value: unknown, pattern: RegExp): string | undefined {
  return typeof value === 'string' && pattern.test(value) ? value : undefined;
}

function oneOf<T extends string>(
  value: unknown,
  allowed: readonly T[],
): T | undefined {
  return typeof value === 'string'
    ? allowed.find((item) => item === value)
    : undefined;
}

function bool(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

/** Telemetría válida de un body de heartbeat (campos inválidos o ausentes: `undefined`). */
export function parseHubTelemetry(
  data: unknown,
  receivedAt: number = Date.now(),
): HubTelemetry {
  return {
    firmwareVersion: patterned(field(data, 'firmwareVersion'), VERSION_PATTERN),
    cfgSource: oneOf(field(data, 'cfgSource'), CFG_SOURCE_VALUES),
    cfgCopies: intInRange(field(data, 'cfgCopies'), 0, 2),
    cfgStorage: oneOf(field(data, 'cfgStorage'), CFG_STORAGE_VALUES),
    versionFloor: patterned(field(data, 'versionFloor'), SEMVER_PATTERN),
    otaSlotBytes: intInRange(field(data, 'otaSlotBytes'), 0, MAX_SLOT_BYTES),
    minStackFree: intInRange(field(data, 'minStackFree'), 0, MAX_STACK_BYTES),
    freeHeap: intInRange(field(data, 'freeHeap'), 0, MAX_HEAP_BYTES),
    minFreeHeap: intInRange(field(data, 'minFreeHeap'), 0, MAX_HEAP_BYTES),
    maxAllocHeap: intInRange(field(data, 'maxAllocHeap'), 0, MAX_HEAP_BYTES),
    rssi: intInRange(field(data, 'rssi'), -127, 0),
    resetReason: patterned(field(data, 'resetReason'), RESET_REASON_PATTERN),
    timeSynced: bool(field(data, 'timeSynced')),
    cryptoSelfTest: bool(field(data, 'cryptoSelfTest')),
    uptime: intInRange(field(data, 'uptime'), 0, MAX_UPTIME_MS),
    receivedAt,
  };
}
