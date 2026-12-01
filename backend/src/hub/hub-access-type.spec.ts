import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateHubDto } from './dto/create-hub.dto';
import { UpdateHubDto } from './dto/update-hub.dto';
import { readHubAccessType, withHubAccessType } from './hub-access-type';

describe('readHubAccessType', () => {
  it.each([
    [{ accessType: 'vehicular' }, 'vehicular'],
    [{ accessType: 'pedestrian', relayPin: 4 }, 'pedestrian'],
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

describe('accessType en los DTOs', () => {
  const base = {
    hubId: 'gate-A',
    location: 'Portón',
    organizationId: '11111111-1111-4111-8111-111111111111',
  };

  it.each(['vehicular', 'pedestrian', undefined])(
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
