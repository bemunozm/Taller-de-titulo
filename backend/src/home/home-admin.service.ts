import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';
import { AnomalyEvent } from '../anomalies/entities/anomaly-event.entity';
import { AuditService, type AuditLogView } from '../audit/audit.service';
import { doorLabelFor } from '../audit/entity-label';
import { CameraStatusService } from '../cameras/camera-status.service';
import { Camera } from '../cameras/entities/camera.entity';
import {
  hasActorPermission,
  type TenantActor,
} from '../common/tenant/tenant-actor';
import type { TenantContext } from '../common/tenant/tenant-context.types';
import {
  applyTenantFilter,
  scopeWhere,
} from '../common/tenant/tenant-context.util';
import { DashboardMetricsService } from '../dashboard/metrics/metrics.service';
import { ConciergeSession } from '../digital-concierge/entities/concierge-session.entity';
import { errorMessage } from '../common/utils/error-message.util';
import { PENDING_ACCESS_DECISION } from './home.constants';
import { AccessAttempt } from '../detections/entities/access-attempt.entity';
import { PlateDetection } from '../detections/entities/plate-detection.entity';
import { FamiliesService } from '../families/families.service';
import { GateSafetyService } from '../gate-safety/gate-safety.service';
import { AccessPointStatusService } from '../hub/access-point-status.service';
import { UnitsService } from '../units/units.service';
import { UsersQueryService } from '../users/users-query.service';
import { Vehicle } from '../vehicles/entities/vehicle.entity';
import { Visit, VisitStatus } from '../visits/entities/visit.entity';
import {
  ACCOUNT_ACTIVATION_GRACE_DAYS,
  ATTENTION_ITEMS_PER_KIND,
  buildAttention,
  camerasNeedingNames,
  type AwaitingVisitRow,
  type PendingAttemptRow,
} from './home-attention';
import { HomeResidentService } from './home-resident.service';
import { shared, toSection } from './home-section';
import { buildSystemStatus, type SystemInputs } from './home-system';
import { dayBoundsOf, type DayBounds } from './home-time';
import type {
  AdminHomeResponse,
  Community,
  DayCount,
  GateNow,
  SystemStatus,
  TodayFigures,
} from './home.types';

const DAY_MS = 24 * 60 * 60 * 1000;
const CHANGES_LIMIT = 6;
/**
 * "Esperada hoy": visita pendiente o lista para reingresar cuyo `validFrom`
 * cae entre ahora y el fin del día local (un pase de varios días que ya está
 * vigente desde ayer NO cuenta). Única definición de `expectedLaterToday` y de
 * `nextArrival`. Parámetros: `pending`, `ready`, `now`, `tomorrow`.
 */
const EXPECTED_TODAY_SQL = `v.status IN (:pending, :ready) AND v."validFrom" >= :now AND v."validFrom" < :tomorrow`;
const AUDIT_READ_PERMISSION = 'audit.read';
const DETECTIONS_READ_PERMISSION = 'detections.read';
const VISITS_READ_PERMISSION = 'visits.read';

interface VisitCounts {
  insideNow: number;
  awaitingResponse: number;
  expectedLaterToday: number;
}

interface RawRow {
  [column: string]: string | number | Date | null;
}

function toInt(value: string | number | Date | null | undefined): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : 0;
}

function toDate(value: string | number | Date | null | undefined): Date | null {
  if (value === null || value === undefined) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Resumen de Inicio para quien administra (`GET /home/admin`). Cada sección
 * se calcula por separado (`Promise.allSettled`) y viaja como
 * `{ ok: true, data }` o `{ ok: false }`: una fuente caída se registra y no
 * tumba la respuesta ni se disfraza de cero.
 *
 * Todo está acotado al condominio del actor. Reutiliza los servicios
 * existentes (métricas, estado de cámaras, módulos, auditoría, conteos de
 * unidades, familias y cuentas) en vez de repetir sus consultas; lo que se
 * calcula acá son conteos agregados (nada de listas completas) y siempre en
 * una cantidad fija de consultas, sin N+1.
 */
@Injectable()
export class HomeAdminService {
  private readonly logger = new Logger(HomeAdminService.name);
  /** Cuándo arrancó este proceso: el estado de los módulos vive en memoria. */
  readonly processStartedAt = new Date(Date.now() - process.uptime() * 1000);

  constructor(
    private readonly metrics: DashboardMetricsService,
    private readonly cameraStatus: CameraStatusService,
    private readonly accessPoints: AccessPointStatusService,
    private readonly gateSafety: GateSafetyService,
    private readonly audit: AuditService,
    private readonly units: UnitsService,
    private readonly families: FamiliesService,
    private readonly usersQuery: UsersQueryService,
    private readonly residents: HomeResidentService,
    @InjectRepository(Visit) private readonly visits: Repository<Visit>,
    @InjectRepository(Vehicle) private readonly vehicles: Repository<Vehicle>,
    @InjectRepository(Camera) private readonly cameras: Repository<Camera>,
    @InjectRepository(AccessAttempt)
    private readonly attempts: Repository<AccessAttempt>,
    @InjectRepository(AnomalyEvent)
    private readonly anomalies: Repository<AnomalyEvent>,
    @InjectRepository(ConciergeSession)
    private readonly sessions: Repository<ConciergeSession>,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  async getSummary(
    actor: TenantActor,
    now: Date = new Date(),
  ): Promise<AdminHomeResponse> {
    const ctx: TenantContext = {
      organizationId: actor.organizationId,
      isSuperAdmin: actor.isSuperAdmin,
    };
    const bounds = dayBoundsOf(now);
    const canReadAudit = hasActorPermission(actor, AUDIT_READ_PERMISSION);
    const canSeeVisitors = hasActorPermission(actor, VISITS_READ_PERMISSION);

    // Fuentes compartidas entre secciones: se consultan una sola vez.
    const system = shared(this.loadSystemInputs(ctx));
    const visitCounts = shared(this.loadVisitCounts(ctx, now, bounds));
    const units = shared(this.units.countByStatus(ctx, null));
    const families = shared(this.families.countByStatus(ctx, null));
    const accounts = shared(
      this.usersQuery.countAccountsOf(
        ctx,
        new Date(now.getTime() - ACCOUNT_ACTIVATION_GRACE_DAYS * DAY_MS),
      ),
    );

    const householdContext = shared(
      actor.familyId
        ? this.residents.loadHousehold(actor)
        : Promise.resolve(null),
    );

    const [
      attention,
      today,
      week,
      systemSection,
      gate,
      community,
      changes,
      household,
      householdVehicles,
    ] = await Promise.allSettled([
      this.attention(actor, ctx, now, { system, units, families, accounts }),
      this.today(ctx, now, bounds, visitCounts),
      this.week(ctx, now, bounds),
      system.then((inputs) => buildSystemStatus(inputs) satisfies SystemStatus),
      this.gate(ctx, now, bounds, visitCounts, canSeeVisitors),
      this.community(ctx, bounds, { units, families, accounts }),
      canReadAudit ? this.changes(ctx) : Promise.resolve(null),
      householdContext.then((context) => context?.household ?? null),
      householdContext.then((context) =>
        context ? this.residents.vehiclesOf(context) : null,
      ),
    ]);

    const response: AdminHomeResponse = {
      generatedAt: now.toISOString(),
      condominiumName: await this.condominiumName(ctx),
      attention: toSection(this.logger, 'attention', attention),
      today: toSection(this.logger, 'today', today),
      week: toSection(this.logger, 'week', week),
      system: toSection(this.logger, 'system', systemSection),
      gate: toSection(this.logger, 'gate', gate),
      community: toSection(this.logger, 'community', community),
    };
    if (canReadAudit) {
      response.changes = toSection(
        this.logger,
        'changes',
        changes as PromiseSettledResult<AuditLogView[]>,
      );
    }
    if (actor.familyId) {
      const card = toSection(this.logger, 'household', household);
      // Sin tarjeta (la familia ya no existe en su condominio): no se envía.
      if (!card.ok || card.data !== null) {
        response.household = card as AdminHomeResponse['household'];
        response.householdVehicles = toSection(
          this.logger,
          'householdVehicles',
          householdVehicles,
        ) as AdminHomeResponse['householdVehicles'];
      }
    }
    return response;
  }

  // ------------------------------------------------------------------ fuentes

  /** Nombre del condominio activo; `null` sin condominio (super-admin) o si no se pudo leer. */
  private async condominiumName(ctx: TenantContext): Promise<string | null> {
    if (!ctx.organizationId) return null;
    try {
      const rows = await this.dataSource.query<Array<{ name: string }>>(
        'SELECT name FROM organization WHERE id = $1 LIMIT 1',
        [ctx.organizationId],
      );
      return rows[0]?.name ?? null;
    } catch (error) {
      this.logger.error(
        `Inicio: no se pudo leer el nombre del condominio: ${errorMessage(error)}`,
      );
      return null;
    }
  }

  private async loadSystemInputs(ctx: TenantContext): Promise<SystemInputs> {
    const [status, accessPoints, passage, intercom, lastCallAt] =
      await Promise.all([
        this.cameraStatus.getStatus(ctx),
        this.accessPoints.listAccessPoints(ctx),
        ctx.organizationId
          ? this.gateSafety.status(ctx.organizationId)
          : Promise.resolve('not-configured' as const),
        this.accessPoints.getIntercom(ctx),
        this.lastIntercomCall(ctx),
      ]);
    return { status, accessPoints, passage, intercom, lastCallAt };
  }

  private async lastIntercomCall(ctx: TenantContext): Promise<Date | null> {
    const query = this.sessions
      .createQueryBuilder('s')
      .select('MAX(COALESCE(s."startTime", s."createdAt"))', 'lastCallAt');
    applyTenantFilter(query, 's', ctx);
    const row = await query.getRawOne<RawRow>();
    return toDate(row?.lastCallAt);
  }

  /** Visitas dentro, esperando respuesta y por llegar hoy: un solo conteo agregado. */
  private async loadVisitCounts(
    ctx: TenantContext,
    now: Date,
    bounds: DayBounds,
  ): Promise<VisitCounts> {
    const query = this.visits
      .createQueryBuilder('v')
      .select(`COUNT(*) FILTER (WHERE v.status = :active)`, 'insideNow')
      .addSelect(`COUNT(*) FILTER (WHERE v.status = :awaiting)`, 'awaiting')
      .addSelect(`COUNT(*) FILTER (WHERE ${EXPECTED_TODAY_SQL})`, 'expected')
      .where('v.status IN (:active, :awaiting, :pending, :ready)')
      .setParameters({
        active: VisitStatus.ACTIVE,
        awaiting: VisitStatus.AWAITING_APPROVAL,
        pending: VisitStatus.PENDING,
        ready: VisitStatus.READY_FOR_REENTRY,
        now,
        tomorrow: bounds.tomorrowStart,
      });
    applyTenantFilter(query, 'v', ctx);
    const row = await query.getRawOne<RawRow>();
    return {
      insideNow: toInt(row?.insideNow),
      awaitingResponse: toInt(row?.awaiting),
      expectedLaterToday: toInt(row?.expected),
    };
  }

  // ---------------------------------------------------------------- secciones

  private async today(
    ctx: TenantContext,
    now: Date,
    bounds: DayBounds,
    visitCounts: Promise<VisitCounts>,
  ): Promise<TodayFigures> {
    const [
      passes,
      passesYesterday,
      denied,
      deniedYesterday,
      visitsToday,
      visitsWeek,
      counts,
      manual,
      hourly,
      anomalies,
    ] = await Promise.all([
      this.metrics.passTotals(bounds.todayStart, now, ctx),
      this.metrics.passTotals(
        bounds.yesterdayStart,
        bounds.yesterdaySameTime,
        ctx,
      ),
      this.metrics.deniedCount(bounds.todayStart, now, ctx),
      this.metrics.deniedCount(
        bounds.yesterdayStart,
        bounds.yesterdaySameTime,
        ctx,
      ),
      this.metrics.visitsSection(bounds.todayStart, now, ctx),
      this.metrics.visitsSection(bounds.weekStart, now, ctx),
      visitCounts,
      this.audit.manualOpeningsSince(bounds.todayStart, auditReaderOf(ctx)),
      this.metrics.hourlySection(bounds.todayStart, now, ctx),
      this.metrics.alertsSection(bounds.todayStart, now, ctx),
    ]);

    let peak: TodayFigures['peak'] = null;
    for (const cell of hourly.data) {
      if (cell.count > (peak?.passes ?? 0)) {
        peak = { hour: cell.hour, passes: cell.count };
      }
    }

    return {
      passes: {
        total: passes.total,
        entries: passes.entries,
        exits: passes.exits,
        yesterdaySameTime: passesYesterday.total,
      },
      visits: { total: visitsToday.total, insideNow: counts.insideNow },
      denied: { total: denied, yesterdaySameTime: deniedYesterday },
      manualOpenings: {
        total: manual.count,
        lastAt: manual.lastAt ? manual.lastAt.toISOString() : null,
      },
      peak,
      anomalies: { total: anomalies.total, open: anomalies.open },
      typicalStayMinutes: visitsWeek.typicalStayMinutes,
    };
  }

  private async week(
    ctx: TenantContext,
    now: Date,
    bounds: DayBounds,
  ): Promise<DayCount[]> {
    const days = await this.metrics.dailySection(bounds.weekStart, now, ctx);
    return days.map((day) => ({
      date: day.date,
      passes: day.vehicles + day.pedestrians,
    }));
  }

  private async gate(
    ctx: TenantContext,
    now: Date,
    bounds: DayBounds,
    visitCounts: Promise<VisitCounts>,
    canSeeVisitors: boolean,
  ): Promise<GateNow> {
    const [counts, nextArrival, lastOpening] = await Promise.all([
      visitCounts,
      this.nextArrival(ctx, now, bounds),
      // Solo la de hoy: una apertura de otro día no es "lo último" de portería.
      this.audit.lastManualOpening(auditReaderOf(ctx), bounds.todayStart),
    ]);
    return {
      insideNow: counts.insideNow,
      awaitingResponse: counts.awaitingResponse,
      expectedLaterToday: counts.expectedLaterToday,
      // La unidad destino solo viaja a quien puede ver visitas.
      nextArrival:
        nextArrival && !canSeeVisitors
          ? { ...nextArrival, unit: null }
          : nextArrival,
      lastManualOpening: lastOpening
        ? {
            at: lastOpening.at.toISOString(),
            by: lastOpening.by,
            accessPoint: doorLabelFor(lastOpening.type ?? undefined),
          }
        : null,
    };
  }

  private async nextArrival(
    ctx: TenantContext,
    now: Date,
    bounds: DayBounds,
  ): Promise<GateNow['nextArrival']> {
    const query = this.visits
      .createQueryBuilder('v')
      .leftJoin('v.family', 'f')
      .leftJoin('f.unit', 'un')
      .select('v."validFrom"', 'at')
      .addSelect('un.identifier', 'unit')
      .where(EXPECTED_TODAY_SQL, {
        pending: VisitStatus.PENDING,
        ready: VisitStatus.READY_FOR_REENTRY,
        now,
        tomorrow: bounds.tomorrowStart,
      })
      .orderBy('v."validFrom"', 'ASC')
      .limit(1);
    applyTenantFilter(query, 'v', ctx);
    const row = await query.getRawOne<RawRow>();
    const at = toDate(row?.at);
    return at
      ? { at: at.toISOString(), unit: (row?.unit as string | null) ?? null }
      : null;
  }

  private async community(
    ctx: TenantContext,
    bounds: DayBounds,
    sources: {
      units: Promise<Awaited<ReturnType<UnitsService['countByStatus']>>>;
      families: Promise<Awaited<ReturnType<FamiliesService['countByStatus']>>>;
      accounts: Promise<
        Awaited<ReturnType<UsersQueryService['countAccountsOf']>>
      >;
    },
  ): Promise<Community> {
    const [units, families, accounts, vehicles] = await Promise.all([
      sources.units,
      sources.families,
      sources.accounts,
      this.vehicleCounts(ctx, bounds),
    ]);
    return {
      units: {
        // Casas activas: con + sin familia suman el total.
        total: units.occupied + units.available,
        withFamily: units.occupied,
        withoutFamily: units.available,
      },
      families: { total: families.all, withoutUnit: families.withoutUnit },
      accounts: {
        total: accounts.active + accounts.pending,
        notActivated: accounts.pending,
      },
      vehicles,
    };
  }

  private async vehicleCounts(
    ctx: TenantContext,
    bounds: DayBounds,
  ): Promise<Community['vehicles']> {
    const query = this.vehicles
      .createQueryBuilder('vehicle')
      .select('COUNT(*)', 'total')
      .addSelect(
        'COUNT(*) FILTER (WHERE vehicle."createdAt" >= :weekStart)',
        'added',
      )
      .where('COALESCE(vehicle."active", true) = true')
      .setParameter('weekStart', bounds.weekStart);
    applyTenantFilter(query, 'vehicle', ctx);
    const row = await query.getRawOne<RawRow>();
    return { total: toInt(row?.total), addedThisWeek: toInt(row?.added) };
  }

  private async changes(ctx: TenantContext): Promise<AuditLogView[]> {
    return this.audit.findRecentChanges(CHANGES_LIMIT, auditReaderOf(ctx));
  }

  private async attention(
    actor: TenantActor,
    ctx: TenantContext,
    now: Date,
    sources: {
      system: Promise<SystemInputs>;
      units: Promise<Awaited<ReturnType<UnitsService['countByStatus']>>>;
      families: Promise<Awaited<ReturnType<FamiliesService['countByStatus']>>>;
      accounts: Promise<
        Awaited<ReturnType<UsersQueryService['countAccountsOf']>>
      >;
    },
  ) {
    const system = await sources.system;
    const [
      pendingAttempts,
      awaitingVisits,
      openAnomalies,
      cameraNames,
      units,
      families,
      accounts,
    ] = await Promise.all([
      this.pendingAttempts(ctx, now),
      this.awaitingVisits(ctx),
      this.openAnomalies(ctx),
      this.cameraNames(ctx, camerasNeedingNames(system)),
      sources.units,
      sources.families,
      sources.accounts,
    ]);
    return buildAttention({
      now,
      processStartedAt: this.processStartedAt,
      canSeePlates: hasActorPermission(actor, DETECTIONS_READ_PERMISSION),
      canSeeVisitors: hasActorPermission(actor, VISITS_READ_PERMISSION),
      pendingAttempts,
      awaitingVisits,
      system,
      cameraNames,
      openAnomalies,
      inactiveAccounts: {
        count: accounts.pendingOlderThan,
        since: accounts.oldestPendingAt,
      },
      unitsWithoutFamily: units.available,
      familiesWithoutUnit: families.withoutUnit,
    });
  }

  private async pendingAttempts(
    ctx: TenantContext,
    now: Date,
  ): Promise<PendingAttemptRow[]> {
    const query = this.attempts
      .createQueryBuilder('a')
      .leftJoin(PlateDetection, 'd', 'd.id = a."detectionId"')
      .select('a.id', 'id')
      .addSelect('a."createdAt"', 'createdAt')
      .addSelect('a."expiresAt"', 'expiresAt')
      .addSelect('d.plate', 'plate')
      .where('a.decision = :pending', { pending: PENDING_ACCESS_DECISION })
      .andWhere('a."expiresAt" IS NOT NULL AND a."expiresAt" >= :now', { now })
      .orderBy('a."createdAt"', 'ASC')
      .limit(ATTENTION_ITEMS_PER_KIND);
    applyTenantFilter(query, 'a', ctx);
    const rows = await query.getRawMany<RawRow>();
    return rows.flatMap((row) => {
      const createdAt = toDate(row.createdAt);
      return createdAt
        ? [
            {
              id: String(row.id),
              createdAt,
              expiresAt: toDate(row.expiresAt),
              plate: (row.plate as string | null) ?? null,
            },
          ]
        : [];
    });
  }

  private async awaitingVisits(
    ctx: TenantContext,
  ): Promise<AwaitingVisitRow[]> {
    const query = this.visits
      .createQueryBuilder('v')
      .leftJoin('v.family', 'f')
      .leftJoin('f.unit', 'un')
      .select('v.id', 'id')
      .addSelect('v."createdAt"', 'createdAt')
      .addSelect('v."visitorName"', 'visitorName')
      .addSelect('un.identifier', 'unit')
      .where('v.status = :awaiting', {
        awaiting: VisitStatus.AWAITING_APPROVAL,
      })
      .orderBy('v."createdAt"', 'ASC')
      .limit(ATTENTION_ITEMS_PER_KIND);
    applyTenantFilter(query, 'v', ctx);
    const rows = await query.getRawMany<RawRow>();
    return rows.flatMap((row) => {
      const createdAt = toDate(row.createdAt);
      return createdAt
        ? [
            {
              id: String(row.id),
              createdAt,
              visitorName: (row.visitorName as string | null) ?? null,
              unit: (row.unit as string | null) ?? null,
            },
          ]
        : [];
    });
  }

  private async openAnomalies(
    ctx: TenantContext,
  ): Promise<{ count: number; since: Date | null }> {
    // `anomaly_events.timestamp` es `timestamp` sin zona (deuda conocida, ver
    // `DashboardMetricsService.alertsSection`): se lee con la zona de la sesión.
    const query = this.anomalies
      .createQueryBuilder('an')
      .select('COUNT(*)', 'count')
      .addSelect(
        `MIN(an."timestamp") AT TIME ZONE current_setting('TimeZone')`,
        'since',
      )
      .where(`an.status = 'open'`);
    applyTenantFilter(query, 'an', ctx);
    const row = await query.getRawOne<RawRow>();
    return { count: toInt(row?.count), since: toDate(row?.since) };
  }

  private async cameraNames(
    ctx: TenantContext,
    ids: string[],
  ): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const rows = await this.cameras.find({
      where: scopeWhere({ id: In(ids) }, ctx),
      select: { id: true, name: true },
    });
    return new Map(rows.map((camera) => [camera.id, camera.name]));
  }
}

function auditReaderOf(ctx: TenantContext): {
  isSuperAdmin: boolean;
  organizationId: string | null;
} {
  return { isSuperAdmin: ctx.isSuperAdmin, organizationId: ctx.organizationId };
}
