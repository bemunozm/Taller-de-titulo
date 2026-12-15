import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateRoleDto } from './create-role.dto';
import { UpdateRoleDto } from './update-role.dto';
import { ListRolesQueryDto } from './list-roles-query.dto';

const UUID = '6f1c1c1e-0b53-4b8e-9d66-0d1d0f6a8a11';

async function errorsOf<T extends object>(
  type: new () => T,
  plain: Record<string, unknown>,
): Promise<string[]> {
  const errors = await validate(plainToInstance(type, plain), {
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  return errors.flatMap((error) => Object.values(error.constraints ?? {}));
}

describe('DTOs de roles', () => {
  describe('CreateRoleDto', () => {
    it('acepta nombre y permisos válidos', async () => {
      expect(
        await errorsOf(CreateRoleDto, {
          name: 'Jardinero',
          permissionIds: [UUID],
        }),
      ).toEqual([]);
    });

    it('recorta el nombre y la descripción', () => {
      const dto = plainToInstance(CreateRoleDto, {
        name: '  Jardinero ',
        description: ' x ',
      });

      expect(dto.name).toBe('Jardinero');
      expect(dto.description).toBe('x');
    });

    it('un nombre solo de espacios es vacío -> error', async () => {
      expect(await errorsOf(CreateRoleDto, { name: '   ' })).toContain(
        'El nombre del rol es obligatorio',
      );
    });

    it('permissionIds debe ser un arreglo de UUID', async () => {
      expect(
        await errorsOf(CreateRoleDto, { name: 'A', permissionIds: 'x' }),
      ).toContain('Los permisos deben ser un array de IDs');
      expect(
        await errorsOf(CreateRoleDto, {
          name: 'A',
          permissionIds: ['no-uuid'],
        }),
      ).toContain('Cada permiso debe ser un ID válido');
    });

    it('rechaza campos desconocidos', async () => {
      expect(
        (await errorsOf(CreateRoleDto, { name: 'A', isSystem: true })).length,
      ).toBeGreaterThan(0);
    });
  });

  describe('UpdateRoleDto (PATCH)', () => {
    it('todo es opcional, también permissionIds', async () => {
      expect(await errorsOf(UpdateRoleDto, {})).toEqual([]);
      expect(await errorsOf(UpdateRoleDto, { permissionIds: [] })).toEqual([]);
    });

    it('hereda recorte y validación de permisos', async () => {
      expect(plainToInstance(UpdateRoleDto, { name: ' A ' }).name).toBe('A');
      expect(
        await errorsOf(UpdateRoleDto, { permissionIds: ['no-uuid'] }),
      ).toContain('Cada permiso debe ser un ID válido');
    });
  });

  describe('ListRolesQueryDto', () => {
    it('solo admite deleted=only', async () => {
      expect(await errorsOf(ListRolesQueryDto, {})).toEqual([]);
      expect(await errorsOf(ListRolesQueryDto, { deleted: 'only' })).toEqual(
        [],
      );
      expect(await errorsOf(ListRolesQueryDto, { deleted: 'all' })).toContain(
        'El filtro "deleted" solo admite el valor "only"',
      );
    });
  });
});
