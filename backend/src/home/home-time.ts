import { startOfZonedDay } from '../dashboard/metrics/metrics-time';

const HOUR_MS = 60 * 60 * 1000;

/**
 * Límites de día del condominio (horario de Chile, igual que Métricas). La
 * aritmética parte siempre de medianoches reales de la zona, así un cambio de
 * hora no corre el día.
 */
export interface DayBounds {
  todayStart: Date;
  tomorrowStart: Date;
  yesterdayStart: Date;
  /** Hasta la misma hora local de ayer (nunca pasa de la medianoche de hoy). */
  yesterdaySameTime: Date;
  /** Medianoche del día más antiguo de la ventana de 7 días (hoy incluido). */
  weekStart: Date;
}

export function dayBoundsOf(now: Date): DayBounds {
  const todayStart = startOfZonedDay(now);
  const tomorrowStart = startOfZonedDay(
    new Date(todayStart.getTime() + 36 * HOUR_MS),
  );
  const previousDay = (start: Date): Date =>
    startOfZonedDay(new Date(start.getTime() - 1));
  const yesterdayStart = previousDay(todayStart);
  const elapsed = now.getTime() - todayStart.getTime();
  const yesterdaySameTime = new Date(
    Math.min(yesterdayStart.getTime() + elapsed, todayStart.getTime()),
  );
  let weekStart = todayStart;
  for (let day = 0; day < 6; day += 1) {
    weekStart = previousDay(weekStart);
  }
  return {
    todayStart,
    tomorrowStart,
    yesterdayStart,
    yesterdaySameTime,
    weekStart,
  };
}
