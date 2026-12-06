import { join } from 'node:path';
import { DataSource, SelectQueryBuilder } from 'typeorm';
import { VehiclesService } from './vehicles.service';
import { Vehicle } from './entities/vehicle.entity';
import type { ListVehiclesQueryDto } from './dto/list-vehicles-query.dto';
import type { UsersService } from '../users/users.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { TenantContextService } from '../common/tenant/tenant-context.service';
import type { TenantContext } from '../common/tenant/tenant-context.types';
import type { FamilyScope } from '../common/tenant/tenant-actor';
import {
  createTenantContextDouble,
  type TenantContextDouble,
} from '../test-utils/tenant-context.double';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const CTX_A: TenantContext = { organizationId: ORG_A, isSuperAdmin: false };
const SUPER_ADMIN: TenantContext = { organizationId: null, isSuperAdmin: true };
const RESIDENT: FamilyScope = { userId: 'res-1', familyId: 'fam-1' };
const LONE_RESIDENT: FamilyScope = { userId: 'res-solo', familyId: null };

interface Captured {
  sql: string;
  params: unknown[];
}

/**
 * The SQL the service really builds (real TypeORM metadata and query builder,
 * no database): the execution methods are spied to capture the statement.
 */
describe('VehiclesService — listPage / stats (SQL generado)', () => {
  let dataSource: DataSource;
  let service: VehiclesService;
  let tenantContext: TenantContextDouble;
  let usersService: { findByFamily: jest.Mock };
  let listed: Captured[];
  let counted: Captured[];
  let raw: Captured[];
  let rawResult: Record<string, string> | undefined;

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
    listed = [];
    counted = [];
    raw = [];
    rawResult = undefined;
    jest
      .spyOn(SelectQueryBuilder.prototype, 'getMany')
      .mockImplementation(function (this: SelectQueryBuilder<object>) {
        const [sql, params] = this.getQueryAndParameters();
        listed.push({ sql, params });
        return Promise.resolve([]);
      });
    jest
      .spyOn(SelectQueryBuilder.prototype, 'getCount')
      .mockImplementation(function (this: SelectQueryBuilder<object>) {
        const [sql, params] = this.getQueryAndParameters();
        counted.push({ sql, params });
        return Promise.resolve(7);
      });
    jest
      .spyOn(SelectQueryBuilder.prototype, 'getRawOne')
      .mockImplementation(function (this: SelectQueryBuilder<object>) {
        const [sql, params] = this.getQueryAndParameters();
        raw.push({ sql, params });
        return Promise.resolve(rawResult);
      });

    usersService = {
      findByFamily: jest
        .fn()
        .mockResolvedValue([{ id: 'res-1' }, { id: 'res-2' }]),
    };
    tenantContext = createTenantContextDouble(CTX_A, [ORG_A]);
    service = new VehiclesService(
      dataSource.getRepository(Vehicle),
      usersService as unknown as UsersService,
      {} as NotificationsService,
      tenantContext as unknown as TenantContextService,
      dataSource,
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  async function list(
    query: ListVehiclesQueryDto,
    scope: FamilyScope | null = null,
  ): Promise<Captured> {
    listed = [];
    await service.listPage(query, scope);
    return listed[0];
  }

  describe('alcance', () => {
    it('view-all: solo el filtro de condominio, enlazado como parámetro', async () => {
      const { sql, params } = await list({});

      expect(sql).toContain('vehicle."organizationId" = $1');
      expect(params[0]).toBe(ORG_A);
      expect(sql).not.toContain('"ownerId" IN');
    });

    it('residente: el filtro de familia se SUMA al de condominio', async () => {
      const { sql, params } = await list({}, RESIDENT);

      expect(usersService.findByFamily).toHaveBeenCalledWith('fam-1');
      expect(sql).toContain('vehicle."organizationId" = $1');
      expect(sql).toMatch(/AND vehicle\."ownerId" IN \(\$2, \$3\)/);
      expect(params).toEqual(expect.arrayContaining([ORG_A, 'res-1', 'res-2']));
    });

    it('residente sin familia: solo sus vehículos', async () => {
      const { sql, params } = await list({}, LONE_RESIDENT);

      expect(sql).toMatch(/vehicle\."ownerId" IN \(\$2\)/);
      expect(params).toEqual([ORG_A, 'res-solo', ...params.slice(2)]);
      expect(usersService.findByFamily).not.toHaveBeenCalled();
    });

    it('actor sin condominio: 1 = 0 (nada)', async () => {
      tenantContext.getContext.mockResolvedValue({
        organizationId: null,
        isSuperAdmin: false,
      });

      const { sql } = await list({});

      expect(sql).toContain('1 = 0');
    });

    it('super-admin: sin filtro de condominio', async () => {
      tenantContext.getContext.mockResolvedValue(SUPER_ADMIN);

      const { sql } = await list({});

      expect(sql).not.toContain('vehicle."organizationId" = $');
    });

    it('el total usa el MISMO alcance y filtros que la página', async () => {
      await service.listPage({ group: 'residents', search: 'toy' }, RESIDENT);

      const total = counted[0];
      const page = listed[0];
      expect(total.sql).toContain('vehicle."organizationId" = $1');
      expect(total.sql).toContain('vehicle."ownerId" IN');
      expect(total.sql).toContain('vehicle."accessLevel" = $');
      expect(total.params).toEqual(
        expect.arrayContaining(['res-1', 'res-2', 'residente', '%toy%']),
      );
      expect(page.params).toEqual(expect.arrayContaining(total.params));
    });
  });

  describe('grupos', () => {
    it('residents: nivel residente', async () => {
      const { sql, params } = await list({ group: 'residents' });

      expect(sql).toContain('vehicle."accessLevel" = $2');
      expect(params).toContain('residente');
    });

    it('visits: nivel visitante', async () => {
      const { sql, params } = await list({ group: 'visits' });

      expect(sql).toContain('vehicle."accessLevel" = $2');
      expect(params).toContain('visitante');
    });

    it('service: servicio, sin nivel y valores no reconocidos (complemento)', async () => {
      const { sql, params } = await list({ group: 'service' });

      expect(sql).toContain(
        '(vehicle."accessLevel" IS NULL OR vehicle."accessLevel" NOT IN ($2, $3))',
      );
      expect(params.slice(1, 3)).toEqual(['residente', 'visitante']);
    });

    it('sin grupo: no filtra por nivel', async () => {
      const { sql } = await list({});

      expect(sql).not.toContain('accessLevel" =');
      expect(sql).not.toContain('NOT IN');
    });
  });

  describe('active', () => {
    it.each([true, false])(
      'active=%s se enlaza como parámetro',
      async (value) => {
        const { sql, params } = await list({ active: value });

        expect(sql).toContain('COALESCE(vehicle."active", true) = $2');
        expect(params[1]).toBe(value);
      },
    );

    it('ausente: activos e inactivos', async () => {
      const { sql } = await list({});

      expect(sql).not.toContain('COALESCE(vehicle."active"');
    });
  });

  describe('búsqueda', () => {
    it('patente normalizada + marca, modelo y propietario, con parámetros', async () => {
      const { sql, params } = await list({ search: 'kj-tr 42' });

      expect(sql).toContain('"vehicle"."brand" ILIKE $2');
      expect(sql).toContain('"vehicle"."model" ILIKE $2');
      expect(sql).toContain('"owner"."name" ILIKE $2');
      expect(sql).toContain('"vehicle"."plate" ILIKE $3');
      expect(params.slice(1, 3)).toEqual(['%kj-tr 42%', '%KJTR42%']);
      // The raw input never reaches the SQL text.
      expect(sql).not.toContain('kj-tr');
    });

    it('escapa los comodines de LIKE: "%" y "_" buscan texto literal', async () => {
      const { params } = await list({ search: '50%_x\\' });

      expect(params[1]).toBe('%50\\%\\_x\\\\%');
    });

    it('un intento de inyección es solo texto enlazado', async () => {
      const { sql, params } = await list({
        search: "'; DROP TABLE vehicles;--",
      });

      expect(sql).not.toContain('DROP');
      expect(params[1]).toBe("%'; DROP TABLE vehicles;--%");
    });

    it('sin caracteres alfanuméricos no se busca por patente, solo por texto', async () => {
      const { sql } = await list({ search: '---' });

      expect(sql).toContain('"vehicle"."brand" ILIKE $2');
      expect(sql).not.toContain('"vehicle"."plate" ILIKE');
    });

    it('acota el texto a 100 caracteres', async () => {
      const { params } = await list({ search: 'a'.repeat(500) });

      expect(params[1]).toBe(`%${'a'.repeat(100)}%`);
    });

    it('búsqueda vacía o en blanco: sin filtro', async () => {
      const { sql } = await list({ search: '   ' });

      expect(sql).not.toContain('ILIKE');
    });
  });

  describe('orden y paginación', () => {
    it('por defecto es activity: último paso, sin pasos al final, desempate estable', async () => {
      const { sql } = await list({});

      expect(sql).toContain(
        'ORDER BY "lastPassageAt" DESC NULLS LAST, "vehicle"."createdAt" DESC, "vehicle"."id" DESC',
      );
      expect(sql).toContain(
        '(SELECT MAX(p."lastSeenAt") FROM "vehicle_passages" p WHERE p."organizationId" = vehicle."organizationId" AND p."plate" = vehicle."plate" AND p."anonymizedAt" IS NULL) AS "lastPassageAt"',
      );
    });

    it('activity con alcance de familia: solo pasos posteriores a scopeSince (no a createdAt)', async () => {
      const { sql } = await list({ sort: 'activity' }, RESIDENT);

      expect(sql).toContain('p."lastSeenAt" >= vehicle."scopeSince"');
      expect(sql).not.toContain('vehicle."createdAt")');
    });

    it('activity con alcance sin familia: sin pasos (NULL), no consulta la tabla', async () => {
      const { sql } = await list({ sort: 'activity' }, LONE_RESIDENT);

      expect(sql).toContain('NULL::timestamptz AS "lastPassageAt"');
      expect(sql).not.toContain('vehicle_passages');
    });

    it('activity sin alcance de familia: sin cota inferior', async () => {
      const { sql } = await list({ sort: 'activity' });

      expect(sql).not.toContain('p."lastSeenAt" >=');
    });

    it('plate: A-Z con desempate estable, sin subconsulta de pasos', async () => {
      const { sql } = await list({ sort: 'plate' });

      expect(sql).toContain(
        'ORDER BY "vehicle"."plate" ASC, "vehicle"."id" DESC',
      );
      expect(sql).not.toContain('vehicle_passages');
    });

    it('recent: por fecha de registro', async () => {
      const { sql } = await list({ sort: 'recent' });

      expect(sql).toContain(
        'ORDER BY "vehicle"."createdAt" DESC, "vehicle"."id" DESC',
      );
      expect(sql).not.toContain('vehicle_passages');
    });

    it('limit/offset: valores por defecto y tope', async () => {
      const defaults = await list({});
      expect(defaults.sql).toMatch(/LIMIT 50 OFFSET 0$/);

      const custom = await list({ limit: 20, offset: 40 });
      expect(custom.sql).toMatch(/LIMIT 20 OFFSET 40$/);

      const huge = await list({ limit: 5000 });
      expect(huge.sql).toMatch(/LIMIT 100 OFFSET 0$/);
    });

    it('devuelve { items, total } con el total sin paginar', async () => {
      await expect(service.listPage({ limit: 1 }, null)).resolves.toEqual({
        items: [],
        total: 7,
      });
    });
  });

  describe('stats', () => {
    it('cuenta total, grupos e inactivos con el mismo alcance y parámetros enlazados', async () => {
      rawResult = {
        total: '12',
        residents: '8',
        visits: '3',
        service: '1',
        inactive: '2',
      };

      const stats = await service.stats(RESIDENT);

      expect(stats).toEqual({
        total: 12,
        residents: 8,
        visits: 3,
        service: 1,
        inactive: 2,
      });
      const { sql, params } = raw[0];
      expect(sql).toContain('vehicle."organizationId" = $');
      expect(sql).toContain('vehicle."ownerId" IN');
      expect(sql).toContain('COUNT(*) FILTER (WHERE vehicle."accessLevel" = $');
      expect(sql).toContain(
        'COUNT(*) FILTER (WHERE (vehicle."accessLevel" IS NULL OR vehicle."accessLevel" NOT IN (',
      );
      expect(sql).toContain(
        'COUNT(*) FILTER (WHERE COALESCE(vehicle."active", true) = false)',
      );
      expect(params).toEqual(
        expect.arrayContaining([
          ORG_A,
          'res-1',
          'res-2',
          'residente',
          'visitante',
        ]),
      );
    });

    it('con view-all no filtra por familia', async () => {
      await service.stats(null);

      expect(raw[0].sql).not.toContain('"ownerId" IN');
    });

    it('sin filas devuelve ceros', async () => {
      await expect(service.stats(null)).resolves.toEqual({
        total: 0,
        residents: 0,
        visits: 0,
        service: 0,
        inactive: 0,
      });
    });
  });
});
