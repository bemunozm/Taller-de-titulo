import type { DataSource, Repository } from 'typeorm';
import type { TenantActor } from '../common/tenant/tenant-actor';
import { ListUsersQueryDto } from './dto/list-users-query.dto';
import type { User } from './entities/user.entity';
import { UsersQueryService } from './users-query.service';

const ROLE_ID = 'aaaaaaaa-0000-4000-8000-000000000001';

function actor(permissionNames: string[]): TenantActor {
  return {
    userId: 'actor-1',
    organizationId: 'org-1',
    isSuperAdmin: false,
    permissionNames: new Set(permissionNames),
    familyId: null,
  };
}

/** Query builder que registra los `andWhere` y responde vacío. */
function recordingBuilder() {
  const conditions: string[] = [];
  const qb: Record<string, jest.Mock> = {};
  for (const method of [
    'withDeleted',
    'select',
    'addSelect',
    'orderBy',
    'addOrderBy',
    'offset',
    'limit',
  ]) {
    qb[method] = jest.fn(() => qb);
  }
  qb.andWhere = jest.fn((sql: string) => {
    conditions.push(sql);
    return qb;
  });
  qb.getCount = jest.fn().mockResolvedValue(0);
  qb.getRawMany = jest.fn().mockResolvedValue([]);
  qb.getRawOne = jest.fn().mockResolvedValue({});
  return { qb, conditions };
}

describe('UsersQueryService.list — filtros según la vista', () => {
  function build() {
    const { qb, conditions } = recordingBuilder();
    const userRepository = {
      createQueryBuilder: jest.fn(() => qb),
      find: jest.fn().mockResolvedValue([]),
    };
    const service = new UsersQueryService(
      userRepository as unknown as Repository<User>,
      {} as DataSource,
    );
    return { service, conditions };
  }
  const query = Object.assign(new ListUsersQueryDto(), {
    role: ROLE_ID,
    status: 'disabled' as const,
  });

  it('directorio (solo users.read): ignora role y status, como dice el contrato', async () => {
    const { service, conditions } = build();

    const result = await service.list(
      query,
      actor(['users.read', 'condominium.view-all']),
    );

    expect(result.view).toBe('directory');
    expect(conditions.join(' ')).not.toContain('user_roles_role');
    expect(conditions.join(' ')).not.toContain('"deletedAt" IS NOT NULL');
  });

  it('detalle (users.update): aplica role y status', async () => {
    const { service, conditions } = build();

    const result = await service.list(
      query,
      actor(['users.read', 'users.update', 'condominium.view-all']),
    );

    expect(result.view).toBe('detail');
    expect(conditions.join(' ')).toContain('user_roles_role');
    expect(conditions.join(' ')).toContain('"deletedAt" IS NOT NULL');
  });
});

describe('UsersQueryService.list — quién originó la cuenta (invitedBy)', () => {
  it('el detalle de administración trae invitedBy { id, name } del titular que originó la cuenta, y null si no la hubo', async () => {
    const { qb } = recordingBuilder();
    qb.getRawMany = jest
      .fn()
      .mockResolvedValue([{ id: 'u-invitado' }, { id: 'u-manual' }]);
    const base = {
      emailVerified: false,
      deletedAt: null,
      anonymizedAt: null,
      roles: [],
      family: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const userRepository = {
      createQueryBuilder: jest.fn(() => qb),
      find: jest.fn().mockResolvedValue([
        {
          ...base,
          id: 'u-invitado',
          name: 'Pedro',
          email: 'p@x.cl',
          invitedByUserId: 'titular-1',
        },
        {
          ...base,
          id: 'u-manual',
          name: 'Ana',
          email: 'a@x.cl',
          invitedByUserId: null,
        },
      ]),
    };
    const dataSource = {
      query: jest.fn().mockResolvedValue([{ id: 'titular-1', name: 'Rosa' }]),
    };
    const service = new UsersQueryService(
      userRepository as unknown as Repository<User>,
      dataSource as unknown as DataSource,
    );

    const result = await service.list(
      new ListUsersQueryDto(),
      actor(['users.read', 'users.update', 'condominium.view-all']),
    );

    const items = result.items as Array<{
      id: string;
      invitedBy: { id: string; name: string } | null;
    }>;
    expect(items.find((item) => item.id === 'u-invitado')?.invitedBy).toEqual({
      id: 'titular-1',
      name: 'Rosa',
    });
    expect(items.find((item) => item.id === 'u-manual')?.invitedBy).toBeNull();
  });
});
