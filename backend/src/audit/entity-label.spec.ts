import {
  ENTITY_LABEL_MAX_LENGTH,
  clampEntityLabel,
  deriveEntityLabel,
  doorLabelFor,
} from './entity-label';

describe('deriveEntityLabel', () => {
  it('cámara, rol, permiso y API key: el nombre de catálogo', () => {
    expect(deriveEntityLabel('Camera', [{ name: 'Portón principal' }])).toBe(
      'Portón principal',
    );
    expect(deriveEntityLabel('Role', [{ name: 'Administrador' }])).toBe(
      'Administrador',
    );
    expect(deriveEntityLabel('Permission', [{ name: 'users.read' }])).toBe(
      'users.read',
    );
    expect(deriveEntityLabel('ApiKey', [{ name: 'Hub citófono' }])).toBe(
      'Hub citófono',
    );
  });

  it('unidad: su identificador', () => {
    expect(deriveEntityLabel('Unit', [{ identifier: 'A-101' }])).toBe('A-101');
  });

  it('vehículo: la patente ENMASCARADA, nunca en claro', () => {
    const label = deriveEntityLabel('Vehicle', [{ plate: 'bb-cd-12' }]);

    expect(label).toBe('BB**12');
    expect(label).not.toContain('CD');
  });

  it('hub: ubicación, luego hubId de la respuesta y luego el de la ruta', () => {
    expect(
      deriveEntityLabel('Hub', [
        { location: 'Panel de calle', hubId: 'hub-1' },
      ]),
    ).toBe('Panel de calle');
    expect(deriveEntityLabel('HubReboot', [{ hubId: 'hub-1' }])).toBe('hub-1');
    expect(deriveEntityLabel('HubOta', [{}], { hubId: 'hub-2' })).toBe('hub-2');
    expect(deriveEntityLabel('HubSecretRotation', [], { hubId: 'hub-3' })).toBe(
      'hub-3',
    );
  });

  it('apertura manual: portón o puerta según el tipo del body', () => {
    expect(
      deriveEntityLabel('ManualAccessOpen', [], { accessType: 'vehicular' }),
    ).toBe('Portón vehicular');
    expect(
      deriveEntityLabel('ManualAccessOpen', [], { accessType: 'pedestrian' }),
    ).toBe('Puerta peatonal');
    expect(deriveEntityLabel('ManualAccessOpen', [], {})).toBeNull();
  });

  describe('datos personales: nunca el nombre de una persona', () => {
    it('User y PersonalData: nulo aunque la fuente traiga nombre o email', () => {
      const source = { name: 'Ana Pérez', email: 'ana@x.cl', identifier: 'X' };

      expect(deriveEntityLabel('User', [source])).toBeNull();
      expect(deriveEntityLabel('PersonalData', [source])).toBeNull();
    });

    it('Family y Visit: la unidad si está a la vista; si no, nulo', () => {
      expect(
        deriveEntityLabel('Family', [
          { name: 'Familia Pérez', unit: { identifier: 'B-202' } },
        ]),
      ).toBe('Unidad B-202');
      expect(
        deriveEntityLabel('Visit', [
          { visitorName: 'Juan', unitIdentifier: 'B-202' },
        ]),
      ).toBe('Unidad B-202');
      expect(
        deriveEntityLabel('Visit', [
          { visitorName: 'Juan', family: { unit: { identifier: 'C-3' } } },
        ]),
      ).toBe('Unidad C-3');
      expect(
        deriveEntityLabel('Family', [{ name: 'Familia Pérez', unit: null }]),
      ).toBeNull();
      expect(
        deriveEntityLabel('Visit', [{ visitorName: 'Juan Pérez' }]),
      ).toBeNull();
    });
  });

  it('usa la primera fuente que da un rótulo y salta las que no sirven', () => {
    expect(
      deriveEntityLabel('Camera', [
        undefined,
        'texto',
        { message: 'ok' },
        { name: 'Entrada' },
        { name: 'Otra' },
      ]),
    ).toBe('Entrada');
  });

  it('sin entityType o con uno desconocido: nulo', () => {
    expect(deriveEntityLabel(undefined, [{ name: 'x' }])).toBeNull();
    expect(deriveEntityLabel('RetentionRun', [{ name: 'x' }])).toBeNull();
  });
});

describe('clampEntityLabel', () => {
  it('recorta a 200, normaliza espacios y descarta lo vacío', () => {
    expect(clampEntityLabel('x'.repeat(500))).toHaveLength(
      ENTITY_LABEL_MAX_LENGTH,
    );
    expect(clampEntityLabel('  Portón   norte \n')).toBe('Portón norte');
    expect(clampEntityLabel('   ')).toBeNull();
  });

  it('un rótulo larguísimo se acota rápido (sin regex del usuario)', () => {
    const started = Date.now();

    clampEntityLabel(' '.repeat(1_000_000) + 'x');

    expect(Date.now() - started).toBeLessThan(200);
  });
});

describe('doorLabelFor', () => {
  it('vehicular, pedestrian y desconocido', () => {
    expect(doorLabelFor('vehicular')).toBe('Portón vehicular');
    expect(doorLabelFor('pedestrian')).toBe('Puerta peatonal');
    expect(doorLabelFor('otro')).toBeNull();
    expect(doorLabelFor(undefined)).toBeNull();
  });
});
