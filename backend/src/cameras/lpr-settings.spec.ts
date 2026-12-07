import { fixedAccessDirection } from './lpr-settings';

describe('fixedAccessDirection', () => {
  it.each(['entry', 'exit'] as const)(
    'cámara de acceso con dirección %s -> esa dirección',
    (direction) => {
      expect(fixedAccessDirection({ action: 'access', direction })).toBe(
        direction,
      );
    },
  );

  it.each([
    ['both', { action: 'access', direction: 'both' }],
    ['sin dirección', { action: 'access' }],
    ['dirección corrupta', { action: 'access', direction: 'sideways' }],
    ['solo registro', { action: 'register', direction: 'exit' }],
    ['sin action', { direction: 'exit' }],
    ['null', null],
    ['arreglo', ['access']],
  ])('%s -> sin restricción de sentido', (_label, settings) => {
    expect(fixedAccessDirection(settings)).toBeNull();
  });
});
