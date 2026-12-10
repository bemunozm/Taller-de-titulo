import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { UpdateFamilyDto } from './dto/update-family.dto';
import { FamiliesController } from './families.controller';
import { AddMembersDto } from './dto/manage-members.dto';
import type { TenantActor } from '../common/tenant/tenant-actor';
import { PERMISSIONS_KEY } from '../auth/decorators/permissions.decorator';
import { handlerMetadata } from '../test-utils/handler-metadata';
import type { DataSource, Repository } from 'typeorm';
import { FamiliesService } from './families.service';
import type { Family } from './entities/family.entity';
import { User } from '../users/entities/user.entity';
import type { NotificationsService } from '../notifications/notifications.service';
import type { UnitsService } from '../units/units.service';
import type { UnitOccupancyService } from '../units/unit-occupancy.service';
import { Unit } from '../units/entities/unit.entity';

import type { TenantContextService } from '../common/tenant/tenant-context.service';
import type { TenantContext } from '../common/tenant/tenant-context.types';
import type { FamilyScope } from '../common/tenant/tenant-actor';
import {
  createTenantContextDouble,
  type TenantContextDouble,
} from '../test-utils/tenant-context.double';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const FAMILY_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const CTX_A: TenantContext = { organizationId: ORG_A, isSuperAdmin: false };

/**
 * Fase 4 · P5.B: una familia solo admite miembros activos de SU condominio, y
 * la lista de usuarios disponibles ya no expone a los usuarios sin familia de
 * toda la plataforma.
 */
describe('FamiliesService — miembros del condominio (P5.B)', () => {
  let ctx: TenantContext;
  let familyRepository: { findOne: jest.Mock };
  let userRepository: {
    find: jest.Mock;
    findOne: jest.Mock;
    save: jest.Mock;
    createQueryBuilder: jest.Mock;
  };
  let dataSource: { query: jest.Mock; transaction: jest.Mock };
  let manager: {
    getRepository: jest.Mock;
    query: jest.Mock;
  };
  let notificationsService: { notify: jest.Mock };
  let service: FamiliesService;

  beforeEach(() => {
    ctx = CTX_A;
    familyRepository = {
      findOne: jest.fn().mockResolvedValue({
        id: FAMILY_ID,
        organizationId: ORG_A,
        name: 'Familia A',
        members: [],
      }),
    };
    userRepository = {
      find: jest
        .fn()
        .mockResolvedValue([
          { id: 'user-a', name: 'Residente A', family: null },
        ]),
      findOne: jest.fn().mockResolvedValue({
        id: 'user-a',
        name: 'Residente A',
        family: null,
      }),
      save: jest.fn((user: User) => Promise.resolve(user)),
      createQueryBuilder: jest.fn(),
    };
    // Transacción de `attachMembers`: bloquea la familia, lee a los usuarios y
    // asigna con un UPDATE condicionado (el COUNT confirma cuántos entraron).
    manager = {
      getRepository: jest.fn((entity: unknown) =>
        entity === User ? { find: userRepository.find } : familyRepository,
      ),
      query: jest.fn((sql: string) =>
        Promise.resolve(sql.includes('COUNT(*)') ? [{ attached: '1' }] : []),
      ),
    };
    // isActiveMemberOfOrganization: [] = no es miembro activo.
    dataSource = {
      query: jest.fn().mockResolvedValue([]),
      transaction: jest.fn((work: (m: typeof manager) => Promise<unknown>) =>
        work(manager),
      ),
    };
    notificationsService = { notify: jest.fn().mockResolvedValue([]) };
    service = new FamiliesService(
      familyRepository as unknown as Repository<Family>,
      userRepository as unknown as Repository<User>,
      notificationsService as unknown as NotificationsService,
      {} as UnitsService,
      {
        getContext: () => Promise.resolve(ctx),
      } as unknown as TenantContextService,
      dataSource as unknown as DataSource,
      {} as UnitOccupancyService,
    );
  });

  describe('removeMember: la titularidad del hogar', () => {
    /** Familias en memoria: interpreta SOLO el UPDATE de `clearHeadOfUser`. */
    let families: Array<{ id: string; headUserId: string | null }>;

    beforeEach(() => {
      families = [{ id: FAMILY_ID, headUserId: 'head-1' }];
      manager.query.mockImplementation((sql: string, params: unknown[]) => {
        if (sql.includes('SET "headUserId" = NULL')) {
          const [userId, exceptFamilyId] = params as [string, string | null];
          for (const family of families) {
            if (
              family.headUserId === userId &&
              (exceptFamilyId === null || family.id !== exceptFamilyId)
            ) {
              family.headUserId = null;
            }
          }
        }
        return Promise.resolve([]);
      });
      manager.getRepository.mockImplementation((entity: unknown) =>
        entity === User
          ? { find: userRepository.find, save: userRepository.save }
          : familyRepository,
      );
    });

    function memberOf(id: string) {
      userRepository.findOne.mockResolvedValue({
        id,
        name: 'Alguien',
        family: { id: FAMILY_ID },
      });
    }

    it('quitar al TITULAR deja headUserId en null', async () => {
      memberOf('head-1');

      await service.removeMember(FAMILY_ID, 'head-1');

      expect(families[0].headUserId).toBeNull();
    });

    it('quitar a OTRO miembro no toca al titular', async () => {
      memberOf('member-2');

      await service.removeMember(FAMILY_ID, 'member-2');

      expect(families[0].headUserId).toBe('head-1');
    });

    it('el retiro de la familia y la limpieza del titular van en la MISMA transacción', async () => {
      memberOf('head-1');

      await service.removeMember(FAMILY_ID, 'head-1');

      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
      // Ambas escrituras usan el manager de la transacción (no el del repositorio suelto).
      expect(userRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'head-1', family: null }),
      );
      expect(manager.query).toHaveBeenCalledWith(
        expect.stringContaining('SET "headUserId" = NULL'),
        ['head-1', null],
      );
    });

    it('si la limpieza del titular falla, el error sale (la transacción se revierte) y no se avisa a nadie', async () => {
      memberOf('head-1');
      manager.query.mockRejectedValue(new Error('db down'));

      await expect(service.removeMember(FAMILY_ID, 'head-1')).rejects.toThrow(
        'db down',
      );
      expect(notificationsService.notify).not.toHaveBeenCalled();
    });
  });

  describe('POST /families/:id/members (addMember)', () => {
    it('usuario que no es miembro activo del condominio de la familia -> 403 sin tocarlo', async () => {
      await expect(service.addMember(FAMILY_ID, 'user-de-b')).rejects.toThrow(
        ForbiddenException,
      );
      expect(dataSource.query).toHaveBeenCalledWith(expect.any(String), [
        'user-de-b',
        ORG_A,
      ]);
      expect(dataSource.transaction).not.toHaveBeenCalled();
      expect(notificationsService.notify).not.toHaveBeenCalled();
    });

    it('miembro activo del condominio: se agrega', async () => {
      dataSource.query.mockResolvedValue([{ ok: 1 }]);

      await service.addMember(FAMILY_ID, 'user-a');

      const [updateSql, updateParams] = manager.query.mock.calls[0] as [
        string,
        unknown[],
      ];
      expect(updateSql).toContain('UPDATE "user" SET "familyId" = $1');
      expect(updateParams).toEqual([FAMILY_ID, ['user-a']]);
    });

    it('familia sin condominio (hasta P5.C) no admite miembros -> 403', async () => {
      familyRepository.findOne.mockResolvedValue({
        id: FAMILY_ID,
        organizationId: null,
        members: [],
      });
      dataSource.query.mockResolvedValue([{ ok: 1 }]);

      await expect(service.addMember(FAMILY_ID, 'user-a')).rejects.toThrow(
        ForbiddenException,
      );
      expect(dataSource.query).not.toHaveBeenCalled();
    });

    it('carga masiva con un usuario ajeno -> 403 antes de agregar a nadie', async () => {
      dataSource.query.mockImplementation((_sql: string, params: string[]) =>
        Promise.resolve(params[0] === 'user-a' ? [{ ok: 1 }] : []),
      );

      await expect(
        service.addMembers(FAMILY_ID, ['user-a', 'user-de-b']),
      ).rejects.toThrow(ForbiddenException);
      expect(dataSource.transaction).not.toHaveBeenCalled();
    });
  });

  describe('GET /families/available-users', () => {
    interface RecordingQb {
      andWhereCalls: Array<[string, Record<string, unknown>?]>;
      where: jest.Mock;
      select: jest.Mock;
      andWhere: jest.Mock;
      orderBy: jest.Mock;
      addOrderBy: jest.Mock;
      limit: jest.Mock;
      getMany: jest.Mock;
    }

    function recordingQb(): RecordingQb {
      const qb: RecordingQb = {
        andWhereCalls: [],
        where: jest.fn(),
        select: jest.fn(),
        andWhere: jest.fn(),
        orderBy: jest.fn(),
        addOrderBy: jest.fn(),
        limit: jest.fn(),
        getMany: jest.fn().mockResolvedValue([]),
      };
      qb.where.mockReturnValue(qb);
      qb.select.mockReturnValue(qb);
      qb.orderBy.mockReturnValue(qb);
      qb.addOrderBy.mockReturnValue(qb);
      qb.limit.mockReturnValue(qb);
      qb.andWhere.mockImplementation(
        (sql: string, params?: Record<string, unknown>) => {
          qb.andWhereCalls.push([sql, params]);
          return qb;
        },
      );
      return qb;
    }

    it('solo usuarios con membresía en el condominio del actor', async () => {
      const qb = recordingQb();
      userRepository.createQueryBuilder.mockReturnValue(qb);

      await service.getAvailableUsers();

      expect(qb.andWhereCalls).toEqual([
        [expect.stringContaining('FROM member m'), { memberOrgId: ORG_A }],
      ]);
    });

    it('super-admin: todos los usuarios sin familia', async () => {
      ctx = { organizationId: null, isSuperAdmin: true };
      const qb = recordingQb();
      userRepository.createQueryBuilder.mockReturnValue(qb);

      await service.getAvailableUsers();

      expect(qb.andWhereCalls).toEqual([]);
      expect(qb.getMany).toHaveBeenCalled();
    });

    it('search: por nombre; con permiso de detalle también por correo y RUT', async () => {
      const byName = recordingQb();
      userRepository.createQueryBuilder.mockReturnValue(byName);
      await service.getAvailableUsers(null, { search: 'ana_%' }, false);
      const nameClause = byName.andWhereCalls.find(([sql]) =>
        sql.includes('ILIKE'),
      );
      expect(nameClause?.[0]).toBe('u.name ILIKE :pattern');
      expect(nameClause?.[1]).toEqual({ pattern: '%ana\\_\\%%' });

      const byContact = recordingQb();
      userRepository.createQueryBuilder.mockReturnValue(byContact);
      await service.getAvailableUsers(null, { search: 'ana' }, true);
      expect(
        byContact.andWhereCalls.find(([sql]) =>
          sql.includes('u.email ILIKE'),
        )?.[0],
      ).toContain('u.rut ILIKE');
    });

    it('actor sin condominio: ninguno', async () => {
      ctx = { organizationId: null, isSuperAdmin: false };
      const qb = recordingQb();
      userRepository.createQueryBuilder.mockReturnValue(qb);

      await expect(service.getAvailableUsers()).resolves.toEqual([]);
      expect(qb.getMany).not.toHaveBeenCalled();
    });
  });
});

/**
 * Fase 4 · P5.C: alcance por familia (sin `condominium.view-all`, el
 * Residente solo ve su propia familia) y creación estricta.
 */
describe('FamiliesService — alcance por familia y creación estricta (P5.C)', () => {
  const ORG_B = '22222222-2222-4222-8222-222222222222';
  const OWN_FAMILY = 'aaaaaaaa-0000-4000-8000-000000000001';
  const NEIGHBOR_FAMILY = 'aaaaaaaa-0000-4000-8000-000000000002';
  const RESIDENT: FamilyScope = { userId: 'res-1', familyId: OWN_FAMILY };
  let tenantContext: TenantContextDouble;
  let familyRepository: {
    find: jest.Mock;
    findOne: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    update: jest.Mock;
  };
  let unitRepository: { findOne: jest.Mock };
  let occupancy: { sync: jest.Mock };
  let dataSource: { query: jest.Mock; transaction: jest.Mock };
  let unitsService: { findOne: jest.Mock };
  let userRepository: { createQueryBuilder: jest.Mock };
  let service: FamiliesService;

  beforeEach(() => {
    tenantContext = createTenantContextDouble(CTX_A, [ORG_A, ORG_B]);
    familyRepository = {
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn((options: { where: { id: string } }) =>
        Promise.resolve({
          id: options.where.id,
          organizationId: ORG_A,
          name: 'Familia',
          members: [],
        }),
      ),
      create: jest.fn((data: Partial<Family>) => ({ ...data }) as Family),
      save: jest.fn((family: Family) => Promise.resolve(family)),
      update: jest.fn().mockResolvedValue(undefined),
    };
    unitRepository = {
      findOne: jest.fn().mockResolvedValue({
        id: 'unit-1',
        identifier: 'A-101',
        organizationId: ORG_A,
        active: true,
      }),
    };
    occupancy = { sync: jest.fn().mockResolvedValue(undefined) };
    const manager = {
      getRepository: (entity: unknown) =>
        entity === Unit ? unitRepository : familyRepository,
      query: jest.fn().mockResolvedValue([]),
    };
    dataSource = {
      query: jest.fn().mockResolvedValue([]),
      transaction: jest.fn((work: (m: typeof manager) => Promise<unknown>) =>
        work(manager),
      ),
    };
    unitsService = {
      findOne: jest.fn().mockResolvedValue({
        id: 'unit-1',
        identifier: 'A-101',
        organizationId: ORG_A,
      }),
    };
    userRepository = { createQueryBuilder: jest.fn() };
    service = new FamiliesService(
      familyRepository as unknown as Repository<Family>,
      userRepository as unknown as Repository<User>,
      { notify: jest.fn() } as unknown as NotificationsService,
      unitsService as unknown as UnitsService,
      tenantContext as unknown as TenantContextService,
      dataSource as unknown as DataSource,
      occupancy as unknown as UnitOccupancyService,
    );
  });

  it('GET /families/options de un residente: solo su familia', async () => {
    await service.options(RESIDENT);

    expect(familyRepository.find).toHaveBeenCalledWith({
      where: { id: OWN_FAMILY, organizationId: ORG_A },
      order: { name: 'ASC' },
    });
  });

  it('GET /families/options de un residente sin familia: vacío, sin consultar', async () => {
    await expect(
      service.options({ userId: 'res-solo', familyId: null }),
    ).resolves.toEqual([]);
    expect(familyRepository.find).not.toHaveBeenCalled();
  });

  it('GET /families/options con condominium.view-all: todas las del condominio', async () => {
    await service.options(null);

    expect(familyRepository.find).toHaveBeenCalledWith({
      where: { organizationId: ORG_A },
      order: { name: 'ASC' },
    });
  });

  it('GET /families/:id de la familia de un vecino del mismo condominio -> 404', async () => {
    await expect(service.findOne(NEIGHBOR_FAMILY, RESIDENT)).rejects.toThrow(
      NotFoundException,
    );
    expect(familyRepository.findOne).not.toHaveBeenCalled();
    await expect(service.findOne(OWN_FAMILY, RESIDENT)).resolves.toMatchObject({
      id: OWN_FAMILY,
    });
  });

  it('PATCH / DELETE de la familia de un vecino con el alcance por familia -> 404', async () => {
    await expect(
      service.update(NEIGHBOR_FAMILY, { name: 'X' }, RESIDENT),
    ).rejects.toThrow(NotFoundException);
    await expect(service.remove(NEIGHBOR_FAMILY, RESIDENT)).rejects.toThrow(
      NotFoundException,
    );
    expect(familyRepository.save).not.toHaveBeenCalled();
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  it('available-users para un residente: vacío (son usuarios de otras familias, con email y RUT)', async () => {
    await expect(service.getAvailableUsers(RESIDENT)).resolves.toEqual([]);
    expect(userRepository.createQueryBuilder).not.toHaveBeenCalled();
  });

  describe('POST /families (creación estricta)', () => {
    it('del actor: queda en su condominio', async () => {
      await service.create({ name: 'Familia Nueva' });

      expect(familyRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Familia Nueva',
          organizationId: ORG_A,
        }),
      );
    });

    it('actor sin condominio -> 403 sin guardar', async () => {
      tenantContext.getContext.mockResolvedValue({
        organizationId: null,
        isSuperAdmin: false,
      });

      await expect(service.create({ name: 'F' })).rejects.toThrow(
        ForbiddenException,
      );
      expect(familyRepository.save).not.toHaveBeenCalled();
    });

    it('actor que no es super-admin y envía organizationId -> 403', async () => {
      await expect(
        service.create({ name: 'F', organizationId: ORG_B }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('super-admin: sin organizationId -> 400; con él -> ese condominio', async () => {
      tenantContext.getContext.mockResolvedValue({
        organizationId: null,
        isSuperAdmin: true,
      });

      await expect(service.create({ name: 'F' })).rejects.toThrow(
        BadRequestException,
      );

      await service.create({ name: 'F', organizationId: ORG_B });
      expect(familyRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({ organizationId: ORG_B }),
      );
    });

    it('super-admin: la unidad debe ser del condominio de la familia -> 400', async () => {
      tenantContext.getContext.mockResolvedValue({
        organizationId: null,
        isSuperAdmin: true,
      });

      await expect(
        service.create({ name: 'F', organizationId: ORG_B, unitId: 'unit-1' }),
      ).rejects.toThrow(BadRequestException);
      expect(familyRepository.save).not.toHaveBeenCalled();
    });
  });
});

/**
 * Corrección P5 (cyber B7 / QA A3): `PATCH /families/:id` con un DTO validado
 * (`UpdateFamilyDto`) y `digitalConciergeEnabled` asignable (antes ninguna
 * API activaba el Conserje Digital).
 */
describe('UpdateFamilyDto y digitalConciergeEnabled (corrección P5)', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });

  function validate(body: Record<string, unknown>): Promise<unknown> {
    return pipe.transform(body, { type: 'body', metatype: UpdateFamilyDto });
  }

  it('valida los campos (antes Partial<CreateFamilyDto> no validaba nada)', async () => {
    await expect(validate({ name: 123 })).rejects.toThrow(BadRequestException);
    await expect(validate({ unitId: 'no-uuid' })).rejects.toThrow(
      BadRequestException,
    );
    await expect(validate({ campoExtra: true })).rejects.toThrow(
      BadRequestException,
    );
  });

  it('no acepta organizationId (una familia no cambia de condominio)', async () => {
    await expect(
      validate({ organizationId: '22222222-2222-4222-8222-222222222222' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('digitalConciergeEnabled: booleano', async () => {
    await expect(validate({ digitalConciergeEnabled: 'si' })).rejects.toThrow(
      BadRequestException,
    );
    await expect(validate({ digitalConciergeEnabled: true })).resolves.toEqual(
      expect.objectContaining({ digitalConciergeEnabled: true }),
    );
  });

  it('unitId: null y description: null se aceptan (quitar unidad / vaciar); name: null no', async () => {
    await expect(
      validate({ unitId: null, description: null }),
    ).resolves.toEqual(
      expect.objectContaining({ unitId: null, description: null }),
    );
    await expect(validate({ name: null })).rejects.toThrow(BadRequestException);
    await expect(validate({ name: '   ' })).rejects.toThrow(
      BadRequestException,
    );
    await expect(validate({ name: 'x'.repeat(129) })).rejects.toThrow(
      BadRequestException,
    );
    await expect(validate({ active: null })).rejects.toThrow(
      BadRequestException,
    );
  });

  it('PATCH /families/:id exige families.update (la única vía para activarlo)', () => {
    expect(
      handlerMetadata(FamiliesController, 'update', PERMISSIONS_KEY),
    ).toEqual(['families.update']);
  });
});

/**
 * Rediseño de Familias: toda vía que cambia la unidad, el estado o la
 * existencia de la familia reconcilia el historial de ocupación en la MISMA
 * transacción, y las reglas de asignación responden 409 con mensaje claro.
 */
describe('FamiliesService — ocupación, borrado lógico y conserje digital', () => {
  const ORG = ORG_A;
  const UNIT_ID = 'unit-1';
  const OTHER_UNIT = 'unit-2';
  let family: Record<string, unknown>;
  let familyRepo: {
    findOne: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    update: jest.Mock;
  };
  let unitRepo: { findOne: jest.Mock };
  let occupancy: { sync: jest.Mock };
  let manager: { getRepository: jest.Mock; query: jest.Mock };
  let notifications: { notify: jest.Mock };
  let service: FamiliesService;
  let unit: Record<string, unknown>;
  let occupant: { id: string; name: string } | null;

  beforeEach(() => {
    family = {
      id: FAMILY_ID,
      organizationId: ORG,
      name: 'Familia A',
      active: true,
      digitalConciergeEnabled: false,
      unit: { id: UNIT_ID },
      members: [{ id: 'm-1' }, { id: 'm-2' }],
    };
    unit = {
      id: OTHER_UNIT,
      identifier: 'B-2',
      organizationId: ORG,
      active: true,
    };
    occupant = null;
    familyRepo = {
      // El lookup de ocupante (select id,name + where unit) responde `occupant`.
      findOne: jest.fn((options: { select?: unknown }) =>
        Promise.resolve(options.select ? occupant : { ...family }),
      ),
      create: jest.fn((data: Partial<Family>) => ({ ...data }) as Family),
      save: jest.fn((entity: Family) =>
        Promise.resolve({ ...entity, id: entity.id ?? FAMILY_ID }),
      ),
      update: jest.fn().mockResolvedValue(undefined),
    };
    unitRepo = { findOne: jest.fn(() => Promise.resolve(unit)) };
    occupancy = { sync: jest.fn().mockResolvedValue(undefined) };
    manager = {
      getRepository: jest.fn((entity: unknown) =>
        entity === Unit ? unitRepo : familyRepo,
      ),
      query: jest.fn((sql: string) => {
        if (sql.includes('SELECT "unit_id"')) {
          return Promise.resolve([
            { unitId: (family.unit as { id: string } | null)?.id ?? null },
          ]);
        }
        if (sql.includes('SELECT "id" FROM "user"')) {
          return Promise.resolve([{ id: 'm-1' }, { id: 'm-2' }]);
        }
        if (sql.includes('AS "cancelled"')) {
          return Promise.resolve([{ cancelled: 0 }]);
        }
        return Promise.resolve([]);
      }),
    };
    notifications = { notify: jest.fn().mockResolvedValue([]) };
    service = new FamiliesService(
      familyRepo as unknown as Repository<Family>,
      {} as Repository<User>,
      notifications as unknown as NotificationsService,
      {
        findOne: jest.fn().mockResolvedValue({ id: OTHER_UNIT }),
      } as unknown as UnitsService,
      createTenantContextDouble(CTX_A) as unknown as TenantContextService,
      {
        query: jest.fn().mockResolvedValue([]),
        transaction: jest.fn((work: (m: typeof manager) => Promise<unknown>) =>
          work(manager),
        ),
      } as unknown as DataSource,
      occupancy as unknown as UnitOccupancyService,
    );
  });

  it('crear con unidad: registra la ocupación en la transacción', async () => {
    await service.create({ name: 'Nueva', unitId: OTHER_UNIT }, 'actor-1');

    expect(occupancy.sync).toHaveBeenCalledWith(manager, {
      familyId: FAMILY_ID,
      organizationId: ORG,
      desiredUnitId: OTHER_UNIT,
      actorId: 'actor-1',
    });
  });

  it('crear inactiva con unidad: no ocupa (sin fila vigente)', async () => {
    await service.create(
      { name: 'Nueva', unitId: OTHER_UNIT, active: false },
      'actor-1',
    );

    expect(occupancy.sync).toHaveBeenCalledWith(
      manager,
      expect.objectContaining({ desiredUnitId: null }),
    );
  });

  it('asignar una unidad con otra familia viva -> 409 con el nombre y sin tocar nada', async () => {
    occupant = { id: 'otra', name: 'Familia Rojas' };

    await expect(
      service.create({ name: 'Nueva', unitId: OTHER_UNIT }),
    ).rejects.toThrow(/ya tiene asignada la familia activa "Familia Rojas"/);
    expect(familyRepo.save).not.toHaveBeenCalled();
    expect(occupancy.sync).not.toHaveBeenCalled();
  });

  it('asignar una unidad desactivada -> 409', async () => {
    unit.active = false;

    await expect(
      service.update(FAMILY_ID, { unitId: OTHER_UNIT }),
    ).rejects.toThrow(ConflictException);
    expect(familyRepo.save).not.toHaveBeenCalled();
  });

  it('asignar una unidad eliminada (el lookup no la encuentra) -> 404', async () => {
    unitRepo.findOne.mockResolvedValue(null);

    await expect(
      service.update(FAMILY_ID, { unitId: OTHER_UNIT }),
    ).rejects.toThrow(NotFoundException);
  });

  it('cambiar de unidad: guarda y reconcilia la ocupación hacia la nueva', async () => {
    await service.update(FAMILY_ID, { unitId: OTHER_UNIT }, null, 'actor-1');

    expect(familyRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ unit: { id: OTHER_UNIT } }),
    );
    expect(occupancy.sync).toHaveBeenCalledWith(manager, {
      familyId: FAMILY_ID,
      organizationId: ORG,
      desiredUnitId: OTHER_UNIT,
      actorId: 'actor-1',
    });
  });

  it('unitId: null quita la unidad y cierra la ocupación', async () => {
    await service.update(FAMILY_ID, { unitId: null }, null, 'actor-1');

    expect(familyRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ unit: null }),
    );
    expect(occupancy.sync).toHaveBeenCalledWith(
      manager,
      expect.objectContaining({ desiredUnitId: null, actorId: 'actor-1' }),
    );
    expect(unitRepo.findOne).not.toHaveBeenCalled();
  });

  it('desactivar: conserva la unidad pero cierra la ocupación', async () => {
    await service.update(FAMILY_ID, { active: false });

    expect(familyRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ active: false, unit: { id: UNIT_ID } }),
    );
    expect(occupancy.sync).toHaveBeenCalledWith(
      manager,
      expect.objectContaining({ desiredUnitId: null }),
    );
  });

  it('reactivar con la unidad ya tomada por otra familia -> 409', async () => {
    family.active = false;
    unit = {
      id: UNIT_ID,
      identifier: 'A-101',
      organizationId: ORG,
      active: true,
    };
    occupant = { id: 'otra', name: 'Familia Rojas' };

    await expect(service.update(FAMILY_ID, { active: true })).rejects.toThrow(
      ConflictException,
    );
    expect(familyRepo.save).not.toHaveBeenCalled();
  });

  it('reactivar con la unidad libre: reabre la ocupación', async () => {
    family.active = false;
    unit = {
      id: UNIT_ID,
      identifier: 'A-101',
      organizationId: ORG,
      active: true,
    };

    await service.update(FAMILY_ID, { active: true });

    expect(occupancy.sync).toHaveBeenCalledWith(
      manager,
      expect.objectContaining({ desiredUnitId: UNIT_ID }),
    );
  });

  it('conserje digital sin unidad -> 409 claro; apagarlo siempre se puede', async () => {
    family.unit = null;

    await expect(
      service.update(FAMILY_ID, { digitalConciergeEnabled: true }),
    ).rejects.toThrow(/no tiene unidad asignada/);
    expect(familyRepo.save).not.toHaveBeenCalled();

    await service.update(FAMILY_ID, { digitalConciergeEnabled: false });
    expect(familyRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ digitalConciergeEnabled: false }),
    );
  });

  it('conserje digital junto con una unidad en la misma petición: se acepta', async () => {
    family.unit = null;

    await service.update(FAMILY_ID, {
      unitId: OTHER_UNIT,
      digitalConciergeEnabled: true,
    });

    expect(familyRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ digitalConciergeEnabled: true }),
    );
  });

  it('eliminar: cierra la ocupación, suelta a los miembros y marca quién, todo en una transacción; avisa después', async () => {
    await service.remove(FAMILY_ID, null, 'actor-1');

    expect(occupancy.sync).toHaveBeenCalledWith(manager, {
      familyId: FAMILY_ID,
      organizationId: ORG,
      desiredUnitId: null,
      actorId: 'actor-1',
    });
    const statements = manager.query.mock.calls.map(([sql]: [string]) => sql);
    // Los miembros a avisar se leen bajo el lock de la familia.
    expect(statements[0]).toContain('SELECT "id" FROM "user"');
    expect(statements[1]).toContain('UPDATE "user" SET "familyId" = NULL');
    expect(statements[2]).toContain('"deletedAt" = now()');
    // Eliminar la familia la deja sin titular (headUserId en null) en la MISMA sentencia.
    expect(statements[2]).toContain('"headUserId" = NULL');
    expect((manager.query.mock.calls[2] as unknown[])[1]).toEqual([
      FAMILY_ID,
      'actor-1',
    ]);
    // Las solicitudes pendientes del hogar se cancelan (y se auditan) en la MISMA transacción.
    expect(statements[3]).toContain(`SET "status" = 'cancelled'`);
    expect(statements[3]).toContain('INSERT INTO "audit_logs"');
    expect((manager.query.mock.calls[3] as unknown[])[1]).toEqual([
      'family-deleted',
      FAMILY_ID,
      expect.any(String),
    ]);
    // Un solo aviso a los dos miembros (mismo texto), dentro del condominio de la familia.
    expect(notifications.notify).toHaveBeenCalledTimes(1);
    expect(notifications.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        eventKey: 'account.changed',
        recipients: expect.objectContaining({ organizationId: ORG }) as unknown,
      }),
    );
  });

  it('un fallo al avisar a un miembro no deshace la eliminación', async () => {
    notifications.notify.mockRejectedValue(new Error('push caído'));

    await expect(
      service.remove(FAMILY_ID, null, 'actor-1'),
    ).resolves.toBeUndefined();
  });

  it('restaurar una familia que no está eliminada -> 400; eliminada -> vuelve sin unidad', async () => {
    familyRepo.findOne.mockResolvedValueOnce({ ...family, deletedAt: null });
    await expect(service.restore(FAMILY_ID)).rejects.toThrow(
      BadRequestException,
    );

    familyRepo.findOne.mockResolvedValueOnce({
      ...family,
      deletedAt: new Date(),
    });
    await service.restore(FAMILY_ID);
    expect(familyRepo.update).toHaveBeenCalledWith(
      { id: FAMILY_ID },
      { deletedAt: null, deletedById: null },
    );
    expect(occupancy.sync).not.toHaveBeenCalled();
  });

  it('un actor acotado a su familia no restaura (404)', async () => {
    await expect(
      service.restore(FAMILY_ID, { userId: 'r', familyId: FAMILY_ID }),
    ).rejects.toThrow(NotFoundException);
  });
});

describe('FamiliesService — corrección de revisión (miembros, detalle, eliminadas, ocupación)', () => {
  const OTHER_USER = 'user-b';
  let family: Record<string, unknown>;
  let familyRepo: { findOne: jest.Mock; save: jest.Mock; find: jest.Mock };
  let userRepo: { find: jest.Mock };
  let txUserRepo: { find: jest.Mock };
  let occupancy: { sync: jest.Mock; historyOfFamily: jest.Mock };
  let manager: { getRepository: jest.Mock; query: jest.Mock };
  let notifications: { notify: jest.Mock };
  let dataSource: { query: jest.Mock; transaction: jest.Mock };
  let attached: string;
  let events: string[];
  let service: FamiliesService;

  beforeEach(() => {
    family = {
      id: FAMILY_ID,
      organizationId: ORG_A,
      name: 'Familia A',
      active: true,
      digitalConciergeEnabled: false,
      unit: { id: 'unit-1', identifier: 'A-1' },
      members: [{ id: 'm-1', name: 'Existente' }],
    };
    events = [];
    attached = '1';
    familyRepo = {
      findOne: jest.fn(() => Promise.resolve({ ...family })),
      save: jest.fn((entity: unknown) => Promise.resolve(entity)),
      find: jest.fn().mockResolvedValue([]),
    };
    userRepo = { find: jest.fn().mockResolvedValue([]) };
    txUserRepo = {
      find: jest.fn().mockResolvedValue([
        { id: 'user-a', name: 'Ana', family: null },
        { id: OTHER_USER, name: 'Beto', family: null },
      ]),
    };
    occupancy = {
      sync: jest.fn().mockResolvedValue(undefined),
      historyOfFamily: jest.fn().mockResolvedValue([]),
    };
    manager = {
      getRepository: jest.fn((entity: unknown) =>
        entity === User ? txUserRepo : familyRepo,
      ),
      query: jest.fn((sql: string) => {
        if (sql.includes('SELECT "unit_id"')) {
          return Promise.resolve([{ unitId: 'unit-1' }]);
        }
        if (sql.includes('COUNT(*)')) {
          return Promise.resolve([{ attached }]);
        }
        if (sql.includes('AS "cancelled"')) {
          return Promise.resolve([{ cancelled: 0 }]);
        }
        return Promise.resolve([]);
      }),
    };
    notifications = { notify: jest.fn().mockResolvedValue([]) };
    dataSource = {
      // Todos son miembros activos del condominio.
      query: jest.fn().mockResolvedValue([{ ok: 1 }]),
      transaction: jest.fn(
        async (work: (m: typeof manager) => Promise<unknown>) => {
          events.push('begin');
          const result = await work(manager);
          events.push('commit');
          return result;
        },
      ),
    };
    service = new FamiliesService(
      familyRepo as unknown as Repository<Family>,
      userRepo as unknown as Repository<User>,
      notifications as unknown as NotificationsService,
      {} as UnitsService,
      createTenantContextDouble(CTX_A) as unknown as TenantContextService,
      dataSource as unknown as DataSource,
      occupancy as unknown as UnitOccupancyService,
    );
  });

  describe('POST /families/:id/members/bulk', () => {
    const validate = async (body: unknown): Promise<string> => {
      try {
        await new ValidationPipe({
          transform: true,
          whitelist: true,
        }).transform(body, { type: 'body', metatype: AddMembersDto });
        return 'ok';
      } catch (error) {
        const response = (error as BadRequestException).getResponse() as {
          message: string[];
        };
        return response.message.join(' | ');
      }
    };
    const uuid = (n: number) =>
      `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`;

    it('el DTO exige entre 1 y 50 ids, sin repetidos', async () => {
      expect(await validate({ userIds: [] })).toMatch(/al menos un usuario/);
      expect(
        await validate({
          userIds: Array.from({ length: 51 }, (_, k) => uuid(k)),
        }),
      ).toMatch(/hasta 50 usuarios/);
      expect(await validate({ userIds: [uuid(1), uuid(1)] })).toMatch(
        /repetidos/,
      );
      expect(await validate({ userIds: ['no-uuid'] })).toMatch(/UUID/);
      expect(
        await validate({
          userIds: Array.from({ length: 50 }, (_, k) => uuid(k)),
        }),
      ).toBe('ok');
    });

    it('agrega a todos en UNA transacción bloqueando la familia (FOR UPDATE, sin relaciones)', async () => {
      attached = '2';
      await service.addMembers(FAMILY_ID, ['user-a', OTHER_USER]);

      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
      const [lockOptions] = familyRepo.findOne.mock.calls
        .map(([options]) => options as Record<string, unknown>)
        .filter((options) => options.lock !== undefined);
      expect(lockOptions).toEqual(
        expect.objectContaining({
          where: { id: FAMILY_ID },
          loadEagerRelations: false,
          lock: { mode: 'pessimistic_write' },
        }),
      );
      expect(lockOptions.relations).toBeUndefined();
      const update = manager.query.mock.calls.find(([sql]: [string]) =>
        sql.includes('UPDATE "user" SET "familyId" = $1'),
      ) as [string, unknown[]];
      expect(update[1]).toEqual([FAMILY_ID, ['user-a', OTHER_USER]]);
    });

    it('si uno ya está en OTRA familia: 400 y no se actualiza a nadie (todo o nada)', async () => {
      txUserRepo.find.mockResolvedValue([
        { id: 'user-a', name: 'Ana', family: null },
        { id: OTHER_USER, name: 'Beto', family: { id: 'otra', name: 'Rojas' } },
      ]);

      await expect(
        service.addMembers(FAMILY_ID, ['user-a', OTHER_USER]),
      ).rejects.toThrow(BadRequestException);
      expect(
        manager.query.mock.calls.some(([sql]: [string]) =>
          sql.includes('UPDATE "user"'),
        ),
      ).toBe(false);
      expect(notifications.notify).not.toHaveBeenCalled();
    });

    it('una asignación simultánea ganó una fila (el conteo no coincide): 409 y se revierte', async () => {
      attached = '1';

      await expect(
        service.addMembers(FAMILY_ID, ['user-a', OTHER_USER]),
      ).rejects.toThrow(ConflictException);
      expect(notifications.notify).not.toHaveBeenCalled();
    });

    it('familia eliminada entre medio (el lock no la encuentra): 404 sin tocar usuarios', async () => {
      familyRepo.findOne
        .mockResolvedValueOnce({ ...family })
        .mockResolvedValueOnce(null);

      await expect(service.addMember(FAMILY_ID, 'user-a')).rejects.toThrow(
        NotFoundException,
      );
      expect(
        manager.query.mock.calls.some(([sql]: [string]) =>
          sql.includes('UPDATE "user"'),
        ),
      ).toBe(false);
    });

    it('las notificaciones salen DESPUÉS del commit y su fallo no revierte ni interrumpe', async () => {
      notifications.notify.mockImplementation(() => {
        events.push('notify');
        return Promise.reject(new Error('push caído'));
      });
      attached = '2';

      await expect(
        service.addMembers(FAMILY_ID, ['user-a', OTHER_USER]),
      ).resolves.toBeDefined();

      expect(events.indexOf('commit')).toBeLessThan(events.indexOf('notify'));
      // 1 "te agregaron" (a los dos nuevos juntos) + 1 "nuevo miembro" por
      // cada uno de los 2 nuevos (al miembro existente); todas intentadas.
      expect(notifications.notify).toHaveBeenCalledTimes(3);
    });

    it('un usuario que ya era miembro no se notifica ni se vuelve a asignar', async () => {
      txUserRepo.find.mockResolvedValue([
        {
          id: 'user-a',
          name: 'Ana',
          family: { id: FAMILY_ID, name: 'Familia A' },
        },
      ]);

      await service.addMember(FAMILY_ID, 'user-a');

      expect(
        manager.query.mock.calls.some(([sql]: [string]) =>
          sql.includes('UPDATE "user"'),
        ),
      ).toBe(false);
      expect(notifications.notify).not.toHaveBeenCalled();
    });
  });

  it('eliminar toma el MISMO bloqueo que agregar miembros (FOR UPDATE sin relaciones) y avisa a los miembros leídos bajo el lock', async () => {
    manager.query.mockImplementation((sql: string) =>
      Promise.resolve(
        sql.includes('SELECT "id" FROM "user"')
          ? [{ id: 'm-1' }]
          : sql.includes('AS "cancelled"')
            ? [{ cancelled: 0 }]
            : [],
      ),
    );

    await service.remove(FAMILY_ID, null, 'actor-1');

    const lockOptions = familyRepo.findOne.mock.calls
      .map(([options]) => options as Record<string, unknown>)
      .find((options) => options.lock !== undefined);
    expect(lockOptions).toEqual(
      expect.objectContaining({
        loadEagerRelations: false,
        lock: { mode: 'pessimistic_write' },
      }),
    );
    expect(notifications.notify).toHaveBeenCalledTimes(1);
    expect(notifications.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        recipients: expect.objectContaining({ userIds: ['m-1'] }) as unknown,
      }),
    );
  });

  describe('GET /families/:id (withDeleted solo para la raíz)', () => {
    it('sin families.delete: no abre eliminadas y los miembros salen de una consulta aparte (solo cuentas vivas)', async () => {
      userRepo.find.mockResolvedValue([{ id: 'm-1', name: 'Vivo' }]);

      const detail = await service.findOneDetailed(FAMILY_ID, null, {
        includeActorNames: false,
        includeDeleted: false,
      });

      const [rootOptions] = familyRepo.findOne.mock.calls[0] as [
        Record<string, unknown>,
      ];
      expect(rootOptions.withDeleted).toBe(false);
      // Sin `relations: ['members']`: ahí `withDeleted` arrastraba cuentas deshabilitadas.
      expect(rootOptions.relations).toBeUndefined();
      const [memberOptions] = userRepo.find.mock.calls[0] as [
        Record<string, unknown>,
      ];
      expect(memberOptions.withDeleted).toBeUndefined();
      expect(memberOptions.where).toEqual({ family: { id: FAMILY_ID } });
      expect(detail.members).toEqual([{ id: 'm-1', name: 'Vivo' }]);
    });

    it('con families.delete: abre eliminadas (withDeleted solo en la familia)', async () => {
      await service.findOneDetailed(FAMILY_ID, null, {
        includeActorNames: true,
        includeDeleted: true,
      });

      const [rootOptions] = familyRepo.findOne.mock.calls[0] as [
        Record<string, unknown>,
      ];
      expect(rootOptions.withDeleted).toBe(true);
      const [memberOptions] = userRepo.find.mock.calls[0] as [
        Record<string, unknown>,
      ];
      expect(memberOptions).not.toHaveProperty('withDeleted');
    });
  });

  describe('familias eliminadas solo con families.delete', () => {
    function listService(raw: Record<string, string>): FamiliesService {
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
      familyRepo.find.mockResolvedValue([]);
      return new FamiliesService(
        {
          createQueryBuilder: jest.fn(() => qb),
          find: familyRepo.find,
        } as unknown as Repository<Family>,
        userRepo as unknown as Repository<User>,
        notifications as unknown as NotificationsService,
        {} as UnitsService,
        createTenantContextDouble(CTX_A) as unknown as TenantContextService,
        dataSource as unknown as DataSource,
        occupancy as unknown as UnitOccupancyService,
      );
    }
    const raw = {
      all: '5',
      withUnit: '3',
      withoutUnit: '2',
      inactive: '1',
      deleted: '4',
    };

    it('status=deleted sin permiso -> 403 sin consultar', async () => {
      const svc = listService(raw);
      await expect(
        svc.list({ status: 'deleted' }, null, {
          includeActorNames: true,
          includeDeleted: false,
        }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('counts.deleted es 0 sin permiso y real con él', async () => {
      const svc = listService(raw);
      const without = await svc.list({}, null, {
        includeActorNames: true,
        includeDeleted: false,
      });
      const withPermission = await svc.list({}, null, {
        includeActorNames: true,
        includeDeleted: true,
      });
      expect(without.counts).toEqual({
        all: 5,
        withUnit: 3,
        withoutUnit: 2,
        inactive: 1,
        deleted: 0,
      });
      expect(withPermission.counts.deleted).toBe(4);
      await expect(
        svc.list({ status: 'deleted' }, null, {
          includeActorNames: true,
          includeDeleted: true,
        }),
      ).resolves.toMatchObject({ items: [] });
    });

    it('el controlador deriva includeDeleted de families.delete (el super-admin siempre)', async () => {
      const list = jest.fn().mockResolvedValue({});
      const controller = new FamiliesController(
        {
          list,
        } as unknown as FamiliesService,
        {} as never,
        {} as never,
      );
      const actor = (names: string[], isSuperAdmin = false): TenantActor => ({
        userId: 'u',
        organizationId: ORG_A,
        isSuperAdmin,
        permissionNames: new Set(names),
        familyId: null,
      });

      await controller.findAll({}, actor(['condominium.view-all']));
      await controller.findAll(
        {},
        actor(['condominium.view-all', 'families.delete']),
      );
      await controller.findAll({}, actor([], true));

      expect(
        list.mock.calls.map(
          ([, , o]) => (o as { includeDeleted: boolean }).includeDeleted,
        ),
      ).toEqual([false, true, true]);
    });
  });

  describe('sincronización de la ocupación en PATCH', () => {
    it('renombrar o cambiar el conserje digital NO toca la ocupación (familia legacy que comparte unidad)', async () => {
      await service.update(FAMILY_ID, { name: 'Renombrada' });
      await service.update(FAMILY_ID, { digitalConciergeEnabled: true });

      expect(occupancy.sync).not.toHaveBeenCalled();
      expect(familyRepo.save).toHaveBeenCalledTimes(2);
    });

    it('cambiar la unidad o active sí la reconcilia', async () => {
      await service.update(FAMILY_ID, { active: false });
      expect(occupancy.sync).toHaveBeenCalledTimes(1);
    });
  });

  describe('aviso account.changed sin avisar a quien hizo el cambio', () => {
    function accountNotices(): Array<{
      recipients: { userIds: string[] };
      message: string;
    }> {
      return notifications.notify.mock.calls
        .map(
          ([input]) =>
            input as {
              eventKey: string;
              recipients: { userIds: string[] };
              message: string;
            },
        )
        .filter((input) => input.eventKey === 'account.changed');
    }

    it('al agregar varios miembros no se le avisa a la persona que se agregó a sí misma', async () => {
      attached = '2';

      await service.addMembers(
        FAMILY_ID,
        ['user-a', OTHER_USER],
        null,
        'user-a',
      );

      const [notice] = accountNotices();
      expect(notice.recipients.userIds).toEqual([OTHER_USER]);
    });

    it('si solo se agregó a sí misma no hay aviso account.changed', async () => {
      txUserRepo.find.mockResolvedValue([
        { id: 'user-a', name: 'Ana', family: null },
      ]);
      attached = '1';

      await service.addMember(FAMILY_ID, 'user-a', null, 'user-a');

      expect(accountNotices()).toHaveLength(0);
    });

    it('al eliminar la familia no se le avisa a quien la eliminó', async () => {
      manager.query.mockImplementation((sql: string) =>
        Promise.resolve(
          sql.includes('SELECT "id" FROM "user"')
            ? [{ id: 'm-1' }, { id: 'actor-1' }]
            : sql.includes('AS "cancelled"')
              ? [{ cancelled: 0 }]
              : [],
        ),
      );

      await service.remove(FAMILY_ID, null, 'actor-1');

      expect(accountNotices()[0].recipients.userIds).toEqual(['m-1']);
    });

    it('cambiar la unidad avisa a los miembros (salvo a quien la cambió) y la ocupación se reconcilia', async () => {
      family.members = [
        { id: 'm-1', name: 'Existente' },
        { id: 'actor-1', name: 'Quien cambia' },
      ];
      family.unit = null;

      await service.update(FAMILY_ID, { unitId: null }, null, 'actor-1');

      const notices = accountNotices();
      expect(notices).toHaveLength(1);
      expect(notices[0].recipients.userIds).toEqual(['m-1']);
      expect(notices[0].message).toContain('ya no tiene una unidad');
    });

    it('renombrar la familia o cambiar su conserje digital no avisa nada', async () => {
      await service.update(FAMILY_ID, { name: 'Renombrada' }, null, 'actor-1');

      expect(accountNotices()).toHaveLength(0);
    });
  });
});
