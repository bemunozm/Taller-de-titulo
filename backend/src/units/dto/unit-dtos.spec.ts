import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { CreateBulkUnitsDto } from './create-bulk-units.dto';
import { CreateUnitDto } from './create-unit.dto';
import { ListUnitsQueryDto } from './list-units-query.dto';
import { UpdateUnitDto } from './update-unit.dto';

const pipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
});

function validate<T>(
  metatype: new () => T,
  body: Record<string, unknown>,
  type: 'body' | 'query' = 'body',
): Promise<unknown> {
  return pipe.transform(body, { type, metatype });
}

describe('DTO de unidades', () => {
  describe('CreateUnitDto', () => {
    it('acepta piso negativo y los límites del rango', async () => {
      await expect(
        validate(CreateUnitDto, { number: '1', floor: -20 }),
      ).resolves.toMatchObject({ floor: -20 });
      await expect(
        validate(CreateUnitDto, { number: '1', floor: 200 }),
      ).resolves.toMatchObject({ floor: 200 });
    });

    it.each([-21, 201, 1.5, '3'])('piso %p -> 400', async (floor) => {
      await expect(
        validate(CreateUnitDto, { number: '1', floor }),
      ).rejects.toThrow(BadRequestException);
    });

    it('número obligatorio, recortado y de hasta 16 caracteres', async () => {
      await expect(validate(CreateUnitDto, {})).rejects.toThrow(
        BadRequestException,
      );
      await expect(validate(CreateUnitDto, { number: '   ' })).rejects.toThrow(
        BadRequestException,
      );
      await expect(
        validate(CreateUnitDto, { number: '  12  ' }),
      ).resolves.toMatchObject({ number: '12' });
      await expect(
        validate(CreateUnitDto, { number: 'n'.repeat(17) }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        validate(CreateUnitDto, { number: 'n'.repeat(16) }),
      ).resolves.toBeDefined();
    });

    it('largos de bloque (16) y tipo (50) coherentes con la columna', async () => {
      await expect(
        validate(CreateUnitDto, { number: '1', block: 'b'.repeat(17) }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        validate(CreateUnitDto, { number: '1', type: 't'.repeat(51) }),
      ).rejects.toThrow(BadRequestException);
      // Los valores que ya se guardan no se renombran.
      await expect(
        validate(CreateUnitDto, { number: '1', type: 'Local Comercial' }),
      ).resolves.toMatchObject({ type: 'Local Comercial' });
    });
  });

  describe('UpdateUnitDto', () => {
    it('block, floor y type aceptan null (vaciar); number y active no', async () => {
      await expect(
        validate(UpdateUnitDto, { block: null, floor: null, type: null }),
      ).resolves.toMatchObject({ block: null, floor: null, type: null });
      await expect(validate(UpdateUnitDto, { number: null })).rejects.toThrow(
        BadRequestException,
      );
      await expect(validate(UpdateUnitDto, { number: '  ' })).rejects.toThrow(
        BadRequestException,
      );
      await expect(validate(UpdateUnitDto, { active: null })).rejects.toThrow(
        BadRequestException,
      );
      await expect(
        validate(UpdateUnitDto, { active: false }),
      ).resolves.toMatchObject({ active: false });
    });

    it('no acepta organizationId (la unidad no cambia de condominio)', async () => {
      await expect(
        validate(UpdateUnitDto, {
          organizationId: '22222222-2222-4222-8222-222222222222',
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('CreateBulkUnitsDto', () => {
    it('conserva lo que acepta (active, condominio) y valida piso y largos', async () => {
      await expect(
        validate(CreateBulkUnitsDto, {
          numberFrom: 1,
          numberTo: 5,
          floor: -3,
          active: false,
          type: 'Bodega',
          organizationId: '22222222-2222-4222-8222-222222222222',
        }),
      ).resolves.toMatchObject({ floor: -3, active: false });
      await expect(
        validate(CreateBulkUnitsDto, {
          numberFrom: 1,
          numberTo: 5,
          floor: -21,
        }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        validate(CreateBulkUnitsDto, {
          numberFrom: 1,
          numberTo: 1_000_000,
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('ListUnitsQueryDto', () => {
    it('page acepta hasta 100000 (el tope) y rechaza más con 400', async () => {
      await expect(
        validate(ListUnitsQueryDto, { page: '100000' }, 'query'),
      ).resolves.toMatchObject({ page: 100000 });
    });

    it('convierte page y limit, valida status y acota limit a 100', async () => {
      await expect(
        validate(
          ListUnitsQueryDto,
          { page: '2', limit: '10', status: 'occupied', search: 'A' },
          'query',
        ),
      ).resolves.toMatchObject({ page: 2, limit: 10, status: 'occupied' });
      for (const bad of [
        { status: 'borrada' },
        { limit: '101' },
        { limit: '0' },
        { page: '0' },
        { page: 'x' },
        // Sin tope, un page enorme llegaba al OFFSET de Postgres y daba 500.
        { page: '100001' },
        { page: '9999999999999' },
      ]) {
        await expect(validate(ListUnitsQueryDto, bad, 'query')).rejects.toThrow(
          BadRequestException,
        );
      }
    });
  });
});
