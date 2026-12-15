import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  buildRoleInUseBody,
  buildRoleRestoreBlockedBody,
  RolesService,
  ROLE_NAME_TAKEN_MESSAGE,
  type RoleEditor,
  type RoleScope,
} from './roles.service';
import { Role } from './entities/role.entity';
import { Permission } from '../permissions/entities/permission.entity';
import { DEFAULT_ROLES } from '../common/constants/default-roles.constant';
import {
  createMockRepository,
  type MockRepository,
} from '../test-utils/mock-repository';

const SUPER_ADMIN: RoleEditor = {
  isSuperAdmin: true,
  organizationId: null,
  userId: 'user-super',
  permissionNames: new Set(['roles.update', 'roles.assign-permissions']),
};
/** Super-admin al que le falta el permiso de la ruta de permisos (no debería pasar, pero se exige). */
const SUPER_ADMIN_WITHOUT_ASSIGN: RoleEditor = {
  ...SUPER_ADMIN,
  permissionNames: new Set(['roles.update']),
};
const ADMIN: RoleEditor = {
  isSuperAdmin: false,
  organizationId: 'org-1',
  userId: 'user-admin',
  permissionNames: new Set(['roles.update', 'roles.assign-permissions']),
};
const ADMIN_NO_ORG: RoleScope = { isSuperAdmin: false, organizationId: null };

function customRole(overrides: Partial<Role> = {}): Role {
  return {
    id: 'role-custom',
    name: 'Jardinero',
    description: 'Áreas verdes',
    permissions: [],
    deletedAt: null,
    deletedById: null,
    ...overrides,
  } as unknown as Role;
}

function permission(name: string): Permission {
  const [module] = name.split('.');
  return { id: `id-${name}`, name, module } as unknown as Permission;
}

/** QueryBuilder encadenable que resuelve `execute`/`getCount` con lo indicado. */
function fakeQueryBuilder(result: { affected?: number; count?: number }) {
  const qb = {
    where: jest.fn(),
    andWhere: jest.fn(),
    update: jest.fn(),
    set: jest.fn(),
    execute: jest.fn().mockResolvedValue({ affected: result.affected ?? 1 }),
    getCount: jest.fn().mockResolvedValue(result.count ?? 0),
  };
  qb.where.mockReturnValue(qb);
  qb.andWhere.mockReturnValue(qb);
  qb.update.mockReturnValue(qb);
  qb.set.mockReturnValue(qb);
  return qb;
}

/**
 * Rediseño de Roles: borrado lógico, nombre único sin distinguir mayúsculas,
 * permisos al crear, edición atómica, permisos de plataforma vetados y
 * conteos por rol (más las reglas de P5/D10: solo el super-admin muta y los
 * roles de sistema son inmutables).
 */
describe('RolesService', () => {
  let service: RolesService;
  let roleRepository: MockRepository<Role>;
  let permissionRepository: MockRepository<Permission>;
  let dataSource: { query: jest.Mock; transaction: jest.Mock };
  let manager: {
    query: jest.Mock;
    findOne: jest.Mock;
    findBy: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    createQueryBuilder: jest.Mock;
  };
  let lockedRows: Array<{ id: string }>;
  let usage: { userCount: number; cameraCount: number };
  let nameQb: ReturnType<typeof fakeQueryBuilder>;
  let mutationQb: ReturnType<typeof fakeQueryBuilder>;

  /** `findOne` del repositorio y del manager devuelven el rol pedido por id. */
  function useRoles(...roles: Role[]): void {
    const find = (options: { where: { id: string } }) =>
      Promise.resolve(
        roles.find((role) => role.id === options.where.id) ?? null,
      );
    roleRepository.findOne.mockImplementation(find);
    manager.findOne.mockImplementation((_entity: unknown, options) =>
      find(options as { where: { id: string } }),
    );
  }

  beforeEach(async () => {
    roleRepository = createMockRepository<Role>();
    permissionRepository = createMockRepository<Permission>();
    lockedRows = [{ id: 'role-custom' }];
    nameQb = fakeQueryBuilder({ count: 0 });
    mutationQb = fakeQueryBuilder({ affected: 1 });
    usage = { userCount: 0, cameraCount: 0 };
    manager = {
      // `SELECT ... FOR UPDATE` del borrado devuelve la fila del rol; el resto es el conteo de uso.
      query: jest.fn((sql: string) =>
        Promise.resolve(
          sql.includes('FOR UPDATE')
            ? lockedRows
            : [{ userCount: usage.userCount, cameraCount: usage.cameraCount }],
        ),
      ),
      findOne: jest.fn(),
      findBy: jest.fn().mockResolvedValue([]),
      create: jest.fn((_entity: unknown, data: Partial<Role>) => ({ ...data })),
      save: jest.fn((role: Role) =>
        Promise.resolve({ ...role, id: 'role-new' }),
      ),
      createQueryBuilder: jest.fn((entity?: unknown) =>
        entity ? nameQb : mutationQb,
      ),
    };
    dataSource = {
      query: jest.fn().mockResolvedValue([]),
      transaction: jest.fn((work: (m: typeof manager) => Promise<unknown>) =>
        work(manager),
      ),
    };
    roleRepository.createQueryBuilder.mockReturnValue(mutationQb);
    roleRepository.find.mockResolvedValue([]);
    useRoles(customRole());

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RolesService,
        { provide: getRepositoryToken(Role), useValue: roleRepository },
        {
          provide: getRepositoryToken(Permission),
          useValue: permissionRepository,
        },
        { provide: DataSource, useValue: dataSource },
      ],
    }).compile();

    service = module.get<RolesService>(RolesService);
  });

  describe('crear', () => {
    it('solo el super-admin; aun con el permiso de la ruta, otro actor recibe 403', async () => {
      await expect(service.create({ name: 'Nuevo' }, ADMIN)).rejects.toThrow(
        ForbiddenException,
      );
      expect(dataSource.transaction).not.toHaveBeenCalled();
    });

    it('guarda los permisos pedidos, en una transacción, y recorta el nombre', async () => {
      const read = permission('visits.read');
      const create = permission('visits.create');
      manager.findBy.mockResolvedValue([read, create]);
      roleRepository.find.mockResolvedValue([]);
      useRoles(customRole({ id: 'role-new', name: 'Jardinero' }));

      await service.create(
        {
          name: '  Jardinero  ',
          description: ' Mantención ',
          permissionIds: [read.id, create.id, read.id],
        },
        SUPER_ADMIN,
      );

      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
      expect(manager.create).toHaveBeenCalledWith(Role, {
        name: 'Jardinero',
        description: 'Mantención',
        permissions: [read, create],
      });
      expect(manager.save).toHaveBeenCalledTimes(1);
    });

    it('sin permissionIds nace sin permisos', async () => {
      useRoles(customRole({ id: 'role-new' }));
      await service.create({ name: 'Jardinero' }, SUPER_ADMIN);

      expect(manager.create).toHaveBeenCalledWith(Role, {
        name: 'Jardinero',
        description: undefined,
        permissions: [],
      });
    });

    it('nombre ya tomado por un rol activo (sin distinguir mayúsculas) -> 400 y no guarda', async () => {
      nameQb.getCount.mockResolvedValue(1);

      const attempt = service.create({ name: 'jardinero' }, SUPER_ADMIN);

      await expect(attempt).rejects.toThrow(BadRequestException);
      await expect(attempt).rejects.toThrow(ROLE_NAME_TAKEN_MESSAGE);
      expect(nameQb.where).toHaveBeenCalledWith(
        'lower(role.name) = lower(:name)',
        {
          name: 'jardinero',
        },
      );
      expect(manager.save).not.toHaveBeenCalled();
    });

    it('carrera: el índice único responde 23505 -> el mismo 400, no 500', async () => {
      manager.save.mockRejectedValue(
        Object.assign(new Error('dup'), { code: '23505' }),
      );

      await expect(
        service.create({ name: 'Jardinero' }, SUPER_ADMIN),
      ).rejects.toThrow(ROLE_NAME_TAKEN_MESSAGE);
    });

    it('un permiso del módulo platform -> 400 y no guarda', async () => {
      const hubs = permission('platform.manage-hubs');
      manager.findBy.mockResolvedValue([hubs]);

      const attempt = service.create(
        { name: 'Técnico', permissionIds: [hubs.id] },
        SUPER_ADMIN,
      );

      await expect(attempt).rejects.toThrow(BadRequestException);
      await expect(attempt).rejects.toThrow('platform.manage-hubs');
      expect(manager.save).not.toHaveBeenCalled();
    });

    it('un permiso inexistente -> 404 y no guarda', async () => {
      manager.findBy.mockResolvedValue([]);

      await expect(
        service.create(
          { name: 'Técnico', permissionIds: ['p-x'] },
          SUPER_ADMIN,
        ),
      ).rejects.toThrow(NotFoundException);
      expect(manager.save).not.toHaveBeenCalled();
    });

    it('nadie crea un rol con el nombre de un rol de sistema', async () => {
      await expect(
        service.create({ name: ' Administrador ' }, SUPER_ADMIN),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('listar y leer', () => {
    const jardinero = () => customRole({ id: 'r1' });
    const residente = () =>
      customRole({ id: 'r2', name: 'Residente', permissions: [] });

    it('marca isSystem y agrega los conteos del super-admin con 3 consultas agregadas (sin filtro de condominio)', async () => {
      roleRepository.find.mockResolvedValue([jardinero(), residente()]);
      dataSource.query
        .mockResolvedValueOnce([{ roleId: 'r1', count: 3 }])
        .mockResolvedValueOnce([{ roleId: 'r1', count: 2 }])
        .mockResolvedValueOnce([{ count: 9 }]);

      const roles = await service.findAll(SUPER_ADMIN);

      expect(roles.map((role) => [role.name, role.isSystem])).toEqual([
        ['Jardinero', false],
        ['Residente', true],
      ]);
      expect(
        roles.map((role) => [
          role.userCount,
          role.cameraCount,
          role.cameraTotal,
        ]),
      ).toEqual([
        [3, 2, 9],
        [0, 0, 9],
      ]);
      expect(dataSource.query).toHaveBeenCalledTimes(3);
      const sql = dataSource.query.mock.calls.map((call: [string]) => call[0]);
      expect(sql[0]).not.toContain('member');
      expect(sql[1]).not.toContain('INNER JOIN camera ');
      expect(roleRepository.find).toHaveBeenCalledWith({
        relations: ['permissions'],
        order: { name: 'ASC' },
      });
    });

    it('otro actor: personas y cámaras acotadas a SU condominio', async () => {
      roleRepository.find.mockResolvedValue([jardinero()]);
      dataSource.query
        .mockResolvedValueOnce([{ roleId: 'r1', count: 1 }])
        .mockResolvedValueOnce([{ roleId: 'r1', count: 4 }])
        .mockResolvedValueOnce([{ count: 6 }]);

      const [role] = await service.findAll(ADMIN);

      expect([role.userCount, role.cameraCount, role.cameraTotal]).toEqual([
        1, 4, 6,
      ]);
      const calls = dataSource.query.mock.calls as Array<[string, unknown[]]>;
      expect(calls[0][0]).toContain('INNER JOIN member m');
      expect(calls[0][1]).toEqual([['r1'], 'org-1']);
      expect(calls[1][0]).toContain('c."organizationId" = $2');
      expect(calls[2][1]).toEqual(['org-1']);
    });

    it('actor sin condominio: todo en cero y sin consultas de conteo', async () => {
      roleRepository.find.mockResolvedValue([jardinero()]);

      const [role] = await service.findAll(ADMIN_NO_ORG);

      expect([role.userCount, role.cameraCount, role.cameraTotal]).toEqual([
        0, 0, 0,
      ]);
      expect(dataSource.query).not.toHaveBeenCalled();
    });

    it('?deleted=only sin ser super-admin -> 403', async () => {
      await expect(service.findAll(ADMIN, { deleted: 'only' })).rejects.toThrow(
        ForbiddenException,
      );
      expect(roleRepository.find).not.toHaveBeenCalled();
    });

    it('?deleted=only lista los eliminados con deletedAt y deletedBy {id,name}', async () => {
      const deletedAt = new Date('2026-12-01T10:00:00Z');
      roleRepository.find.mockResolvedValue([
        customRole({ id: 'r9', deletedAt, deletedById: 'u1' }),
        customRole({ id: 'r8', name: 'Otro', deletedAt, deletedById: null }),
      ]);
      dataSource.query
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ count: 0 }])
        .mockResolvedValueOnce([{ id: 'u1', name: 'Ana Pérez' }]);

      const roles = await service.findAll(SUPER_ADMIN, { deleted: 'only' });

      expect(roleRepository.find).toHaveBeenCalledWith(
        expect.objectContaining({ withDeleted: true }),
      );
      expect(roles[0]).toMatchObject({
        id: 'r9',
        deletedAt,
        deletedBy: { id: 'u1', name: 'Ana Pérez' },
      });
      expect(roles[1]).toMatchObject({ id: 'r8', deletedBy: null });
    });

    it('GET /roles/:id: carga los permisos pero NO los usuarios, con conteos', async () => {
      dataSource.query
        .mockResolvedValueOnce([{ roleId: 'role-custom', count: 2 }])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ count: 5 }]);

      const role = await service.getRole('role-custom', SUPER_ADMIN);

      expect(roleRepository.findOne).toHaveBeenCalledWith({
        where: { id: 'role-custom' },
        relations: ['permissions'],
      });
      expect([role.userCount, role.cameraCount, role.cameraTotal]).toEqual([
        2, 0, 5,
      ]);
    });

    it('un rol eliminado no se lee por id (404)', async () => {
      roleRepository.findOne.mockResolvedValue(null);

      await expect(service.getRole('role-custom', SUPER_ADMIN)).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('editar (una sola operación)', () => {
    it('nombre, descripción y permisos se guardan juntos en una transacción', async () => {
      const read = permission('visits.read');
      manager.findBy.mockResolvedValue([read]);
      const role = customRole();
      useRoles(role);

      await service.update(
        'role-custom',
        {
          name: ' Jardinero jefe ',
          description: 'x',
          permissionIds: [read.id],
        },
        SUPER_ADMIN,
      );

      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
      expect(manager.save).toHaveBeenCalledTimes(1);
      expect(manager.save).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Jardinero jefe',
          description: 'x',
          permissions: [read],
        }),
      );
    });

    it('sin permissionIds no toca los permisos', async () => {
      const existing = permission('visits.read');
      useRoles(customRole({ permissions: [existing] }));

      await service.update(
        'role-custom',
        { description: 'nueva' },
        SUPER_ADMIN,
      );

      expect(manager.findBy).not.toHaveBeenCalled();
      expect(manager.save).toHaveBeenCalledWith(
        expect.objectContaining({ permissions: [existing] }),
      );
    });

    it('permissionIds vacío los quita todos', async () => {
      useRoles(customRole({ permissions: [permission('visits.read')] }));

      await service.update('role-custom', { permissionIds: [] }, SUPER_ADMIN);

      expect(manager.save).toHaveBeenCalledWith(
        expect.objectContaining({ permissions: [] }),
      );
    });

    it('cambiar solo las mayúsculas del propio nombre no choca consigo mismo', async () => {
      await service.update('role-custom', { name: 'JARDINERO' }, SUPER_ADMIN);

      expect(nameQb.andWhere).toHaveBeenCalledWith('role.id <> :excludeId', {
        excludeId: 'role-custom',
      });
      expect(manager.save).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'JARDINERO' }),
      );
    });

    it('nombre de otro rol activo -> 400 y no guarda nada (ni los permisos)', async () => {
      nameQb.getCount.mockResolvedValue(1);

      await expect(
        service.update(
          'role-custom',
          { name: 'Conserjería', permissionIds: [] },
          SUPER_ADMIN,
        ),
      ).rejects.toThrow(ROLE_NAME_TAKEN_MESSAGE);
      expect(manager.save).not.toHaveBeenCalled();
    });

    it('permiso de plataforma -> 400 (los cambios de nombre tampoco se guardan)', async () => {
      manager.findBy.mockResolvedValue([
        permission('platform.manage-organizations'),
      ]);

      await expect(
        service.update(
          'role-custom',
          { name: 'Otro', permissionIds: ['id-platform.manage-organizations'] },
          SUPER_ADMIN,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(manager.save).not.toHaveBeenCalled();
    });

    it('un rol eliminado o inexistente -> 404', async () => {
      useRoles();

      await expect(
        service.update('role-custom', { name: 'x' }, SUPER_ADMIN),
      ).rejects.toThrow(NotFoundException);
    });

    it('403 para quien no es super-admin', async () => {
      await expect(
        service.update('role-custom', { name: 'Otro' }, ADMIN),
      ).rejects.toThrow(ForbiddenException);
      expect(manager.save).not.toHaveBeenCalled();
    });
  });

  describe('roles de sistema inmutables (ni el super-admin por la API)', () => {
    it.each(DEFAULT_ROLES.map((role) => role.name))(
      '"%s": renombrar, borrar o cambiar permisos -> 403',
      async (name) => {
        const role = customRole({ id: `sys-${name}`, name });
        useRoles(role);

        await expect(
          service.update(role.id, { name: 'Renombrado' }, SUPER_ADMIN),
        ).rejects.toThrow(ForbiddenException);
        await expect(service.remove(role.id, SUPER_ADMIN)).rejects.toThrow(
          ForbiddenException,
        );
        await expect(
          service.updateRolePermissions(role.id, [], SUPER_ADMIN),
        ).rejects.toThrow(ForbiddenException);

        expect(manager.save).not.toHaveBeenCalled();
        expect(mutationQb.execute).not.toHaveBeenCalled();
      },
    );

    it('un rol personalizado no se puede renombrar a un nombre de sistema', async () => {
      await expect(
        service.update(
          'role-custom',
          { name: 'Super Administrador' },
          SUPER_ADMIN,
        ),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('PUT permisos', () => {
    it('reemplaza los permisos (ids deduplicados) y devuelve {message, role}', async () => {
      const read = permission('visits.read');
      manager.findBy.mockResolvedValue([read]);

      const result = await service.updateRolePermissions(
        'role-custom',
        [read.id, read.id],
        SUPER_ADMIN,
      );

      expect(manager.save).toHaveBeenCalledWith(
        expect.objectContaining({ permissions: [read] }),
      );
      expect(result.message).toBe(
        'Permisos actualizados para el rol Jardinero',
      );
      expect(result.role.id).toBe('role-custom');
    });

    it('permiso inexistente -> 404; de plataforma -> 400', async () => {
      manager.findBy.mockResolvedValueOnce([]);
      await expect(
        service.updateRolePermissions('role-custom', ['p-x'], SUPER_ADMIN),
      ).rejects.toThrow(NotFoundException);

      manager.findBy.mockResolvedValueOnce([
        permission('platform.manage-hubs'),
      ]);
      await expect(
        service.updateRolePermissions(
          'role-custom',
          ['id-platform.manage-hubs'],
          SUPER_ADMIN,
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('eliminar (borrado lógico)', () => {
    it('403 para quien no es super-admin', async () => {
      await expect(service.remove('role-custom', ADMIN)).rejects.toThrow(
        ForbiddenException,
      );
      expect(mutationQb.execute).not.toHaveBeenCalled();
      expect(dataSource.transaction).not.toHaveBeenCalled();
    });

    it('sin personas ni cámaras: marca deletedAt/deletedById (no borra la fila)', async () => {
      await expect(service.remove('role-custom', SUPER_ADMIN)).resolves.toEqual(
        {
          message: 'Rol eliminado exitosamente',
          deleted: true,
        },
      );

      expect(mutationQb.update).toHaveBeenCalledWith(Role);
      expect(mutationQb.set).toHaveBeenCalledWith({
        deletedAt: expect.any(Function) as unknown,
        deletedById: 'user-super',
      });
      const conditions = mutationQb.andWhere.mock.calls
        .map((call: [string]) => call[0])
        .join(' ');
      expect(conditions).toContain('user_roles_role');
      expect(conditions).toContain('camera_roles');
      expect(roleRepository.delete).not.toHaveBeenCalled();
    });

    it('carrera con una asignación: bloquea la fila del rol (FOR UPDATE) en una transacción ANTES del UPDATE', async () => {
      const order: string[] = [];
      manager.query.mockImplementation((sql: string) => {
        order.push(sql.includes('FOR UPDATE') ? 'lock' : 'query');
        return Promise.resolve(lockedRows);
      });
      mutationQb.execute.mockImplementation(() => {
        order.push('update');
        return Promise.resolve({ affected: 1 });
      });

      await service.remove('role-custom', SUPER_ADMIN);

      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
      expect(order).toEqual(['lock', 'update']);
      const [sql, params] = manager.query.mock.calls[0] as [string, string[]];
      expect(sql).toMatch(
        /FROM "role" WHERE "id" = \$1 AND "deletedAt" IS NULL FOR UPDATE/,
      );
      expect(params).toEqual(['role-custom']);
    });

    it('el conteo del 409 se lee dentro de la misma transacción (ve lo que confirmó la asignación)', async () => {
      mutationQb.execute.mockResolvedValue({ affected: 0 });
      usage = { userCount: 1, cameraCount: 0 };

      await expect(service.remove('role-custom', SUPER_ADMIN)).rejects.toThrow(
        ConflictException,
      );

      expect(manager.query).toHaveBeenCalledTimes(2);
      expect(dataSource.query).not.toHaveBeenCalled();
    });

    it('con personas -> 409 con motivo y conteos', async () => {
      mutationQb.execute.mockResolvedValue({ affected: 0 });
      usage = { userCount: 3, cameraCount: 0 };

      const error = await service
        .remove('role-custom', SUPER_ADMIN)
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toEqual({
        statusCode: 409,
        error: 'Conflict',
        message: 'Lo tienen 3 personas. Cámbiales el rol antes de eliminarlo.',
        userCount: 3,
        cameraCount: 0,
      });
    });

    it('con cámaras -> 409 con motivo y conteos', async () => {
      mutationQb.execute.mockResolvedValue({ affected: 0 });
      usage = { userCount: 0, cameraCount: 2 };

      const error = await service
        .remove('role-custom', SUPER_ADMIN)
        .catch((e: unknown) => e);

      expect((error as ConflictException).getResponse()).toMatchObject({
        message:
          'Lo usan 2 cámaras. Quítalo de esas cámaras antes de eliminarlo.',
        userCount: 0,
        cameraCount: 2,
      });
    });

    it('si otro request ya lo eliminó (sin uso) -> 404', async () => {
      mutationQb.execute.mockResolvedValue({ affected: 0 });

      await expect(service.remove('role-custom', SUPER_ADMIN)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('si otro request lo eliminó entre la lectura y el bloqueo -> 404 y no intenta el UPDATE', async () => {
      lockedRows = [];

      await expect(service.remove('role-custom', SUPER_ADMIN)).rejects.toThrow(
        NotFoundException,
      );
      expect(mutationQb.execute).not.toHaveBeenCalled();
    });

    it('un fallo inesperado de BD -> 500, no se filtra el detalle', async () => {
      manager.query.mockRejectedValue(new Error('connection reset'));

      await expect(service.remove('role-custom', SUPER_ADMIN)).rejects.toThrow(
        'Error al eliminar el rol',
      );
    });

    it('rol inexistente o ya eliminado -> 404', async () => {
      useRoles();

      await expect(service.remove('nope', SUPER_ADMIN)).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('mensajes del 409', () => {
    it.each([
      [1, 0, 'Lo tiene 1 persona. Cámbiale el rol antes de eliminarlo.'],
      [3, 0, 'Lo tienen 3 personas. Cámbiales el rol antes de eliminarlo.'],
      [0, 1, 'Lo usa 1 cámara. Quítalo de esa cámara antes de eliminarlo.'],
      [
        3,
        2,
        'Lo tienen 3 personas y lo usan 2 cámaras. Cámbiales el rol y quítalo de esas cámaras antes de eliminarlo.',
      ],
    ])('%i personas, %i cámaras', (users, cameras, message) => {
      expect(buildRoleInUseBody(users, cameras)).toEqual({
        statusCode: 409,
        error: 'Conflict',
        message,
        userCount: users,
        cameraCount: cameras,
      });
    });
  });

  describe('mensajes del 409 al restaurar', () => {
    it.each([
      [
        1,
        0,
        'No se puede restaurar el rol: aún lo tiene 1 persona. Quita esas asignaciones antes de restaurarlo.',
      ],
      [
        0,
        3,
        'No se puede restaurar el rol: aún lo usan 3 cámaras. Quita esas asignaciones antes de restaurarlo.',
      ],
    ])('%i personas, %i cámaras', (users, cameras, message) => {
      expect(buildRoleRestoreBlockedBody(users, cameras)).toEqual({
        statusCode: 409,
        error: 'Conflict',
        message,
        userCount: users,
        cameraCount: cameras,
      });
    });
  });

  describe('PATCH con permissionIds exige además roles.assign-permissions', () => {
    it('sin ese permiso -> 403 y no guarda nada (aunque sea super-admin)', async () => {
      await expect(
        service.update(
          'role-custom',
          { permissionIds: [] },
          SUPER_ADMIN_WITHOUT_ASSIGN,
        ),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        service.update(
          'role-custom',
          { permissionIds: [] },
          SUPER_ADMIN_WITHOUT_ASSIGN,
        ),
      ).rejects.toThrow('roles.assign-permissions');
      expect(dataSource.transaction).not.toHaveBeenCalled();
      expect(manager.save).not.toHaveBeenCalled();
    });

    it('sin permissionIds basta con roles.update (no se exige el otro permiso)', async () => {
      await service.update(
        'role-custom',
        { description: 'nueva' },
        SUPER_ADMIN_WITHOUT_ASSIGN,
      );

      expect(manager.save).toHaveBeenCalledTimes(1);
    });

    it('quien no es super-admin recibe 403 por serlo, antes de mirar el permiso', async () => {
      await expect(
        service.update('role-custom', { permissionIds: [] }, ADMIN),
      ).rejects.toThrow('super-admin');
    });
  });

  describe('veto a permisos de plataforma (módulo o prefijo, sin mayúsculas ni espacios)', () => {
    it.each([
      ['módulo exacto', { name: 'x.manage', module: 'platform' }],
      ['módulo con mayúsculas', { name: 'x.manage', module: 'Platform' }],
      ['módulo con espacios', { name: 'x.manage', module: '  PLATFORM ' }],
      [
        'prefijo en el nombre con otro módulo',
        { name: 'platform.manage-hubs', module: 'hubs' },
      ],
      [
        'prefijo con mayúsculas',
        { name: 'Platform.manage-hubs', module: 'hubs' },
      ],
    ])('%s -> 400 y no guarda', async (_label, data) => {
      manager.findBy.mockResolvedValueOnce([{ id: 'id-p', ...data }]);

      await expect(
        service.update('role-custom', { permissionIds: ['id-p'] }, SUPER_ADMIN),
      ).rejects.toThrow(BadRequestException);
      expect(manager.save).not.toHaveBeenCalled();
    });

    it('un permiso normal (aunque su nombre contenga "platform" en medio) pasa', async () => {
      manager.findBy.mockResolvedValueOnce([
        {
          id: 'id-ok',
          name: 'reports.platform-usage',
          module: 'reports',
        },
      ]);

      await service.update(
        'role-custom',
        { permissionIds: ['id-ok'] },
        SUPER_ADMIN,
      );

      expect(manager.save).toHaveBeenCalledTimes(1);
    });
  });

  describe('restaurar', () => {
    const deleted = () =>
      customRole({ deletedAt: new Date(), deletedById: 'user-super' });

    it('403 para quien no es super-admin', async () => {
      await expect(service.restore('role-custom', ADMIN)).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('rol inexistente -> 404', async () => {
      roleRepository.findOne.mockResolvedValue(null);

      await expect(service.restore('nope', SUPER_ADMIN)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('un rol que no está eliminado -> 400', async () => {
      roleRepository.findOne.mockResolvedValue(customRole());

      await expect(service.restore('role-custom', SUPER_ADMIN)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('limpia deletedAt/deletedById y devuelve el rol con conteos', async () => {
      roleRepository.findOne
        .mockResolvedValueOnce(deleted())
        .mockResolvedValue(customRole());

      const role = await service.restore('role-custom', SUPER_ADMIN);

      expect(roleRepository.findOne).toHaveBeenNthCalledWith(1, {
        where: { id: 'role-custom' },
        withDeleted: true,
      });
      expect(mutationQb.set).toHaveBeenCalledWith({
        deletedAt: null,
        deletedById: null,
      });
      expect(role.id).toBe('role-custom');
    });

    it('con personas o cámaras ligadas (quedaron por una carrera) -> 409 con conteos y NO restaura', async () => {
      roleRepository.findOne.mockResolvedValue(deleted());
      usage = { userCount: 2, cameraCount: 1 };

      const error = await service
        .restore('role-custom', SUPER_ADMIN)
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toEqual({
        statusCode: 409,
        error: 'Conflict',
        message:
          'No se puede restaurar el rol: aún lo tienen 2 personas y lo usa 1 cámara. Quita esas asignaciones antes de restaurarlo.',
        userCount: 2,
        cameraCount: 1,
      });
      expect(mutationQb.execute).not.toHaveBeenCalled();
    });

    it('otro rol activo ya tiene el nombre -> 409 y no restaura', async () => {
      roleRepository.findOne.mockResolvedValue(deleted());
      nameQb.getCount.mockResolvedValue(1);

      const attempt = service.restore('role-custom', SUPER_ADMIN);

      await expect(attempt).rejects.toThrow(ConflictException);
      await expect(attempt).rejects.toThrow(ROLE_NAME_TAKEN_MESSAGE);
      expect(mutationQb.execute).not.toHaveBeenCalled();
    });

    it('carrera: 23505 al restaurar -> 409 (no 400 ni 500)', async () => {
      roleRepository.findOne.mockResolvedValue(deleted());
      mutationQb.execute.mockRejectedValue(
        Object.assign(new Error('dup'), { code: '23505' }),
      );

      await expect(service.restore('role-custom', SUPER_ADMIN)).rejects.toThrow(
        ConflictException,
      );
    });
  });
});
