/**
 * Dirección de una pasada y prioridad de la fuente que la midió (plan E5).
 * Lógica pura: sin Nest ni TypeORM.
 */

export const PASSAGE_DIRECTIONS = ['entry', 'exit', 'unknown'] as const;
export type PassageDirection = (typeof PASSAGE_DIRECTIONS)[number];

/**
 * Prioridad (mayor = más confiable): lo MEDIDO gana a lo SUPUESTO.
 * `line` (cruce de línea sobre la trayectoria) > `motion` (desplazamiento
 * medido) > `camera` (dirección fija de la cámara: una suposición, respaldo
 * cuando no hay medición) > `width` (tendencia del ancho) > `none`. Una
 * cámara de entrada fija con línea que ve un auto saliendo manda con la línea.
 */
export const PASSAGE_DIRECTION_SOURCES = [
  'camera',
  'line',
  'motion',
  'width',
  'none',
] as const;
export type PassageDirectionSource = (typeof PASSAGE_DIRECTION_SOURCES)[number];

const SOURCE_PRIORITY: Record<PassageDirectionSource, number> = {
  line: 4,
  motion: 3,
  camera: 2,
  width: 1,
  none: 0,
};

/** Mayor número = fuente más confiable. */
export function sourcePriority(source: PassageDirectionSource): number {
  return SOURCE_PRIORITY[source];
}

/**
 * Única fuente cuya dirección puede partir una pasada abierta en dos: el
 * cruce de línea (medido sobre la trayectoria del vehículo). `camera` es una
 * dirección FIJA de la cámara: en un portón con una cámara de entrada y otra
 * de salida, el auto que entra y es visto por la de salida no es una segunda
 * pasada.
 */
export function canSplitPassage(source: PassageDirectionSource): boolean {
  return source === 'line';
}

export interface DirectionReading {
  direction: PassageDirection;
  source: PassageDirectionSource;
}

/**
 * Dirección que informa una lectura entrante. Sin `direction_source` (worker
 * anterior) una dirección conocida se trata como la fuente más débil
 * (`width`), nunca como de alta prioridad; una dirección desconocida es
 * siempre `none`.
 */
export function readDirection(
  direction: PassageDirection | null | undefined,
  source: PassageDirectionSource | null | undefined,
): DirectionReading {
  if (direction !== 'entry' && direction !== 'exit') {
    return { direction: 'unknown', source: 'none' };
  }
  const effective: PassageDirectionSource =
    source === undefined || source === null || source === 'none'
      ? 'width'
      : source;
  return { direction, source: effective };
}

function isKnown(direction: PassageDirection): boolean {
  return direction === 'entry' || direction === 'exit';
}

/**
 * ¿La lectura entrante abre una pasada NUEVA aunque haya una abierta en la
 * ventana? Solo si ambas direcciones son conocidas y opuestas, las DOS fuentes
 * son `line` y pasó al menos `minReverseMs` desde el inicio de la pasada
 * abierta (el auto que entra y sale enseguida; un cruce espurio de línea en
 * los primeros segundos no abre dos veces). Si la pasada abierta solo tiene
 * una dirección débil (`camera`, `motion`, `width`), la lectura no la
 * contradice: la corrige (ver `shouldUpgradeDirection`).
 */
export function startsNewPassage(
  passage: DirectionReading,
  incoming: DirectionReading,
  passageAgeMs: number,
  minReverseMs: number,
): boolean {
  return (
    isKnown(passage.direction) &&
    isKnown(incoming.direction) &&
    passage.direction !== incoming.direction &&
    canSplitPassage(passage.source) &&
    canSplitPassage(incoming.source) &&
    passageAgeMs >= minReverseMs
  );
}

/** Lo que de la configuración de la cámara permite validar la fuente declarada. */
export interface CameraDirectionConfig {
  direction?: unknown;
  directionLine?: unknown;
}

/**
 * Validación de la fuente EN EL SERVIDOR (el worker declara `direction_source`
 * pero no es de confianza): `camera` solo vale si la cámara tiene configurada
 * esa misma dirección fija (`entry`/`exit`); `line` solo si la cámara tiene
 * `directionLine`. Si no, baja a `width` (la más débil con dirección), de
 * modo que nunca parta una pasada ni gane prioridad.
 */
export function verifyReadingSource(
  reading: DirectionReading,
  config: CameraDirectionConfig | null | undefined,
): DirectionReading {
  if (reading.direction === 'unknown') {
    return { direction: 'unknown', source: 'none' };
  }
  if (reading.source === 'camera') {
    const fixed = config?.direction;
    return fixed === reading.direction
      ? reading
      : { direction: reading.direction, source: 'width' };
  }
  if (reading.source === 'line') {
    const line = config?.directionLine;
    return typeof line === 'object' && line !== null
      ? reading
      : { direction: reading.direction, source: 'width' };
  }
  return reading;
}

/** ¿La lectura entrante mejora la dirección de la pasada (fuente de mayor prioridad)? */
export function shouldUpgradeDirection(
  passage: DirectionReading,
  incoming: DirectionReading,
): boolean {
  return (
    isKnown(incoming.direction) &&
    sourcePriority(incoming.source) > sourcePriority(passage.source)
  );
}

/** Sentido fijo con el que una cámara de ACCESO solo abre (`entry`/`exit`). */
export type FixedAccessDirection = 'entry' | 'exit';

/**
 * Motivo (visible en la trazabilidad) de que una cámara de acceso con sentido
 * fijo no decida un vehículo que va en el sentido contrario.
 */
export function directionMismatchReason(fixed: FixedAccessDirection): string {
  return fixed === 'exit'
    ? 'Cámara de salida: el vehículo venía entrando - solo se registra, no se evalúa acceso'
    : 'Cámara de entrada: el vehículo venía saliendo - solo se registra, no se evalúa acceso';
}

/** Motivo (visible en la trazabilidad) cuando falta el cruce de línea exigido. */
export const LINE_CROSSING_REQUIRED_REASON =
  'Cámara configurada para emitir solo al cruzar la línea: la lectura no trae un cruce de línea verificado - solo se registra, no se evalúa acceso';

/** Motivo cuando el cruce de línea fue en sentido contrario al configurado. */
export function lineCrossingDirectionReason(
  configured: FixedAccessDirection,
): string {
  return configured === 'entry'
    ? 'Cámara configurada para emitir al cruzar la línea en entrada: el cruce fue de salida - solo se registra, no se evalúa acceso'
    : 'Cámara configurada para emitir al cruzar la línea en salida: el cruce fue de entrada - solo se registra, no se evalúa acceso';
}

/**
 * Resguardo de una cámara con `emitOn: 'lineCrossing'` (defensa ante un worker
 * desactualizado que emita sin exigir el cruce): una lectura solo puede decidir
 * acceso si su fuente EFECTIVA (ya pasada por `verifyReadingSource`) es `line`
 * y el sentido del cruce coincide con el configurado (`entry`/`exit`; `both` o
 * ausente acepta cualquiera). Devuelve el motivo para no abrir, o `null`.
 */
export function lineCrossingBlockReason(
  configuredDirection: unknown,
  reading: DirectionReading,
): string | null {
  if (reading.source !== 'line' || !isKnown(reading.direction)) {
    return LINE_CROSSING_REQUIRED_REASON;
  }
  if (
    (configuredDirection === 'entry' || configuredDirection === 'exit') &&
    reading.direction !== configuredDirection
  ) {
    return lineCrossingDirectionReason(configuredDirection);
  }
  return null;
}

/**
 * ¿Una cámara de acceso con sentido fijo NO debe decidir esta lectura porque
 * la pasada ya va en el sentido contrario?
 *
 * Bloquea solo si la dirección de la pasada es conocida, opuesta a la fija y
 * viene de una fuente de al menos la prioridad de `camera` (`line`, `motion`
 * o `camera`). `width` (tendencia del ancho, la más débil y la que se asigna a
 * workers sin `direction_source`) no bloquea: es demasiado ruidosa para negar
 * una salida real. Quien la llama le pasa SOLO la mejor lectura de las OTRAS
 * cámaras: la medición de la propia cámara nunca la bloquea.
 */
export function contradictsFixedDirection(
  fixed: FixedAccessDirection | null,
  passage: DirectionReading,
): boolean {
  return (
    fixed !== null &&
    isKnown(passage.direction) &&
    passage.direction !== fixed &&
    sourcePriority(passage.source) >= sourcePriority('camera')
  );
}

/** `method` de un intento cuyo método sigue la dirección de la pasada. */
export function methodForDirection(
  direction: PassageDirection,
  unknownMethod: string,
): string {
  if (direction === 'exit') return 'Patente - Salida';
  if (direction === 'entry') return 'Patente - Entrada';
  return unknownMethod;
}
