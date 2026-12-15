import { BadRequestException } from '@nestjs/common';
import { dateRangeFilter } from './date-range.util';

describe('dateRangeFilter', () => {
  const FROM = '2026-12-04T00:00:00.000Z';
  const TO = '2026-12-04T23:59:59.999Z';

  it('sin límites -> undefined', () => {
    expect(dateRangeFilter(undefined, undefined)).toBeUndefined();
  });

  it('ambos -> between inclusivo', () => {
    const filter = dateRangeFilter(FROM, TO);
    expect(filter?.type).toBe('between');
    expect(filter?.value).toEqual([new Date(FROM), new Date(TO)]);
  });

  it('solo uno -> >= o <=', () => {
    expect(dateRangeFilter(FROM, undefined)?.type).toBe('moreThanOrEqual');
    expect(dateRangeFilter(undefined, TO)?.type).toBe('lessThanOrEqual');
  });

  it('from posterior a to -> 400; from igual a to es válido', () => {
    expect(() => dateRangeFilter(TO, FROM)).toThrow(BadRequestException);
    expect(() => dateRangeFilter(FROM, FROM)).not.toThrow();
  });
});
