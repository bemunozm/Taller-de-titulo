import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateHubDto } from './dto/create-hub.dto';
import { UpdateHubDto } from './dto/update-hub.dto';
import {
  acceptsDoorAccess,
  isDoorAccessType,
  readHubAccessType,
  withHubAccessType,
} from './hub-access-type';

describe('readHubAccessType', () => {
  it.each([
    [{ accessType: 'vehicular' }, 'vehicular'],
    [{ accessType: 'pedestrian', relayPin: 4 }, 'pedestrian'],
    [{ accessType: 'all' }, 'all'],
  ])('lee %j', (config, expected) => {
    expect(readHubAccessType(config)).toBe(expected);
  });

  it.each([
    null,
    undefined,
    'vehicular',
    42,
    [],
    ['vehicular'],
    {},
    { accessType: 'banana' },
    { accessType: 1 },
    { accessType: null },
  ])('valor inesperado %j -> undefined', (config) => {
    expect(readHubAccessType(config)).toBeUndefined();
  });
});

describe('acceptsDoorAccess (fail-closed)', () => {
  it.each([
    ['vehicular', 'vehicular', true],
    ['vehicular', 'pedestrian', false],
    ['pedestrian', 'pedestrian', true],
    ['pedestrian', 'vehicular', false],
    ['all', 'vehicular', true],
    ['all', 'pedestrian', true],
    [undefined, 'vehicular', false],
    [undefined, 'pedestrian', false],
  ] as const)('hub %p, orden %p -> %p', (accessType, requested, expected) => {
    expect(acceptsDoorAccess(accessType, requested)).toBe(expected);
  });

  it('isDoorAccessType no admite "all" (el firmware ESP32 no lo admite)', () => {
    expect(isDoorAccessType('vehicular')).toBe(true);
    expect(isDoorAccessType('pedestrian')).toBe(true);
    expect(isDoorAccessType('all')).toBe(false);
    expect(isDoorAccessType(undefined)).toBe(false);
  });
});

describe('withHubAccessType', () => {
  it('preserva el resto de claves y no muta el original', () => {
    const original = { relayPin: 26 };
    const next = withHubAccessType(original, 'vehicular');
    expect(next).toEqual({ relayPin: 26, accessType: 'vehicular' });
    expect(original).toEqual({ relayPin: 26 });
  });

  it('config no objeto -> solo accessType', () => {
    expect(withHubAccessType(null, 'pedestrian')).toEqual({
      accessType: 'pedestrian',
    });
    expect(withHubAccessType([1, 2], 'pedestrian')).toEqual({
      accessType: 'pedestrian',
    });
  });
});

describe('hubSecret en CreateHubDto', () => {
  const base = {
    hubId: 'gate-A',
    location: 'Portón',
    organizationId: '11111111-1111-4111-8111-111111111111',
  };
  const GOOD =
    'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';

  it('acepta un secret con el formato de los generados (64 hex) y el opcional ausente', async () => {
    expect(
      await validate(
        plainToInstance(CreateHubDto, { ...base, hubSecret: GOOD }),
      ),
    ).toHaveLength(0);
    expect(await validate(plainToInstance(CreateHubDto, base))).toHaveLength(0);
  });

  it.each([
    ['corto', 'abc123'],
    [
      '63 caracteres',
      'a1b2c3d4e5f6071829'.repeat(3) + 'a1b2c3d4e5f6071829'.slice(0, 9),
    ],
    ['no hex', 'z'.repeat(64)],
    ['trivial (un solo carácter)', 'a'.repeat(64)],
    ['trivial (dos caracteres)', 'ab'.repeat(32)],
    ['con espacios', ` ${GOOD}`],
    ['no string', 12345],
  ])('rechaza (%s) sin citar el valor', async (_case, hubSecret) => {
    const errors = await validate(
      plainToInstance(CreateHubDto, { ...base, hubSecret }),
    );

    expect(errors.map((error) => error.property)).toContain('hubSecret');
    expect(
      errors
        .flatMap((error) => Object.values(error.constraints ?? {}))
        .join(' '),
    ).not.toContain(String(hubSecret).trim() || 'x@@');
  });

  it('UpdateHubDto no admite hubSecret (el secret solo se rota por su endpoint)', async () => {
    const errors = await validate(
      plainToInstance(UpdateHubDto, { hubSecret: GOOD }),
      { whitelist: true, forbidNonWhitelisted: true },
    );

    expect(errors.map((error) => error.property)).toContain('hubSecret');
  });
});

describe('accessType en los DTOs', () => {
  const base = {
    hubId: 'gate-A',
    location: 'Portón',
    organizationId: '11111111-1111-4111-8111-111111111111',
  };

  it.each(['vehicular', 'pedestrian', 'all', undefined])(
    'CreateHubDto acepta %p',
    async (accessType) => {
      const dto = plainToInstance(CreateHubDto, { ...base, accessType });
      expect(await validate(dto)).toHaveLength(0);
    },
  );

  it.each(['gate', 'VEHICULAR', '', 1])(
    'CreateHubDto rechaza %p',
    async (accessType) => {
      const dto = plainToInstance(CreateHubDto, { ...base, accessType });
      const errors = await validate(dto);
      expect(errors.map((error) => error.property)).toContain('accessType');
    },
  );

  it('UpdateHubDto acepta accessType y rechaza uno inválido', async () => {
    expect(
      await validate(
        plainToInstance(UpdateHubDto, { accessType: 'pedestrian' }),
      ),
    ).toHaveLength(0);
    const errors = await validate(
      plainToInstance(UpdateHubDto, { accessType: 'otro' }),
    );
    expect(errors.map((error) => error.property)).toContain('accessType');
  });
});
