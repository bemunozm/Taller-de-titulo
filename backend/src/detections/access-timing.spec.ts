import { attemptTimingOf, NO_TIMING, TIMING_MAX_AGE_MS } from './access-timing';

const EMITTED = 1_766_000_005_000;

const timing = (over: Record<string, number | undefined> = {}) => ({
  firstSeenAt: EMITTED - 4000,
  wokeAt: EMITTED - 4600,
  firstPlateReadAt: EMITTED - 2800,
  crossedAt: EMITTED - 1000,
  ...over,
});

describe('attemptTimingOf', () => {
  it('convierte una cadena válida a fechas y fija emittedAt = detectionTimestamp', () => {
    const out = attemptTimingOf(timing(), EMITTED);
    expect(out.vehicleFirstSeenAt?.getTime()).toBe(EMITTED - 4000);
    expect(out.wokeAt?.getTime()).toBe(EMITTED - 4600);
    expect(out.firstPlateReadAt?.getTime()).toBe(EMITTED - 2800);
    expect(out.crossedAt?.getTime()).toBe(EMITTED - 1000);
    expect(out.emittedAt?.getTime()).toBe(EMITTED);
  });

  it('sin timing o sin detectionTimestamp: todo null (el intento no entra a la métrica)', () => {
    expect(attemptTimingOf(undefined, EMITTED)).toBe(NO_TIMING);
    expect(attemptTimingOf(timing(), null)).toBe(NO_TIMING);
    expect(attemptTimingOf(timing(), undefined)).toBe(NO_TIMING);
  });

  it.each([
    [
      'firstSeenAt posterior a la primera lectura',
      { firstSeenAt: EMITTED - 1000, firstPlateReadAt: EMITTED - 2800 },
    ],
    [
      'primera lectura posterior a la emisión',
      { firstPlateReadAt: EMITTED + 1 },
    ],
    [
      'firstSeenAt más de 10 min antes',
      { firstSeenAt: EMITTED - TIMING_MAX_AGE_MS - 1 },
    ],
    ['firstSeenAt en el futuro', { firstSeenAt: EMITTED + 5 }],
  ])('descarta la cadena entera si %s', (_name, over) => {
    expect(attemptTimingOf(timing(over), EMITTED)).toBe(NO_TIMING);
  });

  it('descarta solo el campo opcional que no cumple', () => {
    const out = attemptTimingOf(
      timing({
        crossedAt: EMITTED + 10,
        wokeAt: EMITTED - TIMING_MAX_AGE_MS - 1,
      }),
      EMITTED,
    );
    expect(out.crossedAt).toBeNull();
    expect(out.wokeAt).toBeNull();
    expect(out.vehicleFirstSeenAt).not.toBeNull();
    const before = attemptTimingOf(
      timing({ crossedAt: EMITTED - 9000 }),
      EMITTED,
    );
    expect(before.crossedAt).toBeNull(); // cruce anterior a la aparición
  });

  it('el despertar puede ser anterior a la aparición (catch-up del anillo)', () => {
    expect(
      attemptTimingOf(timing({ wokeAt: EMITTED - 4500 }), EMITTED).wokeAt,
    ).not.toBeNull();
  });
});
