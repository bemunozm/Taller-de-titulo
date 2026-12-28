import type { Repository, SelectQueryBuilder } from 'typeorm';
import { Camera } from '../../cameras/entities/camera.entity';
import {
  applyTenantFilter,
  scopeWhere,
} from '../../common/tenant/tenant-context.util';
import type { TenantContext } from '../../common/tenant/tenant-context.types';
import type { DaytimeBand } from '../../config/env.validation';
import { AccessAttempt } from '../../detections/entities/access-attempt.entity';
import { PlateDetection } from '../../detections/entities/plate-detection.entity';
import { VehicleCrossing } from '../../detections/entities/vehicle-crossing.entity';
import {
  GATE_RESPONSE_TARGET_MS,
  GATE_RESPONSE_TARGET_RATE,
  GATE_STAGE_KEYS,
  GATE_TOTAL_KEY,
  METRICS_EXPORT_MAX_ROWS,
  METRICS_TIME_ZONE,
  PLATE_READ_TARGET_RATE,
} from './metrics.constants';
import { listZonedDays } from './metrics-time';
import type {
  GateResponseBandStats,
  GateResponseExport,
  GateResponseExportRow,
  GateResponseSectionData,
  GateStageKey,
  GateStageStats,
  MetricsRange,
  PlateReadDailyPoint,
  PlateReadExport,
  PlateReadExportRow,
  PlateReadHourlyCell,
  PlateReadRateSectionData,
  PlateReadTotals,
} from './metrics.types';

type RawNumeric = string | number | null | undefined;

function toNumber(value: RawNumeric): number {
  const parsed =
    typeof value === 'number' ? value : Number.parseFloat(value ?? '');
  return Number.isFinite(parsed) ? parsed : 0;
}

function roundedOrNull(value: RawNumeric): number | null {
  if (value === null || value === undefined) return null;
  const parsed = typeof value === 'number' ? value : Number.parseFloat(value);
  return Number.isFinite(parsed) ? Math.round(parsed) : null;
}

/** % con 1 decimal, o `null` si el total es 0. */
export function ratePct(part: number, total: number): number | null {
  return total > 0 ? Math.round((part / total) * 1000) / 10 : null;
}

function isoOf(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** El instante `column` cae en la franja diurna (hora de Chile, inicio inclusivo, fin exclusivo). */
const sqlIsDaytime = (column: string): string => {
  const minuteOfDay = `(EXTRACT(HOUR FROM ${column} AT TIME ZONE :tz) * 60 + EXTRACT(MINUTE FROM ${column} AT TIME ZONE :tz))`;
  return `(${minuteOfDay} >= :dayStart AND ${minuteOfDay} < :dayEnd)`;
};
/** Franja del cruce (`c` = vehicle_crossings). */
const SQL_IS_DAYTIME = sqlIsDaytime('c."crossedAt"');
/** Franja de la apertura (`a` = access_attempts). */
const SQL_OPENED_DAYTIME = sqlIsDaytime('a."openConfirmedAt"');
const SQL_IS_READ = `c."readBy" <> 'none'`;
/** Referencia (id o mountPath) de la cámara que LEYÓ la patente de un cruce leído. */
const SQL_READER_REF = `CASE WHEN c."readBy" = 'self' THEN c."cameraId"::text ELSE (SELECT d."cameraId" FROM "plate_detections" d WHERE d."passageId" = c."passageId" ORDER BY d."createdAt" ASC, d."id" ASC LIMIT 1) END`;

/**
 * Intento de apertura AUTOMÁTICA confirmada (alias `a` = access_attempts):
 * `Permitido` sin respuesta humana y con el `relay_pulsed` del ESP32.
 */
const SQL_AUTO_CONFIRMED = `(a.decision = 'Permitido' AND a."respondedAt" IS NULL AND a."openConfirmedAt" IS NOT NULL)`;
/** Cadena de instantes completa y monótona (ver contracts/metrics-lpr.json -> gateResponse). */
const SQL_CHAIN_VALID = `(a."vehicleFirstSeenAt" IS NOT NULL AND a."firstPlateReadAt" IS NOT NULL AND a."emittedAt" IS NOT NULL AND a."decidedAt" IS NOT NULL AND a."openOrderedAt" IS NOT NULL AND a."vehicleFirstSeenAt" <= a."firstPlateReadAt" AND a."firstPlateReadAt" <= a."emittedAt" AND a."emittedAt" <= a."decidedAt" AND a."decidedAt" <= a."openOrderedAt" AND a."openOrderedAt" <= a."openConfirmedAt")`;

const ms = (later: string, earlier: string): string =>
  `(EXTRACT(EPOCH FROM (a."${later}" - a."${earlier}")) * 1000)`;

const STAGE_SQL: Record<GateStageKey, string> = {
  appear_to_first_read: ms('firstPlateReadAt', 'vehicleFirstSeenAt'),
  first_read_to_emit: ms('emittedAt', 'firstPlateReadAt'),
  emit_to_decision: ms('decidedAt', 'emittedAt'),
  decision_to_order: ms('openOrderedAt', 'decidedAt'),
  order_to_confirm: ms('openConfirmedAt', 'openOrderedAt'),
};
const TOTAL_SQL = ms('openConfirmedAt', 'vehicleFirstSeenAt');
/** La misma apertura, medida desde que el vehículo cruza la línea de la cámara. */
const SINCE_CROSSING_SQL = ms('openConfirmedAt', 'crossedAt');
/** Cruce utilizable: cadena válida y `vehicleFirstSeenAt <= crossedAt <= emittedAt`. */
const SQL_CROSSING_VALID = `(${SQL_CHAIN_VALID} AND a."crossedAt" IS NOT NULL AND a."vehicleFirstSeenAt" <= a."crossedAt" AND a."crossedAt" <= a."emittedAt")`;

/** Las dos mediciones de la apertura: prefijo de sus columnas, expresión y filas que entran. */
const GATE_MEASURES = [
  { prefix: 'appear', expression: TOTAL_SQL, valid: SQL_CHAIN_VALID },
  {
    prefix: 'crossing',
    expression: SINCE_CROSSING_SQL,
    valid: SQL_CROSSING_VALID,
  },
] as const;

interface TotalsRow {
  crossings: RawNumeric;
  read: RawNumeric;
  bySelf: RawNumeric;
  byOther: RawNumeric;
  dayCrossings: RawNumeric;
  dayRead: RawNumeric;
}

interface DailyRow {
  day: string;
  crossings: RawNumeric;
  read: RawNumeric;
  dayCrossings: RawNumeric;
  dayRead: RawNumeric;
}

interface HourlyRow {
  weekday: RawNumeric;
  hour: RawNumeric;
  crossings: RawNumeric;
  read: RawNumeric;
}

interface ReaderRow {
  readerRef: string | null;
  count: RawNumeric;
}

interface CrossingExportRow {
  crossingId: string;
  crossedAt: Date | string;
  cameraId: string;
  direction: 'entry' | 'exit';
  readBy: 'self' | 'other_camera' | 'none';
  readerRef: string | null;
  daytime: boolean;
}

type GateStatsRow = Record<string, RawNumeric>;

interface GateExportRaw {
  attemptId: string;
  cameraRef: string | null;
  vehicleFirstSeenAt: Date | string;
  openConfirmedAt: Date | string;
  totalMs: RawNumeric;
  appear_to_first_read: RawNumeric;
  first_read_to_emit: RawNumeric;
  emit_to_decision: RawNumeric;
  decision_to_order: RawNumeric;
  order_to_confirm: RawNumeric;
  crossedAt: Date | string | null;
  crossingToConfirmMs: RawNumeric;
}

interface CountRow {
  count: RawNumeric;
}

interface CameraLookup {
  byId: Map<string, Camera>;
  byMount: Map<string, Camera>;
}

/**
 * Las dos métricas LPR de la tesis (`contracts/metrics-lpr.json`):
 *  - `plateReadRate`: vehículos contados (`vehicle_crossings` con
 *    `counted = true`) y cuántos tuvieron la patente leída; diurno vs nocturno
 *    con la franja `METRICS_DAYTIME_*` en hora de Chile.
 *  - `gateResponse`: tiempo de la aparición del vehículo a la confirmación del
 *    relé, con desglose por tramos; además la misma apertura medida desde el
 *    cruce de la línea, ambas con día/noche. Solo aperturas AUTOMÁTICAS por
 *    patente.
 * Todo el SQL es agregado (nada de filas en memoria salvo la exportación,
 * acotada) y con el filtro de condominio del actor.
 */
export class LprMetrics {
  constructor(
    private readonly attempts: Repository<AccessAttempt>,
    private readonly crossings: Repository<VehicleCrossing>,
    private readonly cameras: Repository<Camera>,
    private readonly band: DaytimeBand,
  ) {}

  // -------------------------------------------------------- lectura de patentes

  async plateReadRate(
    from: Date,
    to: Date,
    ctx: TenantContext,
  ): Promise<PlateReadRateSectionData> {
    const cameras = await this.loadCameras(ctx);
    const lookup = this.lookupOf(cameras);

    const [totalsRow, dailyRows, hourlyRows, readerRows] = await Promise.all([
      this.counted(from, to, ctx)
        .select('COUNT(*)', 'crossings')
        .addSelect(`COUNT(*) FILTER (WHERE ${SQL_IS_READ})`, 'read')
        .addSelect(`COUNT(*) FILTER (WHERE c."readBy" = 'self')`, 'bySelf')
        .addSelect(
          `COUNT(*) FILTER (WHERE c."readBy" = 'other_camera')`,
          'byOther',
        )
        .addSelect(`COUNT(*) FILTER (WHERE ${SQL_IS_DAYTIME})`, 'dayCrossings')
        .addSelect(
          `COUNT(*) FILTER (WHERE ${SQL_IS_DAYTIME} AND ${SQL_IS_READ})`,
          'dayRead',
        )
        .getRawOne<TotalsRow>(),
      this.counted(from, to, ctx)
        .select(`TO_CHAR(c."crossedAt" AT TIME ZONE :tz, 'YYYY-MM-DD')`, 'day')
        .addSelect('COUNT(*)', 'crossings')
        .addSelect(`COUNT(*) FILTER (WHERE ${SQL_IS_READ})`, 'read')
        .addSelect(`COUNT(*) FILTER (WHERE ${SQL_IS_DAYTIME})`, 'dayCrossings')
        .addSelect(
          `COUNT(*) FILTER (WHERE ${SQL_IS_DAYTIME} AND ${SQL_IS_READ})`,
          'dayRead',
        )
        .groupBy('day')
        .getRawMany<DailyRow>(),
      this.counted(from, to, ctx)
        .select(
          'EXTRACT(ISODOW FROM c."crossedAt" AT TIME ZONE :tz)',
          'weekday',
        )
        .addSelect('EXTRACT(HOUR FROM c."crossedAt" AT TIME ZONE :tz)', 'hour')
        .addSelect('COUNT(*)', 'crossings')
        .addSelect(`COUNT(*) FILTER (WHERE ${SQL_IS_READ})`, 'read')
        .groupBy('weekday')
        .addGroupBy('hour')
        .getRawMany<HourlyRow>(),
      this.counted(from, to, ctx)
        .select(SQL_READER_REF, 'readerRef')
        .addSelect('COUNT(*)', 'count')
        .andWhere(SQL_IS_READ)
        .groupBy('"readerRef"')
        .getRawMany<ReaderRow>(),
    ]);

    const crossings = Math.trunc(toNumber(totalsRow?.crossings));
    const read = Math.trunc(toNumber(totalsRow?.read));
    const dayCrossings = Math.trunc(toNumber(totalsRow?.dayCrossings));
    const dayRead = Math.trunc(toNumber(totalsRow?.dayRead));
    const totals = (all: number, ok: number): PlateReadTotals => ({
      crossings: all,
      read: ok,
      unread: all - ok,
      readRate: ratePct(ok, all),
    });
    const daytimeRate = ratePct(dayRead, dayCrossings);

    const days = new Map<string, PlateReadDailyPoint>(
      listZonedDays(from, to).map((date) => [
        date,
        {
          date,
          crossings: 0,
          read: 0,
          readRate: null,
          daytimeCrossings: 0,
          daytimeRead: 0,
          daytimeReadRate: null,
        },
      ]),
    );
    for (const row of dailyRows) {
      const point = days.get(row.day);
      if (!point) continue;
      point.crossings = Math.trunc(toNumber(row.crossings));
      point.read = Math.trunc(toNumber(row.read));
      point.readRate = ratePct(point.read, point.crossings);
      point.daytimeCrossings = Math.trunc(toNumber(row.dayCrossings));
      point.daytimeRead = Math.trunc(toNumber(row.dayRead));
      point.daytimeReadRate = ratePct(
        point.daytimeRead,
        point.daytimeCrossings,
      );
    }

    const grid = new Map<number, { crossings: number; read: number }>();
    for (const row of hourlyRows) {
      const weekday = Math.trunc(toNumber(row.weekday));
      const hour = Math.trunc(toNumber(row.hour));
      if (weekday < 1 || weekday > 7 || hour < 0 || hour > 23) continue;
      grid.set(weekday * 100 + hour, {
        crossings: Math.trunc(toNumber(row.crossings)),
        read: Math.trunc(toNumber(row.read)),
      });
    }
    const hourly: PlateReadHourlyCell[] = [];
    for (let weekday = 1; weekday <= 7; weekday += 1) {
      for (let hour = 0; hour < 24; hour += 1) {
        const cell = grid.get(weekday * 100 + hour);
        hourly.push({
          weekday,
          hour,
          crossings: cell?.crossings ?? 0,
          read: cell?.read ?? 0,
        });
      }
    }

    const byReader = new Map<string, { camera: Camera; read: number }>();
    for (const row of readerRows) {
      const camera = this.resolveCamera(row.readerRef, lookup);
      if (!camera) continue;
      const entry = byReader.get(camera.id) ?? { camera, read: 0 };
      entry.read += Math.trunc(toNumber(row.count));
      byReader.set(camera.id, entry);
    }

    return {
      targetRate: PLATE_READ_TARGET_RATE,
      band: {
        start: this.band.start,
        end: this.band.end,
        startMinutes: this.band.startMinutes,
        endMinutes: this.band.endMinutes,
        timezone: METRICS_TIME_ZONE,
      },
      countingCameras: cameras
        .filter((camera) => camera.lprSettings?.countsTraffic === true)
        .map((camera) => ({ id: camera.id, name: camera.name }))
        .sort((a, b) => a.name.localeCompare(b.name, 'es')),
      totals: {
        ...totals(crossings, read),
        bySelf: Math.trunc(toNumber(totalsRow?.bySelf)),
        byOtherCamera: Math.trunc(toNumber(totalsRow?.byOther)),
      },
      daytime: {
        ...totals(dayCrossings, dayRead),
        meetsTarget:
          daytimeRate === null ? null : daytimeRate >= PLATE_READ_TARGET_RATE,
      },
      nighttime: totals(crossings - dayCrossings, read - dayRead),
      daily: [...days.values()],
      hourly,
      byReadingCamera: [...byReader.values()]
        .map(({ camera, read: count }) => ({
          id: camera.id,
          name: camera.name,
          read: count,
        }))
        .sort((a, b) => b.read - a.read || a.name.localeCompare(b.name, 'es')),
    };
  }

  /** Detalle exportable de los cruces contados (sin patente en ninguna forma). */
  async plateReadExport(
    from: Date,
    to: Date,
    ctx: TenantContext,
  ): Promise<PlateReadExport> {
    const cameras = await this.loadCameras(ctx);
    const lookup = this.lookupOf(cameras);
    const [rawRows, totalRow] = await Promise.all([
      this.counted(from, to, ctx)
        .select('c.id', 'crossingId')
        .addSelect('c."crossedAt"', 'crossedAt')
        .addSelect('c."cameraId"', 'cameraId')
        .addSelect('c.direction', 'direction')
        .addSelect('c."readBy"', 'readBy')
        .addSelect(
          `CASE WHEN ${SQL_IS_READ} THEN ${SQL_READER_REF} ELSE NULL END`,
          'readerRef',
        )
        .addSelect(SQL_IS_DAYTIME, 'daytime')
        .orderBy('c."crossedAt"', 'DESC')
        .addOrderBy('c.id', 'ASC')
        .limit(METRICS_EXPORT_MAX_ROWS)
        .getRawMany<CrossingExportRow>(),
      this.counted(from, to, ctx)
        .select('COUNT(*)', 'count')
        .getRawOne<CountRow>(),
    ]);
    const rows: PlateReadExportRow[] = rawRows.map((row) => {
      const camera = lookup.byId.get(row.cameraId) ?? null;
      const reader = this.resolveCamera(row.readerRef, lookup);
      return {
        crossingId: row.crossingId,
        crossedAt: isoOf(row.crossedAt),
        cameraId: camera?.id ?? null,
        cameraName: camera?.name ?? null,
        direction: row.direction,
        readBy: row.readBy,
        readingCameraId: reader?.id ?? null,
        readingCameraName: reader?.name ?? null,
        daytime: row.daytime === true,
      };
    });
    const total = Math.trunc(toNumber(totalRow?.count));
    return {
      range: this.rangeOf(from, to),
      rows,
      total,
      truncated: total > rows.length,
    };
  }

  // ------------------------------------------------- respuesta de apertura

  async gateResponse(
    from: Date,
    to: Date,
    ctx: TenantContext,
  ): Promise<GateResponseSectionData> {
    const query = this.autoConfirmed(from, to, ctx)
      .select('COUNT(*)', 'opened')
      .addSelect(`COUNT(*) FILTER (WHERE ${SQL_CHAIN_VALID})`, 'n')
      .addSelect(
        `COUNT(*) FILTER (WHERE ${SQL_CHAIN_VALID} AND ${TOTAL_SQL} <= :targetMs)`,
        'withinTarget',
      );
    const sets: Array<[string, string]> = [
      ...GATE_STAGE_KEYS.map((key): [string, string] => [key, STAGE_SQL[key]]),
      [GATE_TOTAL_KEY, TOTAL_SQL],
    ];
    for (const [key, expression] of sets) {
      query
        .addSelect(
          `PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY ${expression}) FILTER (WHERE ${SQL_CHAIN_VALID})`,
          `${key}_median`,
        )
        .addSelect(
          `PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY ${expression}) FILTER (WHERE ${SQL_CHAIN_VALID})`,
          `${key}_p95`,
        )
        .addSelect(
          `AVG(${expression}) FILTER (WHERE ${SQL_CHAIN_VALID})`,
          `${key}_avg`,
        );
    }
    query
      .addSelect(`COUNT(*) FILTER (WHERE ${SQL_CROSSING_VALID})`, 'crossing_n')
      .addSelect(
        `PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY ${SINCE_CROSSING_SQL}) FILTER (WHERE ${SQL_CROSSING_VALID})`,
        'crossing_median',
      )
      .addSelect(
        `PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY ${SINCE_CROSSING_SQL}) FILTER (WHERE ${SQL_CROSSING_VALID})`,
        'crossing_p95',
      )
      .addSelect(
        `AVG(${SINCE_CROSSING_SQL}) FILTER (WHERE ${SQL_CROSSING_VALID})`,
        'crossing_avg',
      )
      .addSelect(
        `COUNT(*) FILTER (WHERE ${SQL_CROSSING_VALID} AND ${SINCE_CROSSING_SQL} <= :targetMs)`,
        'crossing_withinTarget',
      );
    for (const { prefix, expression, valid } of GATE_MEASURES) {
      const day = `${valid} AND ${SQL_OPENED_DAYTIME}`;
      const night = `${valid} AND NOT ${SQL_OPENED_DAYTIME}`;
      query
        .addSelect(`COUNT(*) FILTER (WHERE ${day})`, `${prefix}_day_n`)
        .addSelect(
          `COUNT(*) FILTER (WHERE ${day} AND ${expression} <= :targetMs)`,
          `${prefix}_day_withinTarget`,
        )
        .addSelect(
          `PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY ${expression}) FILTER (WHERE ${day})`,
          `${prefix}_day_median`,
        )
        .addSelect(
          `PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY ${expression}) FILTER (WHERE ${night})`,
          `${prefix}_night_median`,
        );
    }
    const row = await query
      .setParameter('targetMs', GATE_RESPONSE_TARGET_MS)
      .getRawOne<GateStatsRow>();

    const opened = Math.trunc(toNumber(row?.opened));
    const n = Math.trunc(toNumber(row?.n));
    const withinTarget = Math.trunc(toNumber(row?.withinTarget));
    const stat = <K extends GateStageKey | typeof GATE_TOTAL_KEY>(
      key: K,
    ): GateStageStats & { key: K } => ({
      key,
      medianMs: n > 0 ? roundedOrNull(row?.[`${key}_median`]) : null,
      p95Ms: n > 0 ? roundedOrNull(row?.[`${key}_p95`]) : null,
      averageMs: n > 0 ? roundedOrNull(row?.[`${key}_avg`]) : null,
    });
    const total = stat(GATE_TOTAL_KEY);
    const band = (
      count: number,
      ok: number,
      median: RawNumeric,
    ): GateResponseBandStats => ({
      n: count,
      medianMs: count > 0 ? roundedOrNull(median) : null,
      withinTarget: ok,
      withinTargetPct: ratePct(ok, count),
    });
    /** Día según la BD; la noche es el resto, así siempre suman el total. */
    const split = (prefix: string, count: number, ok: number) => {
      const dayN = Math.trunc(toNumber(row?.[`${prefix}_day_n`]));
      const dayOk = Math.trunc(toNumber(row?.[`${prefix}_day_withinTarget`]));
      return {
        daytime: band(dayN, dayOk, row?.[`${prefix}_day_median`]),
        nighttime: band(
          count - dayN,
          ok - dayOk,
          row?.[`${prefix}_night_median`],
        ),
      };
    };
    const crossingN = Math.trunc(toNumber(row?.crossing_n));
    const crossingOk = Math.trunc(toNumber(row?.crossing_withinTarget));
    const crossingStat = (value: RawNumeric): number | null =>
      crossingN > 0 ? roundedOrNull(value) : null;
    return {
      n,
      medianMs: total.medianMs,
      p95Ms: total.p95Ms,
      averageMs: total.averageMs,
      withinTarget,
      withinTargetPct: ratePct(withinTarget, n),
      targetMs: GATE_RESPONSE_TARGET_MS,
      targetRate: GATE_RESPONSE_TARGET_RATE,
      excluded: opened - n,
      stages: GATE_STAGE_KEYS.map((key) => stat(key)),
      total,
      ...split('appear', n, withinTarget),
      sinceCrossing: {
        n: crossingN,
        medianMs: crossingStat(row?.crossing_median),
        p95Ms: crossingStat(row?.crossing_p95),
        averageMs: crossingStat(row?.crossing_avg),
        withinTarget: crossingOk,
        withinTargetPct: ratePct(crossingOk, crossingN),
        withoutCrossing: n - crossingN,
        ...split('crossing', crossingN, crossingOk),
      },
    };
  }

  /** Detalle exportable de las aperturas medidas (patente enmascarada). */
  async gateResponseExport(
    from: Date,
    to: Date,
    ctx: TenantContext,
  ): Promise<GateResponseExport> {
    const cameras = await this.loadCameras(ctx);
    const lookup = this.lookupOf(cameras);
    const measured = () =>
      this.autoConfirmed(from, to, ctx).andWhere(SQL_CHAIN_VALID);
    const query = measured()
      .leftJoin(PlateDetection, 'd', 'd.id = a."detectionId"')
      .select('a.id', 'attemptId')
      .addSelect(`COALESCE(a."requestedByCameraId", d."cameraId")`, 'cameraRef')
      .addSelect('a."vehicleFirstSeenAt"', 'vehicleFirstSeenAt')
      .addSelect('a."openConfirmedAt"', 'openConfirmedAt')
      .addSelect(TOTAL_SQL, 'totalMs')
      .addSelect(
        `CASE WHEN ${SQL_CROSSING_VALID} THEN a."crossedAt" END`,
        'crossedAt',
      )
      .addSelect(
        `CASE WHEN ${SQL_CROSSING_VALID} THEN ${SINCE_CROSSING_SQL} END`,
        'crossingToConfirmMs',
      );
    for (const key of GATE_STAGE_KEYS) {
      query.addSelect(STAGE_SQL[key], key);
    }
    const [rawRows, totalRow] = await Promise.all([
      query
        .setParameter('targetMs', GATE_RESPONSE_TARGET_MS)
        .orderBy('a."openConfirmedAt"', 'DESC')
        .addOrderBy('a.id', 'ASC')
        .limit(METRICS_EXPORT_MAX_ROWS)
        .getRawMany<GateExportRaw>(),
      measured().select('COUNT(*)', 'count').getRawOne<CountRow>(),
    ]);
    const rows: GateResponseExportRow[] = rawRows.map((raw) => {
      const camera = this.resolveCamera(raw.cameraRef, lookup);
      const totalMs = Math.round(toNumber(raw.totalMs));
      const crossingToConfirmMs = roundedOrNull(raw.crossingToConfirmMs);
      return {
        attemptId: raw.attemptId,
        cameraId: camera?.id ?? null,
        cameraName: camera?.name ?? null,
        vehicleFirstSeenAt: isoOf(raw.vehicleFirstSeenAt),
        openConfirmedAt: isoOf(raw.openConfirmedAt),
        totalMs,
        appearToFirstReadMs: Math.round(toNumber(raw.appear_to_first_read)),
        firstReadToEmitMs: Math.round(toNumber(raw.first_read_to_emit)),
        emitToDecisionMs: Math.round(toNumber(raw.emit_to_decision)),
        decisionToOrderMs: Math.round(toNumber(raw.decision_to_order)),
        orderToConfirmMs: Math.round(toNumber(raw.order_to_confirm)),
        withinTarget: totalMs <= GATE_RESPONSE_TARGET_MS,
        crossedAt: raw.crossedAt ? isoOf(raw.crossedAt) : null,
        crossingToConfirmMs,
        withinTargetSinceCrossing:
          crossingToConfirmMs === null
            ? null
            : crossingToConfirmMs <= GATE_RESPONSE_TARGET_MS,
      };
    });
    const total = Math.trunc(toNumber(totalRow?.count));
    return {
      range: this.rangeOf(from, to),
      rows,
      total,
      truncated: total > rows.length,
    };
  }

  // ------------------------------------------------------------------ helpers

  /** Cruces CONTADOS del rango y condominio (con los parámetros de zona y franja). */
  private counted(
    from: Date,
    to: Date,
    ctx: TenantContext,
  ): SelectQueryBuilder<VehicleCrossing> {
    const query = this.crossings
      .createQueryBuilder('c')
      .where('c."crossedAt" >= :from AND c."crossedAt" <= :to', { from, to })
      .andWhere('c.counted = true')
      .setParameter('tz', METRICS_TIME_ZONE)
      .setParameter('dayStart', this.band.startMinutes)
      .setParameter('dayEnd', this.band.endMinutes);
    return applyTenantFilter(query, 'c', ctx);
  }

  /**
   * Aperturas automáticas confirmadas por el ESP32 con `openConfirmedAt` en el
   * rango (con los parámetros de zona y franja).
   */
  private autoConfirmed(
    from: Date,
    to: Date,
    ctx: TenantContext,
  ): SelectQueryBuilder<AccessAttempt> {
    const query = this.attempts
      .createQueryBuilder('a')
      .where('a."openConfirmedAt" >= :from AND a."openConfirmedAt" <= :to', {
        from,
        to,
      })
      .andWhere(SQL_AUTO_CONFIRMED)
      .setParameter('tz', METRICS_TIME_ZONE)
      .setParameter('dayStart', this.band.startMinutes)
      .setParameter('dayEnd', this.band.endMinutes);
    return applyTenantFilter(query, 'a', ctx);
  }

  private rangeOf(from: Date, to: Date): MetricsRange {
    return {
      from: from.toISOString(),
      to: to.toISOString(),
      timezone: METRICS_TIME_ZONE,
    };
  }

  private async loadCameras(ctx: TenantContext): Promise<Camera[]> {
    return await this.cameras.find({
      where: scopeWhere({}, ctx),
      select: {
        id: true,
        name: true,
        active: true,
        mountPath: true,
        lprSettings: true,
      },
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

  /** Cámara de una referencia: id (UUID) o `mountPath` (con o sin `_guardia`). */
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
}
