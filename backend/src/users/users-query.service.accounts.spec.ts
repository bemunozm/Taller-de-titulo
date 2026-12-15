import { join } from 'path';
import { DataSource, SelectQueryBuilder } from 'typeorm';
import { User } from './entities/user.entity';
import { UsersQueryService } from './users-query.service';

/**
 * Cuentas del condominio para el resumen de Inicio (`countAccountsOf`): SQL
 * real de TypeORM sin BD. Cuentas pendientes = `emailVerified = false` y no
 * eliminadas; "sin activar" = las creadas antes del umbral.
 */
const ORG_A = '0b5d6d35-2f6a-4f53-9d16-5b8f3e3c0a01';
const THRESHOLD = new Date('2026-12-06T15:30:00Z');

describe('UsersQueryService.countAccountsOf (SQL real, sin BD)', () => {
  let dataSource: DataSource;
  let service: UsersQueryService;
  let executed: Array<{ sql: string; params: unknown[] }>;
  let row: Record<string, unknown>;

  beforeAll(async () => {
    dataSource = new DataSource({
      type: 'postgres',
      entities: [join(__dirname, '..', '**', '*.entity.ts')],
    });
    await (
      dataSource as unknown as { buildMetadatas(): Promise<void> }
    ).buildMetadatas();
  });

  beforeEach(() => {
    executed = [];
    row = {
      active: '20',
      pending: '4',
      pendingOld: '2',
      oldestPending: '2026-11-20T00:00:00Z',
    };
    jest
      .spyOn(SelectQueryBuilder.prototype, 'getRawOne')
      .mockImplementation(function (this: SelectQueryBuilder<User>) {
        const [sql, params] = this.getQueryAndParameters();
        executed.push({ sql, params });
        return Promise.resolve(row);
      });
    service = new UsersQueryService(dataSource.getRepository(User), dataSource);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('cuenta vivas, pendientes y pendientes antiguas con la fecha de la más vieja', async () => {
    const result = await service.countAccountsOf(
      { organizationId: ORG_A, isSuperAdmin: false },
      THRESHOLD,
    );

    expect(result).toEqual({
      active: 20,
      pending: 4,
      pendingOlderThan: 2,
      oldestPendingAt: new Date('2026-11-20T00:00:00Z'),
    });
  });

  it('solo las cuentas con membresía en el condominio; las pendientes no incluyen eliminadas', async () => {
    await service.countAccountsOf(
      { organizationId: ORG_A, isSuperAdmin: false },
      THRESHOLD,
    );

    const { sql, params } = executed[0];
    expect(sql).toContain('FROM member m WHERE m."organizationId"');
    expect(params).toContain(ORG_A);
    expect(params).toContain(THRESHOLD);
    expect(sql).toContain('"emailVerified" = false');
    expect(sql).toContain('"deletedAt" IS NULL');
    expect(sql).toMatch(/"createdAt" < \$\d+/);
  });

  it('sin condominio no cuenta nada (1 = 0)', async () => {
    await service.countAccountsOf(
      { organizationId: null, isSuperAdmin: false },
      THRESHOLD,
    );

    expect(executed[0].sql).toContain('1 = 0');
  });

  it('sin pendientes antiguas: oldestPendingAt es null', async () => {
    row = { active: '1', pending: '0', pendingOld: '0', oldestPending: null };

    const result = await service.countAccountsOf(
      { organizationId: ORG_A, isSuperAdmin: false },
      THRESHOLD,
    );

    expect(result.oldestPendingAt).toBeNull();
    expect(result.pendingOlderThan).toBe(0);
  });
});
