import {
  isWithinDoNotDisturb,
  minutesSinceMidnightInChile,
  parseClockTime,
  type DoNotDisturbWindow,
} from './do-not-disturb';

const NIGHT: DoNotDisturbWindow = { enabled: true, from: '22:00', to: '07:00' };

/** Chile en diciembre es UTC-3 (verano); en julio, UTC-4 (invierno). */
const summer = (hhmmUtc: string, day = '2026-12-10') =>
  new Date(`${day}T${hhmmUtc}:00Z`);
const winter = (hhmmUtc: string) => new Date(`2026-07-10T${hhmmUtc}:00Z`);

describe('"No molestar": horario de Chile', () => {
  describe('hora local de Chile', () => {
    it('usa el horario de verano (UTC-3) y el de invierno (UTC-4), no el del servidor', () => {
      expect(minutesSinceMidnightInChile(summer('02:00'))).toBe(23 * 60); // 23:00 del día anterior
      expect(minutesSinceMidnightInChile(winter('02:00'))).toBe(22 * 60);
      expect(minutesSinceMidnightInChile(summer('03:00'))).toBe(0);
    });
  });

  describe('tramo que cruza la medianoche (22:00 a 07:00)', () => {
    it.each([
      ['22:00 exacto (verano)', summer('01:00'), true],
      ['23:30 (verano)', summer('02:30'), true],
      ['00:00 (verano)', summer('03:00'), true],
      ['06:59 (verano)', summer('09:59'), true],
      ['07:00 exacto: ya no silencia', summer('10:00'), false],
      ['mediodía', summer('15:00'), false],
      ['21:59: todavía no', summer('00:59'), false],
    ])('%s', (_label, instant, expected) => {
      expect(isWithinDoNotDisturb(NIGHT, instant)).toBe(expected);
    });

    it('en invierno el mismo horario local se corre una hora en UTC', () => {
      expect(isWithinDoNotDisturb(NIGHT, winter('02:00'))).toBe(true); // 22:00
      expect(isWithinDoNotDisturb(NIGHT, winter('01:59'))).toBe(false); // 21:59
      expect(isWithinDoNotDisturb(NIGHT, winter('11:00'))).toBe(false); // 07:00
      expect(isWithinDoNotDisturb(NIGHT, winter('10:59'))).toBe(true); // 06:59
    });
  });

  it('tramo dentro del mismo día (13:00 a 15:00)', () => {
    const lunch: DoNotDisturbWindow = {
      enabled: true,
      from: '13:00',
      to: '15:00',
    };
    expect(isWithinDoNotDisturb(lunch, summer('16:00'))).toBe(true); // 13:00
    expect(isWithinDoNotDisturb(lunch, summer('17:59'))).toBe(true); // 14:59
    expect(isWithinDoNotDisturb(lunch, summer('18:00'))).toBe(false); // 15:00
    expect(isWithinDoNotDisturb(lunch, summer('15:59'))).toBe(false); // 12:59
  });

  it('apagado, mal formado o con inicio igual al término no silencia nada', () => {
    const during = summer('02:30');
    expect(isWithinDoNotDisturb({ ...NIGHT, enabled: false }, during)).toBe(
      false,
    );
    expect(isWithinDoNotDisturb({ ...NIGHT, from: '25:00' }, during)).toBe(
      false,
    );
    expect(isWithinDoNotDisturb({ ...NIGHT, to: 'x' }, during)).toBe(false);
    expect(
      isWithinDoNotDisturb(
        { enabled: true, from: '08:00', to: '08:00' },
        during,
      ),
    ).toBe(false);
  });

  it('parseClockTime acepta solo HH:mm de 24 horas', () => {
    expect(parseClockTime('00:00')).toBe(0);
    expect(parseClockTime('23:59')).toBe(23 * 60 + 59);
    for (const bad of [
      '24:00',
      '7:00',
      '07:60',
      '0700',
      '',
      '07:00:00',
      ' 07:00',
    ]) {
      expect(parseClockTime(bad)).toBeNull();
    }
  });
});
