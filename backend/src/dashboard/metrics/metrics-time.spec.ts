import { BadRequestException } from '@nestjs/common';
import {
  listZonedDays,
  parseMetricsRange,
  startOfZonedDay,
  startOfZonedMonth,
  zonedDay,
} from './metrics-time';

describe('metrics-time', () => {
  describe('zonedDay', () => {
    it('un instante después de la medianoche UTC sigue siendo el día anterior en Chile', () => {
      // 2026-12-08 02:30Z = 7 dic 23:30 en Chile (UTC-3, horario de verano).
      expect(zonedDay(new Date('2026-12-08T02:30:00Z'))).toBe('2026-12-07');
      expect(zonedDay(new Date('2026-12-08T03:00:00Z'))).toBe('2026-12-08');
    });

    it('en invierno el desfase es UTC-4', () => {
      expect(zonedDay(new Date('2026-07-15T03:59:00Z'))).toBe('2026-07-14');
      expect(zonedDay(new Date('2026-07-15T04:00:00Z'))).toBe('2026-07-15');
    });
  });

  describe('startOfZonedDay', () => {
    it('medianoche de Chile en verano (UTC-3) e invierno (UTC-4)', () => {
      expect(
        startOfZonedDay(new Date('2026-12-08T22:56:00Z')).toISOString(),
      ).toBe('2026-12-08T03:00:00.000Z');
      expect(
        startOfZonedDay(new Date('2026-07-15T12:00:00Z')).toISOString(),
      ).toBe('2026-07-15T04:00:00.000Z');
    });

    it('a las 01:00Z de Chile todavía es el día anterior', () => {
      expect(
        startOfZonedDay(new Date('2026-12-08T01:00:00Z')).toISOString(),
      ).toBe('2026-12-07T03:00:00.000Z');
    });
  });

  describe('startOfZonedMonth', () => {
    it('1.º del mes a medianoche de Chile en verano (UTC-3) e invierno (UTC-4)', () => {
      expect(
        startOfZonedMonth(new Date('2026-12-08T22:56:00Z')).toISOString(),
      ).toBe('2026-12-01T03:00:00.000Z');
      expect(
        startOfZonedMonth(new Date('2026-07-15T12:00:00Z')).toISOString(),
      ).toBe('2026-07-01T04:00:00.000Z');
    });

    it('a las 02:30Z del 1.º todavía es el mes anterior en Chile (23:30 del último día)', () => {
      expect(
        startOfZonedMonth(new Date('2026-12-01T02:30:00Z')).toISOString(),
      ).toBe('2026-11-01T03:00:00.000Z');
      expect(
        startOfZonedMonth(new Date('2026-12-01T03:00:00Z')).toISOString(),
      ).toBe('2026-12-01T03:00:00.000Z');
    });

    it('usa el desfase del propio 1.º, no el del instante consultado (cambio de hora)', () => {
      // Chile vuelve a UTC-3 a comienzos de septiembre: el 1 de septiembre aún es UTC-4.
      expect(
        startOfZonedMonth(new Date('2026-09-20T12:00:00Z')).toISOString(),
      ).toBe('2026-09-01T04:00:00.000Z');
      // Y a comienzos de abril termina el horario de verano: el 1 de abril aún es UTC-3.
      expect(
        startOfZonedMonth(new Date('2026-04-20T12:00:00Z')).toISOString(),
      ).toBe('2026-04-01T03:00:00.000Z');
    });

    it('no depende de la zona del proceso (el 31 de diciembre UTC tarde ya es 1 de enero en otra zona)', () => {
      expect(
        startOfZonedMonth(new Date('2026-12-31T23:30:00Z')).toISOString(),
      ).toBe('2026-12-01T03:00:00.000Z');
      expect(
        startOfZonedMonth(new Date('2027-01-01T02:59:00Z')).toISOString(),
      ).toBe('2026-12-01T03:00:00.000Z');
      expect(
        startOfZonedMonth(new Date('2027-01-01T03:00:00Z')).toISOString(),
      ).toBe('2027-01-01T03:00:00.000Z');
    });
  });

  describe('listZonedDays', () => {
    it('lista cada día de Chile que toca el rango aunque cruce la medianoche UTC', () => {
      expect(
        listZonedDays(
          new Date('2026-12-08T02:30:00Z'), // 7 dic 23:30 Chile
          new Date('2026-12-09T05:00:00Z'), // 9 dic 02:00 Chile
        ),
      ).toEqual(['2026-12-07', '2026-12-08', '2026-12-09']);
    });

    it('un rango dentro de un solo día de Chile da un solo día', () => {
      expect(
        listZonedDays(
          new Date('2026-12-08T03:00:00Z'),
          new Date('2026-12-09T02:59:59Z'),
        ),
      ).toEqual(['2026-12-08']);
    });

    it('no duplica ni omite días en el cambio de hora (septiembre)', () => {
      const days = listZonedDays(
        new Date('2026-09-05T12:00:00Z'),
        new Date('2026-09-08T12:00:00Z'),
      );
      expect(days).toEqual([
        '2026-09-05',
        '2026-09-06',
        '2026-09-07',
        '2026-09-08',
      ]);
    });
  });

  describe('parseMetricsRange', () => {
    it('rango válido', () => {
      const { from, to } = parseMetricsRange(
        '2026-12-01T00:00:00-03:00',
        '2026-12-08T23:59:59.999-03:00',
      );
      expect(from.toISOString()).toBe('2026-12-01T03:00:00.000Z');
      expect(to.toISOString()).toBe('2026-12-09T02:59:59.999Z');
    });

    it('to antes o igual que from: 400', () => {
      expect(() =>
        parseMetricsRange('2026-12-08T00:00:00Z', '2026-12-07T00:00:00Z'),
      ).toThrow(BadRequestException);
      expect(() =>
        parseMetricsRange('2026-12-08T00:00:00Z', '2026-12-08T00:00:00Z'),
      ).toThrow('La fecha final debe ser posterior a la fecha inicial');
    });

    it('más de 90 días: 400', () => {
      expect(() =>
        parseMetricsRange('2026-01-01T00:00:00Z', '2026-04-02T00:00:01Z'),
      ).toThrow('El rango no puede superar los 90 días');
    });
  });
});
