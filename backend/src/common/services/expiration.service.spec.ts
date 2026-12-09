import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { join } from 'path';
import {
  DataSource,
  FindOperator,
  type Repository,
  SelectQueryBuilder,
  UpdateQueryBuilder,
} from 'typeorm';
import { intercomCallExpiresAt } from '../../digital-concierge/services/digital-concierge.service';
import { EXPIRATION_CRON_JOBS, ExpirationService } from './expiration.service';
import { ConciergeSession } from '../../digital-concierge/entities/concierge-session.entity';
import type { TokensService } from '../../tokens/tokens.service';
import type {
  NotificationsService,
  NotifyInput,
} from '../../notifications/notifications.service';
import { AccessAttempt } from '../../detections/entities/access-attempt.entity';
import {
  Visit,
  VisitStatus,
  VisitType,
} from '../../visits/entities/visit.entity';

/**
 * Fase 4 · P3: expiración de visitas. El repositorio es un store en memoria
 * cuyo `update(criteria, patch)` solo toca las filas que calzan (igual que un
 * `UPDATE ... WHERE`), con soporte para `LessThan`; el QueryBuilder del
 * barrido por `validUntil` filtra por los estados que arma el servicio.
 */
interface StatusParams {
  statuses?: VisitStatus[];
}

interface FakeVisitQueryBuilder {
  leftJoinAndSelect: jest.Mock<FakeVisitQueryBuilder, []>;
  where: jest.Mock<FakeVisitQueryBuilder, []>;
  andWhere: jest.Mock<FakeVisitQueryBuilder, [string, StatusParams?]>;
  getMany: jest.Mock<Promise<Visit[]>, []>;
}

function fakeQueryBuilder(
  getMany: () => Promise<Visit[]>,
  onAndWhere: (sql: string, params?: StatusParams) => void = () => undefined,
): FakeVisitQueryBuilder {
  const qb = {} as FakeVisitQueryBuilder;
  qb.leftJoinAndSelect = jest.fn(() => qb);
  qb.where = jest.fn(() => qb);
  qb.andWhere = jest.fn((sql: string, params?: StatusParams) => {
    onAndWhere(sql, params);
    return qb;
  });
  qb.getMany = jest.fn(getMany);
  return qb;
}

describe('ExpirationService — visitas (Fase 4 · P3)', () => {
  const NOW = new Date('2026-10-08T12:00:00.000Z');
  const MINUTE = 60 * 1000;

  let rows: Map<string, Visit>;
  /** Copias "viejas" que devuelve el barrido (para simular carreras). */
  let staleReads: Map<string, Partial<Visit>>;
  let visitRepo: {
    update: jest.Mock;
    find: jest.Mock;
    createQueryBuilder: jest.Mock<FakeVisitQueryBuilder, []>;
  };
  let sessionRepo: { find: jest.Mock };
  let notificationsService: {
    notify: jest.Mock<Promise<unknown>, [NotifyInput]>;
    expirePendingResponses: jest.Mock<Promise<number>, []>;
  };
  let sweptStatuses: VisitStatus[];

  function matches(row: object, criteria: Record<string, unknown>): boolean {
    const record = row as Record<string, unknown>;
    return Object.entries(criteria).every(([key, expected]) => {
      if (expected instanceof FindOperator) {
        if (expected.type === 'isNull') {
          return record[key] === undefined || record[key] === null;
        }
        if (expected.type === 'lessThan') {
          return (
            (record[key] as Date).getTime() < (expected.value as Date).getTime()
          );
        }
        throw new Error(`Operador no soportado: ${expected.type}`);
      }
      return record[key] === expected;
    });
  }

  function makeVisit(id: string, overrides: Partial<Visit> = {}): Visit {
    return {
      id,
      type: VisitType.PEDESTRIAN,
      status: VisitStatus.PENDING,
      visitorName: `Visitante ${id}`,
      usedCount: 0,
      maxUses: 1,
      validFrom: new Date(NOW.getTime() - 120 * MINUTE),
      validUntil: new Date(NOW.getTime() + 60 * MINUTE),
      createdAt: new Date(NOW.getTime() - 5 * MINUTE),
      host: { id: 'host-1' },
      vehicle: null,
      ...overrides,
    } as unknown as Visit;
  }

  function seed(...visits: Visit[]): void {
    for (const visit of visits) {
      rows.set(visit.id, { ...visit });
    }
  }

  function statusOf(id: string): VisitStatus | undefined {
    return rows.get(id)?.status;
  }

  function buildService(
    ttl?: string,
    env: Record<string, string> = {},
  ): ExpirationService {
    const configService = {
      get: jest.fn((key: string) =>
        key === 'VISIT_APPROVAL_TTL_MINUTES' ? ttl : env[key],
      ),
    };
    return new ExpirationService(
      {} as TokensService,
      notificationsService as unknown as NotificationsService,
      {} as Repository<AccessAttempt>,
      visitRepo as unknown as Repository<Visit>,
      sessionRepo as unknown as Repository<ConciergeSession>,
      configService as unknown as ConfigService,
    );
  }

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
    sessionRepo = { find: jest.fn().mockResolvedValue([]) };
    rows = new Map();
    staleReads = new Map();
    sweptStatuses = [];
    notificationsService = {
      notify: jest.fn<Promise<unknown>, [NotifyInput]>().mockResolvedValue([]),
      expirePendingResponses: jest
        .fn<Promise<number>, []>()
        .mockResolvedValue(0),
    };

    visitRepo = {
      find: jest.fn(
        (options: { where: Record<string, unknown>; take?: number }) =>
          Promise.resolve(
            [...rows.values()]
              .filter((row) => matches(row, options.where))
              .slice(0, options.take)
              .map((row) => ({ ...row })),
          ),
      ),
      update: jest.fn(
        (criteria: Record<string, unknown>, patch: Partial<Visit>) => {
          let affected = 0;
          for (const row of rows.values()) {
            if (matches(row, criteria)) {
              Object.assign(row, patch);
              affected++;
            }
          }
          return Promise.resolve({ affected, raw: [], generatedMaps: [] });
        },
      ),
      createQueryBuilder: jest.fn(() =>
        fakeQueryBuilder(
          () =>
            Promise.resolve(
              [...rows.values()]
                .filter(
                  (row) =>
                    row.validUntil.getTime() < NOW.getTime() &&
                    sweptStatuses.includes(row.status),
                )
                .map((row) => ({ ...row, ...staleReads.get(row.id) })),
            ),
          (sql, params) => {
            if (sql === 'visit.status IN (:...statuses)') {
              sweptStatuses = params?.statuses ?? [];
            }
          },
        ),
      ),
    };
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('expireAwaitingApprovalVisits (TTL de la solicitud)', () => {
    it('expira la solicitud AWAITING_APPROVAL más vieja que el TTL por defecto (30 min) y deja la reciente', async () => {
      seed(
        makeVisit('old', {
          status: VisitStatus.AWAITING_APPROVAL,
          createdAt: new Date(NOW.getTime() - 31 * MINUTE),
        }),
        makeVisit('fresh', {
          status: VisitStatus.AWAITING_APPROVAL,
          createdAt: new Date(NOW.getTime() - 29 * MINUTE),
        }),
      );

      const expired = await buildService().expireAwaitingApprovalVisits();

      expect(expired).toBe(1);
      expect(statusOf('old')).toBe(VisitStatus.EXPIRED);
      expect(statusOf('fresh')).toBe(VisitStatus.AWAITING_APPROVAL);
    });

    it('es un UPDATE condicionado a AWAITING_APPROVAL: no pisa una solicitud ya aprobada o rechazada y no avisa', async () => {
      const longAgo = new Date(NOW.getTime() - 120 * MINUTE);
      seed(
        makeVisit('approved', {
          status: VisitStatus.PENDING,
          createdAt: longAgo,
        }),
        makeVisit('denied', { status: VisitStatus.DENIED, createdAt: longAgo }),
        makeVisit('raced', {
          status: VisitStatus.AWAITING_APPROVAL,
          createdAt: longAgo,
        }),
      );
      // El residente aprueba justo después de que el barrido leyó la solicitud.
      const stale = { ...rows.get('raced') };
      visitRepo.find.mockImplementationOnce(() => {
        const row = rows.get('raced');
        if (row) {
          row.status = VisitStatus.PENDING;
        }
        return Promise.resolve([stale]);
      });

      const expired = await buildService().expireAwaitingApprovalVisits();

      expect(expired).toBe(0);
      expect(statusOf('approved')).toBe(VisitStatus.PENDING);
      expect(statusOf('denied')).toBe(VisitStatus.DENIED);
      expect(statusOf('raced')).toBe(VisitStatus.PENDING);
      const [criteria, patch] = visitRepo.update.mock.calls[0] as [
        Record<string, unknown>,
        Partial<Visit>,
      ];
      expect(criteria.status).toBe(VisitStatus.AWAITING_APPROVAL);
      expect(criteria.id).toBe('raced');
      expect(patch).toEqual({ status: VisitStatus.EXPIRED });
      expect(notificationsService.notify).not.toHaveBeenCalled();
    });

    it('no toca una solicitud eliminada (borrado lógico), aunque ya pasó el TTL', async () => {
      seed(
        makeVisit('deleted', {
          status: VisitStatus.AWAITING_APPROVAL,
          createdAt: new Date(NOW.getTime() - 120 * MINUTE),
          deletedAt: new Date(NOW.getTime() - MINUTE),
        }),
      );

      const expired = await buildService().expireAwaitingApprovalVisits();

      expect(expired).toBe(0);
      expect(statusOf('deleted')).toBe(VisitStatus.AWAITING_APPROVAL);
    });

    describe('el aviso "Llaman del citófono" vence EXACTAMENTE cuando vence la solicitud', () => {
      it.each(['7', '15', '30', '120', undefined])(
        'con VISIT_APPROVAL_TTL_MINUTES=%s: un instante antes del vencimiento del aviso la solicitud sigue esperando, y un instante después el barrido la vence',
        async (ttl) => {
          const minutes = ttl === undefined ? 30 : Number(ttl);
          const justBefore = new Date(NOW.getTime() - minutes * MINUTE + 1);
          const justAfter = new Date(NOW.getTime() - minutes * MINUTE - 1);
          // El aviso vence en `createdAt + TTL`: el mismo instante que el barrido usa.
          expect(intercomCallExpiresAt(justBefore, minutes).getTime()).toBe(
            NOW.getTime() + 1,
          );
          expect(intercomCallExpiresAt(justAfter, minutes).getTime()).toBe(
            NOW.getTime() - 1,
          );
          seed(
            makeVisit('still-waiting', {
              status: VisitStatus.AWAITING_APPROVAL,
              createdAt: justBefore,
            }),
            makeVisit('overdue', {
              status: VisitStatus.AWAITING_APPROVAL,
              createdAt: justAfter,
            }),
          );

          await buildService(ttl).expireAwaitingApprovalVisits();

          expect(statusOf('still-waiting')).toBe(VisitStatus.AWAITING_APPROVAL);
          expect(statusOf('overdue')).toBe(VisitStatus.EXPIRED);
        },
      );
    });

    describe('aviso de llamada del citófono sin atender (intercom.missed)', () => {
      const longAgo = new Date(NOW.getTime() - 120 * MINUTE);

      function seedRequest(id: string, organizationId: string | null): void {
        seed(
          makeVisit(id, {
            status: VisitStatus.AWAITING_APPROVAL,
            createdAt: longAgo,
            organizationId,
          }),
        );
      }

      function sessionOf(
        visitId: string,
        residentIds: string[],
      ): { createdVisit: { id: string }; residentsNotified: unknown[] } {
        return {
          createdVisit: { id: visitId },
          residentsNotified: residentIds.map((id) => ({ id, name: null })),
        };
      }

      it('avisa UNA vez por solicitud vencida: a la familia llamada (explícitos) en su condominio, con dedupe', async () => {
        seedRequest('req-1', 'org-a');
        sessionRepo.find.mockResolvedValue([
          sessionOf('req-1', ['res-1', 'res-2']),
        ]);

        await buildService().expireAwaitingApprovalVisits();

        expect(notificationsService.notify).toHaveBeenCalledTimes(1);
        const [input] = notificationsService.notify.mock.calls[0];
        expect(input.eventKey).toBe('intercom.missed');
        expect(input.recipients).toEqual({
          organizationId: 'org-a',
          userIds: ['res-1', 'res-2'],
        });
        expect(input.message).toContain('Visitante req-1');
        expect(input.data).toEqual({ visitId: 'req-1' });
        expect(input.dedupe).toEqual({
          key: 'intercom-missed:req-1',
          windowSeconds: 24 * 60 * 60,
        });
      });

      it('portería recibe la unidad (casa) llamada en el texto y en los datos', async () => {
        seedRequest('req-1', 'org-a');
        sessionRepo.find.mockResolvedValue([sessionOf('req-1', ['res-1'])]);
        const chain: unknown = new Proxy(
          {},
          {
            get: (_target, property: string) =>
              property === 'getRawOne'
                ? () => Promise.resolve({ identifier: 'Casa-5' })
                : () => chain,
          },
        );
        (visitRepo as unknown as { manager: object }).manager = {
          createQueryBuilder: jest.fn(() => chain),
        };

        await buildService().expireAwaitingApprovalVisits();

        const [input] = notificationsService.notify.mock.calls[0];
        expect(input.message).toContain('Unidad Casa-5.');
        expect(input.data).toEqual({
          visitId: 'req-1',
          unitIdentifier: 'Casa-5',
        });
      });

      it('si no se puede leer la unidad, el aviso sale igual', async () => {
        seedRequest('req-1', 'org-a');
        sessionRepo.find.mockResolvedValue([sessionOf('req-1', ['res-1'])]);
        (visitRepo as unknown as { manager: object }).manager = {
          createQueryBuilder: jest.fn(() => {
            throw new Error('db caída');
          }),
        };

        await buildService().expireAwaitingApprovalVisits();

        const [input] = notificationsService.notify.mock.calls[0];
        expect(input.message).not.toContain('Unidad');
      });

      it('una segunda pasada del barrido no repite el aviso (la solicitud ya no está esperando)', async () => {
        seedRequest('req-1', 'org-a');
        const service = buildService();

        await service.expireAwaitingApprovalVisits();
        await service.expireAwaitingApprovalVisits();

        expect(notificationsService.notify).toHaveBeenCalledTimes(1);
      });

      it('sin sesión o sin residentes avisados igual le llega a portería (userIds vacío)', async () => {
        seedRequest('req-1', 'org-a');

        await buildService().expireAwaitingApprovalVisits();

        const [input] = notificationsService.notify.mock.calls[0];
        expect(input.recipients.userIds).toEqual([]);
      });

      it('cada condominio recibe lo suyo: un aviso por solicitud, con su propio condominio', async () => {
        seedRequest('req-a', 'org-a');
        seedRequest('req-b', 'org-b');
        sessionRepo.find.mockResolvedValue([
          sessionOf('req-a', ['res-a']),
          sessionOf('req-b', ['res-b']),
        ]);

        await buildService().expireAwaitingApprovalVisits();

        const calls = notificationsService.notify.mock.calls;
        expect(calls.map(([input]) => input.recipients)).toEqual(
          expect.arrayContaining([
            { organizationId: 'org-a', userIds: ['res-a'] },
            { organizationId: 'org-b', userIds: ['res-b'] },
          ]),
        );
        expect(calls).toHaveLength(2);
      });

      it('una solicitud sin condominio no avisa a nadie', async () => {
        seedRequest('req-1', null);

        await buildService().expireAwaitingApprovalVisits();

        expect(notificationsService.notify).not.toHaveBeenCalled();
      });

      it('si no se puede leer la sesión, avisa igual a portería; si notify falla, la expiración se mantiene', async () => {
        seedRequest('req-1', 'org-a');
        seedRequest('req-2', 'org-a');
        sessionRepo.find.mockRejectedValue(new Error('BD caída'));
        notificationsService.notify.mockRejectedValueOnce(
          new Error('cae el aviso'),
        );

        const expired = await buildService().expireAwaitingApprovalVisits();

        expect(expired).toBe(2);
        expect(statusOf('req-1')).toBe(VisitStatus.EXPIRED);
        expect(statusOf('req-2')).toBe(VisitStatus.EXPIRED);
        expect(notificationsService.notify).toHaveBeenCalledTimes(2);
      });
    });

    it('respeta VISIT_APPROVAL_TTL_MINUTES', async () => {
      seed(
        makeVisit('a', {
          status: VisitStatus.AWAITING_APPROVAL,
          createdAt: new Date(NOW.getTime() - 11 * MINUTE),
        }),
      );

      await buildService('10').expireAwaitingApprovalVisits();

      expect(statusOf('a')).toBe(VisitStatus.EXPIRED);
    });

    it('un VISIT_APPROVAL_TTL_MINUTES inválido no deja construir el servicio', () => {
      expect(() => buildService('0')).toThrow('VISIT_APPROVAL_TTL_MINUTES');
      expect(() => buildService('abc')).toThrow('VISIT_APPROVAL_TTL_MINUTES');
    });
  });

  describe('expireVisits (fin de la ventana de validez)', () => {
    const past = { validUntil: new Date(NOW.getTime() - 10 * MINUTE) };

    it('NO expira DENIED (ni ACTIVE ni terminales); cierra PENDING, AWAITING y READY', async () => {
      seed(
        makeVisit('denied', { ...past, status: VisitStatus.DENIED }),
        makeVisit('cancelled', { ...past, status: VisitStatus.CANCELLED }),
        makeVisit('active', { ...past, status: VisitStatus.ACTIVE }),
        makeVisit('pending', { ...past, status: VisitStatus.PENDING }),
        makeVisit('awaiting', {
          ...past,
          status: VisitStatus.AWAITING_APPROVAL,
        }),
        makeVisit('ready', {
          ...past,
          status: VisitStatus.READY_FOR_REENTRY,
          usedCount: 1,
          maxUses: 3,
        }),
      );

      await buildService().expireVisits();

      expect(statusOf('denied')).toBe(VisitStatus.DENIED);
      expect(statusOf('cancelled')).toBe(VisitStatus.CANCELLED);
      expect(statusOf('active')).toBe(VisitStatus.ACTIVE);
      expect(statusOf('pending')).toBe(VisitStatus.EXPIRED);
      expect(statusOf('awaiting')).toBe(VisitStatus.EXPIRED);
      expect(statusOf('ready')).toBe(VisitStatus.COMPLETED);
      expect(sweptStatuses).not.toContain(VisitStatus.DENIED);
    });

    it('no pisa una visita que cambió entre la lectura y la escritura (p. ej. check-in concurrente)', async () => {
      // En la BD la visita ya está ACTIVE, pero el barrido la leyó PENDING
      // (lectura previa al check-in concurrente).
      seed(makeVisit('raced', { ...past, status: VisitStatus.ACTIVE }));
      staleReads.set('raced', { status: VisitStatus.PENDING });
      visitRepo.createQueryBuilder.mockImplementationOnce(() =>
        fakeQueryBuilder(() =>
          Promise.resolve(
            [...rows.values()].map((row) => ({
              ...row,
              ...staleReads.get(row.id),
            })),
          ),
        ),
      );

      const closed = await buildService().expireVisits();

      expect(closed).toBe(0);
      expect(statusOf('raced')).toBe(VisitStatus.ACTIVE);
      expect(notificationsService.notify).not.toHaveBeenCalled();
    });

    it('notifica al host el cierre (expirada / completada)', async () => {
      seed(
        makeVisit('pending', { ...past, status: VisitStatus.PENDING }),
        makeVisit('ready', {
          ...past,
          status: VisitStatus.READY_FOR_REENTRY,
          usedCount: 1,
        }),
      );

      await buildService().expireVisits();

      const events = notificationsService.notify.mock.calls.map(
        ([notice]) => notice.eventKey,
      );
      expect(events.sort()).toEqual(['visit.completed', 'visit.expired']);
    });
  });

  describe('expireAbandonedActiveVisits (Fase 4 · P7, QA A1)', () => {
    const HOUR = 60 * MINUTE;

    it('cierra como EXPIRED la ACTIVE cuya validez venció hace más de 24 h (default) y deja la que está en la gracia', async () => {
      seed(
        makeVisit('stale', {
          status: VisitStatus.ACTIVE,
          validUntil: new Date(NOW.getTime() - 25 * HOUR),
        }),
        makeVisit('grace', {
          status: VisitStatus.ACTIVE,
          validUntil: new Date(NOW.getTime() - 23 * HOUR),
        }),
      );

      const closed = await buildService().expireAbandonedActiveVisits();

      expect(closed).toBe(1);
      expect(statusOf('stale')).toBe(VisitStatus.EXPIRED);
      expect(statusOf('grace')).toBe(VisitStatus.ACTIVE);
    });

    it('es un UPDATE condicionado a ACTIVE: no toca otros estados vencidos (ni pisa un check-out concurrente)', async () => {
      const longAgo = new Date(NOW.getTime() - 72 * HOUR);
      seed(
        makeVisit('ready', {
          status: VisitStatus.READY_FOR_REENTRY,
          validUntil: longAgo,
        }),
        makeVisit('completed', {
          status: VisitStatus.COMPLETED,
          validUntil: longAgo,
        }),
        makeVisit('pending', {
          status: VisitStatus.PENDING,
          validUntil: longAgo,
        }),
      );

      const closed = await buildService().expireAbandonedActiveVisits();

      expect(closed).toBe(0);
      expect(statusOf('ready')).toBe(VisitStatus.READY_FOR_REENTRY);
      expect(statusOf('completed')).toBe(VisitStatus.COMPLETED);
      expect(statusOf('pending')).toBe(VisitStatus.PENDING);
      const [criteria, patch] = visitRepo.update.mock.calls[0] as [
        Record<string, unknown>,
        Partial<Visit>,
      ];
      expect(criteria.status).toBe(VisitStatus.ACTIVE);
      expect(patch).toEqual({ status: VisitStatus.EXPIRED });
    });

    it('no toca una visita ACTIVE eliminada (borrado lógico)', async () => {
      seed(
        makeVisit('deleted', {
          status: VisitStatus.ACTIVE,
          validUntil: new Date(NOW.getTime() - 48 * HOUR),
          deletedAt: new Date(NOW.getTime() - HOUR),
        }),
      );

      await expect(buildService().expireAbandonedActiveVisits()).resolves.toBe(
        0,
      );
      expect(statusOf('deleted')).toBe(VisitStatus.ACTIVE);
    });

    it('respeta VISIT_ACTIVE_GRACE_HOURS', async () => {
      seed(
        makeVisit('a', {
          status: VisitStatus.ACTIVE,
          validUntil: new Date(NOW.getTime() - 3 * HOUR),
        }),
      );

      await buildService(undefined, {
        VISIT_ACTIVE_GRACE_HOURS: '2',
      }).expireAbandonedActiveVisits();

      expect(statusOf('a')).toBe(VisitStatus.EXPIRED);
    });

    it('un VISIT_ACTIVE_GRACE_HOURS inválido no deja construir el servicio', () => {
      expect(() =>
        buildService(undefined, { VISIT_ACTIVE_GRACE_HOURS: '0' }),
      ).toThrow('VISIT_ACTIVE_GRACE_HOURS');
      expect(() =>
        buildService(undefined, { VISIT_ACTIVE_GRACE_HOURS: '169' }),
      ).toThrow('VISIT_ACTIVE_GRACE_HOURS');
    });

    it('no notifica al anfitrión (no es una visita "que no ingresó")', async () => {
      seed(
        makeVisit('stale', {
          status: VisitStatus.ACTIVE,
          validUntil: new Date(NOW.getTime() - 48 * HOUR),
        }),
      );

      await buildService().expireAbandonedActiveVisits();

      expect(notificationsService.notify).not.toHaveBeenCalled();
    });
  });
});

/**
 * Borrado lógico de visitas: los barridos por QueryBuilder (ventana de
 * validez y aviso de "próxima a expirar") dependen de que TypeORM agregue
 * `deletedAt IS NULL` a los SELECT. El SQL es el que arma TypeORM de verdad
 * (metadata de todas las entidades, sin conectarse).
 */
describe('ExpirationService — visitas eliminadas (borrado lógico)', () => {
  let dataSource: DataSource;

  beforeAll(async () => {
    dataSource = new DataSource({
      type: 'postgres',
      entities: [join(__dirname, '..', '..', '**', '*.entity.ts')],
    });
    await (
      dataSource as unknown as { buildMetadatas(): Promise<void> }
    ).buildMetadatas();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function build(): ExpirationService {
    return new ExpirationService(
      {} as TokensService,
      {} as NotificationsService,
      {} as Repository<AccessAttempt>,
      dataSource.getRepository(Visit),
      {} as Repository<ConciergeSession>,
      { get: () => undefined } as unknown as ConfigService,
    );
  }

  function captureSelects(): string[] {
    const queries: string[] = [];
    jest
      .spyOn(SelectQueryBuilder.prototype, 'getMany')
      .mockImplementation(function (this: SelectQueryBuilder<Visit>) {
        queries.push(this.getQuery());
        return Promise.resolve([]);
      });
    return queries;
  }

  it('el barrido por fin de ventana excluye las eliminadas', async () => {
    const queries = captureSelects();

    await build().expireVisits();

    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain('"visit"."deletedAt" IS NULL');
  });

  it('el aviso de "próxima a expirar" excluye las eliminadas', async () => {
    const queries = captureSelects();

    await build().notifyExpiringSoonVisits();

    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain('"visit"."deletedAt" IS NULL');
  });

  it('los UPDATE masivos agregan deletedAt IS NULL (update no filtra solo)', async () => {
    const sqls: string[] = [];
    // Una solicitud candidata: el claim por id es el UPDATE que se revisa.
    jest
      .spyOn(SelectQueryBuilder.prototype, 'getMany')
      .mockResolvedValue([
        Object.assign(new Visit(), { id: 'v1', organizationId: 'org-a' }),
      ]);
    jest
      .spyOn(UpdateQueryBuilder.prototype, 'execute')
      .mockImplementation(function (this: UpdateQueryBuilder<Visit>) {
        sqls.push(this.getQuery());
        return Promise.resolve({ raw: [], affected: 0, generatedMaps: [] });
      });
    const service = build();

    await service.expireAwaitingApprovalVisits();
    await service.expireAbandonedActiveVisits();

    expect(sqls).toHaveLength(2);
    for (const sql of sqls) {
      expect(sql).toContain('"deletedAt" IS NULL');
    }
  });
});

/**
 * Fase 4 · P7 (QA A2): sesiones del conserje abandonadas. El SQL es el que
 * arma TypeORM de verdad (metadata de todas las entidades, sin conectarse);
 * la ejecución contra Postgres se verificó con la sonda de la P7.
 */
describe('ExpirationService.closeAbandonedSessions (Fase 4 · P7, QA A2)', () => {
  let dataSource: DataSource;

  beforeAll(async () => {
    dataSource = new DataSource({
      type: 'postgres',
      entities: [join(__dirname, '..', '..', '**', '*.entity.ts')],
    });
    await (
      dataSource as unknown as { buildMetadatas(): Promise<void> }
    ).buildMetadatas();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function build(): ExpirationService {
    return new ExpirationService(
      {} as TokensService,
      {} as NotificationsService,
      {} as Repository<AccessAttempt>,
      {} as Repository<Visit>,
      dataSource.getRepository(ConciergeSession),
      { get: () => undefined } as unknown as ConfigService,
    );
  }

  it('un solo UPDATE condicionado a ACTIVE: TIMEOUT con endTime = el que tenía o inicio + 1 h', async () => {
    let sql = '';
    let params: Record<string, unknown> = {};
    jest
      .spyOn(UpdateQueryBuilder.prototype, 'execute')
      .mockImplementation(function (
        this: UpdateQueryBuilder<ConciergeSession>,
      ) {
        sql = this.getQuery();
        params = this.getParameters();
        return Promise.resolve({ raw: [], affected: 3, generatedMaps: [] });
      });

    await expect(build().closeAbandonedSessions()).resolves.toBe(3);

    expect(sql).toBe(
      `UPDATE "concierge_sessions" SET "status" = :orm_param_0, "endTime" = COALESCE("endTime", COALESCE("startTime", "createdAt") + interval '1 hour'), "updatedAt" = CURRENT_TIMESTAMP WHERE "status" = :status AND COALESCE("startTime", "createdAt") < now() - interval '1 hour'`,
    );
    expect(params).toEqual({ orm_param_0: 'timeout', status: 'active' });
  });

  it('no toca la solicitud AWAITING (la expira el TTL, sin doble transición)', async () => {
    const execute = jest
      .spyOn(UpdateQueryBuilder.prototype, 'execute')
      .mockResolvedValue({ raw: [], affected: 0, generatedMaps: [] });

    await build().closeAbandonedSessions();

    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('un error de BD no lanza (el cron sigue en la próxima corrida)', async () => {
    jest
      .spyOn(UpdateQueryBuilder.prototype, 'execute')
      .mockRejectedValue(new Error('db down'));

    await expect(build().closeAbandonedSessions()).resolves.toBe(0);
  });

  it('todos los crons tienen nombre (el test de arranque los busca por nombre)', () => {
    expect(Object.values(EXPIRATION_CRON_JOBS)).toHaveLength(8);
  });
});

/**
 * A "Pendiente" attempt without `expiresAt` can never be answered: the cron
 * expires it instead of skipping it (real SQL, no DB).
 */
describe('ExpirationService - pending attempts without expiresAt', () => {
  let dataSource: DataSource;

  beforeAll(async () => {
    dataSource = new DataSource({
      type: 'postgres',
      entities: [join(__dirname, '..', '..', '**', '*.entity.ts')],
    });
    await (
      dataSource as unknown as { buildMetadatas(): Promise<void> }
    ).buildMetadatas();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('expirePendingDetections UPDATE matches NULL or past expiresAt, only for Pendiente', async () => {
    const executed: string[] = [];
    jest
      .spyOn(UpdateQueryBuilder.prototype, 'execute')
      .mockImplementation(function (this: UpdateQueryBuilder<AccessAttempt>) {
        executed.push(this.getQuery());
        return Promise.resolve({ affected: 0, raw: [], generatedMaps: [] });
      });
    const service = new ExpirationService(
      {} as TokensService,
      {} as NotificationsService,
      dataSource.getRepository(AccessAttempt),
      {} as Repository<Visit>,
      {} as Repository<ConciergeSession>,
      { get: () => undefined } as unknown as ConfigService,
    );

    await service.expirePendingDetections();

    expect(executed).toHaveLength(1);
    expect(executed[0]).toContain('"decision" = :decision');
    expect(executed[0]).toContain(
      '("expiresAt" IS NULL OR "expiresAt" < :now)',
    );
    expect(executed[0]).not.toContain('IS NOT NULL');
  });
});

/**
 * Rediseño de Notificaciones: el cron de avisos ya NO borra los avisos con
 * `expiresAt` vencido (el citófono desaparecía del historial aunque se
 * hubiera leído): los deja como VENCIDOS para que sigan en el historial.
 */
describe('ExpirationService — avisos que piden respuesta (rediseño de Notificaciones)', () => {
  let expirePendingResponses: jest.Mock<Promise<number>, []>;
  let service: ExpirationService;

  beforeEach(() => {
    expirePendingResponses = jest
      .fn<Promise<number>, []>()
      .mockResolvedValue(3);
    service = new ExpirationService(
      {} as TokensService,
      { expirePendingResponses } as unknown as NotificationsService,
      {} as Repository<AccessAttempt>,
      {} as Repository<Visit>,
      {} as Repository<ConciergeSession>,
      { get: () => undefined } as unknown as ConfigService,
    );
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('cleanupExpiredNotifications los deja vencidos en vez de borrarlos', async () => {
    await service.cleanupExpiredNotifications();
    expect(expirePendingResponses).toHaveBeenCalledTimes(1);
  });

  it('el barrido corre cada minuto (para que el estado persistido siga de cerca al derivado)', () => {
    const handler = (
      ExpirationService.prototype as unknown as Record<string, object>
    ).cleanupExpiredNotifications;
    const cron = Reflect.getMetadata('SCHEDULE_CRON_OPTIONS', handler) as {
      name?: string;
    };
    expect(cron.name).toBe('expiration.notifications');
  });

  it('un error del barrido no rompe el cron (sigue en la próxima corrida)', async () => {
    expirePendingResponses.mockRejectedValue(new Error('db'));
    await expect(
      service.cleanupExpiredNotifications(),
    ).resolves.toBeUndefined();
  });
});
