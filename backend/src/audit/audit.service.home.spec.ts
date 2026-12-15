import { join } from 'path';
import { DataSource, SelectQueryBuilder } from 'typeorm';
import { AuditService, type AuditReader } from './audit.service';
import { AuditLog } from './entities/audit-log.entity';

/**
 * Consultas de auditoría que usa el resumen de Inicio: últimos cambios,
 * aperturas manuales (conteo, última, las de una familia). SQL real de TypeORM
 * sin BD, como `audit.service.spec.ts`.
 */
const ORG_A = '0b5d6d35-2f6a-4f53-9d16-5b8f3e3c0a01';
const ADMIN_A: AuditReader = { isSuperAdmin: false, organizationId: ORG_A };
const NO_ORG: AuditReader = { isSuperAdmin: false, organizationId: null };
const SINCE = new Date('2026-12-09T03:00:00Z');

interface Executed {
  sql: string;
  params: unknown[];
}

describe('AuditService (consultas de Inicio, SQL real sin BD)', () => {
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
    const record = (builder: SelectQueryBuilder<AuditLog>): void => {
      const [sql, params] = builder.getQueryAndParameters();
      executed.push({ sql, params });
    };
    jest
      .spyOn(SelectQueryBuilder.prototype, 'getMany')
      .mockImplementation(function (this: SelectQueryBuilder<AuditLog>) {
        record(this);
        return Promise.resolve([]);
      });
    jest
      .spyOn(SelectQueryBuilder.prototype, 'getOne')
      .mockImplementation(function (this: SelectQueryBuilder<AuditLog>) {
        record(this);
        return Promise.resolve(null);
      });
    jest
      .spyOn(SelectQueryBuilder.prototype, 'getRawOne')
      .mockImplementation(function (this: SelectQueryBuilder<AuditLog>) {
        record(this);
        return Promise.resolve({ count: '3', lastAt: '2026-12-09T13:00:00Z' });
      });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('findRecentChanges', () => {
    it('acota al condominio, excluye lecturas y los grupos que no son cambios, y limita sin contar', async () => {
      await service.findRecentChanges(6, ADMIN_A);

      expect(executed).toHaveLength(1);
      const { sql, params } = executed[0];
      expect(sql).toMatch(/"organizationId" = \$\d+/);
      expect(params).toContain(ORG_A);
      expect(sql).toMatch(/"action" <> \$\d+/);
      expect(sql).toMatch(/ORDER BY "audit_createdAt" DESC/);
      expect(sql).toMatch(/LIMIT 6/);
      expect(sql).not.toMatch(/COUNT\(/);
      expect(sql).not.toContain('metadata'.toUpperCase());
    });

    it('sin condominio no consulta nada', async () => {
      expect(await service.findRecentChanges(6, NO_ORG)).toEqual([]);
      expect(executed).toHaveLength(0);
    });
  });

  describe('manualOpeningsSince', () => {
    it('cuenta solo aperturas manuales con éxito, del condominio y desde la fecha', async () => {
      const result = await service.manualOpeningsSince(SINCE, ADMIN_A);

      expect(result.count).toBe(3);
      expect(result.lastAt).toEqual(new Date('2026-12-09T13:00:00Z'));
      const { sql, params } = executed[0];
      expect(params).toEqual(
        expect.arrayContaining([ORG_A, 'ManualAccessOpen', SINCE]),
      );
      expect(sql).toContain("metadata->>'statusCode'");
      expect(sql).toMatch(/"createdAt" >= \$\d+/);
    });

    it('sin condominio: cero y sin consulta', async () => {
      expect(await service.manualOpeningsSince(SINCE, NO_ORG)).toEqual({
        count: 0,
        lastAt: null,
      });
      expect(executed).toHaveLength(0);
    });
  });

  describe('lastManualOpening', () => {
    it('lee la más reciente del condominio; sin filas devuelve null', async () => {
      expect(await service.lastManualOpening(ADMIN_A)).toBeNull();

      const { sql, params } = executed[0];
      expect(params).toContain(ORG_A);
      expect(sql).toMatch(/ORDER BY "audit_createdAt" DESC/);
      expect(sql).toMatch(/LIMIT 1/);
    });

    it('sin condominio: null y sin consulta', async () => {
      expect(await service.lastManualOpening(NO_ORG)).toBeNull();
      expect(executed).toHaveLength(0);
    });
  });

  describe('recentManualOpeningsBy', () => {
    it('solo de las personas indicadas, dentro del condominio, sin IP ni metadatos', async () => {
      await service.recentManualOpeningsBy(['u1', 'u2'], SINCE, 8, ADMIN_A);

      const { sql, params } = executed[0];
      expect(params).toEqual(expect.arrayContaining([ORG_A, 'u1', 'u2']));
      expect(sql).toMatch(/"userId" IN \(\$\d+, \$\d+\)/);
      expect(sql).toMatch(/LIMIT 8/);
      expect(sql).not.toContain('"metadata" AS');
    });

    it('sin personas o sin condominio no consulta', async () => {
      expect(
        await service.recentManualOpeningsBy([], SINCE, 8, ADMIN_A),
      ).toEqual([]);
      expect(
        await service.recentManualOpeningsBy(['u1'], SINCE, 8, NO_ORG),
      ).toEqual([]);
      expect(executed).toHaveLength(0);
    });
  });
});
