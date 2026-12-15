import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ParseUuidLowercasePipe } from '../common/validation/parse-uuid-lowercase.pipe';
import { GUARDS_METADATA, ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { FindOperator, QueryFailedError, type Repository } from 'typeorm';
import { UnitsService } from './units.service';
import { UnitsController } from './units.controller';
import { Unit } from './entities/unit.entity';
import type { TenantContextService } from '../common/tenant/tenant-context.service';
import type { TenantActor } from '../common/tenant/tenant-actor';
import type { TenantContext } from '../common/tenant/tenant-context.types';
import { AuthGuard } from '../auth/auth.guard';
import { AuthorizationGuard } from '../auth/guards/authorization.guard';
import { PERMISSIONS_KEY } from '../auth/decorators/permissions.decorator';
import { DEFAULT_PERMISSIONS } from '../common/constants/default-permissions.constant';
import { Family as FamilyEntity } from '../families/entities/family.entity';
import type { Family } from '../families/entities/family.entity';
import type { DataSource } from 'typeorm';
import type { UnitOccupancyService } from './unit-occupancy.service';
import { HubType } from '../hub/entities/hub.entity';
import { classMetadata, handlerMetadata } from '../test-utils/handler-metadata';
import {
  createTenantContextDouble,
  type TenantContextDouble,
} from '../test-utils/tenant-context.double';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';
const CTX_A: TenantContext = { organizationId: ORG_A, isSuperAdmin: false };

type Where = Record<string, unknown>;

function matchesWhere(row: Unit, where: Where): boolean {
  return Object.entries(where).every(([key, expected]) => {
    const actual = (row as unknown as Record<string, unknown>)[key];
    if (expected instanceof FindOperator) {
      return expected.type === 'isNull' ? actual === null : false;
    }
    return actual === expected;
  });
}

function unit(overrides: Partial<Unit>): Unit {
  const entity = Object.assign(new Unit(), {
    id: 'unit-x',
    organizationId: ORG_A,
    block: 'A',
    number: '101',
    identifier: 'A-101',
    floor: null,
    type: null,
    active: true,
    families: [] as Family[],
    ...overrides,
  });
  return entity;
}

function uniqueViolation(): QueryFailedError {
  return new QueryFailedError(
    'INSERT INTO "units"',
    [],
    Object.assign(new Error('duplicate key'), { code: '23505' }),
  );
}

/**
 * Fase 4 · P5.B: estadísticas y lista del hub acotadas al condominio, e
 * identificador único POR condominio (409 si choca, no 500).
 */
describe('UnitsService — aislamiento y unicidad por condominio (P5.B)', () => {
  let rows: Unit[];
  let repo: {
    findOne: jest.Mock;
    find: jest.Mock;
    count: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    update: jest.Mock;
  };
  let familyRepo: { findOne: jest.Mock };
  let dataSource: { transaction: jest.Mock; query: jest.Mock };
  let service: UnitsService;
  let tenantContext: TenantContextDouble;

  beforeEach(() => {
    rows = [
      unit({ id: 'unit-a', organizationId: ORG_A, identifier: 'A-101' }),
      unit({
        id: 'unit-b',
        organizationId: ORG_B,
        identifier: 'A-101',
        families: [
          {
            id: 'fam-b',
            active: true,
            digitalConciergeEnabled: true,
          } as Family,
        ],
      }),
    ];
    repo = {
      findOne: jest.fn((options: { where: Where }) =>
        Promise.resolve(
          rows.find((row) => matchesWhere(row, options.where)) ?? null,
        ),
      ),
      find: jest.fn((options: { where: Where }) =>
        Promise.resolve(rows.filter((row) => matchesWhere(row, options.where))),
      ),
      count: jest.fn((options?: { where?: Where }) =>
        Promise.resolve(
          rows.filter((row) => matchesWhere(row, options?.where ?? {})).length,
        ),
      ),
      // Como `Repository.create`: no corre los hooks (sin identifier).
      create: jest.fn((data: Partial<Unit>) => Object.assign(new Unit(), data)),
      save: jest.fn((entity: Unit) => {
        entity.generateIdentifier();
        return Promise.resolve(entity);
      }),
      update: jest.fn().mockResolvedValue(undefined),
    };
    familyRepo = { findOne: jest.fn().mockResolvedValue(null) };
    const manager = {
      getRepository: (entity: unknown) =>
        entity === FamilyEntity ? familyRepo : repo,
      query: jest.fn().mockResolvedValue([]),
    };
    dataSource = {
      query: jest.fn().mockResolvedValue([]),
      transaction: jest.fn((work: (m: typeof manager) => Promise<unknown>) =>
        work(manager),
      ),
    };
    tenantContext = createTenantContextDouble(CTX_A, [ORG_A, ORG_B]);
    service = new UnitsService(
      repo as unknown as Repository<Unit>,
      tenantContext as unknown as TenantContextService,
      dataSource as unknown as DataSource,
      {} as UnitOccupancyService,
    );
  });

  it('GET /units/stats cuenta solo las unidades del condominio del actor', async () => {
    await expect(service.getStats()).resolves.toEqual({
      total: 1,
      occupied: 0,
      available: 1,
      inactive: 0,
    });
    for (const [options] of repo.count.mock.calls as Array<
      [{ where: Where }]
    >) {
      expect(options.where).toEqual(
        expect.objectContaining({ organizationId: ORG_A }),
      );
    }
  });

  describe('GET /units/ai-enabled (hub)', () => {
    it('solo las unidades del condominio del hub', async () => {
      await expect(service.findWithAIEnabled(ORG_A)).resolves.toEqual([]);
      await expect(service.findWithAIEnabled(ORG_B)).resolves.toEqual([
        { houseNumber: 'A-101', hasAI: true, familyId: 'fam-b' },
      ]);
    });

    it('hub sin condominio -> lista vacía, sin consultar', async () => {
      await expect(service.findWithAIEnabled(null)).resolves.toEqual([]);
      expect(repo.find).not.toHaveBeenCalled();
    });
  });

  describe('identificador único por condominio', () => {
    it('el mismo identificador que una unidad de OTRO condominio: se crea', async () => {
      rows = [
        unit({ id: 'unit-b', organizationId: ORG_B, identifier: 'B-202' }),
      ];

      await expect(
        service.create({ block: 'B', number: '202' }),
      ).resolves.toEqual(
        expect.objectContaining({ identifier: 'B-202', organizationId: ORG_A }),
      );
    });

    it('otra unidad del mismo condominio con OTRO identificador: se crea (antes el chequeo buscaba identifier undefined y daba 409)', async () => {
      await expect(
        service.create({ block: 'C', number: '303' }),
      ).resolves.toEqual(expect.objectContaining({ identifier: 'C-303' }));
      expect(repo.findOne).toHaveBeenCalledWith({
        where: { identifier: 'C-303', organizationId: ORG_A },
      });
    });

    it('duplicado en el mismo condominio (chequeo previo) -> 409', async () => {
      await expect(
        service.create({ block: 'A', number: '101' }),
      ).rejects.toThrow(ConflictException);
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('duplicado que llega a la BD (carrera, UNIQUE) -> 409, no 500', async () => {
      repo.save.mockRejectedValueOnce(uniqueViolation());

      await expect(
        service.create({ block: 'C', number: '303' }),
      ).rejects.toThrow(ConflictException);
    });

    it('update que choca en la BD -> 409', async () => {
      repo.save.mockRejectedValueOnce(uniqueViolation());

      await expect(service.update('unit-a', { number: '102' })).rejects.toThrow(
        ConflictException,
      );
    });

    it('carga masiva: un duplicado en la BD se omite (skipped), nunca 500', async () => {
      repo.save.mockRejectedValueOnce(uniqueViolation());

      const result = await service.createBulk({
        block: 'D',
        numberFrom: 1,
        numberTo: 2,
      });

      expect(result.skipped).toEqual(['D-1']);
      expect(result.created.map((u) => u.identifier)).toEqual(['D-2']);
    });
  });

  describe('corrección P5 (cyber M2): miembros de las familias de una unidad', () => {
    it('includeMembers false: no carga families.members (datos de vecinos)', async () => {
      await service.findOne('unit-a', { includeMembers: false });
      await service.findByIdentifier('a-101', { includeMembers: false });

      for (const [options] of repo.findOne.mock.calls as Array<
        [{ relations: string[] }]
      >) {
        expect(options.relations).toEqual(['families']);
      }
    });

    it('por defecto (callers internos) sigue cargándolos', async () => {
      await service.findOne('unit-a');

      const [[options]] = repo.findOne.mock.calls as Array<
        [{ relations: string[] }]
      >;
      expect(options.relations).toEqual(['families', 'families.members']);
    });
  });

  describe('creación estricta (P5.C)', () => {
    const NO_ORG: TenantContext = { organizationId: null, isSuperAdmin: false };
    const SUPER_ADMIN: TenantContext = {
      organizationId: null,
      isSuperAdmin: true,
    };

    it('actor sin condominio -> 403 en create y en la carga masiva, sin guardar', async () => {
      tenantContext.getContext.mockResolvedValue(NO_ORG);

      await expect(
        service.create({ block: 'C', number: '303' }),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        service.createBulk({ block: 'D', numberFrom: 1, numberTo: 2 }),
      ).rejects.toThrow(ForbiddenException);
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('actor que no es super-admin y envía organizationId -> 403', async () => {
      await expect(
        service.create({ block: 'C', number: '303', organizationId: ORG_B }),
      ).rejects.toThrow(ForbiddenException);
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('super-admin sin organizationId -> 400', async () => {
      tenantContext.getContext.mockResolvedValue(SUPER_ADMIN);

      await expect(
        service.create({ block: 'C', number: '303' }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.createBulk({ block: 'D', numberFrom: 1, numberTo: 1 }),
      ).rejects.toThrow(BadRequestException);
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('super-admin con organizationId: crea en ese condominio y el duplicado se busca SOLO ahí', async () => {
      tenantContext.getContext.mockResolvedValue(SUPER_ADMIN);

      // "A-101" existe en A y en B: en un condominio nuevo para esa unidad
      // no es duplicado; en B sí.
      rows = rows.filter((row) => row.organizationId === ORG_A);
      await expect(
        service.create({ block: 'A', number: '101', organizationId: ORG_B }),
      ).resolves.toEqual(
        expect.objectContaining({ identifier: 'A-101', organizationId: ORG_B }),
      );
      expect(repo.findOne).toHaveBeenCalledWith({
        where: { identifier: 'A-101', organizationId: ORG_B },
      });

      await expect(
        service.create({ block: 'A', number: '101', organizationId: ORG_A }),
      ).rejects.toThrow(ConflictException);
    });

    it('super-admin: la carga masiva también va al condominio indicado', async () => {
      tenantContext.getContext.mockResolvedValue(SUPER_ADMIN);

      const result = await service.createBulk({
        block: 'E',
        numberFrom: 1,
        numberTo: 1,
        organizationId: ORG_B,
      });

      expect(result.created).toEqual([
        expect.objectContaining({ identifier: 'E-1', organizationId: ORG_B }),
      ]);
    });

    it('update del super-admin: el duplicado se busca en el condominio DE LA UNIDAD', async () => {
      tenantContext.getContext.mockResolvedValue(SUPER_ADMIN);
      rows.push(
        unit({ id: 'unit-a2', organizationId: ORG_A, identifier: 'A-102' }),
      );

      // unit-b (de B) pasa a "A-102", que solo existe en A: no es conflicto.
      await expect(
        service.update('unit-b', { number: '102' }),
      ).resolves.toEqual(expect.objectContaining({ identifier: 'A-102' }));
      expect(repo.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            identifier: 'A-102',
            organizationId: ORG_B,
          }) as unknown,
        }),
      );
    });
  });
});

/**
 * Rediseño de Unidades: borrado lógico, desactivar con la misma regla que
 * eliminar, normalización de datos y alcance del residente.
 */
describe('UnitsService — borrado lógico, desactivación y alcance', () => {
  let rows: Unit[];
  let repo: {
    findOne: jest.Mock;
    find: jest.Mock;
    update: jest.Mock;
    save: jest.Mock;
    create: jest.Mock;
  };
  let familyRepo: { findOne: jest.Mock };
  let manager: { getRepository: jest.Mock; query: jest.Mock };
  let service: UnitsService;

  beforeEach(() => {
    rows = [unit({ id: 'unit-a', identifier: 'A-101' })];
    repo = {
      findOne: jest.fn((options: { where: Where; withDeleted?: boolean }) =>
        Promise.resolve(
          rows.find(
            (row) =>
              matchesWhere(row, options.where) &&
              (options.withDeleted === true || !row.deletedAt),
          ) ?? null,
        ),
      ),
      find: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue(undefined),
      save: jest.fn((entity: Unit) => Promise.resolve(entity)),
      create: jest.fn((data: Partial<Unit>) => Object.assign(new Unit(), data)),
    };
    familyRepo = { findOne: jest.fn().mockResolvedValue(null) };
    manager = {
      getRepository: jest.fn((entity: unknown) =>
        entity === FamilyEntity ? familyRepo : repo,
      ),
      query: jest.fn().mockResolvedValue([]),
    };
    service = new UnitsService(
      repo as unknown as Repository<Unit>,
      createTenantContextDouble(CTX_A) as unknown as TenantContextService,
      {
        query: jest.fn().mockResolvedValue([]),
        transaction: jest.fn((work: (m: typeof manager) => Promise<unknown>) =>
          work(manager),
        ),
      } as unknown as DataSource,
      {} as UnitOccupancyService,
    );
  });

  it('desactivar (PATCH active:false) una unidad donde vive una familia -> 409 con el mismo mensaje que eliminar', async () => {
    familyRepo.findOne.mockResolvedValue({ id: 'f-1', name: 'Familia Rojas' });

    const patch = service.update('unit-a', { active: false }, 'actor-1');
    await expect(patch).rejects.toThrow(ConflictException);
    const remove = service.remove('unit-a', 'actor-1');
    await expect(remove).rejects.toThrow(ConflictException);
    const message = (e: unknown): string => (e as Error).message;
    const patchError: unknown = await patch.catch((e: unknown) => e);
    const removeError: unknown = await remove.catch((e: unknown) => e);
    expect(message(patchError)).toBe(message(removeError));
    expect(message(patchError)).toContain('vive la familia "Familia Rojas"');
    expect(repo.save).not.toHaveBeenCalled();
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('desactivar una unidad libre: guarda cuándo y quién; reactivar lo limpia', async () => {
    await service.update('unit-a', { active: false }, 'actor-1');
    expect(rows[0]).toEqual(
      expect.objectContaining({ active: false, deactivatedById: 'actor-1' }),
    );
    expect(rows[0].deactivatedAt).toBeInstanceOf(Date);

    await service.update('unit-a', { active: true }, 'actor-1');
    expect(rows[0]).toEqual(
      expect.objectContaining({
        active: true,
        deactivatedAt: null,
        deactivatedById: null,
      }),
    );
  });

  it('eliminar: borrado lógico (deletedAt + quién), suelta a las familias inactivas y no borra la fila', async () => {
    await service.remove('unit-a', 'actor-1');

    expect(manager.query).toHaveBeenCalledWith(
      expect.stringContaining('SET "unit_id" = NULL'),
      ['unit-a'],
    );
    expect(repo.update).toHaveBeenCalledWith(
      { id: 'unit-a' },
      { deletedAt: expect.any(Date) as Date, deletedById: 'actor-1' },
    );
  });

  it('eliminar una unidad ya eliminada -> 404', async () => {
    rows[0].deletedAt = new Date();

    await expect(service.remove('unit-a', 'actor-1')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('restaurar: 400 si no está eliminada; 409 si su identificador ya lo tomó otra; si no, limpia deletedAt', async () => {
    await expect(service.restore('unit-a')).rejects.toThrow(
      BadRequestException,
    );

    rows[0].deletedAt = new Date();
    rows.push(unit({ id: 'unit-z', identifier: 'A-101' }));
    repo.findOne.mockImplementation(
      (options: { where: { id?: string; identifier?: string } }) =>
        Promise.resolve(
          options.where.id === 'unit-a'
            ? rows[0]
            : options.where.identifier === 'A-101'
              ? rows[1]
              : null,
        ),
    );
    await expect(service.restore('unit-a')).rejects.toThrow(
      /ya existe otra unidad con el identificador "A-101"/,
    );

    rows.pop();
    repo.findOne.mockImplementation((options: { where: { id?: string } }) =>
      Promise.resolve(options.where.id === 'unit-a' ? rows[0] : null),
    );
    await service.restore('unit-a');
    expect(repo.update).toHaveBeenCalledWith(
      { id: 'unit-a' },
      { deletedAt: null, deletedById: null },
    );
  });

  it('número vacío no es válido; bloque o tipo vacíos se guardan como null', async () => {
    await service.update('unit-a', { block: '  ', type: '' });

    expect(rows[0].block).toBeNull();
    expect(rows[0].type).toBeNull();
    expect(rows[0].identifier).toBe('101');
  });

  it('piso negativo (subterráneo) se guarda tal cual; null lo vacía', async () => {
    await service.update('unit-a', { floor: -2 });
    expect(rows[0].floor).toBe(-2);
    await service.update('unit-a', { floor: null });
    expect(rows[0].floor).toBeNull();
  });

  it('un residente solo lee SU unidad: el where de cada lectura exige su familia', async () => {
    const scope = { userId: 'res-1', familyId: 'fam-own' };
    repo.findOne.mockResolvedValue(null);
    repo.find.mockResolvedValue([]);

    await expect(
      service.findOne('unit-a', { includeMembers: false }, scope),
    ).rejects.toThrow(NotFoundException);
    await service.findByBlock('A', scope);
    await service.findByFloor(1, scope);
    await service.search('A', scope);
    await service.findByIdentifier('A-101', { includeMembers: false }, scope);

    const wheres = [
      ...repo.findOne.mock.calls.map(([o]) => (o as { where: Where }).where),
      ...repo.find.mock.calls.flatMap(([o]) => {
        const w = (o as { where: Where | Where[] }).where;
        return Array.isArray(w) ? w : [w];
      }),
    ];
    expect(wheres.length).toBeGreaterThanOrEqual(5);
    for (const where of wheres) {
      expect(where).toEqual(
        expect.objectContaining({ families: { id: 'fam-own' } }),
      );
    }
  });

  it('un residente sin familia no lee ninguna unidad (id In([]))', async () => {
    repo.findOne.mockResolvedValue(null);
    await expect(
      service.findOne(
        'unit-a',
        { includeMembers: false },
        {
          userId: 'res-solo',
          familyId: null,
        },
      ),
    ).rejects.toThrow(NotFoundException);
    const [[options]] = repo.findOne.mock.calls as Array<[{ where: Where }]>;
    expect(options.where.id).toBeInstanceOf(FindOperator);
  });
});

/**
 * Fase 4 · P5.B: antes la clase solo tenía `AuthGuard`, así que los
 * `@RequirePermissions` no se evaluaban, y nombraban permisos inexistentes
 * (`manage_units`/`view_units`).
 */
describe('UnitsController — guard y permisos reales (P5.B)', () => {
  const realPermissions = new Set(DEFAULT_PERMISSIONS.map((p) => p.name));

  it('la clase corre AuthGuard y AuthorizationGuard', () => {
    expect(classMetadata(UnitsController, GUARDS_METADATA)).toEqual([
      AuthGuard,
      AuthorizationGuard,
    ]);
  });

  it.each([
    ['create', 'units.create'],
    ['createBulk', 'units.create'],
    ['findAll', 'units.read'],
    ['findAvailable', 'units.view-available'],
    ['getStats', 'units.view-stats'],
    ['search', 'units.search'],
    ['findByBlock', 'units.read'],
    ['findByFloor', 'units.read'],
    ['findByIdentifier', 'units.read'],
    ['findOne', 'units.read'],
    ['update', 'units.update'],
    ['remove', 'units.delete'],
    ['restore', 'units.delete'],
  ] as const)('%s exige %s (un permiso que existe)', (method, permission) => {
    expect(handlerMetadata(UnitsController, method, PERMISSIONS_KEY)).toEqual([
      permission,
    ]);
    expect(realPermissions.has(permission)).toBe(true);
  });

  it.each(['findOne', 'update', 'remove', 'restore'] as const)(
    'P5.C: %s valida el id con ParseUUIDPipe (un id no UUID -> 400, antes 500)',
    (method) => {
      const args = Reflect.getMetadata(
        ROUTE_ARGS_METADATA,
        UnitsController,
        method,
      ) as Record<string, { data?: string; pipes?: unknown[] }>;
      const idArg = Object.values(args).find((arg) => arg.data === 'id');
      expect(idArg?.pipes).toEqual([ParseUuidLowercasePipe]);
    },
  );

  it('ai-enabled: sin permiso humano (hub) y acotado al condominio del hub', async () => {
    const findWithAIEnabled = jest.fn().mockResolvedValue([]);
    const controller = new UnitsController({
      findWithAIEnabled,
    } as unknown as UnitsService);

    await controller.getAIEnabledUnits({
      hub: {
        hubId: 'hub-1',
        type: HubType.PHYSICAL_HUB,
        organizationId: ORG_B,
      },
    });
    await controller.getAIEnabledUnits({
      hub: { hubId: 'hub-2', type: HubType.PHYSICAL_HUB, organizationId: null },
    });

    expect(findWithAIEnabled).toHaveBeenNthCalledWith(1, ORG_B);
    expect(findWithAIEnabled).toHaveBeenNthCalledWith(2, null);
    expect(
      handlerMetadata(UnitsController, 'getAIEnabledUnits', PERMISSIONS_KEY),
    ).toBeUndefined();
  });
});

function fakeQueryBuilder(raw: Record<string, string>) {
  const qb: Record<string, jest.Mock> = {};
  for (const method of [
    'select',
    'addSelect',
    'andWhere',
    'withDeleted',
    'orderBy',
    'addOrderBy',
    'offset',
    'limit',
  ]) {
    qb[method] = jest.fn(() => qb);
  }
  qb.getCount = jest.fn().mockResolvedValue(0);
  qb.getRawMany = jest.fn().mockResolvedValue([]);
  qb.getRawOne = jest.fn().mockResolvedValue(raw);
  return qb;
}

/**
 * Corrección de revisión: historial del residente, `withDeleted` solo en la
 * raíz, unidades eliminadas solo con `units.delete`, auditoría del estado
 * previo y búsqueda con comodines escapados.
 */
describe('UnitsService — corrección de revisión', () => {
  const RESIDENT_SCOPE = { userId: 'res-1', familyId: 'fam-own' };
  let rows: Unit[];
  let repo: {
    findOne: jest.Mock;
    find: jest.Mock;
    createQueryBuilder: jest.Mock;
  };
  let familyFind: jest.Mock;
  let history: jest.Mock;
  let service: UnitsService;

  beforeEach(() => {
    rows = [unit({ id: 'unit-a', identifier: 'A-101' })];
    repo = {
      findOne: jest.fn(() => Promise.resolve(rows[0])),
      find: jest.fn().mockResolvedValue([]),
      createQueryBuilder: jest.fn(),
    };
    familyFind = jest.fn().mockResolvedValue([]);
    history = jest.fn().mockResolvedValue([]);
    service = new UnitsService(
      repo as unknown as Repository<Unit>,
      createTenantContextDouble(CTX_A) as unknown as TenantContextService,
      {
        query: jest.fn().mockResolvedValue([]),
        getRepository: jest.fn(() => ({ find: familyFind })),
      } as unknown as DataSource,
      { historyOfUnit: history } as unknown as UnitOccupancyService,
    );
  });

  describe('GET /units/:id', () => {
    it('residente: solo los tramos de SU familia y sin quién los operó', async () => {
      await service.findOneDetailed(
        'unit-a',
        {
          includeMembers: false,
          includeActorNames: false,
          includeDeleted: false,
        },
        RESIDENT_SCOPE,
      );

      expect(history).toHaveBeenCalledWith('unit-a', {
        includeActorNames: false,
        onlyFamilyId: 'fam-own',
      });
    });

    it('residente sin familia: historial vacío sin consultar', async () => {
      const detail = await service.findOneDetailed(
        'unit-a',
        {
          includeMembers: false,
          includeActorNames: false,
          includeDeleted: false,
        },
        { userId: 'res-1', familyId: null },
      );

      expect(detail.occupancyHistory).toEqual([]);
      expect(history).not.toHaveBeenCalled();
    });

    it('personal con alcance total: historial completo con nombres', async () => {
      await service.findOneDetailed(
        'unit-a',
        {
          includeMembers: true,
          includeActorNames: true,
          includeDeleted: false,
        },
        null,
      );

      expect(history).toHaveBeenCalledWith('unit-a', {
        includeActorNames: true,
      });
    });

    it('withDeleted solo en la unidad: las familias y miembros se cargan aparte, sin eliminadas', async () => {
      await service.findOneDetailed(
        'unit-a',
        {
          includeMembers: true,
          includeActorNames: true,
          includeDeleted: true,
        },
        null,
      );

      const [rootOptions] = repo.findOne.mock.calls[0] as [
        Record<string, unknown>,
      ];
      expect(rootOptions.withDeleted).toBe(true);
      expect(rootOptions.relations).toBeUndefined();
      const [familyOptions] = familyFind.mock.calls[0] as [
        Record<string, unknown>,
      ];
      expect(familyOptions.withDeleted).toBeUndefined();
      expect(familyOptions.relations).toEqual({ members: true });
      expect(familyOptions.where).toEqual({ unit: { id: 'unit-a' } });
    });

    it('sin units.delete no abre una unidad eliminada (withDeleted false)', async () => {
      await service.findOneDetailed(
        'unit-a',
        {
          includeMembers: false,
          includeActorNames: true,
          includeDeleted: false,
        },
        null,
      );

      expect(
        (repo.findOne.mock.calls[0] as [Record<string, unknown>])[0]
          .withDeleted,
      ).toBe(false);
    });

    it('el residente solo carga SU familia en la unidad', async () => {
      await service.findOneDetailed(
        'unit-a',
        {
          includeMembers: false,
          includeActorNames: false,
          includeDeleted: false,
        },
        RESIDENT_SCOPE,
      );

      expect((familyFind.mock.calls[0] as [{ where: Where }])[0].where).toEqual(
        { unit: { id: 'unit-a' }, id: 'fam-own' },
      );
    });
  });

  describe('GET /units (eliminadas solo con units.delete)', () => {
    const raw = {
      all: '5',
      occupied: '2',
      available: '2',
      inactive: '1',
      deleted: '3',
    };

    it('status=deleted sin permiso -> 403 sin consultar', async () => {
      await expect(
        service.listForActor({ status: 'deleted' }, null, {
          includeActorNames: true,
          includeDeleted: false,
        }),
      ).rejects.toThrow(ForbiddenException);
      expect(repo.createQueryBuilder).not.toHaveBeenCalled();
    });

    it('counts.deleted es 0 sin permiso y real con él', async () => {
      repo.createQueryBuilder.mockImplementation(() => fakeQueryBuilder(raw));

      const without = await service.listForActor({}, null, {
        includeActorNames: true,
        includeDeleted: false,
      });
      const withPermission = await service.listForActor({}, null, {
        includeActorNames: true,
        includeDeleted: true,
      });

      expect(without.counts).toEqual({
        all: 5,
        occupied: 2,
        available: 2,
        inactive: 1,
        deleted: 0,
      });
      expect(withPermission.counts.deleted).toBe(3);
      await expect(
        service.listForActor({ status: 'deleted' }, null, {
          includeActorNames: true,
          includeDeleted: true,
        }),
      ).resolves.toMatchObject({ items: [] });
    });
  });

  describe('GET /units/search', () => {
    it('escapa los comodines y acota el largo del término', async () => {
      await service.search('50%_\\');
      await service.search('X'.repeat(500));

      const patterns = repo.find.mock.calls.map(
        ([options]) =>
          (options as { where: Array<{ identifier: FindOperator<string> }> })
            .where[0].identifier.value,
      );
      expect(patterns[0]).toBe('%50\\%\\_\\\\%');
      expect(patterns[1]).toBe(`%${'X'.repeat(100)}%`);
    });

    it('sin término (o no string) no revienta: devuelve todo como antes', async () => {
      await service.search(undefined as unknown as string);

      const [options] = repo.find.mock.calls[0] as [
        { where: Array<{ identifier: FindOperator<string> }> },
      ];
      expect(options.where[0].identifier.value).toBe('%');
    });
  });
});

describe('UnitsController — eliminadas y auditoría (corrección de revisión)', () => {
  const actor = (names: string[], isSuperAdmin = false): TenantActor => ({
    userId: 'actor-1',
    organizationId: ORG_A,
    isSuperAdmin,
    permissionNames: new Set(names),
    familyId: null,
  });

  it('GET /units: includeDeleted sale de units.delete (el super-admin siempre)', async () => {
    const listForActor = jest.fn().mockResolvedValue({});
    const controller = new UnitsController({
      listForActor,
    } as unknown as UnitsService);

    await controller.findAll({}, actor(['condominium.view-all']));
    await controller.findAll(
      {},
      actor(['condominium.view-all', 'units.delete']),
    );
    await controller.findAll({}, actor([], true));

    expect(
      listForActor.mock.calls.map(
        ([, , options]) =>
          (options as { includeDeleted: boolean }).includeDeleted,
      ),
    ).toEqual([false, true, true]);
  });

  it('PATCH y DELETE dejan en request.oldValue el estado previo, solo con los campos de la ficha', async () => {
    const current = unit({
      id: 'unit-a',
      floor: 3,
      type: 'Casa',
      families: [
        { id: 'f', members: [{ email: 'a@x.cl' }] } as unknown as Family,
      ],
    });
    const findOne = jest.fn().mockResolvedValue(current);
    const update = jest.fn().mockResolvedValue({});
    const remove = jest.fn().mockResolvedValue(undefined);
    const controller = new UnitsController({
      findOne,
      update,
      remove,
    } as unknown as UnitsService);

    const patchRequest: { oldValue?: unknown } = {};
    await controller.update('unit-a', { floor: 5 }, actor([]), patchRequest);
    const deleteRequest: { oldValue?: unknown } = {};
    await controller.remove('unit-a', actor([]), deleteRequest);

    for (const request of [patchRequest, deleteRequest]) {
      expect(request.oldValue).toEqual(
        expect.objectContaining({
          id: 'unit-a',
          identifier: 'A-101',
          floor: 3,
          type: 'Casa',
          active: true,
        }),
      );
      expect(JSON.stringify(request.oldValue)).not.toContain('a@x.cl');
      expect(request.oldValue).not.toHaveProperty('families');
    }
    // El estado previo se lee ANTES de mutar.
    expect(findOne.mock.invocationCallOrder[0]).toBeLessThan(
      update.mock.invocationCallOrder[0],
    );
    expect(findOne.mock.invocationCallOrder[1]).toBeLessThan(
      remove.mock.invocationCallOrder[0],
    );
  });
});
