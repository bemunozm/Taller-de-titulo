import { join } from 'path';
import { DataSource, SelectQueryBuilder } from 'typeorm';
import { auditReaderOf } from './audit.controller';
import { AuditService, type AuditReader } from './audit.service';
import {
  AuditAction,
  AuditLog,
  AuditModule,
} from './entities/audit-log.entity';

/**
 * Fase 4 · P5.A: auditoría por condominio. El super-admin lee todo; el
 * Administrador solo su condominio (incluidos LOGIN/LOGOUT de su condominio);
 * las filas sin condominio solo el super-admin.
 *
 * Rediseño de Auditoría: filtros `kind`/`includeReads`/búsqueda/rango,
 * estadísticas con los mismos filtros, personas y filas enriquecidas. Las
 * pruebas arman el SQL REAL de TypeORM (metadata de todas las entidades, un
 * `DataSource` que no se conecta) e interceptan la ejecución: así se ve la
 * consulta y sus parámetros sin base de datos.
 */
const ORG_A = '0b5d6d35-2f6a-4f53-9d16-5b8f3e3c0a01';
const ORG_B = '7a1f3c52-9d4e-4b1a-8c2d-1e5f6a7b8c9d';
const SUPER_ADMIN: AuditReader = { isSuperAdmin: true, organizationId: null };
const ADMIN_A: AuditReader = { isSuperAdmin: false, organizationId: ORG_A };
const NO_ORG: AuditReader = { isSuperAdmin: false, organizationId: null };

interface Executed {
  sql: string;
  params: unknown[];
}

describe('AuditService (SQL real de TypeORM, sin BD)', () => {
  let dataSource: DataSource;
  let service: AuditService;
  let executed: Executed[];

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
    service = new AuditService(dataSource.getRepository(AuditLog));
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function record(builder: SelectQueryBuilder<AuditLog>): void {
    const [sql, params] = builder.getQueryAndParameters();
    executed.push({ sql, params });
  }

  /** Intercepta la ejecución del QueryBuilder y devuelve lo indicado. */
  function stubExecution(results: {
    list?: [AuditLog[], number];
    count?: number;
    one?: unknown;
    raw?: unknown[] | ((sql: string) => unknown[]);
  }): void {
    jest
      .spyOn(SelectQueryBuilder.prototype, 'getManyAndCount')
      .mockImplementation(function (this: SelectQueryBuilder<AuditLog>) {
        record(this);
        return Promise.resolve(results.list ?? [[], 0]);
      });
    jest
      .spyOn(SelectQueryBuilder.prototype, 'getCount')
      .mockImplementation(function (this: SelectQueryBuilder<AuditLog>) {
        record(this);
        return Promise.resolve(results.count ?? 0);
      });
    jest
      .spyOn(SelectQueryBuilder.prototype, 'getRawOne')
      .mockImplementation(function (this: SelectQueryBuilder<AuditLog>) {
        record(this);
        return Promise.resolve(results.one);
      });
    jest
      .spyOn(SelectQueryBuilder.prototype, 'getRawMany')
      .mockImplementation(function (this: SelectQueryBuilder<AuditLog>) {
        record(this);
        const raw = results.raw ?? [];
        return Promise.resolve(
          typeof raw === 'function' ? raw(this.getQuery()) : raw,
        );
      });
    jest
      .spyOn(SelectQueryBuilder.prototype, 'getMany')
      .mockImplementation(() => Promise.resolve([]));
  }

  const lastExecuted = (): Executed => executed[executed.length - 1];

  describe('findAll: alcance por condominio', () => {
    it('Administrador: solo su condominio (incluidos sus LOGIN/LOGOUT)', async () => {
      stubExecution({});

      await service.findAll({}, ADMIN_A);

      expect(lastExecuted().sql).toMatch(/"audit"\."organizationId" = \$1/);
      expect(lastExecuted().params[0]).toBe(ORG_A);
    });

    it('Administrador: el filtro organizationId del query se ignora (no amplía su alcance)', async () => {
      stubExecution({});

      await service.findAll({ organizationId: ORG_B }, ADMIN_A);

      expect(lastExecuted().params).toContain(ORG_A);
      expect(lastExecuted().params).not.toContain(ORG_B);
    });

    it('super-admin: sin condición de condominio (ve también las filas sin condominio)', async () => {
      stubExecution({});

      await service.findAll({}, SUPER_ADMIN);

      expect(lastExecuted().sql).not.toMatch(/"audit"\."organizationId" =/);
    });

    it('super-admin: puede filtrar por condominio', async () => {
      stubExecution({});

      await service.findAll({ organizationId: ORG_B }, SUPER_ADMIN);

      expect(lastExecuted().sql).toMatch(/"audit"\."organizationId" = \$1/);
      expect(lastExecuted().params[0]).toBe(ORG_B);
    });

    it('sin condominio y sin super-admin: página vacía sin consultar', async () => {
      stubExecution({});

      await expect(
        service.findAll({ page: 1, limit: 20 }, NO_ORG),
      ).resolves.toEqual({
        data: [],
        meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
      });
      expect(executed).toHaveLength(0);
    });

    it('del usuario solo trae id, name y email (sin RUT, teléfono ni roles)', async () => {
      stubExecution({});

      await service.findAll({}, ADMIN_A);

      const { sql } = lastExecuted();
      expect(sql).toMatch(/"actor"\."name"/);
      expect(sql).toMatch(/"actor"\."email"/);
      expect(sql).not.toContain('"rut"');
      expect(sql).not.toContain('"phone"');
      expect(sql).not.toContain('"role"');
    });

    it('incluye al actor aunque su cuenta esté deshabilitada (sin filtrar deletedAt)', async () => {
      stubExecution({});

      await service.findAll({}, ADMIN_A);

      expect(lastExecuted().sql).not.toMatch(/"actor"\."deletedAt" IS NULL/);
    });
  });

  describe('findAll: filtros', () => {
    it('por defecto excluye las lecturas (READ)', async () => {
      stubExecution({});

      await service.findAll({}, SUPER_ADMIN);

      expect(lastExecuted().sql).toMatch(/"audit"\."action" <> \$1/);
      expect(lastExecuted().params).toContain(AuditAction.READ);
    });

    it('includeReads=true las incluye', async () => {
      stubExecution({});

      await service.findAll({ includeReads: true }, SUPER_ADMIN);

      expect(lastExecuted().sql).not.toMatch(/"audit"\."action" <> /);
    });

    it('filtrar por action=READ las muestra aunque includeReads sea false', async () => {
      stubExecution({});

      await service.findAll({ action: AuditAction.READ }, SUPER_ADMIN);

      expect(lastExecuted().sql).not.toMatch(/"audit"\."action" <> /);
      expect(lastExecuted().sql).toMatch(/"audit"\."action" = \$1/);
    });

    it('endDate sin startDate se aplica (antes se ignoraba)', async () => {
      stubExecution({});

      await service.findAll(
        { endDate: '2026-12-08T23:59:59.000Z' },
        SUPER_ADMIN,
      );

      expect(lastExecuted().sql).toMatch(/"audit"\."createdAt" <= \$/);
      expect(lastExecuted().sql).not.toMatch(/"audit"\."createdAt" >= \$/);
    });

    it('startDate y endDate: rango cerrado', async () => {
      stubExecution({});

      await service.findAll(
        {
          startDate: '2026-12-01T00:00:00.000Z',
          endDate: '2026-12-08T23:59:59.000Z',
        },
        SUPER_ADMIN,
      );

      expect(lastExecuted().sql).toMatch(/"audit"\."createdAt" >= \$1/);
      expect(lastExecuted().sql).toMatch(/"audit"\."createdAt" <= \$2/);
    });

    it('module, userId, entityType y entityId son igualdades parametrizadas', async () => {
      stubExecution({});

      await service.findAll(
        {
          module: AuditModule.CAMERAS,
          userId: 'user-1',
          entityType: 'Camera',
          entityId: 'cam-1',
          includeReads: true,
        },
        SUPER_ADMIN,
      );

      expect(lastExecuted().params).toEqual([
        AuditModule.CAMERAS,
        'user-1',
        'Camera',
        'cam-1',
      ]);
    });

    describe('kind', () => {
      it('all: no agrega condición de agrupación', async () => {
        stubExecution({});

        await service.findAll({ kind: 'all', includeReads: true }, SUPER_ADMIN);

        expect(lastExecuted().sql).not.toMatch(/"entityType" IN/);
        expect(lastExecuted().sql).not.toMatch(/"action" IN/);
      });

      it('gate: apertura manual, orden física, interlock y orden rechazada', async () => {
        stubExecution({});

        await service.findAll({ kind: 'gate' }, SUPER_ADMIN);

        expect(lastExecuted().sql).toMatch(/"audit"\."entityType" IN \(/);
        expect(lastExecuted().params).toEqual(
          expect.arrayContaining([
            'ManualAccessOpen',
            'DoorOpenCommand',
            'DoorOpenHold',
            'DoorOpenRejected',
          ]),
        );
      });

      it('sessions: login, logout, login fallido y contraseñas', async () => {
        stubExecution({});

        await service.findAll({ kind: 'sessions' }, SUPER_ADMIN);

        expect(lastExecuted().sql).toMatch(/"audit"\."action" IN \(/);
        expect(lastExecuted().params).toEqual(
          expect.arrayContaining([
            AuditAction.LOGIN,
            AuditAction.LOGOUT,
            AuditAction.LOGIN_FAILED,
            AuditAction.PASSWORD_CHANGE,
            AuditAction.PASSWORD_RESET,
          ]),
        );
      });

      it('privacy: el módulo PRIVACY', async () => {
        stubExecution({});

        await service.findAll({ kind: 'privacy' }, SUPER_ADMIN);

        expect(lastExecuted().sql).toMatch(/"audit"\."module" = \$/);
        expect(lastExecuted().params).toContain(AuditModule.PRIVACY);
      });

      it('changes: excluye portón, sesiones, privacidad y lecturas', async () => {
        stubExecution({});

        await service.findAll(
          { kind: 'changes', includeReads: true },
          SUPER_ADMIN,
        );

        const { sql, params } = lastExecuted();
        expect(sql).toMatch(/"audit"\."entityType" IS NULL OR/);
        expect(sql).toMatch(/"audit"\."entityType" NOT IN \(/);
        expect(sql).toMatch(/"audit"\."action" NOT IN \(/);
        expect(sql).toMatch(/"audit"\."module" <> \$/);
        expect(sql).toMatch(/"audit"\."action" <> \$/);
        expect(params).toEqual(
          expect.arrayContaining([
            'DoorOpenCommand',
            AuditAction.LOGIN,
            AuditModule.PRIVACY,
            AuditAction.READ,
          ]),
        );
      });
    });

    describe('search', () => {
      it('ILIKE sobre descripción, rótulo de la entidad y nombre o correo del actor', async () => {
        stubExecution({});

        await service.findAll({ search: 'Portón' }, SUPER_ADMIN);

        const { sql, params } = lastExecuted();
        expect(sql).toMatch(/"audit"\."description" ILIKE \$\d+ ESCAPE '\\'/);
        expect(sql).toMatch(/"audit"\."entityLabel" ILIKE \$\d+ ESCAPE '\\'/);
        expect(sql).toMatch(/"actor"\."name" ILIKE \$\d+ ESCAPE '\\'/);
        expect(sql).toMatch(/"actor"\."email" ILIKE \$\d+ ESCAPE '\\'/);
        expect(params).toContain('%Portón%');
      });

      it('escapa los comodines del término: se busca literal', async () => {
        stubExecution({});

        await service.findAll({ search: '100%_ok\\' }, SUPER_ADMIN);

        expect(lastExecuted().params).toContain('%100\\%\\_ok\\\\%');
      });

      it('acota el largo del término antes de procesarlo', async () => {
        stubExecution({});

        await service.findAll({ search: 'a'.repeat(5000) }, SUPER_ADMIN);

        expect(lastExecuted().params).toContain(`%${'a'.repeat(100)}%`);
      });

      it('un término vacío o de espacios no agrega condición', async () => {
        stubExecution({});

        await service.findAll({ search: '   ' }, SUPER_ADMIN);

        expect(lastExecuted().sql).not.toMatch(/ILIKE/);
      });
    });
  });

  describe('findAll: filas', () => {
    function row(overrides: Partial<AuditLog> = {}): AuditLog {
      return {
        id: 'log-1',
        organizationId: ORG_A,
        module: AuditModule.CAMERAS,
        action: AuditAction.UPDATE,
        userId: 'user-1',
        user: { id: 'user-1', name: 'Ana', email: 'ana@x.cl' },
        entityId: 'cam-1',
        entityType: 'Camera',
        entityLabel: 'Portón',
        oldValue: { active: true },
        newValue: { active: false },
        metadata: { ip: '1.2.3.4' },
        description: 'Configuración de cámara actualizada',
        createdAt: new Date('2026-12-08T10:00:00.000Z'),
        ...overrides,
      } as unknown as AuditLog;
    }

    function stubEnrichment(): jest.SpyInstance {
      jest
        .spyOn(SelectQueryBuilder.prototype, 'getMany')
        .mockImplementation(() =>
          Promise.resolve([
            {
              id: 'user-1',
              roles: [{ name: 'Administrador' }, { name: 'Conserje' }],
            },
          ] as never),
        );
      return jest
        .spyOn(dataSource.getRepository(AuditLog), 'query')
        .mockResolvedValue([{ id: ORG_A, name: 'Condominio A' }]);
    }

    it('agrega entityLabel y los roles del actor', async () => {
      stubExecution({ list: [[row()], 1] });
      jest
        .spyOn(SelectQueryBuilder.prototype, 'getMany')
        .mockImplementation(() =>
          Promise.resolve([
            { id: 'user-1', roles: [{ name: 'Administrador' }] },
          ] as never),
        );

      const page = await service.findAll({}, ADMIN_A);

      expect(page.data[0]).toMatchObject({
        entityLabel: 'Portón',
        actorRoles: ['Administrador'],
        user: { id: 'user-1', name: 'Ana', email: 'ana@x.cl' },
      });
      expect(page.data[0]).not.toHaveProperty('organization');
    });

    it('el super administrador recibe el condominio { id, name } de cada fila', async () => {
      stubExecution({
        list: [[row(), row({ id: 'log-2', organizationId: null })], 2],
      });
      const query = stubEnrichment();

      const page = await service.findAll({}, SUPER_ADMIN);

      expect(page.data[0].organization).toEqual({
        id: ORG_A,
        name: 'Condominio A',
      });
      expect(page.data[1].organization).toBeNull();
      expect(query).toHaveBeenCalledTimes(1);
      expect(page.data[0].actorRoles).toEqual(['Administrador', 'Conserje']);
    });

    describe('IP en metadata: enmascarada salvo para el super administrador', () => {
      const FULL_IP = '190.12.34.56';

      it('lista: el Administrador la ve enmascarada y el super administrador completa', async () => {
        stubExecution({
          list: [[row({ metadata: { ip: FULL_IP, method: 'PATCH' } })], 1],
        });
        stubEnrichment();

        const forAdmin = await service.findAll({}, ADMIN_A);
        const forSuper = await service.findAll({}, SUPER_ADMIN);

        expect(forAdmin.data[0].metadata).toEqual({
          ip: '190.•••.•••.56',
          method: 'PATCH',
        });
        expect(JSON.stringify(forAdmin.data[0])).not.toContain('12.34');
        expect(forSuper.data[0].metadata).toEqual({
          ip: FULL_IP,
          method: 'PATCH',
        });
      });

      it('IPv6 e IPv4 mapeada también salen enmascaradas', async () => {
        stubExecution({
          list: [
            [
              row({ metadata: { ip: '2800:a1:b2:c3:d4:e5:f6:77' } }),
              row({ id: 'log-2', metadata: { ip: '::ffff:190.12.34.56' } }),
            ],
            2,
          ],
        });
        stubEnrichment();

        const page = await service.findAll({}, ADMIN_A);

        expect(page.data[0].metadata?.ip).toBe('2800:a1:•••:77');
        expect(page.data[1].metadata?.ip).toBe('190.•••.•••.56');
      });

      it('sin IP o sin metadata no inventa nada (null/ausente se mantienen)', async () => {
        stubExecution({
          list: [
            [
              row({ metadata: { method: 'GET' } }),
              row({ id: 'log-2', metadata: null as never }),
            ],
            2,
          ],
        });
        stubEnrichment();

        const page = await service.findAll({}, ADMIN_A);

        expect(page.data[0].metadata).toEqual({ method: 'GET' });
        expect(page.data[1].metadata).toBeNull();
      });

      it('detalle: findOne enmascara para el Administrador y no para el super administrador', async () => {
        const repository = dataSource.getRepository(AuditLog);
        jest
          .spyOn(repository, 'findOne')
          .mockImplementation(() =>
            Promise.resolve(row({ metadata: { ip: FULL_IP } })),
          );
        stubEnrichment();
        service = new AuditService(repository);

        const forAdmin = await service.findOne('log-1', ADMIN_A);
        const forSuper = await service.findOne('log-1', SUPER_ADMIN);

        expect(forAdmin?.metadata?.ip).toBe('190.•••.•••.56');
        expect(forSuper?.metadata?.ip).toBe(FULL_IP);
      });

      it('historial de una entidad: enmascarado para el Administrador', async () => {
        const repository = dataSource.getRepository(AuditLog);
        jest
          .spyOn(repository, 'findAndCount')
          .mockImplementation(() =>
            Promise.resolve([[row({ metadata: { ip: FULL_IP } })], 1]),
          );
        stubEnrichment();
        service = new AuditService(repository);

        const forAdmin = await service.getEntityHistory(
          'Camera',
          'cam-1',
          ADMIN_A,
        );
        const forSuper = await service.getEntityHistory(
          'Camera',
          'cam-1',
          SUPER_ADMIN,
        );

        expect(forAdmin.data[0].metadata?.ip).toBe('190.•••.•••.56');
        expect(forSuper.data[0].metadata?.ip).toBe(FULL_IP);
      });

      it('no muta la fila original (otra lectura del mismo objeto sigue completa)', async () => {
        const original = row({ metadata: { ip: FULL_IP } });
        stubExecution({ list: [[original], 1] });
        stubEnrichment();

        await service.findAll({}, ADMIN_A);

        expect(original.metadata.ip).toBe(FULL_IP);
      });
    });

    it('sin actor: user null y roles vacíos; sin consulta de roles', async () => {
      stubExecution({
        list: [[row({ userId: null as never, user: null as never })], 1],
      });

      const page = await service.findAll({}, ADMIN_A);

      expect(page.data[0].user).toBeNull();
      expect(page.data[0].userId).toBeNull();
      expect(page.data[0].actorRoles).toEqual([]);
    });

    it('meta: total, página, límite y totalPages', async () => {
      stubExecution({ list: [[], 45] });

      const page = await service.findAll({ page: 2, limit: 20 }, ADMIN_A);

      expect(page.meta).toEqual({
        total: 45,
        page: 2,
        limit: 20,
        totalPages: 3,
      });
    });

    it('orden: más recientes primero, con desempate estable por id', async () => {
      stubExecution({});

      await service.findAll({}, ADMIN_A);

      expect(lastExecuted().sql).toMatch(
        /ORDER BY "audit_createdAt" DESC, "audit_id" DESC/,
      );
    });
  });

  describe('findOne', () => {
    it('Administrador acotado a su condominio; super-admin sin filtro; sin condominio null sin consultar', async () => {
      const repository = dataSource.getRepository(AuditLog);
      const findOne = jest.spyOn(repository, 'findOne').mockResolvedValue(null);
      service = new AuditService(repository);

      await service.findOne('log-1', ADMIN_A);
      await service.findOne('log-1', SUPER_ADMIN);
      await expect(service.findOne('log-1', NO_ORG)).resolves.toBeNull();

      expect(
        (findOne.mock.calls as Array<[{ where: unknown }]>).map(
          ([options]) => options.where,
        ),
      ).toEqual([{ id: 'log-1', organizationId: ORG_A }, { id: 'log-1' }]);
    });
  });

  describe('getEntityHistory', () => {
    it('acotado al condominio del lector, paginado y más recientes primero', async () => {
      const repository = dataSource.getRepository(AuditLog);
      const findAndCount = jest
        .spyOn(repository, 'findAndCount')
        .mockResolvedValue([[], 0]);
      service = new AuditService(repository);

      await service.getEntityHistory('User', 'user-1', ADMIN_A, {
        page: 3,
        limit: 25,
      });
      const empty = await service.getEntityHistory('User', 'user-1', NO_ORG);

      expect(findAndCount).toHaveBeenCalledTimes(1);
      expect(findAndCount).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            entityType: 'User',
            entityId: 'user-1',
            organizationId: ORG_A,
          },
          order: { createdAt: 'DESC', id: 'DESC' },
          skip: 50,
          take: 25,
        }),
      );
      expect(empty).toEqual({
        data: [],
        meta: { total: 0, page: 1, limit: 50, totalPages: 0 },
      });
    });
  });

  describe('getStats', () => {
    it('usa los MISMOS filtros que la lista en cada consulta', async () => {
      stubExecution({});

      await service.getStats(
        {
          kind: 'changes',
          userId: 'user-1',
          startDate: '2026-12-08T00:00:00.000Z',
          endDate: '2026-12-08T23:59:59.000Z',
        },
        ADMIN_A,
      );

      expect(executed.length).toBeGreaterThanOrEqual(6);
      for (const { sql, params } of executed) {
        expect(sql).toMatch(/"audit"\."organizationId" = \$1/);
        expect(params[0]).toBe(ORG_A);
        expect(params).toContain('user-1');
        expect(sql).toMatch(/"audit"\."createdAt" >= \$/);
        expect(sql).toMatch(/"audit"\."createdAt" <= \$/);
        expect(sql).toMatch(/"audit"\."action" <> \$/);
      }
    });

    it('devuelve cifras numéricas y failedLogins null para el Administrador', async () => {
      stubExecution({
        count: 7,
        one: { count: '3' },
        raw: (sql) => {
          if (sql.includes('"action" AS "action"')) {
            return [{ action: AuditAction.UPDATE, count: '5' }];
          }
          if (sql.includes('"module" AS "module"')) {
            return [{ module: AuditModule.CAMERAS, count: '4' }];
          }
          return [
            { userId: 'user-1', name: 'Ana', email: 'ana@x.cl', count: '6' },
          ];
        },
      });

      const stats = await service.getStats({}, ADMIN_A);

      expect(stats).toEqual({
        totalLogs: 7,
        people: 3,
        manualOpenings: 7,
        failedLogins: null,
        actionStats: [{ action: AuditAction.UPDATE, count: 5 }],
        moduleStats: [{ module: AuditModule.CAMERAS, count: 4 }],
        topUsers: [
          { userId: 'user-1', name: 'Ana', email: 'ana@x.cl', count: 6 },
        ],
      });
    });

    it('el super administrador recibe failedLogins; el Administrador ni lo consulta', async () => {
      stubExecution({ count: 2 });

      const superStats = await service.getStats({}, SUPER_ADMIN);
      const superFailed = executed.filter(({ params }) =>
        params.includes(AuditAction.LOGIN_FAILED),
      );
      executed = [];
      await service.getStats({}, ADMIN_A);
      const adminFailed = executed.filter(({ params }) =>
        params.includes(AuditAction.LOGIN_FAILED),
      );

      expect(superStats.failedLogins).toBe(2);
      expect(superFailed).toHaveLength(1);
      expect(adminFailed).toHaveLength(0);
    });

    it('aperturas manuales: solo las que terminaron con éxito', async () => {
      stubExecution({});

      await service.getStats({}, SUPER_ADMIN);

      const manual = executed.find(({ params }) =>
        params.includes('ManualAccessOpen'),
      );
      expect(manual?.sql).toMatch(/statusCode'.*< 400/);
    });

    it('del actor de los rankings solo trae id, nombre y correo', async () => {
      stubExecution({});

      await service.getStats({}, SUPER_ADMIN);

      const top = executed.find(({ sql }) => sql.includes('"actor"."email"'));
      expect(top?.sql).not.toContain('"rut"');
      expect(top?.sql).not.toContain('"phone"');
    });

    it('sin condominio y sin super-admin: todo en cero, sin consultar', async () => {
      stubExecution({});

      await expect(service.getStats({}, NO_ORG)).resolves.toEqual({
        totalLogs: 0,
        people: 0,
        manualOpenings: 0,
        failedLogins: null,
        actionStats: [],
        moduleStats: [],
        topUsers: [],
      });
      expect(executed).toHaveLength(0);
    });
  });

  describe('getPeople', () => {
    it('actores con actividad en el rango, sin lecturas, con tope de 200', async () => {
      stubExecution({ raw: [{ id: 'user-1', name: 'Ana' }] });

      const people = await service.getPeople(
        {
          startDate: '2026-12-08T00:00:00.000Z',
          endDate: '2026-12-08T23:59:59.000Z',
        },
        ADMIN_A,
      );

      const { sql, params } = lastExecuted();
      expect(people).toEqual([{ id: 'user-1', name: 'Ana' }]);
      expect(params[0]).toBe(ORG_A);
      expect(sql).toMatch(/"audit"\."createdAt" >= \$/);
      expect(sql).toMatch(/"audit"\."createdAt" <= \$/);
      expect(sql).toMatch(/"audit"\."action" <> \$/);
      expect(sql).toMatch(/LIMIT 200/);
      expect(sql).not.toContain('"email"');
    });

    it('sin condominio y sin super-admin: vacío sin consultar', async () => {
      stubExecution({});

      await expect(service.getPeople({}, NO_ORG)).resolves.toEqual([]);
      expect(executed).toHaveLength(0);
    });
  });
});

describe('auditReaderOf (controller)', () => {
  it('toma isSuperAdmin y organizationId del tenantContext de la request', () => {
    expect(
      auditReaderOf({
        tenantContext: { organizationId: ORG_A, isSuperAdmin: false },
      } as Parameters<typeof auditReaderOf>[0]),
    ).toEqual(ADMIN_A);
  });

  it('sin tenantContext: ni super-admin ni condominio (fail-closed)', () => {
    expect(auditReaderOf({} as Parameters<typeof auditReaderOf>[0])).toEqual(
      NO_ORG,
    );
  });
});
