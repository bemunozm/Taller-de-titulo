import { BadRequestException } from '@nestjs/common';
import { METRICS_MAX_RANGE_DAYS, METRICS_TIME_ZONE } from './metrics.constants';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface ParsedMetricsRange {
  from: Date;
  to: Date;
}

/**
 * Valida el rango de las métricas (ya con formato ISO validado por el DTO):
 * `to` posterior a `from` y a lo más 90 días. 400 con mensaje en español.
 */
export function parseMetricsRange(
  from: string,
  to: string,
): ParsedMetricsRange {
  const fromDate = new Date(from);
  const toDate = new Date(to);
  if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime())) {
    throw new BadRequestException(
      'Las fechas deben ser ISO 8601 con hora y zona',
    );
  }
  if (toDate.getTime() <= fromDate.getTime()) {
    throw new BadRequestException(
      'La fecha final debe ser posterior a la fecha inicial',
    );
  }
  if (toDate.getTime() - fromDate.getTime() > METRICS_MAX_RANGE_DAYS * DAY_MS) {
    throw new BadRequestException(
      `El rango no puede superar los ${METRICS_MAX_RANGE_DAYS} días`,
    );
  }
  return { from: fromDate, to: toDate };
}

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function zonedParts(instant: Date, timeZone: string): ZonedParts {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = formatterFor(timeZone);
    formatters.set(timeZone, formatter);
  }
  const values: Record<string, number> = {};
  for (const part of formatter.formatToParts(instant)) {
    if (part.type !== 'literal') {
      values[part.type] = Number(part.value);
    }
  }
  return {
    year: values.year ?? 0,
    month: values.month ?? 0,
    day: values.day ?? 0,
    hour: values.hour ?? 0,
    minute: values.minute ?? 0,
    second: values.second ?? 0,
  };
}

function pad(value: number, length: number): string {
  return String(value).padStart(length, '0');
}

/** Día calendario (`YYYY-MM-DD`) de un instante en la zona dada. */
export function zonedDay(
  instant: Date,
  timeZone: string = METRICS_TIME_ZONE,
): string {
  const { year, month, day } = zonedParts(instant, timeZone);
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`;
}

/** Desfase (ms) de la zona respecto de UTC en ese instante (negativo al oeste). */
function zoneOffsetMs(instant: Date, timeZone: string): number {
  const p = zonedParts(instant, timeZone);
  const asUtc = Date.UTC(
    p.year,
    p.month - 1,
    p.day,
    p.hour,
    p.minute,
    p.second,
  );
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

/** Instante en que empieza el día calendario de `instant` en la zona dada. */
export function startOfZonedDay(
  instant: Date,
  timeZone: string = METRICS_TIME_ZONE,
): Date {
  const { year, month, day } = zonedParts(instant, timeZone);
  return zonedMidnight(year, month, day, timeZone);
}

/** Instante en que empieza el mes calendario de `instant` en la zona dada. */
export function startOfZonedMonth(
  instant: Date,
  timeZone: string = METRICS_TIME_ZONE,
): Date {
  const { year, month } = zonedParts(instant, timeZone);
  return zonedMidnight(year, month, 1, timeZone);
}

/** Medianoche (hora de la zona) del día calendario `year-month-day`, como instante. */
function zonedMidnight(
  year: number,
  month: number,
  day: number,
  timeZone: string,
): Date {
  const localMidnightAsUtc = Date.UTC(year, month - 1, day);
  // Dos pasadas: el desfase del día puede cambiar entre el instante de
  // referencia y la medianoche (cambio de hora).
  const firstGuess = new Date(
    localMidnightAsUtc - zoneOffsetMs(new Date(localMidnightAsUtc), timeZone),
  );
  return new Date(localMidnightAsUtc - zoneOffsetMs(firstGuess, timeZone));
}

/**
 * Todos los días calendario (`YYYY-MM-DD`) que toca el rango en la zona dada,
 * ambos extremos incluidos. Aritmética de calendario puro (sin horas), así que
 * un cambio de hora no duplica ni omite días.
 */
export function listZonedDays(
  from: Date,
  to: Date,
  timeZone: string = METRICS_TIME_ZONE,
): string[] {
  const first = zonedParts(from, timeZone);
  const last = zonedParts(to, timeZone);
  const cursor = Date.UTC(first.year, first.month - 1, first.day);
  const end = Date.UTC(last.year, last.month - 1, last.day);
  const days: string[] = [];
  for (let t = cursor; t <= end; t += DAY_MS) {
    const d = new Date(t);
    days.push(
      `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1, 2)}-${pad(d.getUTCDate(), 2)}`,
    );
  }
  return days;
}
