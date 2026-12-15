import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { CreateVehicleDto } from './dto/create-vehicle.dto';
import { UpdateVehicleDto } from './dto/update-vehicle.dto';
import {
  ListVehiclePassagesQueryDto,
  ListVehiclesQueryDto,
} from './dto/list-vehicles-query.dto';

const pipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
});

function body<T>(
  metatype: new () => T,
  value: Record<string, unknown>,
): Promise<T> {
  return pipe.transform(value, { type: 'body', metatype }) as Promise<T>;
}

function query<T>(
  metatype: new () => T,
  value: Record<string, unknown>,
): Promise<T> {
  return pipe.transform(value, { type: 'query', metatype }) as Promise<T>;
}

describe('CreateVehicleDto / UpdateVehicleDto — patente normalizada', () => {
  it.each([
    ['kj-tr 42', 'KJTR42'],
    ['  abcd12 ', 'ABCD12'],
    ['KJ·TR·42', 'KJTR42'],
    ['ab.12', 'AB12'],
    ['ABC123', 'ABC123'],
  ])('crear: %j se guarda como %j', async (input, expected) => {
    const dto = await body(CreateVehicleDto, { plate: input });
    expect(dto.plate).toBe(expected);
  });

  it('no exige el formato chileno: acepta 2 a 16 alfanuméricos', async () => {
    await expect(
      body(CreateVehicleDto, { plate: 'A1' }),
    ).resolves.toBeDefined();
    await expect(
      body(CreateVehicleDto, { plate: 'ABCDEFGH12345678' }),
    ).resolves.toBeDefined();
  });

  it.each([
    ['vacía', ''],
    ['solo símbolos', '---'],
    ['un carácter', 'A'],
    ['17 caracteres', 'ABCDEFGH123456789'],
    ['solo espacios', '   '],
  ])('crear: patente %s -> 400', async (_name, plate) => {
    await expect(body(CreateVehicleDto, { plate })).rejects.toThrow(
      BadRequestException,
    );
  });

  it.each([null, 123, undefined, {}])(
    'crear: patente no textual (%j) -> 400',
    async (plate) => {
      await expect(body(CreateVehicleDto, { plate })).rejects.toThrow(
        BadRequestException,
      );
    },
  );

  it('editar: la patente se normaliza igual; ausente se mantiene ausente', async () => {
    const withPlate = await body(UpdateVehicleDto, { plate: 'kj-tr 42' });
    expect(withPlate.plate).toBe('KJTR42');

    const without = await body(UpdateVehicleDto, { color: 'Rojo' });
    expect(without.plate).toBeUndefined();
  });

  it('editar: patente inválida -> 400', async () => {
    await expect(body(UpdateVehicleDto, { plate: '-' })).rejects.toThrow(
      BadRequestException,
    );
    await expect(
      body(UpdateVehicleDto, { plate: 'A'.repeat(17) }),
    ).rejects.toThrow(BadRequestException);
  });

  it.each([
    ['brand', 128],
    ['model', 64],
    ['color', 32],
  ])(
    '%s: acepta el largo de la columna y rechaza uno más',
    async (field, max) => {
      await expect(
        body(CreateVehicleDto, { plate: 'ABCD12', [field]: 'x'.repeat(max) }),
      ).resolves.toBeDefined();
      await expect(
        body(CreateVehicleDto, {
          plate: 'ABCD12',
          [field]: 'x'.repeat(max + 1),
        }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        body(UpdateVehicleDto, { [field]: 'x'.repeat(max + 1) }),
      ).rejects.toThrow(BadRequestException);
    },
  );
});

describe('ListVehiclesQueryDto', () => {
  it('convierte los tipos de la query string', async () => {
    const dto = await query(ListVehiclesQueryDto, {
      limit: '20',
      offset: '40',
      search: 'toy',
      group: 'service',
      active: 'false',
      sort: 'plate',
    });

    expect(dto).toEqual({
      limit: 20,
      offset: 40,
      search: 'toy',
      group: 'service',
      active: false,
      sort: 'plate',
    });
    expect((await query(ListVehiclesQueryDto, { active: 'true' })).active).toBe(
      true,
    );
  });

  it('todo es opcional', async () => {
    await expect(query(ListVehiclesQueryDto, {})).resolves.toEqual({});
  });

  it.each([
    [{ group: 'admins' }],
    [{ sort: 'random' }],
    [{ active: 'yes' }],
    [{ active: '' }],
    [{ limit: '0' }],
    [{ limit: '101' }],
    [{ limit: 'abc' }],
    [{ offset: '-1' }],
    [{ offset: '100001' }],
    [{ search: 'x'.repeat(101) }],
    [{ unknown: '1' }],
  ])('valor inválido %j -> 400', async (value) => {
    await expect(query(ListVehiclesQueryDto, value)).rejects.toThrow(
      BadRequestException,
    );
  });
});

describe('ListVehiclePassagesQueryDto', () => {
  it('limit por defecto lo resuelve el servicio; acepta 1 a 20', async () => {
    await expect(query(ListVehiclePassagesQueryDto, {})).resolves.toEqual({});
    await expect(
      query(ListVehiclePassagesQueryDto, { limit: '20' }),
    ).resolves.toEqual({ limit: 20 });
  });

  it.each([['0'], ['21'], ['-3'], ['x'], ['1.5']])(
    'limit %j -> 400',
    async (limit) => {
      await expect(
        query(ListVehiclePassagesQueryDto, { limit }),
      ).rejects.toThrow(BadRequestException);
    },
  );
});
