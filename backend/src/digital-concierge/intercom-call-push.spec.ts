import {
  buildIntercomCallPushCopy,
  INTERCOM_PUSH_NAME_MAX,
} from './intercom-call-push';

describe('texto con la app cerrada de una visita esperando (intercom.call)', () => {
  it('kiosko fijo o citófono, a pie', () => {
    expect(
      buildIntercomCallPushCopy({
        visitorName: 'Ana Rojas',
        vehicular: false,
        virtual: false,
      }),
    ).toEqual({
      title: 'Visita esperando en la entrada',
      body: 'Ana Rojas quiere ingresar. Toca para aprobar o rechazar.',
    });
  });

  it('kiosko fijo o citófono, en vehículo', () => {
    expect(
      buildIntercomCallPushCopy({
        visitorName: 'Ana Rojas',
        vehicular: true,
        virtual: false,
      }).body,
    ).toBe(
      'Ana Rojas quiere ingresar, en vehículo. Toca para aprobar o rechazar.',
    );
  });

  it('QR del acceso: advierte que no confirma que esté en la entrada', () => {
    expect(
      buildIntercomCallPushCopy({
        visitorName: 'Ana Rojas',
        vehicular: true,
        virtual: true,
      }),
    ).toEqual({
      title: 'Visita por el QR del acceso',
      body: 'Ana Rojas pide ingresar, en vehículo. No confirma que esté en la entrada. Toca para aprobar o rechazar.',
    });
  });

  it('sin nombre: "Una visita"', () => {
    for (const visitorName of [null, undefined, '', '   ']) {
      expect(
        buildIntercomCallPushCopy({
          visitorName,
          vehicular: false,
          virtual: false,
        }).body,
      ).toBe('Una visita quiere ingresar. Toca para aprobar o rechazar.');
    }
  });

  it('el nombre (dictado por voz) va en una línea, sin caracteres de control y acotado', () => {
    const copy = buildIntercomCallPushCopy({
      visitorName: `  Ana\n\tRojas\u0007 ${'x'.repeat(100)}`,
      vehicular: false,
      virtual: false,
    });
    const name = copy.body.replace(
      ' quiere ingresar. Toca para aprobar o rechazar.',
      '',
    );

    expect(name.startsWith('Ana Rojas x')).toBe(true);
    expect(name.length).toBeLessThanOrEqual(INTERCOM_PUSH_NAME_MAX);
    expect(name.endsWith('…')).toBe(true);
    // eslint-disable-next-line no-control-regex -- se verifica que no quede ninguno.
    expect(copy.body).not.toMatch(/[\u0000-\u001f]/);
  });

  it('segunda y última solicitud: "La visita insiste", sin el mensaje de la visita', () => {
    expect(
      buildIntercomCallPushCopy({
        visitorName: 'Ana Rojas',
        vehicular: true,
        virtual: false,
        insist: true,
      }),
    ).toEqual({
      title: 'La visita insiste',
      body: 'Ana Rojas insiste en ingresar, en vehículo. Es la última solicitud. Toca para aprobar o rechazar.',
    });
  });

  it('insistencia desde el QR: conserva el aviso de que no confirma presencia', () => {
    const copy = buildIntercomCallPushCopy({
      visitorName: 'Ana Rojas',
      vehicular: false,
      virtual: true,
      insist: true,
    });
    expect(copy.title).toBe('La visita insiste');
    expect(copy.body).toContain('No confirma que esté en la entrada.');
  });
});
