import { OutageTracker, type OutageReading } from './outage-tracker';

const GRACE = 3 * 60 * 1000;
const MINUTE = 60 * 1000;

function reading(
  ...entries: Array<[string, OutageReading]>
): Map<string, OutageReading> {
  return new Map(entries);
}

describe('OutageTracker', () => {
  it('no avisa al ver la caída: espera la gracia completa y seguida', () => {
    const tracker = new OutageTracker(GRACE);

    expect(tracker.observe(reading(['cam', 'down']), 0)).toEqual([]);
    expect(tracker.observe(reading(['cam', 'down']), MINUTE)).toEqual([]);
    expect(tracker.observe(reading(['cam', 'down']), 2 * MINUTE)).toEqual([]);
    expect(tracker.observe(reading(['cam', 'down']), 3 * MINUTE)).toEqual([
      'cam',
    ]);
  });

  it('un solo aviso por caída, aunque siga caída mucho rato', () => {
    const tracker = new OutageTracker(GRACE);
    tracker.observe(reading(['cam', 'down']), 0);

    expect(tracker.observe(reading(['cam', 'down']), 3 * MINUTE)).toEqual([
      'cam',
    ]);
    for (let minute = 4; minute < 60; minute++) {
      expect(
        tracker.observe(reading(['cam', 'down']), minute * MINUTE),
      ).toEqual([]);
    }
  });

  it('un corte más corto que la gracia no avisa nada (vuelve antes)', () => {
    const tracker = new OutageTracker(GRACE);
    tracker.observe(reading(['cam', 'down']), 0);
    tracker.observe(reading(['cam', 'down']), 2 * MINUTE);

    expect(tracker.observe(reading(['cam', 'up']), 2.5 * MINUTE)).toEqual([]);
    expect(tracker.size()).toBe(0);
  });

  it('si vuelve y cae de nuevo, la espera parte de cero', () => {
    const tracker = new OutageTracker(GRACE);
    tracker.observe(reading(['cam', 'down']), 0);
    tracker.observe(reading(['cam', 'up']), 2 * MINUTE);
    tracker.observe(reading(['cam', 'down']), 3 * MINUTE);

    expect(tracker.observe(reading(['cam', 'down']), 5 * MINUTE)).toEqual([]);
    expect(tracker.observe(reading(['cam', 'down']), 6 * MINUTE)).toEqual([
      'cam',
    ]);
  });

  it('una caída nueva después de recuperarse avisa otra vez (un aviso por caída)', () => {
    const tracker = new OutageTracker(GRACE);
    tracker.observe(reading(['cam', 'down']), 0);
    expect(tracker.observe(reading(['cam', 'down']), 3 * MINUTE)).toEqual([
      'cam',
    ]);
    tracker.observe(reading(['cam', 'up']), 4 * MINUTE);

    tracker.observe(reading(['cam', 'down']), 10 * MINUTE);
    expect(tracker.observe(reading(['cam', 'down']), 13 * MINUTE)).toEqual([
      'cam',
    ]);
  });

  it('arranque en frío: una instancia nueva no avisa de entrada lo que ya estaba caído', () => {
    const tracker = new OutageTracker(GRACE);

    // Primera lectura tras un reinicio: todo lo caído parte su conteo ahora.
    expect(
      tracker.observe(
        reading(['a', 'down'], ['b', 'down'], ['c', 'up']),
        1_000_000,
      ),
    ).toEqual([]);
    expect(
      tracker.observe(
        reading(['a', 'down'], ['b', 'down'], ['c', 'up']),
        1_000_000 + GRACE,
      ),
    ).toEqual(['a', 'b']);
  });

  it('cada clave lleva su propia cuenta', () => {
    const tracker = new OutageTracker(GRACE);
    tracker.observe(reading(['a', 'down']), 0);
    tracker.observe(reading(['a', 'down'], ['b', 'down']), 2 * MINUTE);

    expect(
      tracker.observe(reading(['a', 'down'], ['b', 'down']), 3 * MINUTE),
    ).toEqual(['a']);
    expect(
      tracker.observe(reading(['a', 'down'], ['b', 'down']), 5 * MINUTE),
    ).toEqual(['b']);
  });

  it('una clave que no está en la lectura se olvida (cámara eliminada): no queda caída para siempre', () => {
    const tracker = new OutageTracker(GRACE);
    tracker.observe(reading(['gone', 'down']), 0);

    tracker.observe(reading(['other', 'up']), MINUTE);
    expect(tracker.size()).toBe(0);
    expect(tracker.downSince('gone')).toBeNull();

    // Si reaparece caída, parte de cero.
    tracker.observe(reading(['gone', 'down']), 10 * MINUTE);
    expect(tracker.observe(reading(['gone', 'down']), 12 * MINUTE)).toEqual([]);
  });

  it('con gracia 0 avisa en la primera lectura caída, una sola vez', () => {
    const tracker = new OutageTracker(0);

    expect(tracker.observe(reading(['cam', 'down']), 0)).toEqual(['cam']);
    expect(tracker.observe(reading(['cam', 'down']), MINUTE)).toEqual([]);
  });

  it('una lectura vacía no avisa ni rompe', () => {
    const tracker = new OutageTracker(GRACE);

    expect(tracker.observe(new Map(), 0)).toEqual([]);
  });
});
