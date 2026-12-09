import {
  PRESENCE_VISIBLE_EVENT,
  PresenceRegistry,
  parsePresencePayload,
} from './notification-presence';

describe('parsePresencePayload', () => {
  it('solo acepta exactamente { visible: boolean }', () => {
    expect(parsePresencePayload({ visible: true })).toBe(true);
    expect(parsePresencePayload({ visible: false })).toBe(false);
  });

  it.each([
    ['null', null],
    ['texto', 'visible'],
    ['arreglo', [{ visible: true }]],
    ['sin clave', {}],
    ['no booleano', { visible: 1 }],
    [
      'claves de más (intento de fijar otro usuario)',
      { visible: true, userId: 'x' },
    ],
    ['otra clave', { visibility: true }],
  ])('rechaza %s', (_label, body) => {
    expect(parsePresencePayload(body)).toBeNull();
  });

  it('el nombre del evento es el del contrato', () => {
    expect(PRESENCE_VISIBLE_EVENT).toBe('presence:visible');
  });
});

describe('PresenceRegistry', () => {
  it('es por conexión: basta una visible', () => {
    const registry = new PresenceRegistry();
    registry.setVisible('u-1', 's-1', true);
    registry.setVisible('u-1', 's-2', true);

    registry.remove('s-1');
    expect(registry.hasVisibleConnection('u-1')).toBe(true);
    registry.setVisible('u-1', 's-2', false);
    expect(registry.hasVisibleConnection('u-1')).toBe(false);
  });

  it('un usuario no afecta a otro', () => {
    const registry = new PresenceRegistry();
    registry.setVisible('u-1', 's-1', true);

    expect(registry.hasVisibleConnection('u-2')).toBe(false);
  });

  it('remove de una conexión desconocida no hace nada', () => {
    const registry = new PresenceRegistry();
    expect(() => registry.remove('no-existe')).not.toThrow();
  });

  it('no deja memoria: al quitar la última conexión visible el usuario desaparece', () => {
    const registry = new PresenceRegistry();
    registry.setVisible('u-1', 's-1', true);
    registry.remove('s-1');

    expect(
      (registry as unknown as { visibleByUser: Map<string, unknown> })
        .visibleByUser.size,
    ).toBe(0);
    expect(
      (registry as unknown as { ownerOfVisibleSocket: Map<string, unknown> })
        .ownerOfVisibleSocket.size,
    ).toBe(0);
  });
});
