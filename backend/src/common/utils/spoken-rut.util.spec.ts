import { isValidRut, looksLikeRut } from './chilean-format.util';
import { describeUnderstoodRut, normalizeSpokenRut } from './spoken-rut.util';

describe('normalizeSpokenRut', () => {
  it.each([
    [
      'veintiún millones ciento noventa y nueve mil ciento treinta y ocho guion cero',
      '21199138-0',
    ],
    [
      'Doce millones trescientos cuarenta y cinco mil seiscientos setenta y ocho guion cinco',
      '12345678-5',
    ],
    ['nueve millones quinientos mil guion ka', '9500000-K'],
    ['un millón cien mil guion dos', '1100000-2'],
    ['21 199 138 raya 0', '21199138-0'],
    ['12.345.678 guion 5', '12345678-5'],
    ['12 punto 345 punto 678 guion 5', '12345678-5'],
    ['12,345,678 guion k', '12345678-K'],
    ['12345678 ka', '12345678-K'],
    ['dos uno uno nueve nueve uno tres ocho cero', '21199138-0'],
    ['uno dos tres cuatro cinco seis siete ocho cinco', '12345678-5'],
    ['uno dos tres cuatro cinco seis siete ocho guion cinco', '12345678-5'],
    ['12345678 guion cinco', '12345678-5'],
  ])('transcripción %j -> %s', (spoken, expected) => {
    expect(normalizeSpokenRut(spoken)).toBe(expected);
  });

  it('el resultado valida con el módulo 11 del dominio', () => {
    const normalized = normalizeSpokenRut(
      'doce millones trescientos cuarenta y cinco mil seiscientos setenta y ocho guion cinco',
    );
    expect(looksLikeRut(normalized)).toBe(true);
    expect(isValidRut(normalized)).toBe(true);
  });

  it.each([
    '12.345.678-5',
    '123456785',
    '12345678-K',
    'AB123456',
    'P1234567',
    'pasaporte uno dos tres',
    '',
    '   ',
  ])('no toca %j (cifras, pasaporte o palabra desconocida)', (input) => {
    expect(normalizeSpokenRut(input)).toBe(input.trim());
  });

  it.each([
    'veintiún millones mil millones guion cero',
    'mil mil guion cero',
    'doce millones guion cinco seis',
    'doce millones 345 mil guion cinco',
    'guion guion cinco',
  ])('gramática inválida o ambigua %j: devuelve la entrada', (input) => {
    expect(normalizeSpokenRut(input)).toBe(input);
  });

  it('sin separador y con cantidad compuesta es ambiguo: no adivina el DV', () => {
    const input =
      'veintiún millones ciento noventa y nueve mil ciento treinta y ocho';
    expect(normalizeSpokenRut(input)).toBe(input);
  });

  it('es lineal y acotado con entradas hostiles', () => {
    const hostile = `${'mil '.repeat(2000)}guion`;
    const started = Date.now();
    expect(normalizeSpokenRut(hostile)).toBe(hostile.trim());
    const longDigits = '1 '.repeat(100_000);
    expect(normalizeSpokenRut(longDigits)).toBe(longDigits.trim());
    expect(Date.now() - started).toBeLessThan(200);
  });
});

describe('describeUnderstoodRut', () => {
  it('relee el RUT entendido dígito por dígito', () => {
    expect(describeUnderstoodRut('21199138-0')).toBe(
      '21.199.138 guion 0 (dígito a dígito: 2 1 1 9 9 1 3 8, guion, 0)',
    );
  });
});
