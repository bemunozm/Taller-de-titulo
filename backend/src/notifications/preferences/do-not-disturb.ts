/**
 * "No molestar": ¿la hora actual cae dentro del horario silenciado del
 * usuario? Siempre en horario de Chile (`America/Santiago`, con su cambio de
 * hora de verano), no en la hora del servidor.
 */

export const NOTIFICATIONS_TIME_ZONE = 'America/Santiago';

/** `HH:mm` de 24 horas. */
export const CLOCK_TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

export interface DoNotDisturbWindow {
  enabled: boolean;
  /** `HH:mm`, hora de Chile. */
  from: string;
  /** `HH:mm`, hora de Chile; si es menor que `from` el tramo cruza la medianoche. */
  to: string;
}

const clockFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: NOTIFICATIONS_TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** Minutos desde la medianoche, en horario de Chile, de un instante. */
export function minutesSinceMidnightInChile(instant: Date): number {
  const parts = clockFormatter.formatToParts(instant);
  const hour = Number(parts.find((part) => part.type === 'hour')?.value ?? '0');
  const minute = Number(
    parts.find((part) => part.type === 'minute')?.value ?? '0',
  );
  return hour * 60 + minute;
}

/** Minutos desde la medianoche de un `HH:mm` válido; `null` si no lo es. */
export function parseClockTime(value: string): number | null {
  const match = CLOCK_TIME_PATTERN.exec(value);
  if (!match) {
    return null;
  }
  return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * `true` si `now` cae dentro del horario silenciado. El tramo es
 * `[from, to)`: a la hora `to` ya no se silencia. `from === to` o un horario
 * mal formado no silencian nada (el DTO ya los rechaza; esto es defensa).
 */
export function isWithinDoNotDisturb(
  window: DoNotDisturbWindow,
  now: Date,
): boolean {
  if (!window.enabled) {
    return false;
  }
  const from = parseClockTime(window.from);
  const to = parseClockTime(window.to);
  if (from === null || to === null || from === to) {
    return false;
  }
  const current = minutesSinceMidnightInChile(now);
  return from < to
    ? current >= from && current < to
    : current >= from || current < to;
}
