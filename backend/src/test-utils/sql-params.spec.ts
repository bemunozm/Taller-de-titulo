import { assertSqlParams } from './sql-params';

describe('assertSqlParams (el propio validador)', () => {
  it('acepta una sentencia coherente (comentarios con $n ignorados)', () => {
    expect(() =>
      assertSqlParams(
        'SELECT 1 FROM t WHERE a = ANY($1::uuid[]) AND b = $2::int -- ($3 = 0)',
        [['x'], 5],
        'ok',
      ),
    ).not.toThrow();
  });

  it('detecta el `$` perdido (unnest(4::uuid[]))', () => {
    expect(() =>
      assertSqlParams(
        'SELECT 1 FROM unnest(4::uuid[], 5::text[]) WHERE x = $1::int',
        [1, ['a'], ['b']],
        'roto',
      ),
    ).toThrow(/no coinciden|se perdió/);
  });

  it('detecta parámetros sobrantes, faltantes y de tipo equivocado', () => {
    expect(() => assertSqlParams('SELECT $1', [1, 2], 'x')).toThrow();
    expect(() => assertSqlParams('SELECT $1, $3', [1, 2, 3], 'x')).toThrow();
    expect(() => assertSqlParams('SELECT $1::uuid[]', [500], 'x')).toThrow(
      /uuid\[\]/,
    );
    expect(() => assertSqlParams('SELECT $1::int', ['5'], 'x')).toThrow();
    expect(() =>
      assertSqlParams('SELECT $1::timestamptz', ['no-fecha'], 'x'),
    ).toThrow();
  });
});
