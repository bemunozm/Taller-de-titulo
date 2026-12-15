import {
  formatFacePoseLog,
  parseClientAngle,
  parseClientAngles,
} from './face-pose-calibration';

describe('parseClientAngle', () => {
  it.each([
    ['0.0412', '0.0412'],
    ['-0.1', '-0.1000'],
    ['  1.23456789 ', '1.2346'],
    ['99', '99.0000'],
    ['-99', '-99.0000'],
    ['0', '0.0000'],
  ])('%j -> %j', (raw, expected) => {
    expect(parseClientAngle(raw)).toBe(expected);
  });

  it.each([
    ['ausente', undefined],
    ['null', null],
    ['vacío', ''],
    ['solo espacios', '   '],
    ['no numérico', 'abc'],
    ['NaN', 'NaN'],
    ['Infinity', 'Infinity'],
    ['exponencial', '1e1'],
    ['hexadecimal', '0x10'],
    ['fuera de rango (+)', '99.01'],
    ['fuera de rango (-)', '-100'],
    ['17 caracteres', '0.12345678901234'.padEnd(17, '5')],
    ['arreglo', ['1', '2']],
    ['número (no texto)', 1],
  ])('%s se ignora', (_name, raw) => {
    expect(parseClientAngle(raw)).toBeNull();
  });

  it('16 caracteres exactos todavía vale', () => {
    expect(parseClientAngle('0.12345678901234')).toBe('0.1235');
  });

  it('parseClientAngles ignora cada ángulo por separado', () => {
    expect(parseClientAngles('0.5', 'zzz')).toEqual({
      yaw: '0.5000',
      pitch: null,
    });
  });
});

describe('formatFacePoseLog', () => {
  it('lleva solo pose, resultado y ángulos', () => {
    expect(
      formatFacePoseLog({
        expected: 'front',
        result: 'accepted',
        detected: 'front',
        yaw: 0.01234,
        pitch: 0.3,
        client: { yaw: '0.0100', pitch: null },
      }),
    ).toBe(
      '[FACE-POSE] expected=front result=accepted detected=front yaw=0.0123 pitch=0.3000 clientYaw=0.0100 clientPitch=-',
    );
  });
});
