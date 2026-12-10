import { zonedDay } from '../dashboard/metrics/metrics-time';
import { dayBoundsOf } from './home-time';

describe('dayBoundsOf', () => {
  it('hoy parte de la medianoche de Chile y ayer, a la misma hora local', () => {
    // 9 dic 2026 12:30 -03:00 = 15:30Z
    const now = new Date('2026-12-09T15:30:00Z');

    const bounds = dayBoundsOf(now);

    expect(bounds.todayStart.toISOString()).toBe('2026-12-09T03:00:00.000Z');
    expect(bounds.tomorrowStart.toISOString()).toBe('2026-12-10T03:00:00.000Z');
    expect(bounds.yesterdayStart.toISOString()).toBe(
      '2026-12-08T03:00:00.000Z',
    );
    expect(bounds.yesterdaySameTime.toISOString()).toBe(
      '2026-12-08T15:30:00.000Z',
    );
  });

  it('la ventana de 7 días empieza 6 días antes de hoy (hoy incluido)', () => {
    const bounds = dayBoundsOf(new Date('2026-12-09T15:30:00Z'));

    expect(zonedDay(bounds.weekStart)).toBe('2026-12-03');
    expect(bounds.weekStart.toISOString()).toBe('2026-12-03T03:00:00.000Z');
  });

  it('justo después de medianoche, ayer a la misma hora es casi su medianoche', () => {
    const bounds = dayBoundsOf(new Date('2026-12-09T03:05:00Z'));

    expect(bounds.yesterdaySameTime.toISOString()).toBe(
      '2026-12-08T03:05:00.000Z',
    );
  });

  it('un cambio de hora no mueve los días (el día de 25 h no pasa de la medianoche de hoy)', () => {
    // Chile retrasa el reloj la noche del 4 abr 2027: el 4 dura 25 h.
    const now = new Date('2027-04-05T14:00:00Z'); // 5 abr 10:00 -04:00
    const bounds = dayBoundsOf(now);

    expect(zonedDay(bounds.todayStart)).toBe('2027-04-05');
    expect(zonedDay(bounds.yesterdayStart)).toBe('2027-04-04');
    expect(bounds.yesterdaySameTime.getTime()).toBeLessThanOrEqual(
      bounds.todayStart.getTime(),
    );
    expect(zonedDay(bounds.weekStart)).toBe('2027-03-30');
  });
});
