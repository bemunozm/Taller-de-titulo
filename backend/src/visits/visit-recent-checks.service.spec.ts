import type { Repository } from 'typeorm';
import { AuditAction, type AuditLog } from '../audit/entities/audit-log.entity';
import type { TenantActor } from '../common/tenant/tenant-actor';
import type { Visit } from './entities/visit.entity';
import {
  RECENT_CHECKS_LIMIT,
  RECENT_CHECKS_WINDOW_MS,
  VisitRecentChecksService,
} from './visit-recent-checks.service';

const ORG = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const V1 = '33333333-3333-4333-8333-333333333331';
const V2 = '33333333-3333-4333-8333-333333333332';
const NOW = new Date('2026-12-05T15:00:00.000Z');

interface FakeQb {
  where: jest.Mock;
  andWhere: jest.Mock;
  select: jest.Mock;
  orderBy: jest.Mock;
  addOrderBy: jest.Mock;
  limit: jest.Mock;
  getMany: jest.Mock;
  /** Todos los parámetros con nombre que recibió, por orden. */
  params: Record<string, unknown>;
  sql: string[];
}

function fakeQb(logs: Array<Partial<AuditLog>>): FakeQb {
  const qb = { params: {}, sql: [] } as unknown as FakeQb;
  const chain = (sql: string, params?: Record<string, unknown>): FakeQb => {
    qb.sql.push(sql);
    Object.assign(qb.params, params ?? {});
    return qb;
  };
  qb.where = jest.fn(chain);
  qb.andWhere = jest.fn(chain);
  qb.select = jest.fn(() => qb);
  qb.orderBy = jest.fn(() => qb);
  qb.addOrderBy = jest.fn(() => qb);
  qb.limit = jest.fn(() => qb);
  qb.getMany = jest.fn().mockResolvedValue(logs);
  return qb;
}

function actor(overrides: Partial<TenantActor> = {}): TenantActor {
  return {
    userId: USER,
    organizationId: ORG,
    isSuperAdmin: false,
    permissionNames: new Set(['visits.validate-qr']),
    familyId: null,
    ...overrides,
  };
}

function log(
  id: string,
  action: AuditAction,
  entityId: string,
  createdAt: string,
): Partial<AuditLog> {
  return { id, action, entityId, createdAt: new Date(createdAt) };
}

describe('VisitRecentChecksService', () => {
  let qb: FakeQb;
  let visitsFind: jest.Mock;
  let service: VisitRecentChecksService;

  function build(
    logs: Array<Partial<AuditLog>>,
    visits: Array<Partial<Visit>>,
  ) {
    qb = fakeQb(logs);
    visitsFind = jest.fn().mockResolvedValue(visits);
    service = new VisitRecentChecksService(
      {
        createQueryBuilder: jest.fn(() => qb),
      } as unknown as Repository<AuditLog>,
      { find: visitsFind } as unknown as Repository<Visit>,
    );
  }

  it('consulta solo lo del usuario, de su condominio, de entrada/salida, de las últimas 12 h y con statusCode 2xx', async () => {
    build([], []);

    await service.listForActor(actor(), NOW);

    expect(qb.params).toMatchObject({
      userId: USER,
      organizationId: ORG,
      actions: [AuditAction.VISIT_CHECK_IN, AuditAction.VISIT_CHECK_OUT],
    });
    expect(qb.params.since).toEqual(
      new Date(NOW.getTime() - RECENT_CHECKS_WINDOW_MS),
    );
    expect(RECENT_CHECKS_WINDOW_MS).toBe(12 * 60 * 60 * 1000);
    const sql = qb.sql.join(' | ');
    expect(sql).toContain('log.userId = :userId');
    expect(sql).toContain('log.organizationId = :organizationId');
    expect(sql).toContain('log.createdAt >= :since');
    // Éxito = statusCode 2xx; los fallos comparten acción y se excluyen.
    expect(sql).toContain(
      "(log.metadata ->> 'statusCode')::int BETWEEN 200 AND 299",
    );
    expect(qb.limit).toHaveBeenCalledWith(RECENT_CHECKS_LIMIT);
    expect(qb.orderBy).toHaveBeenCalledWith('log.createdAt', 'DESC');
  });

  it('solo selecciona id, acción, visita y fecha del log (nada de IP, agente ni newValue)', async () => {
    build([], []);

    await service.listForActor(actor(), NOW);

    expect(qb.select).toHaveBeenCalledWith([
      'log.id',
      'log.action',
      'log.entityId',
      'log.createdAt',
    ]);
  });

  it('mapea entrada y salida con el nombre de la visita, respetando el orden (más reciente primero)', async () => {
    build(
      [
        log('l2', AuditAction.VISIT_CHECK_OUT, V2, '2026-12-05T14:30:00.000Z'),
        log('l1', AuditAction.VISIT_CHECK_IN, V1, '2026-12-05T10:00:00.000Z'),
      ],
      [
        { id: V1, visitorName: 'Juan Pérez' },
        { id: V2, visitorName: 'María Soto' },
      ],
    );

    const result = await service.listForActor(actor(), NOW);

    expect(result).toEqual({
      items: [
        {
          id: 'l2',
          visitId: V2,
          visitorName: 'María Soto',
          kind: 'check-out',
          at: '2026-12-05T14:30:00.000Z',
        },
        {
          id: 'l1',
          visitId: V1,
          visitorName: 'Juan Pérez',
          kind: 'check-in',
          at: '2026-12-05T10:00:00.000Z',
        },
      ],
    });
  });

  it('el nombre se lee de visitas del MISMO condominio y solo id y nombre', async () => {
    build(
      [log('l1', AuditAction.VISIT_CHECK_IN, V1, '2026-12-05T10:00:00.000Z')],
      [{ id: V1, visitorName: 'Juan Pérez' }],
    );

    await service.listForActor(actor(), NOW);

    expect(visitsFind).toHaveBeenCalledTimes(1);
    const options = (visitsFind.mock.calls as unknown[][])[0][0] as {
      where: { organizationId: string };
      select: Record<string, boolean>;
    };
    expect(options.where.organizationId).toBe(ORG);
    expect(options.select).toEqual({ id: true, visitorName: true });
  });

  it('descarta registros cuya visita ya no se puede leer o cuya entidad no es un UUID', async () => {
    build(
      [
        log('l1', AuditAction.VISIT_CHECK_IN, V1, '2026-12-05T10:00:00.000Z'),
        log('l2', AuditAction.VISIT_CHECK_IN, V2, '2026-12-05T09:00:00.000Z'),
        log(
          'l3',
          AuditAction.VISIT_CHECK_IN,
          "'; DROP TABLE x;--",
          '2026-12-05T08:00:00.000Z',
        ),
      ],
      [{ id: V1, visitorName: 'Juan Pérez' }],
    );

    const result = await service.listForActor(actor(), NOW);

    expect(result.items.map((item) => item.id)).toEqual(['l1']);
    const options = (visitsFind.mock.calls as unknown[][])[0][0] as {
      where: { id: { value: string[] } };
    };
    expect(options.where.id.value.sort()).toEqual([V1, V2].sort());
  });

  it('sin condominio (p. ej. super-admin de plataforma): vacío y sin consultar', async () => {
    build([], []);

    const result = await service.listForActor(
      actor({ organizationId: null, isSuperAdmin: true }),
      NOW,
    );

    expect(result).toEqual({ items: [] });
    expect(qb.getMany).not.toHaveBeenCalled();
  });

  it('sin registros no consulta visitas', async () => {
    build([], []);

    await expect(service.listForActor(actor(), NOW)).resolves.toEqual({
      items: [],
    });
    expect(visitsFind).not.toHaveBeenCalled();
  });

  it('la respuesta solo expone los 5 campos del contrato', async () => {
    build(
      [log('l1', AuditAction.VISIT_CHECK_IN, V1, '2026-12-05T10:00:00.000Z')],
      [{ id: V1, visitorName: 'Juan Pérez' }],
    );

    const [item] = (await service.listForActor(actor(), NOW)).items;

    expect(Object.keys(item).sort()).toEqual([
      'at',
      'id',
      'kind',
      'visitId',
      'visitorName',
    ]);
  });
});
