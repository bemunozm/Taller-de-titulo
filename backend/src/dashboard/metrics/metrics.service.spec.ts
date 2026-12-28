import { BadRequestException, Logger } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DataSource, SelectQueryBuilder, type Repository } from 'typeorm';
import { AnomalyEvent } from '../../anomalies/entities/anomaly-event.entity';
import { Camera } from '../../cameras/entities/camera.entity';
import type { TenantContext } from '../../common/tenant/tenant-context.types';
import { AccessAttempt } from '../../detections/entities/access-attempt.entity';
import { VehicleCrossing } from '../../detections/entities/vehicle-crossing.entity';
import { PedestrianPassage } from '../../pedestrian-passages/entities/pedestrian-passage.entity';
import { Visit } from '../../visits/entities/visit.entity';
import { parseMetricsDaytimeBand } from '../../config/env.validation';
import { LprMetrics } from './lpr-metrics';
import { METRICS_TIME_ZONE } from './metrics.constants';
import { DashboardMetricsService } from './metrics.service';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const CTX_A: TenantContext = { organizationId: ORG_A, isSuperAdmin: false };
const CTX_NO_ORG: TenantContext = { organizationId: null, isSuperAdmin: false };
const CAM_GATE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CAM_BACK = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CAM_OFF = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

// Rango de 3 días de Chile (UTC-3 en diciembre) que cruza la medianoche UTC:
// 7 dic 23:30 -03:00 = 8 dic 02:30Z ... 9 dic 02:00 -03:00 = 9 dic 05:00Z.
const FROM = '2026-12-07T23:30:00-03:00';
const TO = '2026-12-09T02:00:00-03:00';

interface FakeQb {
  selects: string[];
  wheres: string[];
  params: Record<string, unknown>;
  joins: string[];
  limitValue?: number;
  [key: string]: unknown;
}

type Reply = (qb: FakeQb) => unknown;

interface FakeRepo {
  createQueryBuilder: jest.Mock;
  find: jest.Mock;
  builders: FakeQb[];
}

/** Repositorio falso: cada QueryBuilder registra lo que se le pide y responde con `reply`. */
function fakeRepo(reply: Reply = () => undefined): FakeRepo {
  const repo: FakeRepo = {
    builders: [],
    find: jest.fn().mockResolvedValue([]),
    createQueryBuilder: jest.fn(() => {
      const qb: FakeQb = { selects: [], wheres: [], params: {}, joins: [] };
      const chain = (): FakeQb => qb;
      const record =
        (target: 'selects' | 'wheres') =>
        (sql: string, second?: unknown): FakeQb => {
          qb[target].push(sql);
          if (target === 'selects' && typeof second === 'string') {
            qb[target].push(second);
          }
          if (target === 'wheres' && second && typeof second === 'object') {
            Object.assign(qb.params, second);
          }
          return qb;
        };
      qb.select = jest.fn(record('selects'));
      qb.addSelect = jest.fn(record('selects'));
      qb.where = jest.fn(record('wheres'));
      qb.andWhere = jest.fn(record('wheres'));
      qb.setParameter = jest.fn((key: string, value: unknown) => {
        qb.params[key] = value;
        return qb;
      });
      qb.leftJoin = jest.fn((_entity: unknown, alias: string) => {
        qb.joins.push(alias);
        return qb;
      });
      qb.groupBy = jest.fn(chain);
      qb.addGroupBy = jest.fn(chain);
      qb.orderBy = jest.fn(chain);
      qb.addOrderBy = jest.fn(chain);
      qb.limit = jest.fn((value: number) => {
        qb.limitValue = value;
        return qb;
      });
      qb.getRawOne = jest.fn(() => Promise.resolve(reply(qb)));
      qb.getRawMany = jest.fn(() => Promise.resolve(reply(qb) ?? []));
      repo.builders.push(qb);
      return qb;
    }),
  };
  return repo;
}

function selectsOf(qb: FakeQb): string {
  return qb.selects.join(' ');
}

interface Harness {
  service: DashboardMetricsService;
  attempts: FakeRepo;
  passages: FakeRepo;
  anomalies: FakeRepo;
  visits: FakeRepo;
  cameras: FakeRepo;
}

function harness(
  replies: Partial<
    Record<'attempts' | 'passages' | 'anomalies' | 'visits', Reply>
  > = {},
  cameraRows: Array<Partial<Camera>> = [],
): Harness {
  const attempts = fakeRepo(replies.attempts);
  const passages = fakeRepo(replies.passages);
  const anomalies = fakeRepo(replies.anomalies);
  const visits = fakeRepo(replies.visits);
  const cameras = fakeRepo();
  cameras.find.mockResolvedValue(cameraRows);
  const service = new DashboardMetricsService(
    attempts as unknown as Repository<AccessAttempt>,
    passages as unknown as Repository<PedestrianPassage>,
    anomalies as unknown as Repository<AnomalyEvent>,
    visits as unknown as Repository<Visit>,
    cameras as unknown as Repository<Camera>,
  );
  return { service, attempts, passages, anomalies, visits, cameras };
}

const CAMERAS: Array<Partial<Camera>> = [
  { id: CAM_GATE, name: 'Portón', active: true, mountPath: 'live/porton' },
  {
    id: CAM_BACK,
    name: 'Estacionamiento',
    active: true,
    mountPath: 'live/estac',
  },
  { id: CAM_OFF, name: 'Acceso HD', active: false, mountPath: 'live/acceso' },
];

describe('DashboardMetricsService — rango', () => {
  let h: Harness;
  beforeEach(() => {
    h = harness();
  });

  it('rechaza to <= from con mensaje en español', async () => {
    await expect(h.service.getOverview(TO, FROM, CTX_A)).rejects.toThrow(
      BadRequestException,
    );
    await expect(h.service.getOverview(FROM, FROM, CTX_A)).rejects.toThrow(
      'La fecha final debe ser posterior a la fecha inicial',
    );
  });

  it('rechaza más de 90 días y acepta exactamente 90', async () => {
    await expect(
      h.service.getOverview(
        '2026-01-01T00:00:00Z',
        '2026-04-02T00:00:01Z',
        CTX_A,
      ),
    ).rejects.toThrow('El rango no puede superar los 90 días');
    await expect(
      h.service.getOverview(
        '2026-01-01T00:00:00Z',
        '2026-04-01T00:00:00Z',
        CTX_A,
      ),
    ).resolves.toBeDefined();
  });

  it('la exportación aplica las mismas reglas', async () => {
    await expect(
      h.service.getResponseTimeExport(TO, FROM, CTX_A),
    ).rejects.toThrow(BadRequestException);
  });
});

describe('DashboardMetricsService — sin datos', () => {
  it('complianceRate y tiempos son null (no 0 %), con los 5 tramos en cero y días con ceros', async () => {
    const { service } = harness({}, CAMERAS);

    const overview = await service.getOverview(
      FROM,
      TO,
      CTX_A,
      new Date('2026-12-09T05:10:00Z'),
    );

    expect(overview.range).toEqual({
      from: '2026-12-08T02:30:00.000Z',
      to: '2026-12-09T05:00:00.000Z',
      timezone: METRICS_TIME_ZONE,
    });
    expect(overview.generatedAt).toBe('2026-12-09T05:10:00.000Z');
    expect(overview.response).toEqual({
      ok: true,
      data: {
        measured: 0,
        withinTarget: 0,
        complianceRate: null,
        targetMs: 5000,
        targetRate: 95,
        typicalMs: null,
        averageMs: null,
        fastestMs: null,
        slowestMs: null,
        buckets: [
          { key: 'lt1', count: 0 },
          { key: '1to2', count: 0 },
          { key: '2to3', count: 0 },
          { key: '3to5', count: 0 },
          { key: 'gt5', count: 0 },
        ],
        slowestCamera: null,
      },
    });
    expect(overview.outcomes).toEqual({
      ok: true,
      data: {
        openedAlone: 0,
        waitedApproval: 0,
        notOpened: 0,
        expired: 0,
        total: 0,
        typicalMs: {
          openedAlone: null,
          waitedApproval: null,
          notOpened: null,
          expired: null,
        },
      },
    });
    expect(overview.daily).toEqual({
      ok: true,
      data: [
        { date: '2026-12-07', vehicles: 0, pedestrians: 0 },
        { date: '2026-12-08', vehicles: 0, pedestrians: 0 },
        { date: '2026-12-09', vehicles: 0, pedestrians: 0 },
      ],
    });
    expect(overview.hourly.ok && overview.hourly.data).toHaveLength(168);
    expect(overview.hourly.ok && overview.hourly.peak).toBeNull();
    expect(overview.visits).toEqual({
      ok: true,
      data: { total: 0, vehicular: 0, pedestrian: 0, typicalStayMinutes: null },
    });
    expect(overview.alerts).toEqual({
      ok: true,
      data: { total: 0, reviewed: 0, open: 0 },
    });
    // Cámaras sin actividad: igual aparecen (activas y apagadas), con 0.
    expect(overview.cameras).toEqual({
      ok: true,
      data: [
        { id: CAM_OFF, name: 'Acceso HD', active: false, count: 0 },
        { id: CAM_BACK, name: 'Estacionamiento', active: true, count: 0 },
        { id: CAM_GATE, name: 'Portón', active: true, count: 0 },
      ],
    });
  });
});

describe('DashboardMetricsService — secciones con datos', () => {
  it('response: tramos, cumplimiento, mediana y cámara que concentra las pasadas lentas', async () => {
    const { service } = harness(
      {
        attempts: (qb) => {
          const selects = selectsOf(qb);
          if (selects.includes('withinTarget')) {
            return {
              measured: '10',
              withinTarget: '8',
              typicalMs: '1499.5',
              averageMs: '2210.4',
              fastestMs: '310',
              slowestMs: '9120',
              lt1: '3',
              b1to2: '3',
              b2to3: '1',
              b3to5: '1',
              gt5: '2',
            };
          }
          if (selects.includes('cameraRef') && qb.params.targetMs) {
            // Referencias distintas de la misma cámara se suman (id, mountPath
            // y mountPath con el sufijo `_guardia` del worker).
            return [
              { cameraRef: CAM_GATE, count: '1' },
              { cameraRef: 'live/porton_guardia', count: '1' },
              { cameraRef: 'live/estac', count: '1' },
              { cameraRef: 'camara-borrada', count: '9' },
            ];
          }
          return undefined;
        },
      },
      CAMERAS,
    );

    const { response } = await service.getOverview(FROM, TO, CTX_A);

    expect(response).toEqual({
      ok: true,
      data: {
        measured: 10,
        withinTarget: 8,
        complianceRate: 80,
        targetMs: 5000,
        targetRate: 95,
        typicalMs: 1500,
        averageMs: 2210,
        fastestMs: 310,
        slowestMs: 9120,
        buckets: [
          { key: 'lt1', count: 3 },
          { key: '1to2', count: 3 },
          { key: '2to3', count: 1 },
          { key: '3to5', count: 1 },
          { key: 'gt5', count: 2 },
        ],
        slowestCamera: { id: CAM_GATE, name: 'Portón', slowCount: 2 },
      },
    });
  });

  it('response: la exclusión de Duplicado y Registrado y el filtro por tiempo medido van en SQL', async () => {
    const h = harness({}, CAMERAS);
    await h.service.getOverview(FROM, TO, CTX_A);

    const stats = h.attempts.builders.find((qb) =>
      selectsOf(qb).includes('withinTarget'),
    );
    expect(stats?.wheres).toEqual(
      expect.arrayContaining([
        'a.decision <> :duplicateDecision',
        'a.decision <> :registeredDecision',
        'a."responseTimeMs" IS NOT NULL',
      ]),
    );
    expect(stats?.params).toMatchObject({
      duplicateDecision: 'Duplicado',
      registeredDecision: 'Registrado',
    });
  });

  it('outcomes: cuatro categorías excluyentes y total = su suma', async () => {
    const { service, attempts } = harness({
      attempts: (qb) =>
        selectsOf(qb).includes('openedAlone')
          ? {
              openedAlone: '50',
              waitedApproval: '7',
              notOpened: '3',
              expired: '2',
              typicalOpenedAlone: '1200.4',
              typicalWaitedApproval: '2600',
              typicalNotOpened: '900',
              typicalExpired: null,
            }
          : undefined,
    });
    const now = new Date('2026-12-09T05:10:00Z');

    const { outcomes } = await service.getOverview(FROM, TO, CTX_A, now);

    expect(outcomes).toEqual({
      ok: true,
      data: {
        openedAlone: 50,
        waitedApproval: 7,
        notOpened: 3,
        expired: 2,
        total: 62,
        // Mediana del tiempo medido por categoría; null si ninguna pasada de esa categoría tiene tiempo.
        typicalMs: {
          openedAlone: 1200,
          waitedApproval: 2600,
          notOpened: 900,
          expired: null,
        },
      },
    });
    const qb = attempts.builders.find((b) =>
      selectsOf(b).includes('openedAlone'),
    );
    // Sin `Registrado` ni `Duplicado`; `now` decide qué Pendiente ya venció.
    expect(qb?.wheres).toContain('a.decision <> :registeredDecision');
    expect(qb?.params.now).toEqual(now);
    expect(selectsOf(qb as FakeQb)).toContain(`a."respondedAt" IS NULL`);
  });

  it('daily: asigna cada fila a su día de Chile y rellena los días sin datos con ceros', async () => {
    const { service } = harness({
      // El SQL ya agrupó por día de Chile (AT TIME ZONE): 7 dic 23:40 -03 cae
      // en el 7 aunque en UTC sea el 8.
      attempts: (qb) =>
        selectsOf(qb).includes('TO_CHAR')
          ? [
              { day: '2026-12-07', count: '4' },
              { day: '2026-12-09', count: '2' },
              { day: '2030-01-01', count: '99' }, // fuera del rango: se ignora
            ]
          : undefined,
      passages: (qb) =>
        selectsOf(qb).includes('TO_CHAR')
          ? [{ day: '2026-12-08', count: '5' }]
          : undefined,
    });

    const { daily } = await service.getOverview(FROM, TO, CTX_A);

    expect(daily).toEqual({
      ok: true,
      data: [
        { date: '2026-12-07', vehicles: 4, pedestrians: 0 },
        { date: '2026-12-08', vehicles: 0, pedestrians: 5 },
        { date: '2026-12-09', vehicles: 2, pedestrians: 0 },
      ],
    });
  });

  it('hourly: matriz 7 x 24 sumando vehículos y peatones, hora pico y empate a la más temprana', async () => {
    const { service } = harness({
      attempts: (qb) =>
        selectsOf(qb).includes('ISODOW')
          ? [
              { weekday: '1', hour: '18', count: '3' },
              { weekday: '2', hour: '8', count: '4' },
            ]
          : undefined,
      passages: (qb) =>
        selectsOf(qb).includes('ISODOW')
          ? [
              { weekday: '1', hour: '18', count: '1' },
              { weekday: '7', hour: '8', count: '0' },
            ]
          : undefined,
    });

    const { hourly } = await service.getOverview(FROM, TO, CTX_A);

    if (!hourly.ok) throw new Error('hourly debía estar ok');
    expect(hourly.data).toHaveLength(168);
    expect(hourly.data[0]).toEqual({ weekday: 1, hour: 0, count: 0 });
    expect(
      hourly.data.find((c) => c.weekday === 1 && c.hour === 18)?.count,
    ).toBe(4);
    // 18 h: 3 + 1 = 4; 8 h: 4 -> empate, gana la más temprana.
    expect(hourly.peak).toEqual({ hourFrom: 8, hourTo: 9 });
  });

  it('cameras: suma pasadas vehiculares y pasos peatonales por cámara, ordena desc e incluye apagadas', async () => {
    const { service } = harness(
      {
        attempts: (qb) =>
          selectsOf(qb).includes('cameraRef')
            ? [
                { cameraRef: 'live/porton', count: '10' },
                { cameraRef: 'live/acceso_guardia', count: '2' },
                { cameraRef: null, count: '5' },
              ]
            : undefined,
        passages: (qb) =>
          selectsOf(qb).includes('cameraRef')
            ? [{ cameraRef: CAM_GATE, count: '3' }]
            : undefined,
      },
      CAMERAS,
    );

    const { cameras } = await service.getOverview(FROM, TO, CTX_A);

    expect(cameras).toEqual({
      ok: true,
      data: [
        { id: CAM_GATE, name: 'Portón', active: true, count: 13 },
        { id: CAM_OFF, name: 'Acceso HD', active: false, count: 2 },
        { id: CAM_BACK, name: 'Estacionamiento', active: true, count: 0 },
      ],
    });
  });

  it('visits y alerts: conteos y estadía típica redondeada', async () => {
    const { service } = harness({
      visits: () => ({
        total: '12',
        vehicular: '7',
        pedestrian: '5',
        typicalStayMinutes: '47.6',
      }),
      anomalies: () => ({ total: '9', reviewed: '6', open: '3' }),
    });

    const { visits, alerts } = await service.getOverview(FROM, TO, CTX_A);

    expect(visits).toEqual({
      ok: true,
      data: { total: 12, vehicular: 7, pedestrian: 5, typicalStayMinutes: 48 },
    });
    expect(alerts).toEqual({
      ok: true,
      data: { total: 9, reviewed: 6, open: 3 },
    });
  });
});

describe('DashboardMetricsService — una sección que falla no tumba al resto', () => {
  it('alerts { ok: false } y el error queda en el logger; las demás siguen ok', async () => {
    const errorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const h = harness({
      anomalies: () => {
        throw new Error('boom');
      },
    });

    const overview = await h.service.getOverview(FROM, TO, CTX_A);

    expect(overview.alerts).toEqual({ ok: false });
    expect(overview.response.ok).toBe(true);
    expect(overview.outcomes.ok).toBe(true);
    expect(overview.daily.ok).toBe(true);
    expect(overview.hourly.ok).toBe(true);
    expect(overview.cameras.ok).toBe(true);
    expect(overview.visits.ok).toBe(true);
    expect(errorSpy).toHaveBeenCalledWith(
      'Métricas: falló la sección "alerts"',
      expect.stringContaining('boom'),
    );
    errorSpy.mockRestore();
  });

  it('si falla el catálogo de cámaras, solo caen response y cameras', async () => {
    const errorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const h = harness({
      attempts: (qb) =>
        selectsOf(qb).includes('withinTarget')
          ? {
              measured: '4',
              withinTarget: '2',
              typicalMs: '6000',
              slowestMs: '9000',
              gt5: '2',
            }
          : undefined,
    });
    h.cameras.find.mockRejectedValue(new Error('db caída'));

    const overview = await h.service.getOverview(FROM, TO, CTX_A);

    expect(overview.cameras).toEqual({ ok: false });
    expect(overview.response).toEqual({ ok: false });
    expect(overview.outcomes.ok).toBe(true);
    expect(overview.daily.ok).toBe(true);
    errorSpy.mockRestore();
  });
});

describe('DashboardMetricsService — aislamiento por condominio', () => {
  it('todas las consultas llevan el condominio del actor', async () => {
    const h = harness({}, CAMERAS);
    await h.service.getOverview(FROM, TO, CTX_A);

    for (const repo of [h.attempts, h.passages, h.anomalies, h.visits]) {
      expect(repo.builders.length).toBeGreaterThan(0);
      for (const qb of repo.builders) {
        expect(
          qb.wheres.some((w) => w.includes('"organizationId" = :tenantOrgId')),
        ).toBe(true);
        expect(qb.params.tenantOrgId).toBe(ORG_A);
      }
    }
    const [[camerasOptions]] = h.cameras.find.mock.calls as Array<
      [{ where: { organizationId: string } }]
    >;
    expect(camerasOptions.where.organizationId).toBe(ORG_A);
  });

  it('un actor sin condominio no ve filas (1 = 0), tampoco cámaras', async () => {
    const h = harness();
    await h.service.getOverview(FROM, TO, CTX_NO_ORG);

    for (const repo of [h.attempts, h.passages, h.anomalies, h.visits]) {
      for (const qb of repo.builders) {
        expect(qb.wheres).toContain('1 = 0');
      }
    }
    const [[camerasOptions]] = h.cameras.find.mock.calls as Array<
      [{ where: { organizationId: { type: string; value: unknown } } }]
    >;
    expect(camerasOptions.where.organizationId.value).toEqual([]);
  });

  it('el super-admin ve toda la plataforma (sin filtro de condominio)', async () => {
    const h = harness();
    await h.service.getOverview(FROM, TO, {
      organizationId: null,
      isSuperAdmin: true,
    });

    for (const qb of h.attempts.builders) {
      expect(qb.wheres.some((w) => w.includes('tenantOrgId'))).toBe(false);
    }
  });
});

describe('DashboardMetricsService — exportación', () => {
  it('mapea filas con fechas ISO, cámara resuelta y marca truncated si hay más que el tope', async () => {
    const h = harness(
      {
        attempts: (qb) => {
          if (selectsOf(qb).includes('attemptId')) {
            return [
              {
                attemptId: 'att-1',
                detectionId: 'det-1',
                plate: 'ABCD12',
                cameraRef: 'live/porton_guardia',
                detectionCreatedAt: new Date('2026-12-08T10:00:00Z'),
                attemptCreatedAt: new Date('2026-12-08T10:00:02Z'),
                decision: 'Permitido',
                outcome: 'openedAlone',
                method: 'Patente - Entrada',
                responseTimeMs: 2000,
                detConfidence: 0.9,
                ocrConfidence: null,
              },
              {
                attemptId: 'att-2',
                detectionId: null,
                plate: null,
                cameraRef: null,
                detectionCreatedAt: null,
                attemptCreatedAt: '2026-12-08T09:00:00.000Z',
                decision: 'Pendiente',
                outcome: 'waitedApproval',
                method: null,
                responseTimeMs: '7000',
                detConfidence: null,
                ocrConfidence: null,
              },
            ];
          }
          return { count: '5001' };
        },
      },
      CAMERAS,
    );

    const result = await h.service.getResponseTimeExport(FROM, TO, CTX_A);

    expect(result.total).toBe(5001);
    expect(result.truncated).toBe(true);
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]).toEqual({
      attemptId: 'att-1',
      detectionId: 'det-1',
      plateMasked: 'AB**12',
      cameraId: CAM_GATE,
      cameraName: 'Portón',
      detectionCreatedAt: '2026-12-08T10:00:00.000Z',
      decidedAt: '2026-12-08T10:00:02.000Z',
      decision: 'Permitido',
      outcome: 'openedAlone',
      method: 'Patente - Entrada',
      responseTimeMs: 2000,
      withinTarget: true,
      detConfidence: 0.9,
      ocrConfidence: null,
    });
    expect(result.rows[1]).toMatchObject({
      cameraId: null,
      cameraName: null,
      responseTimeMs: 7000,
      withinTarget: false,
      plateMasked: null,
      decidedAt: '2026-12-08T09:00:00.000Z',
    });
    // La patente completa no sale del servidor, ni con otro nombre.
    for (const row of result.rows) {
      expect(row).not.toHaveProperty('plate');
      expect(row).not.toHaveProperty('attemptCreatedAt');
    }
    expect(JSON.stringify(result)).not.toContain('ABCD12');
    const rowsQuery = h.attempts.builders.find((qb) =>
      selectsOf(qb).includes('attemptId'),
    );
    expect(rowsQuery?.limitValue).toBe(5000);
  });

  it('sin truncar cuando el total cabe', async () => {
    const h = harness({
      attempts: (qb) =>
        selectsOf(qb).includes('attemptId') ? [] : { count: '0' },
    });
    const result = await h.service.getResponseTimeExport(FROM, TO, CTX_A);
    expect(result).toMatchObject({ rows: [], total: 0, truncated: false });
  });
});

/**
 * El SQL que arma TypeORM de verdad (metadata de todas las entidades, sin
 * conexión): comprueba la zona horaria explícita, el condominio y que no queden
 * parámetros sin resolver. NO ejecuta el SQL contra Postgres.
 */
describe('DashboardMetricsService — SQL real de TypeORM (sin BD)', () => {
  let dataSource: DataSource;
  let service: DashboardMetricsService;
  let captured: Array<{ sql: string; params: unknown[] }>;

  beforeAll(async () => {
    dataSource = new DataSource({
      type: 'postgres',
      entities: [join(__dirname, '..', '..', '**', '*.entity.ts')],
    });
    await (
      dataSource as unknown as { buildMetadatas(): Promise<void> }
    ).buildMetadatas();
  });

  beforeEach(() => {
    captured = [];
    const capture = function (
      this: SelectQueryBuilder<object>,
    ): Promise<never[]> {
      const [sql, params] = this.getQueryAndParameters();
      captured.push({ sql, params });
      return Promise.resolve([]);
    };
    jest
      .spyOn(SelectQueryBuilder.prototype, 'getRawMany')
      .mockImplementation(capture);
    jest
      .spyOn(SelectQueryBuilder.prototype, 'getRawOne')
      .mockImplementation(capture);
    const cameras = dataSource.getRepository(Camera);
    jest.spyOn(cameras, 'find').mockResolvedValue([]);
    service = new DashboardMetricsService(
      dataSource.getRepository(AccessAttempt),
      dataSource.getRepository(PedestrianPassage),
      dataSource.getRepository(AnomalyEvent),
      dataSource.getRepository(Visit),
      cameras,
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('agrupa día y hora con AT TIME ZONE de Chile como parámetro, acota por condominio y deja todo parametrizado', async () => {
    await service.getOverview(FROM, TO, CTX_A);

    expect(captured.length).toBe(10);
    for (const { sql, params } of captured) {
      expect(sql).not.toMatch(/(?<!:):[a-zA-Z]/); // sin :param sin resolver
      expect(params).toContain(ORG_A);
      expect(sql).toMatch(/"organizationId" = \$\d+/);
    }

    const daily = captured.filter(({ sql }) => sql.includes('TO_CHAR'));
    expect(daily).toHaveLength(2);
    for (const { sql, params } of daily) {
      expect(sql).toMatch(/AT TIME ZONE \$\d+/);
      expect(params).toContain(METRICS_TIME_ZONE);
    }
    const hourly = captured.filter(({ sql }) => sql.includes('ISODOW'));
    expect(hourly).toHaveLength(2);
    for (const { sql, params } of hourly) {
      expect(sql).toMatch(/EXTRACT\(HOUR FROM .* AT TIME ZONE \$\d+\)/);
      expect(params).toContain(METRICS_TIME_ZONE);
    }
  });

  it('el conteo de visitas excluye las eliminadas y las anomalías se comparan en la zona de sesión con que se guardaron', async () => {
    await service.getOverview(FROM, TO, CTX_A);

    const visits = captured.find(({ sql }) => sql.includes('FROM "visits"'));
    expect(visits?.sql).toContain('"deletedAt" IS NULL');
    const alerts = captured.find(({ sql }) =>
      sql.includes('FROM "anomaly_events"'),
    );
    expect(alerts?.sql).toContain("current_setting('TimeZone')");
    expect(alerts?.sql).toContain('CAST($');
  });

  it('el resultado final de cada intento se calcula con los datos de aprobación (respondedAt) y el vencimiento', async () => {
    await service.getOverview(FROM, TO, CTX_A);

    const outcomes = captured.find(({ sql }) => sql.includes('"openedAlone"'));
    expect(outcomes?.sql).toContain('"respondedAt" IS NULL');
    expect(outcomes?.sql).toContain('"expiresAt"');
    expect(outcomes?.sql).toMatch(/"decision" <> \$\d+/);
  });
});

/**
 * "Paso" tiene UNA definición (`pass-definition.ts`): Inicio (`passTotals`,
 * `deniedCount`) y Métricas (`daily`) la comparten, así que dan la misma cifra.
 */
describe('DashboardMetricsService — pasos de Inicio (SQL real, sin BD)', () => {
  let dataSource: DataSource;
  let service: DashboardMetricsService;
  let captured: Array<{ sql: string; params: unknown[] }>;
  const FROM_DATE = new Date('2026-12-09T03:00:00Z');
  const TO_DATE = new Date('2026-12-09T15:00:00Z');

  beforeAll(async () => {
    dataSource = new DataSource({
      type: 'postgres',
      entities: [join(__dirname, '..', '..', '**', '*.entity.ts')],
    });
    await (
      dataSource as unknown as { buildMetadatas(): Promise<void> }
    ).buildMetadatas();
  });

  beforeEach(() => {
    captured = [];
    const capture = function (
      this: SelectQueryBuilder<object>,
    ): Promise<never[]> {
      const [sql, params] = this.getQueryAndParameters();
      captured.push({ sql, params });
      return Promise.resolve([]);
    };
    jest
      .spyOn(SelectQueryBuilder.prototype, 'getRawMany')
      .mockImplementation(capture);
    jest
      .spyOn(SelectQueryBuilder.prototype, 'getRawOne')
      .mockImplementation(capture);
    service = new DashboardMetricsService(
      dataSource.getRepository(AccessAttempt),
      dataSource.getRepository(PedestrianPassage),
      dataSource.getRepository(AnomalyEvent),
      dataSource.getRepository(Visit),
      dataSource.getRepository(Camera),
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('passTotals cuenta intentos sin Duplicado (con Registrado) y pasos peatonales, ambos del condominio', async () => {
    await service.passTotals(FROM_DATE, TO_DATE, CTX_A);

    expect(captured).toHaveLength(2);
    const vehicle = captured.find(({ sql }) =>
      sql.includes('FROM "access_attempts"'),
    );
    const pedestrian = captured.find(({ sql }) =>
      sql.includes('FROM "pedestrian_passages"'),
    );
    expect(vehicle?.sql).toMatch(/"decision" <> \$\d+/);
    expect(vehicle?.params).toContain('Duplicado');
    expect(vehicle?.params).not.toContain('Registrado');
    expect(vehicle?.sql).toContain('"vehicle_passages"');
    expect(pedestrian).toBeDefined();
    for (const query of captured) {
      expect(query.params).toContain(ORG_A);
      expect(query.sql).not.toMatch(/(?<!:):[a-zA-Z]/);
    }
  });

  it('la consulta de pasos vehiculares usa la misma condición de Duplicado que `daily`', async () => {
    await service.passTotals(FROM_DATE, TO_DATE, CTX_A);
    await service.dailySection(FROM_DATE, TO_DATE, CTX_A);

    const duplicateConditions = captured
      .filter(({ sql }) => sql.includes('FROM "access_attempts"'))
      .map(({ sql }) => /"decision" <> \$\d+/.exec(sql)?.[0]);
    expect(duplicateConditions).toHaveLength(2);
    expect(duplicateConditions[0]).toBeDefined();
    expect(duplicateConditions[0]?.replace(/\d+/, 'N')).toBe(
      duplicateConditions[1]?.replace(/\d+/, 'N'),
    );
  });

  it('deniedCount cuenta solo Denegado, también acotado y sin Duplicado', async () => {
    await service.deniedCount(FROM_DATE, TO_DATE, CTX_A);

    expect(captured).toHaveLength(1);
    expect(captured[0].params).toEqual(
      expect.arrayContaining(['Denegado', 'Duplicado', ORG_A]),
    );
  });

  it('un contexto sin condominio no cuenta nada (1 = 0)', async () => {
    await service.passTotals(FROM_DATE, TO_DATE, CTX_NO_ORG);

    for (const { sql } of captured) {
      expect(sql).toContain('1 = 0');
    }
  });
});

describe('LprMetrics — respuesta de apertura: día/noche y desde el cruce', () => {
  const band = parseMetricsDaytimeBand(undefined, undefined);
  const from = new Date(FROM);
  const to = new Date(TO);

  const metricsWith = (reply: Reply) => {
    const attempts = fakeRepo(reply);
    const cameras = fakeRepo();
    cameras.find.mockResolvedValue(CAMERAS);
    const metrics = new LprMetrics(
      attempts as unknown as Repository<AccessAttempt>,
      fakeRepo() as unknown as Repository<VehicleCrossing>,
      cameras as unknown as Repository<Camera>,
      band,
    );
    return { metrics, attempts };
  };

  const emptyBand = {
    n: 0,
    medianMs: null,
    withinTarget: 0,
    withinTargetPct: null,
  };

  const contract = JSON.parse(
    readFileSync(
      join(__dirname, '../../../../contracts/metrics-lpr.json'),
      'utf8',
    ),
  ) as {
    gateResponse: {
      example: { data: Record<string, unknown> };
      export: { row: Record<string, unknown> };
    };
  };

  /** Árbol de claves (sin valores ni arreglos) para comparar con el contrato. */
  const shape = (value: unknown): unknown =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, child]) => [key, shape(child)]),
        )
      : null;

  it('n = 0: medianas y porcentajes null, con la forma del contrato', async () => {
    const { metrics } = metricsWith(() => undefined);

    const data = await metrics.gateResponse(from, to, CTX_A);

    expect(data.daytime).toEqual(emptyBand);
    expect(data.nighttime).toEqual(emptyBand);
    expect(data.sinceCrossing).toEqual({
      ...emptyBand,
      p95Ms: null,
      averageMs: null,
      withoutCrossing: 0,
      daytime: emptyBand,
      nighttime: emptyBand,
    });
    expect(shape(data)).toEqual(shape(contract.gateResponse.example.data));
  });

  it('la noche es el resto del día y withoutCrossing completa n en ambas medidas', async () => {
    const { metrics, attempts } = metricsWith(() => ({
      opened: '11',
      n: '10',
      withinTarget: '8',
      appear_day_n: '7',
      appear_day_withinTarget: '7',
      appear_day_median: '2900.4',
      appear_night_median: '6000',
      crossing_n: '8',
      crossing_withinTarget: '7',
      crossing_median: '900',
      crossing_p95: '3100',
      crossing_avg: '1200.6',
      crossing_day_n: '6',
      crossing_day_withinTarget: '6',
      crossing_day_median: '800',
      crossing_night_median: '2700',
    }));

    const data = await metrics.gateResponse(from, to, CTX_A);

    expect(data.daytime).toEqual({
      n: 7,
      medianMs: 2900,
      withinTarget: 7,
      withinTargetPct: 100,
    });
    expect(data.nighttime).toEqual({
      n: 3,
      medianMs: 6000,
      withinTarget: 1,
      withinTargetPct: 33.3,
    });
    expect(data.sinceCrossing).toEqual({
      n: 8,
      medianMs: 900,
      p95Ms: 3100,
      averageMs: 1201,
      withinTarget: 7,
      withinTargetPct: 87.5,
      withoutCrossing: 2,
      daytime: {
        n: 6,
        medianMs: 800,
        withinTarget: 6,
        withinTargetPct: 100,
      },
      nighttime: {
        n: 2,
        medianMs: 2700,
        withinTarget: 1,
        withinTargetPct: 50,
      },
    });
    // Una sola consulta agregada, con la franja por defecto y el condominio.
    expect(attempts.builders).toHaveLength(1);
    const [qb] = attempts.builders;
    expect(qb.params).toMatchObject({
      tz: METRICS_TIME_ZONE,
      dayStart: 420,
      dayEnd: 1200,
      tenantOrgId: ORG_A,
    });
    const sql = selectsOf(qb);
    expect(sql).toContain('>= :dayStart');
    expect(sql).toContain('< :dayEnd');
    expect(sql).toContain('a."vehicleFirstSeenAt" <= a."crossedAt"');
    expect(sql).toContain('a."crossedAt" <= a."emittedAt"');
  });

  it('exportación con y sin cruce, con los campos del contrato', async () => {
    const base = {
      cameraRef: 'live/porton',
      vehicleFirstSeenAt: new Date('2026-12-08T10:00:00Z'),
      openConfirmedAt: new Date('2026-12-08T10:00:08Z'),
      totalMs: '8000',
      appear_to_first_read: '4000',
      first_read_to_emit: '3000',
      emit_to_decision: '500',
      decision_to_order: '100',
      order_to_confirm: '400',
    };
    const { metrics } = metricsWith((qb) =>
      selectsOf(qb).includes('attemptId')
        ? [
            {
              ...base,
              attemptId: 'with',
              crossedAt: new Date('2026-12-08T10:00:06Z'),
              crossingToConfirmMs: '2000.2',
            },
            {
              ...base,
              attemptId: 'without',
              crossedAt: null,
              crossingToConfirmMs: null,
            },
          ]
        : { count: '2' },
    );

    const { rows } = await metrics.gateResponseExport(from, to, CTX_A);

    expect(rows[0]).toMatchObject({
      withinTarget: false,
      crossedAt: '2026-12-08T10:00:06.000Z',
      crossingToConfirmMs: 2000,
      withinTargetSinceCrossing: true,
    });
    expect(rows[1]).toMatchObject({
      crossedAt: null,
      crossingToConfirmMs: null,
      withinTargetSinceCrossing: null,
    });
    expect(Object.keys(rows[0]).sort()).toEqual(
      Object.keys(contract.gateResponse.export.row).sort(),
    );
  });
});
