import {
  SHORT_CODE_ALPHABET,
  SHORT_CODE_LENGTH,
  generateShortCode,
  isShortCode,
  normalizeShortCode,
} from './visit-short-code';

describe('visit-short-code', () => {
  describe('alfabeto', () => {
    it('tiene 31 símbolos únicos y sin los confundibles 0 O 1 I L', () => {
      expect(SHORT_CODE_ALPHABET).toHaveLength(31);
      expect(new Set(SHORT_CODE_ALPHABET).size).toBe(31);
      for (const confusing of ['0', 'O', '1', 'I', 'L']) {
        expect(SHORT_CODE_ALPHABET).not.toContain(confusing);
      }
    });
  });

  describe('generateShortCode', () => {
    it('genera 8 símbolos del alfabeto', () => {
      for (let i = 0; i < 200; i += 1) {
        const code = generateShortCode();
        expect(code).toHaveLength(SHORT_CODE_LENGTH);
        expect(isShortCode(code)).toBe(true);
      }
    });

    it('no repite en una muestra grande (colisión improbable)', () => {
      const codes = new Set(
        Array.from({ length: 5000 }, () => generateShortCode()),
      );
      expect(codes.size).toBe(5000);
    });

    it('usa todos los símbolos del alfabeto (no hay sesgo grosero)', () => {
      const seen = new Set<string>();
      for (let i = 0; i < 400; i += 1) {
        for (const char of generateShortCode()) seen.add(char);
      }
      expect(seen.size).toBe(31);
    });
  });

  describe('normalizeShortCode', () => {
    it.each([
      ['K7M2X9PQ', 'K7M2X9PQ'],
      ['k7m2x9pq', 'K7M2X9PQ'],
      ['K7M2-X9PQ', 'K7M2X9PQ'],
      [' k7m2 - x9pq ', 'K7M2X9PQ'],
      ['k7m2\tx9pq\n', 'K7M2X9PQ'],
    ])('%j -> %s', (input, expected) => {
      expect(normalizeShortCode(input)).toBe(expected);
    });

    it('acota el texto antes de procesarlo (entrada hostil)', () => {
      const huge = 'a'.repeat(1_000_000);
      const started = Date.now();
      expect(normalizeShortCode(huge).length).toBeLessThanOrEqual(64);
      expect(Date.now() - started).toBeLessThan(200);
    });
  });

  describe('isShortCode', () => {
    it.each(['K7M2X9PQ', '23456789', 'ZZZZZZZZ'])(
      '%s es un código corto',
      (code) => {
        expect(isShortCode(code)).toBe(true);
      },
    );

    it.each([
      ['minúsculas (sin normalizar)', 'k7m2x9pq'],
      ['con guion', 'K7M2-X9PQ'],
      ['7 símbolos', 'K7M2X9P'],
      ['9 símbolos', 'K7M2X9PQ2'],
      ['con 0', 'K7M2X9P0'],
      ['con O', 'K7M2X9PO'],
      ['con 1', 'K7M2X9P1'],
      ['con I', 'K7M2X9PI'],
      ['con L', 'K7M2X9PL'],
      ['vacío', ''],
      ['con salto de línea', 'K7M2X9PQ\n'],
      ['hash de QR', 'a1b2c3d4e5f60718293a4b5c6d7e8f9'],
    ])('rechaza %s', (_label, code) => {
      expect(isShortCode(code)).toBe(false);
    });
  });
});
