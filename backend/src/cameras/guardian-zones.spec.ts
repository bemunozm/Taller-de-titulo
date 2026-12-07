import {
  GUARDIAN_ZONE_TYPES,
  hasGateSafetyZone,
  normalizeGuardianZones,
} from './guardian-zones';

const TRIANGLE = [
  { x: 0.1, y: 0.2 },
  { x: 0.6, y: 0.2 },
  { x: 0.4, y: 0.9 },
];

describe('guardian-zones: tipo gate-safety', () => {
  it('es un tipo válido junto a intrusion y loitering', () => {
    expect([...GUARDIAN_ZONE_TYPES]).toEqual([
      'intrusion',
      'loitering',
      'gate-safety',
    ]);
  });

  it('normalize conserva gate-safety y no cambia el resto de los tipos', () => {
    expect(
      normalizeGuardianZones([
        { points: TRIANGLE, type: 'gate-safety' },
        { points: TRIANGLE, type: 'loitering', loiterSeconds: 30 },
        { points: TRIANGLE, type: 'intrusion' },
        TRIANGLE,
        { points: TRIANGLE, type: 'inventado' },
      ]).map((zone) => [zone.type, zone.loiterSeconds]),
    ).toEqual([
      ['gate-safety', undefined],
      ['loitering', 30],
      ['intrusion', undefined],
      ['intrusion', undefined],
      ['intrusion', undefined],
    ]);
  });

  it('hasGateSafetyZone: solo con una zona gate-safety de >= 3 puntos', () => {
    expect(hasGateSafetyZone([{ points: TRIANGLE, type: 'gate-safety' }])).toBe(
      true,
    );
    expect(
      hasGateSafetyZone([
        { points: TRIANGLE, type: 'intrusion' },
        { points: TRIANGLE, type: 'gate-safety' },
      ]),
    ).toBe(true);
    expect(hasGateSafetyZone([{ points: TRIANGLE, type: 'intrusion' }])).toBe(
      false,
    );
    expect(hasGateSafetyZone([TRIANGLE])).toBe(false);
    expect(
      hasGateSafetyZone([
        { points: TRIANGLE.slice(0, 2), type: 'gate-safety' },
      ]),
    ).toBe(false);
    expect(hasGateSafetyZone(null)).toBe(false);
    expect(hasGateSafetyZone('x')).toBe(false);
  });
});
