import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository, SelectQueryBuilder } from 'typeorm';
import {
  applyTenantFilter,
  scopeWhere,
} from '../../common/tenant/tenant-context.util';
import type { TenantContext } from '../../common/tenant/tenant-context.types';
import { AnomalyEvent } from '../../anomalies/entities/anomaly-event.entity';
import { Camera } from '../../cameras/entities/camera.entity';
import {
  DENIED_ACCESS_DECISION,
  REGISTERED_ACCESS_DECISION,
} from '../../detections/access-decision';
import { VehiclePassage } from '../../detections/entities/vehicle-passage.entity';
import { applyPassDefinition } from './pass-definition';
import { AccessAttempt } from '../../detections/entities/access-attempt.entity';
import { PlateDetection } from '../../detections/entities/plate-detection.entity';
import { VehicleCrossing } from '../../detections/entities/vehicle-crossing.entity';
import { parseMetricsDaytimeBand } from '../../config/env.validation';
import { LprMetrics } from './lpr-metrics';
import { PedestrianPassage } from '../../pedestrian-passages/entities/pedestrian-passage.entity';
import { Visit, VisitType } from '../../visits/entities/visit.entity';
import {
  METRICS_EXPORT_MAX_ROWS,
  METRICS_TIME_ZONE,
  RESPONSE_TARGET_MS,
  RESPONSE_TARGET_RATE,
} from './metrics.constants';
import { listZonedDays, parseMetricsRange } from './metrics-time';
import { maskPlate } from '../../common/privacy/pii-mask';
import type {
  AlertsSectionData,
  AttemptOutcome,
  CameraCount,
  DailyPoint,
  GateResponseExport,
  GateResponseSectionData,
  PlateReadExport,
  PlateReadRateSectionData,
  HourlyCell,
  HourlySection,
  MetricsOverview,
  MetricsRange,
  MetricsSection,
  OutcomesSectionData,
  ResponseSectionData,
  ResponseTimeExport,
  ResponseTimeExportRow,
  VisitsSectionData,
} from './metrics.types';

type RawNumeric = string | number | null | undefined;

function toNumber(value: RawNumeric): number {
  const parsed =
    typeof value === 'number' ? value : Number.parseFloat(value ?? '');
  return Number.isFinite(parsed) ? parsed : 0;
}

function toNullableNumber(value: RawNumeric): number | null {
  if (value === null || value === undefined) return null;
  const parsed = typeof value === 'number' ? value : Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : null;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Fragmentos SQL del resultado final de un intento (alias `a` =
 * `access_attempts`). Cada intento cae en UNA sola categoría. Las decisiones
 * son constantes del código (no entrada del usuario). `:now` es el instante de
 * la consulta: un `Pendiente` con `expiresAt` vencido (o sin `expiresAt`, que
 * la migración ExpireUndatedPendingAttempts trata como vencido) cuenta como
 * "venció" aunque el barrido que lo marca `Expirado` aún no haya corrido.
 */
const SQL_OPENED_ALONE = `(a.decision = 'Permitido' AND a."respondedAt" IS NULL)`;
const SQL_WAITED_APPROVAL = `((a.decision IN ('Permitido', 'Denegado') AND a."respondedAt" IS NOT NULL) OR (a.decision = 'Pendiente' AND a."expiresAt" IS NOT NULL AND a."expiresAt" >= :now))`;
const SQL_NOT_OPENED = `(a.decision = 'Denegado' AND a."respondedAt" IS NULL)`;
const SQL_EXPIRED = `(a.decision = 'Expirado' OR (a.decision = 'Pendiente' AND (a."expiresAt" IS NULL OR a."expiresAt" < :now)))`;
const SQL_OUTCOME = `CASE WHEN ${SQL_OPENED_ALONE} THEN 'openedAlone' WHEN ${SQL_WAITED_APPROVAL} THEN 'waitedApproval' WHEN ${SQL_NOT_OPENED} THEN 'notOpened' WHEN ${SQL_EXPIRED} THEN 'expired' ELSE 'other' END`;

/** Cámara de una pasada: la que pidió la decisión, o la de la primera lectura. */
const SQL_ATTEMPT_CAMERA_REF = `COALESCE(a."requestedByCameraId", d."cameraId")`;

interface CameraLookup {
  byId: Map<string, Camera>;
  byMount: Map<string, Camera>;
}

interface ResponseStatsRow {
  measured: RawNumeric;
  withinTarget: RawNumeric;
  typicalMs: RawNumeric;
  averageMs: RawNumeric;
  fastestMs: RawNumeric;
  slowestMs: RawNumeric;
  lt1: RawNumeric;
  b1to2: RawNumeric;
  b2to3: RawNumeric;
  b3to5: RawNumeric;
  gt5: RawNumeric;
}

interface CameraRefCountRow {
  cameraRef: string | null;
  count: RawNumeric;
}

interface OutcomesRow {
  openedAlone: RawNumeric;
  waitedApproval: RawNumeric;
  notOpened: RawNumeric;
  expired: RawNumeric;
  typicalOpenedAlone: RawNumeric;
  typicalWaitedApproval: RawNumeric;
  typicalNotOpened: RawNumeric;
  typicalExpired: RawNumeric;
}

interface DayCountRow {
  day: string;
  count: RawNumeric;
}

interface HourCountRow {
  weekday: RawNumeric;
  hour: RawNumeric;
  count: RawNumeric;
}

interface VisitsRow {
  total: RawNumeric;
  vehicular: RawNumeric;
  pedestrian: RawNumeric;
  typicalStayMinutes: RawNumeric;
}

interface AlertsRow {
  total: RawNumeric;
  reviewed: RawNumeric;
  open: RawNumeric;
}

interface ExportRawRow {
  attemptId: string;
  detectionId: string | null;
  plate: string | null;
  cameraRef: string | null;
  detectionCreatedAt: Date | string | null;
  attemptCreatedAt: Date | string;
  decision: string;
  outcome: AttemptOutcome;
  method: string | null;
  responseTimeMs: RawNumeric;
  detConfidence: RawNumeric;
  ocrConfidence: RawNumeric;
}

interface CountRow {
  count: RawNumeric;
}

interface PassTotalsRow {
  total: RawNumeric;
  entries: RawNumeric;
  exits: RawNumeric;
}

/** Pasos de un rango (ver `DashboardMetricsService.passTotals`). */
export interface PassTotals {
  total: number;
  entries: number;
  exits: number;
}

/** Mediana (ms) del tiempo medido de las pasadas que cumplen `category`. */
function typicalMsOf(category: string): string {
  return `PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY a."responseTimeMs") FILTER (WHERE ${category} AND a."responseTimeMs" IS NOT NULL)`;
}

function roundedOrNull(value: RawNumeric): number | null {
  const parsed = toNullableNumber(value);
  return parsed === null ? null : Math.round(parsed);
}

function isoOf(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

/**
 * Métricas de la pantalla "Métricas" (`GET /dashboard/metrics/overview`).
 *
 * Unidad de conteo ("pasada vehicular"): un `AccessAttempt`. La BD garantiza a
 * lo sumo UN intento por pasada (índice único parcial en `passageId`), así que
 * una misma detección o lectura repetida nunca se cuenta dos veces. Las
 * lecturas `Duplicado` (repiten un paso ya registrado) no cuentan nunca.
 *  - Tráfico (diario, por hora, por cámara): todas las pasadas salvo
 *    `Duplicado`, incluidas las de cámaras de solo registro (`Registrado`):
 *    el vehículo cruzó aunque no se evaluara su acceso.
 *  - Decisiones (tiempo de respuesta y resultados): además se excluyen las
 *    `Registrado` (no son una decisión de acceso).
 * Un paso peatonal (`pedestrian_passages`) cuenta uno por cruce, entrada o
 * salida.
 *
 * Todo el SQL es agregado (nada de filas en memoria salvo la exportación,
 * acotada) y agrupa por día/hora con `AT TIME ZONE` explícito en
 * `METRICS_TIME_ZONE`, sin depender de la zona del proceso ni de la sesión.
 * Todas las consultas parten de tablas con índice por condominio y fecha
 * (`access_attempts`, `pedestrian_passages`).
 */
@Injectable()
export class DashboardMetricsService {
  private readonly logger = new Logger(DashboardMetricsService.name);

  constructor(
    @InjectRepository(AccessAttempt)
    private readonly attemptsRepository: Repository<AccessAttempt>,
    @InjectRepository(PedestrianPassage)
    private readonly passagesRepository: Repository<PedestrianPassage>,
    @InjectRepository(AnomalyEvent)
    private readonly anomaliesRepository: Repository<AnomalyEvent>,
    @InjectRepository(Visit)
    private readonly visitsRepository: Repository<Visit>,
    @InjectRepository(Camera)
    private readonly camerasRepository: Repository<Camera>,
    // Métricas LPR de la tesis (plateReadRate, gateResponse). Opcionales: sin ellos esas
    // dos secciones salen `{ ok: false }` y el resto de la pantalla no se entera.
    @Optional()
    @InjectRepository(VehicleCrossing)
    private readonly crossingsRepository?: Repository<VehicleCrossing>,
    @Optional() private readonly configService?: ConfigService,
  ) {}

  /** Calculador de las métricas LPR (la franja diurna se lee del entorno en cada uso). */
  private lprMetrics(): LprMetrics {
    if (!this.crossingsRepository) {
      throw new Error(
        'Las métricas LPR no están disponibles (sin repositorio de cruces)',
      );
    }
    return new LprMetrics(
      this.attemptsRepository,
      this.crossingsRepository,
      this.camerasRepository,
      parseMetricsDaytimeBand(
        this.configService?.get<string>('METRICS_DAYTIME_START'),
        this.configService?.get<string>('METRICS_DAYTIME_END'),
      ),
    );
  }

  /** Detalle exportable de los cruces contados (lectura de patentes). */
  async getPlateReadExport(
    fromIso: string,
    toIso: string,
    ctx: TenantContext,
  ): Promise<PlateReadExport> {
    const { from, to } = parseMetricsRange(fromIso, toIso);
    return await this.lprMetrics().plateReadExport(from, to, ctx);
  }

  /** Detalle exportable de las aperturas medidas (respuesta de apertura). */
  async getGateResponseExport(
    fromIso: string,
    toIso: string,
    ctx: TenantContext,
  ): Promise<GateResponseExport> {
    const { from, to } = parseMetricsRange(fromIso, toIso);
    return await this.lprMetrics().gateResponseExport(from, to, ctx);
  }

  async getOverview(
    fromIso: string,
    toIso: string,
    ctx: TenantContext,
    now: Date = new Date(),
  ): Promise<MetricsOverview> {
    const { from, to } = parseMetricsRange(fromIso, toIso);
    const range: MetricsRange = {
      from: from.toISOString(),
      to: to.toISOString(),
      timezone: METRICS_TIME_ZONE,
    };

    // El catálogo de cámaras lo usan tres secciones: se lee una sola vez, pero
    // si falla, solo esas secciones fallan (cada una lo pide con su propio
    // await del mismo Promise).
    const cameras = this.loadCameras(ctx);
    // Evita "unhandled rejection" si ninguna sección llega a esperarlo.
    cameras.catch(() => undefined);

    const [
      response,
      outcomes,
      daily,
      hourly,
      cameraCounts,
      visits,
      alerts,
      plateReadRate,
      gateResponse,
    ] = await Promise.allSettled([
      this.responseSection(from, to, ctx, cameras),
      this.outcomesSection(from, to, ctx, now),
      this.dailySection(from, to, ctx),
      this.hourlySection(from, to, ctx),
      this.camerasSection(from, to, ctx, cameras),
      this.visitsSection(from, to, ctx),
      this.alertsSection(from, to, ctx),
      this.plateReadRateSection(from, to, ctx),
      this.gateResponseSection(from, to, ctx),
    ]);

    return {
      range,
      generatedAt: now.toISOString(),
      response: this.settled('response', response),
      outcomes: this.settled('outcomes', outcomes),
      daily: this.settled('daily', daily),
      hourly: this.settledHourly(hourly),
      cameras: this.settled('cameras', cameraCounts),
      visits: this.settled('visits', visits),
      alerts: this.settled('alerts', alerts),
      plateReadRate: this.settled('plateReadRate', plateReadRate),
      gateResponse: this.settled('gateResponse', gateResponse),
    };
  }

  private async plateReadRateSection(
    from: Date,
    to: Date,
    ctx: TenantContext,
  ): Promise<PlateReadRateSectionData> {
    return await this.lprMetrics().plateReadRate(from, to, ctx);
  }

  private async gateResponseSection(
    from: Date,
    to: Date,
    ctx: TenantContext,
  ): Promise<GateResponseSectionData> {
    return await this.lprMetrics().gateResponse(from, to, ctx);
  }

  /**
   * Detalle exportable de las pasadas con tiempo medido (las de la sección
   * `response`), de la más nueva a la más vieja (por `decidedAt`, la fecha con
   * la que las métricas agrupan), con tope duro de filas. La patente sale
   * enmascarada: el valor completo no abandona el servidor.
   */
  async getResponseTimeExport(
    fromIso: string,
    toIso: string,
    ctx: TenantContext,
    now: Date = new Date(),
  ): Promise<ResponseTimeExport> {
    const { from, to } = parseMetricsRange(fromIso, toIso);
    const cameras = await this.loadCameras(ctx);

    const rowsQuery = this.measuredAttempts(from, to, ctx)
      .leftJoin(PlateDetection, 'd', 'd.id = a."detectionId"')
      .select('a.id', 'attemptId')
      .addSelect('a."detectionId"', 'detectionId')
      .addSelect('d.plate', 'plate')
      .addSelect(SQL_ATTEMPT_CAMERA_REF, 'cameraRef')
      .addSelect('d."createdAt"', 'detectionCreatedAt')
      .addSelect('a."createdAt"', 'attemptCreatedAt')
      .addSelect('a.decision', 'decision')
      .addSelect(SQL_OUTCOME, 'outcome')
      .addSelect('a.method', 'method')
      .addSelect('a."responseTimeMs"', 'responseTimeMs')
      .addSelect('d.det_confidence', 'detConfidence')
      .addSelect('d.ocr_confidence', 'ocrConfidence')
      .setParameter('now', now)
      .orderBy('a."createdAt"', 'DESC')
      .addOrderBy('a.id', 'ASC')
      .limit(METRICS_EXPORT_MAX_ROWS);

    const [rawRows, totalRow] = await Promise.all([
      rowsQuery.getRawMany<ExportRawRow>(),
      this.measuredAttempts(from, to, ctx)
        .select('COUNT(*)', 'count')
        .getRawOne<CountRow>(),
    ]);

    const lookup = this.lookupOf(cameras);
    const rows: ResponseTimeExportRow[] = rawRows.map((row) => {
      const camera = this.resolveCamera(row.cameraRef, lookup);
      const responseTimeMs = toNumber(row.responseTimeMs);
      return {
        attemptId: row.attemptId,
        detectionId: row.detectionId,
        plateMasked: row.plate === null ? null : maskPlate(row.plate),
        cameraId: camera?.id ?? null,
        cameraName: camera?.name ?? null,
        detectionCreatedAt: row.detectionCreatedAt
          ? isoOf(row.detectionCreatedAt)
          : null,
        decidedAt: isoOf(row.attemptCreatedAt),
        decision: row.decision,
        outcome: row.outcome,
        method: row.method,
        responseTimeMs,
        withinTarget: responseTimeMs <= RESPONSE_TARGET_MS,
        detConfidence: toNullableNumber(row.detConfidence),
        ocrConfidence: toNullableNumber(row.ocrConfidence),
      };
    });

    const total = Math.trunc(toNumber(totalRow?.count));
    return {
      range: {
        from: from.toISOString(),
        to: to.toISOString(),
        timezone: METRICS_TIME_ZONE,
      },
      rows,
      total,
      truncated: total > rows.length,
    };
  }

  // ---------------------------------------------------------------- secciones

  private async responseSection(
    from: Date,
    to: Date,
    ctx: TenantContext,
    camerasPromise: Promise<Camera[]>,
  ): Promise<ResponseSectionData> {
    const stats = await this.measuredAttempts(from, to, ctx)
      .select('COUNT(*)', 'measured')
      .addSelect(
        'COUNT(*) FILTER (WHERE a."responseTimeMs" <= :targetMs)',
        'withinTarget',
      )
      .addSelect(
        'PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY a."responseTimeMs")',
        'typicalMs',
      )
      .addSelect('AVG(a."responseTimeMs")', 'averageMs')
      .addSelect('MIN(a."responseTimeMs")', 'fastestMs')
      .addSelect('MAX(a."responseTimeMs")', 'slowestMs')
      .addSelect('COUNT(*) FILTER (WHERE a."responseTimeMs" < 1000)', 'lt1')
      .addSelect(
        'COUNT(*) FILTER (WHERE a."responseTimeMs" >= 1000 AND a."responseTimeMs" < 2000)',
        'b1to2',
      )
      .addSelect(
        'COUNT(*) FILTER (WHERE a."responseTimeMs" >= 2000 AND a."responseTimeMs" < 3000)',
        'b2to3',
      )
      .addSelect(
        'COUNT(*) FILTER (WHERE a."responseTimeMs" >= 3000 AND a."responseTimeMs" <= :targetMs)',
        'b3to5',
      )
      .addSelect(
        'COUNT(*) FILTER (WHERE a."responseTimeMs" > :targetMs)',
        'gt5',
      )
      .setParameter('targetMs', RESPONSE_TARGET_MS)
      .getRawOne<ResponseStatsRow>();

    const measured = Math.trunc(toNumber(stats?.measured));
    const withinTarget = Math.trunc(toNumber(stats?.withinTarget));
    const gt5 = Math.trunc(toNumber(stats?.gt5));

    let slowestCamera: ResponseSectionData['slowestCamera'] = null;
    if (gt5 > 0) {
      const slowRows = await this.measuredAttempts(from, to, ctx)
        .leftJoin(PlateDetection, 'd', 'd.id = a."detectionId"')
        .select(SQL_ATTEMPT_CAMERA_REF, 'cameraRef')
        .addSelect('COUNT(*)', 'count')
        .andWhere('a."responseTimeMs" > :targetMs', {
          targetMs: RESPONSE_TARGET_MS,
        })
        .groupBy(SQL_ATTEMPT_CAMERA_REF)
        .getRawMany<CameraRefCountRow>();
      const lookup = this.lookupOf(await camerasPromise);
      slowestCamera = this.topCamera(slowRows, lookup);
    }

    return {
      measured,
      withinTarget,
      complianceRate:
        measured > 0 ? Math.round((withinTarget / measured) * 1000) / 10 : null,
      targetMs: RESPONSE_TARGET_MS,
      targetRate: RESPONSE_TARGET_RATE,
      typicalMs: measured > 0 ? Math.round(toNumber(stats?.typicalMs)) : null,
      averageMs: measured > 0 ? Math.round(toNumber(stats?.averageMs)) : null,
      fastestMs: measured > 0 ? Math.round(toNumber(stats?.fastestMs)) : null,
      slowestMs: measured > 0 ? Math.round(toNumber(stats?.slowestMs)) : null,
      buckets: [
        { key: 'lt1', count: Math.trunc(toNumber(stats?.lt1)) },
        { key: '1to2', count: Math.trunc(toNumber(stats?.b1to2)) },
        { key: '2to3', count: Math.trunc(toNumber(stats?.b2to3)) },
        { key: '3to5', count: Math.trunc(toNumber(stats?.b3to5)) },
        { key: 'gt5', count: gt5 },
      ],
      slowestCamera,
    };
  }

  private async outcomesSection(
    from: Date,
    to: Date,
    ctx: TenantContext,
    now: Date,
  ): Promise<OutcomesSectionData> {
    const row = await this.attempts(from, to, ctx, false)
      .select(`COUNT(*) FILTER (WHERE ${SQL_OPENED_ALONE})`, 'openedAlone')
      .addSelect(
        `COUNT(*) FILTER (WHERE ${SQL_WAITED_APPROVAL})`,
        'waitedApproval',
      )
      .addSelect(`COUNT(*) FILTER (WHERE ${SQL_NOT_OPENED})`, 'notOpened')
      .addSelect(`COUNT(*) FILTER (WHERE ${SQL_EXPIRED})`, 'expired')
      .addSelect(typicalMsOf(SQL_OPENED_ALONE), 'typicalOpenedAlone')
      .addSelect(typicalMsOf(SQL_WAITED_APPROVAL), 'typicalWaitedApproval')
      .addSelect(typicalMsOf(SQL_NOT_OPENED), 'typicalNotOpened')
      .addSelect(typicalMsOf(SQL_EXPIRED), 'typicalExpired')
      .setParameter('now', now)
      .getRawOne<OutcomesRow>();

    const openedAlone = Math.trunc(toNumber(row?.openedAlone));
    const waitedApproval = Math.trunc(toNumber(row?.waitedApproval));
    const notOpened = Math.trunc(toNumber(row?.notOpened));
    const expired = Math.trunc(toNumber(row?.expired));
    return {
      openedAlone,
      waitedApproval,
      notOpened,
      expired,
      total: openedAlone + waitedApproval + notOpened + expired,
      typicalMs: {
        openedAlone: roundedOrNull(row?.typicalOpenedAlone),
        waitedApproval: roundedOrNull(row?.typicalWaitedApproval),
        notOpened: roundedOrNull(row?.typicalNotOpened),
        expired: roundedOrNull(row?.typicalExpired),
      },
    };
  }

  /** Pasos por día de Chile (vehiculares y peatonales). Público: lo reutiliza Inicio. */
  async dailySection(
    from: Date,
    to: Date,
    ctx: TenantContext,
  ): Promise<DailyPoint[]> {
    const dayExpression = `TO_CHAR(a."createdAt" AT TIME ZONE :tz, 'YYYY-MM-DD')`;
    const passageDayExpression = `TO_CHAR(p."crossedAt" AT TIME ZONE :tz, 'YYYY-MM-DD')`;

    const [vehicleRows, pedestrianRows] = await Promise.all([
      this.attempts(from, to, ctx, true)
        .select(dayExpression, 'day')
        .addSelect('COUNT(*)', 'count')
        .setParameter('tz', METRICS_TIME_ZONE)
        .groupBy('day')
        .getRawMany<DayCountRow>(),
      this.passages(from, to, ctx)
        .select(passageDayExpression, 'day')
        .addSelect('COUNT(*)', 'count')
        .setParameter('tz', METRICS_TIME_ZONE)
        .groupBy('day')
        .getRawMany<DayCountRow>(),
    ]);

    const points = new Map<string, DailyPoint>(
      listZonedDays(from, to).map((date) => [
        date,
        { date, vehicles: 0, pedestrians: 0 },
      ]),
    );
    for (const row of vehicleRows) {
      const point = points.get(row.day);
      if (point) point.vehicles = Math.trunc(toNumber(row.count));
    }
    for (const row of pedestrianRows) {
      const point = points.get(row.day);
      if (point) point.pedestrians = Math.trunc(toNumber(row.count));
    }
    return [...points.values()];
  }

  /** Pasos por día de la semana y hora de Chile. Público: lo reutiliza Inicio. */
  async hourlySection(
    from: Date,
    to: Date,
    ctx: TenantContext,
  ): Promise<{
    data: HourlyCell[];
    peak: { hourFrom: number; hourTo: number } | null;
  }> {
    const [vehicleRows, pedestrianRows] = await Promise.all([
      this.attempts(from, to, ctx, true)
        .select(
          'EXTRACT(ISODOW FROM a."createdAt" AT TIME ZONE :tz)',
          'weekday',
        )
        .addSelect('EXTRACT(HOUR FROM a."createdAt" AT TIME ZONE :tz)', 'hour')
        .addSelect('COUNT(*)', 'count')
        .setParameter('tz', METRICS_TIME_ZONE)
        .groupBy('weekday')
        .addGroupBy('hour')
        .getRawMany<HourCountRow>(),
      this.passages(from, to, ctx)
        .select(
          'EXTRACT(ISODOW FROM p."crossedAt" AT TIME ZONE :tz)',
          'weekday',
        )
        .addSelect('EXTRACT(HOUR FROM p."crossedAt" AT TIME ZONE :tz)', 'hour')
        .addSelect('COUNT(*)', 'count')
        .setParameter('tz', METRICS_TIME_ZONE)
        .groupBy('weekday')
        .addGroupBy('hour')
        .getRawMany<HourCountRow>(),
    ]);

    // Matriz completa 7 x 24 (los ceros también se dibujan en un mapa de calor).
    const grid = new Map<number, number>();
    for (const row of [...vehicleRows, ...pedestrianRows]) {
      const weekday = Math.trunc(toNumber(row.weekday));
      const hour = Math.trunc(toNumber(row.hour));
      if (weekday < 1 || weekday > 7 || hour < 0 || hour > 23) continue;
      const key = weekday * 100 + hour;
      grid.set(key, (grid.get(key) ?? 0) + Math.trunc(toNumber(row.count)));
    }

    const data: HourlyCell[] = [];
    const perHour = new Array<number>(24).fill(0);
    for (let weekday = 1; weekday <= 7; weekday += 1) {
      for (let hour = 0; hour < 24; hour += 1) {
        const count = grid.get(weekday * 100 + hour) ?? 0;
        data.push({ weekday, hour, count });
        perHour[hour] = (perHour[hour] ?? 0) + count;
      }
    }

    // Hora pico: la hora del día con más pasadas sumando todos los días del
    // rango (empate: la más temprana).
    let peakHour = -1;
    let peakCount = 0;
    perHour.forEach((count, hour) => {
      if (count > peakCount) {
        peakCount = count;
        peakHour = hour;
      }
    });
    return {
      data,
      peak: peakHour >= 0 ? { hourFrom: peakHour, hourTo: peakHour + 1 } : null,
    };
  }

  private async camerasSection(
    from: Date,
    to: Date,
    ctx: TenantContext,
    camerasPromise: Promise<Camera[]>,
  ): Promise<CameraCount[]> {
    const [cameras, attemptRows, passageRows] = await Promise.all([
      camerasPromise,
      this.attempts(from, to, ctx, true)
        .leftJoin(PlateDetection, 'd', 'd.id = a."detectionId"')
        .select(SQL_ATTEMPT_CAMERA_REF, 'cameraRef')
        .addSelect('COUNT(*)', 'count')
        .groupBy(SQL_ATTEMPT_CAMERA_REF)
        .getRawMany<CameraRefCountRow>(),
      this.passages(from, to, ctx)
        .select('p."cameraId"', 'cameraRef')
        .addSelect('COUNT(*)', 'count')
        .groupBy('p."cameraId"')
        .getRawMany<CameraRefCountRow>(),
    ]);

    const lookup = this.lookupOf(cameras);
    const counts = new Map<string, number>();
    for (const row of [...attemptRows, ...passageRows]) {
      const camera = this.resolveCamera(row.cameraRef, lookup);
      if (!camera) continue; // cámara eliminada: ya no tiene nombre que mostrar
      counts.set(
        camera.id,
        (counts.get(camera.id) ?? 0) + Math.trunc(toNumber(row.count)),
      );
    }

    return cameras
      .map((camera) => ({
        id: camera.id,
        name: camera.name,
        active: camera.active,
        count: counts.get(camera.id) ?? 0,
      }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'es'));
  }

  /** Visitas con ingreso en el rango y estadía habitual. Público: lo reutiliza Inicio. */
  async visitsSection(
    from: Date,
    to: Date,
    ctx: TenantContext,
  ): Promise<VisitsSectionData> {
    const query = this.visitsRepository
      .createQueryBuilder('v')
      .select('COUNT(*)', 'total')
      .addSelect('COUNT(*) FILTER (WHERE v.type = :vehicular)', 'vehicular')
      .addSelect('COUNT(*) FILTER (WHERE v.type = :pedestrian)', 'pedestrian')
      .addSelect(
        `PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (v."exitTime" - v."entryTime")) / 60) FILTER (WHERE v."exitTime" IS NOT NULL AND v."exitTime" >= v."entryTime")`,
        'typicalStayMinutes',
      )
      .where('v."entryTime" >= :from AND v."entryTime" <= :to', { from, to })
      .setParameter('vehicular', VisitType.VEHICULAR)
      .setParameter('pedestrian', VisitType.PEDESTRIAN);
    applyTenantFilter(query, 'v', ctx);
    const row = await query.getRawOne<VisitsRow>();

    const stay = toNullableNumber(row?.typicalStayMinutes);
    return {
      total: Math.trunc(toNumber(row?.total)),
      vehicular: Math.trunc(toNumber(row?.vehicular)),
      pedestrian: Math.trunc(toNumber(row?.pedestrian)),
      typicalStayMinutes: stay === null ? null : Math.round(stay),
    };
  }

  /** Anomalías del Guardián del rango. Público: lo reutiliza Inicio. */
  async alertsSection(
    from: Date,
    to: Date,
    ctx: TenantContext,
  ): Promise<AlertsSectionData> {
    // `anomaly_events.timestamp` es `timestamp` SIN zona (deuda conocida, ver
    // la migración PedestrianPassages): lo escribe `DEFAULT now()` en la zona
    // de la sesión de Postgres. Se interpreta con esa misma zona
    // (`current_setting('TimeZone')`), que es la inversa exacta de cómo se
    // guardó; los extremos del rango se convierten una sola vez, así el
    // índice del condominio sigue sirviendo.
    const query = this.anomaliesRepository
      .createQueryBuilder('an')
      .select('COUNT(*)', 'total')
      .addSelect(`COUNT(*) FILTER (WHERE an.status <> 'open')`, 'reviewed')
      .addSelect(`COUNT(*) FILTER (WHERE an.status = 'open')`, 'open')
      .where(
        `an."timestamp" >= (CAST(:from AS timestamptz) AT TIME ZONE current_setting('TimeZone')) AND an."timestamp" <= (CAST(:to AS timestamptz) AT TIME ZONE current_setting('TimeZone'))`,
        { from, to },
      );
    applyTenantFilter(query, 'an', ctx);
    const row = await query.getRawOne<AlertsRow>();
    return {
      total: Math.trunc(toNumber(row?.total)),
      reviewed: Math.trunc(toNumber(row?.reviewed)),
      open: Math.trunc(toNumber(row?.open)),
    };
  }

  /**
   * Pasos del rango con la MISMA definición de `daily` (ver
   * `pass-definition.ts`): vehiculares (intentos que no son `Duplicado`) +
   * peatonales. `entries`/`exits` cuentan solo los pasos con dirección
   * conocida (la pasada vehicular la guarda en `vehicle_passages`); un paso de
   * dirección desconocida suma al total pero a ninguno de los dos. Todo
   * agregado en SQL.
   */
  async passTotals(
    from: Date,
    to: Date,
    ctx: TenantContext,
  ): Promise<PassTotals> {
    const [vehicleRow, pedestrianRow] = await Promise.all([
      this.attempts(from, to, ctx, true)
        .leftJoin(VehiclePassage, 'vp', 'vp.id = a."passageId"')
        .select('COUNT(*)', 'total')
        .addSelect(`COUNT(*) FILTER (WHERE vp.direction = 'entry')`, 'entries')
        .addSelect(`COUNT(*) FILTER (WHERE vp.direction = 'exit')`, 'exits')
        .getRawOne<PassTotalsRow>(),
      this.passages(from, to, ctx)
        .select('COUNT(*)', 'total')
        .addSelect(`COUNT(*) FILTER (WHERE p.direction = 'entry')`, 'entries')
        .addSelect(`COUNT(*) FILTER (WHERE p.direction = 'exit')`, 'exits')
        .getRawOne<PassTotalsRow>(),
    ]);
    const count = (row: PassTotalsRow | undefined, key: keyof PassTotalsRow) =>
      Math.trunc(toNumber(row?.[key]));
    return {
      total: count(vehicleRow, 'total') + count(pedestrianRow, 'total'),
      entries: count(vehicleRow, 'entries') + count(pedestrianRow, 'entries'),
      exits: count(vehicleRow, 'exits') + count(pedestrianRow, 'exits'),
    };
  }

  /** Pasadas vehiculares denegadas en el rango (mismo universo de pasos). */
  async deniedCount(from: Date, to: Date, ctx: TenantContext): Promise<number> {
    const row = await this.attempts(from, to, ctx, true)
      .select('COUNT(*)', 'count')
      .andWhere('a.decision = :deniedDecision', {
        deniedDecision: DENIED_ACCESS_DECISION,
      })
      .getRawOne<CountRow>();
    return Math.trunc(toNumber(row?.count));
  }

  // ------------------------------------------------------------------ helpers

  /** Pasadas (intentos) del rango y condominio. `withRegistered`: tráfico. */
  private attempts(
    from: Date,
    to: Date,
    ctx: TenantContext,
    withRegistered: boolean,
  ): SelectQueryBuilder<AccessAttempt> {
    const query = applyPassDefinition(
      this.attemptsRepository
        .createQueryBuilder('a')
        .where('a."createdAt" >= :from AND a."createdAt" <= :to', { from, to }),
      'a',
    );
    if (!withRegistered) {
      query.andWhere('a.decision <> :registeredDecision', {
        registeredDecision: REGISTERED_ACCESS_DECISION,
      });
    }
    return applyTenantFilter(query, 'a', ctx);
  }

  /** Pasadas con decisión de acceso y tiempo medido. */
  private measuredAttempts(
    from: Date,
    to: Date,
    ctx: TenantContext,
  ): SelectQueryBuilder<AccessAttempt> {
    return this.attempts(from, to, ctx, false).andWhere(
      'a."responseTimeMs" IS NOT NULL',
    );
  }

  private passages(
    from: Date,
    to: Date,
    ctx: TenantContext,
  ): SelectQueryBuilder<PedestrianPassage> {
    const query = this.passagesRepository
      .createQueryBuilder('p')
      .where('p."crossedAt" >= :from AND p."crossedAt" <= :to', { from, to });
    return applyTenantFilter(query, 'p', ctx);
  }

  private async loadCameras(ctx: TenantContext): Promise<Camera[]> {
    return await this.camerasRepository.find({
      where: scopeWhere({}, ctx),
      select: { id: true, name: true, active: true, mountPath: true },
    });
  }

  private lookupOf(cameras: Camera[]): CameraLookup {
    const byId = new Map<string, Camera>();
    const byMount = new Map<string, Camera>();
    for (const camera of cameras) {
      byId.set(camera.id, camera);
      if (camera.mountPath) byMount.set(camera.mountPath, camera);
    }
    return { byId, byMount };
  }

  /**
   * Cámara de una referencia de detección: id (UUID) o `mountPath`, con el
   * sufijo `_guardia` que a veces manda el worker (misma regla de la ingesta).
   */
  private resolveCamera(
    reference: string | null,
    lookup: CameraLookup,
  ): Camera | null {
    if (!reference) return null;
    if (UUID_PATTERN.test(reference)) {
      return lookup.byId.get(reference) ?? null;
    }
    return lookup.byMount.get(reference.replace('_guardia', '')) ?? null;
  }

  /** Cámara con más pasadas lentas (varias referencias pueden ser la misma). */
  private topCamera(
    rows: CameraRefCountRow[],
    lookup: CameraLookup,
  ): ResponseSectionData['slowestCamera'] {
    const slowByCamera = new Map<string, { camera: Camera; count: number }>();
    for (const row of rows) {
      const camera = this.resolveCamera(row.cameraRef, lookup);
      if (!camera) continue;
      const entry = slowByCamera.get(camera.id) ?? { camera, count: 0 };
      entry.count += Math.trunc(toNumber(row.count));
      slowByCamera.set(camera.id, entry);
    }
    let top: { camera: Camera; count: number } | null = null;
    for (const entry of slowByCamera.values()) {
      if (
        !top ||
        entry.count > top.count ||
        (entry.count === top.count &&
          entry.camera.name.localeCompare(top.camera.name, 'es') < 0)
      ) {
        top = entry;
      }
    }
    return top
      ? { id: top.camera.id, name: top.camera.name, slowCount: top.count }
      : null;
  }

  private settled<T>(
    name: string,
    result: PromiseSettledResult<T>,
  ): MetricsSection<T> {
    if (result.status === 'fulfilled') {
      return { ok: true, data: result.value };
    }
    this.logSectionError(name, result.reason);
    return { ok: false };
  }

  private settledHourly(
    result: PromiseSettledResult<{
      data: HourlyCell[];
      peak: { hourFrom: number; hourTo: number } | null;
    }>,
  ): HourlySection {
    if (result.status === 'fulfilled') {
      return { ok: true, ...result.value };
    }
    this.logSectionError('hourly', result.reason);
    return { ok: false };
  }

  private logSectionError(name: string, reason: unknown): void {
    this.logger.error(
      `Métricas: falló la sección "${name}"`,
      reason instanceof Error ? reason.stack : String(reason),
    );
  }
}
