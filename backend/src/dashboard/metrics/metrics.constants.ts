/**
 * Zona horaria en la que se agrupan y se muestran las métricas (día, hora y
 * "hoy"). Vigilia opera en condominios de Chile: un día de métricas es un día
 * calendario de Chile, no de UTC ni de la zona del proceso o de la sesión de
 * Postgres. Única definición (el cron de retención usa el mismo valor).
 */
export const METRICS_TIME_ZONE = 'America/Santiago';

/** Meta de tiempo de respuesta: una pasada cumple si se decidió en ≤ 5 s. */
export const RESPONSE_TARGET_MS = 5000;

/** Porcentaje de pasadas que deben cumplir la meta. */
export const RESPONSE_TARGET_RATE = 95;

/** Rango máximo que acepta el endpoint de métricas. */
export const METRICS_MAX_RANGE_DAYS = 90;

/** Tope duro de filas de la exportación (`response-time/detailed`). */
export const METRICS_EXPORT_MAX_ROWS = 5000;

/**
 * Límites de los tramos del histograma de tiempos (ms). Cada tramo incluye su
 * límite inferior y excluye el superior, salvo `3to5`, que incluye los 5000 ms
 * de la meta (así `lt1 + 1to2 + 2to3 + 3to5` es exactamente "dentro de la meta").
 */
export const RESPONSE_BUCKET_KEYS = [
  'lt1',
  '1to2',
  '2to3',
  '3to5',
  'gt5',
] as const;

/** Meta de tesis: % de vehículos contados cuya patente se leyó, en la franja diurna. */
export const PLATE_READ_TARGET_RATE = 80;

/**
 * Meta de la respuesta de apertura (`gateResponse`): desde que el vehículo
 * aparece hasta que el ESP32 confirma el pulso. Misma meta y mismo
 * porcentaje que la decisión del sistema (`response`).
 */
export const GATE_RESPONSE_TARGET_MS = RESPONSE_TARGET_MS;
export const GATE_RESPONSE_TARGET_RATE = RESPONSE_TARGET_RATE;

/**
 * Tramos de la respuesta de apertura, en orden (nombres estables del
 * contrato `contracts/metrics-lpr.json`).
 */
export const GATE_STAGE_KEYS = [
  'appear_to_first_read',
  'first_read_to_emit',
  'emit_to_decision',
  'decision_to_order',
  'order_to_confirm',
] as const;

/** Total desde la aparición hasta la confirmación del relé. */
export const GATE_TOTAL_KEY = 'appear_to_confirm';
