import type { MetaTimingDto } from './dto/create-plate-detection.dto';

/**
 * Instantes del camino de apertura AUTOMÁTICA por patente que van a columnas
 * de `access_attempts` (`contracts/metrics-lpr.json` -> `gateResponse`).
 * Todo `null` = sin timing (worker anterior o datos no creíbles): el intento
 * no entra a la métrica, pero su decisión no cambia en nada.
 */
export interface AttemptTiming {
  vehicleFirstSeenAt: Date | null;
  wokeAt: Date | null;
  firstPlateReadAt: Date | null;
  crossedAt: Date | null;
  emittedAt: Date | null;
}

export const NO_TIMING: AttemptTiming = Object.freeze({
  vehicleFirstSeenAt: null,
  wokeAt: null,
  firstPlateReadAt: null,
  crossedAt: null,
  emittedAt: null,
});

/** Cuánto antes de la emisión puede estar un instante del vehículo (un vehículo no espera más en la zona). */
export const TIMING_MAX_AGE_MS = 10 * 60 * 1000;

function inRange(value: number, emitted: number): boolean {
  return value >= emitted - TIMING_MAX_AGE_MS && value <= emitted;
}

/**
 * Valida `meta.timing` contra el instante de emisión (`detectionTimestamp`) y
 * devuelve las columnas. El worker garantiza
 * `firstSeenAt <= firstPlateReadAt <= detectionTimestamp` y
 * `firstSeenAt <= crossedAt <= detectionTimestamp`; aquí se exige igual: un
 * dato que no lo cumple se descarta (la cadena entera si es la base, solo el
 * campo si es opcional). NUNCA lanza ni rechaza la lectura.
 */
export function attemptTimingOf(
  timing: MetaTimingDto | undefined,
  detectionTimestamp: number | null | undefined,
): AttemptTiming {
  if (
    !timing ||
    typeof detectionTimestamp !== 'number' ||
    !Number.isFinite(detectionTimestamp)
  ) {
    return NO_TIMING;
  }
  const emitted = detectionTimestamp;
  const { firstSeenAt, firstPlateReadAt } = timing;
  if (
    !inRange(firstSeenAt, emitted) ||
    !inRange(firstPlateReadAt, emitted) ||
    firstSeenAt > firstPlateReadAt
  ) {
    return NO_TIMING;
  }
  const crossedAt =
    timing.crossedAt !== undefined &&
    inRange(timing.crossedAt, emitted) &&
    timing.crossedAt >= firstSeenAt
      ? timing.crossedAt
      : null;
  // El despertar puede ser un poco anterior a la aparición (catch-up del anillo)
  // pero nunca posterior a la emisión.
  const wokeAt =
    timing.wokeAt !== undefined && inRange(timing.wokeAt, emitted)
      ? timing.wokeAt
      : null;
  return {
    vehicleFirstSeenAt: new Date(firstSeenAt),
    wokeAt: wokeAt === null ? null : new Date(wokeAt),
    firstPlateReadAt: new Date(firstPlateReadAt),
    crossedAt: crossedAt === null ? null : new Date(crossedAt),
    emittedAt: new Date(emitted),
  };
}
