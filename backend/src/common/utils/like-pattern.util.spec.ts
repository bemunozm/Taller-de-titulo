import { MAX_SEARCH_LENGTH, containsPattern } from './like-pattern.util';

describe('containsPattern', () => {
  it('envuelve el texto en % (contiene)', () => {
    expect(containsPattern('persona')).toBe('%persona%');
  });

  it('recorta espacios y descarta vacío, solo espacios o no-string', () => {
    expect(containsPattern('  hola  ')).toBe('%hola%');
    expect(containsPattern('')).toBeNull();
    expect(containsPattern('   ')).toBeNull();
    expect(containsPattern(undefined)).toBeNull();
  });

  it('escapa %, _ y la barra invertida para que se busquen literalmente', () => {
    expect(containsPattern('100%')).toBe('%100\\%%');
    expect(containsPattern('a_b')).toBe('%a\\_b%');
    expect(containsPattern('c:\\x')).toBe('%c:\\\\x%');
    expect(containsPattern('%_\\')).toBe('%\\%\\_\\\\%');
  });

  it('acota el largo ANTES de procesar (entrada hostil, tiempo lineal)', () => {
    const started = Date.now();
    const pattern = containsPattern('%'.repeat(1_000_000));

    expect(pattern).toBe(`%${'\\%'.repeat(MAX_SEARCH_LENGTH)}%`);
    expect(Date.now() - started).toBeLessThan(200);
  });

  it('respeta un máximo propio', () => {
    expect(containsPattern('abcdef', 3)).toBe('%abc%');
  });

  it('conserva texto con tildes sin partirlo', () => {
    expect(containsPattern('señal')).toBe('%señal%');
  });
});
