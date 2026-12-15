import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  AttemptStatsQueryDto,
  ListAttemptsQueryDto,
  MAX_ATTEMPTS_LIMIT,
  MAX_ATTEMPTS_OFFSET,
} from './list-attempts-query.dto';
import {
  MAX_ANOMALIES_LIMIT,
  MAX_ANOMALIES_OFFSET,
} from '../../anomalies/dto/list-anomalies-query.dto';

async function errorsOf(
  query: Record<string, unknown>,
  cls: new () => object = ListAttemptsQueryDto,
): Promise<string[]> {
  const errors = await validate(plainToInstance(cls, query), {
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  return errors.map((error) => error.property);
}

describe('ListAttemptsQueryDto', () => {
  it('usa las mismas constantes de paginación que anomalías', () => {
    expect(MAX_ATTEMPTS_LIMIT).toBe(MAX_ANOMALIES_LIMIT);
    expect(MAX_ATTEMPTS_OFFSET).toBe(MAX_ANOMALIES_OFFSET);
    expect(MAX_ATTEMPTS_LIMIT).toBe(100);
    expect(MAX_ATTEMPTS_OFFSET).toBe(100000);
  });

  it('sin filtros es válido', async () => {
    await expect(errorsOf({})).resolves.toEqual([]);
  });

  it('acepta todos los filtros bien formados (los números llegan como string del query)', async () => {
    await expect(
      errorsOf({
        decision: 'Pendiente',
        cameraId: 'cccccccc-0000-4000-8000-00000000000c',
        from: '2026-12-04T00:00:00.000Z',
        to: '2026-12-04T23:59:59.999-03:00',
        search: 'ab-cd',
        limit: '100',
        offset: '100000',
      }),
    ).resolves.toEqual([]);
  });

  it.each([
    ['decision desconocida', { decision: 'Aprobado' }, 'decision'],
    ['limit 0', { limit: '0' }, 'limit'],
    ['limit 101', { limit: '101' }, 'limit'],
    ['limit no numérico', { limit: 'x' }, 'limit'],
    ['offset negativo', { offset: '-1' }, 'offset'],
    ['offset 100001', { offset: '100001' }, 'offset'],
    ['from sin zona', { from: '2026-12-04' }, 'from'],
    ['to imposible (31 de febrero)', { to: '2026-02-31T00:00:00.000Z' }, 'to'],
    ['search de 101 caracteres', { search: 'a'.repeat(101) }, 'search'],
    ['cameraId de 129 caracteres', { cameraId: 'a'.repeat(129) }, 'cameraId'],
  ])('rechaza %s', async (_label, query, property) => {
    await expect(errorsOf(query)).resolves.toContain(property);
  });

  it('rechaza claves desconocidas', async () => {
    await expect(errorsOf({ otro: 'x' })).resolves.toContain('otro');
  });
});

describe('AttemptStatsQueryDto', () => {
  it('from y to son opcionales pero deben ser ISO con zona', async () => {
    await expect(errorsOf({}, AttemptStatsQueryDto)).resolves.toEqual([]);
    await expect(
      errorsOf(
        { from: '2026-12-04T00:00:00Z', to: '2026-12-05T00:00:00Z' },
        AttemptStatsQueryDto,
      ),
    ).resolves.toEqual([]);
    await expect(
      errorsOf({ from: 'ayer' }, AttemptStatsQueryDto),
    ).resolves.toContain('from');
  });
});
