import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { doorLabelFor } from '../audit/entity-label';
import {
  hasActorPermission,
  type TenantActor,
} from '../common/tenant/tenant-actor';
import { applyTenantFilter } from '../common/tenant/tenant-context.util';
import { Family } from '../families/entities/family.entity';
import { User } from '../users/entities/user.entity';
import { Vehicle } from '../vehicles/entities/vehicle.entity';
import { Visit, VisitStatus, VisitType } from '../visits/entities/visit.entity';
import { applyVisitFamilyScope } from '../visits/visit-family-scope';
import { toSection } from './home-section';
import { dayBoundsOf } from './home-time';
import type {
  Household,
  Movement,
  ResidentHomeResponse,
  VehicleRow,
  VisitToday,
} from './home.types';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Tope de miembros que viajan en el avatar stack. */
const MEMBER_AVATARS = 5;
/** Tope de filas de las listas (una casa no tiene más). */
const LIST_LIMIT = 20;
const MOVEMENTS_LIMIT = 8;
/** Ventana de "últimos movimientos". */
const MOVEMENTS_WINDOW_DAYS = 14;
const VISITS_READ_PERMISSION = 'visits.read';
const VEHICLES_READ_PERMISSION = 'vehicles.read';
const MANUAL_OPEN_PERMISSION = 'access.manual-open';
const FAMILY_MANAGE_PERMISSIONS = [
  'families.update',
  'families.add-member',
  'families.remove-member',
] as const;

interface HouseholdContext {
  household: Household;
  /** Todos los miembros vivos de la familia (no solo los del avatar stack). */
  memberIds: string[];
}

interface VehicleMovementRow {
  vehicleId: string;
  passageId: string;
  direction: string;
  at: Date | string;
}

function canManualOpen(actor: TenantActor): boolean {
  return hasActorPermission(actor, MANUAL_OPEN_PERMISSION);
}

function isDirection(value: string): value is 'entry' | 'exit' {
  return value === 'entry' || value === 'exit';
}

function vehicleLabel(
  vehicle: Pick<Vehicle, 'brand' | 'model'>,
): string | null {
  const label = [vehicle.brand, vehicle.model]
    .map((part) => part?.trim())
    .filter((part): part is string => !!part)
    .join(' ');
  return label || null;
}

/**
 * Resumen de Inicio del residente: SOLO datos de la familia del usuario
 * (`actor.familyId`) y dentro de su condominio. Sin familia → `household: null`
 * y nada más. Cada sección se calcula aparte (`Promise.allSettled`).
 */
@Injectable()
export class HomeResidentService {
  private readonly logger = new Logger(HomeResidentService.name);

  constructor(
    @InjectRepository(Family)
    private readonly families: Repository<Family>,
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(Visit) private readonly visits: Repository<Visit>,
    @InjectRepository(Vehicle) private readonly vehicles: Repository<Vehicle>,
    private readonly audit: AuditService,
  ) {}

  async getSummary(
    actor: TenantActor,
    now: Date = new Date(),
  ): Promise<ResidentHomeResponse> {
    const context = await this.loadHousehold(actor);
    const generatedAt = now.toISOString();
    if (!context) {
      return { generatedAt, household: null };
    }
    // Cada sección solo viaja si el usuario tiene el permiso de lo que muestra.
    const canVisits = hasActorPermission(actor, VISITS_READ_PERMISSION);
    const canVehicles = hasActorPermission(actor, VEHICLES_READ_PERMISSION);
    const canMovements = canVisits || canVehicles || canManualOpen(actor);
    const [visitsToday, vehicles, movements] = await Promise.allSettled([
      canVisits ? this.visitsToday(actor, context, now) : Promise.resolve([]),
      canVehicles ? this.vehiclesOf(context) : Promise.resolve([]),
      canMovements ? this.movements(actor, context, now) : Promise.resolve([]),
    ]);
    const response: ResidentHomeResponse = {
      generatedAt,
      household: context.household,
    };
    if (canVisits) {
      response.visitsToday = toSection(
        this.logger,
        'resident.visitsToday',
        visitsToday,
      );
    }
    if (canVehicles) {
      response.vehicles = toSection(this.logger, 'resident.vehicles', vehicles);
    }
    if (canMovements) {
      response.movements = toSection(
        this.logger,
        'resident.movements',
        movements,
      );
    }
    return response;
  }

  /**
   * Tarjeta "Tu casa" para el resumen de administración. `null` si el usuario
   * no tiene familia (o la familia no es de su condominio).
   */
  async loadHousehold(actor: TenantActor): Promise<HouseholdContext | null> {
    const familyId = actor.familyId ?? null;
    // Sin condominio no hay "su familia" que mostrar (fail-closed).
    if (!familyId || !actor.organizationId) {
      return null;
    }
    const family = await this.families.findOne({
      where: { id: familyId, organizationId: actor.organizationId },
    });
    if (!family) {
      return null;
    }
    const members = await this.users.find({
      where: { family: { id: family.id } },
      select: { id: true, name: true },
      order: { name: 'ASC', id: 'ASC' },
      loadEagerRelations: false,
    });
    const canManage = FAMILY_MANAGE_PERMISSIONS.some((permission) =>
      hasActorPermission(actor, permission),
    );
    return {
      household: {
        familyId: family.id,
        familyName: family.name,
        unit: family.unit?.identifier ?? null,
        memberCount: members.length,
        members: members
          .slice(0, MEMBER_AVATARS)
          .map((member) => ({ id: member.id, name: member.name })),
        canManage,
      },
      memberIds: members.map((member) => member.id),
    };
  }

  /** Para la respuesta de administración: solo la tarjeta, sin las listas. */
  async loadHouseholdCard(actor: TenantActor): Promise<Household | null> {
    return (await this.loadHousehold(actor))?.household ?? null;
  }

  private async visitsToday(
    actor: TenantActor,
    { household }: HouseholdContext,
    now: Date,
  ): Promise<VisitToday[]> {
    const { todayStart, tomorrowStart } = dayBoundsOf(now);
    const query = this.visits
      .createQueryBuilder('v')
      .select([
        'v.id',
        'v.status',
        'v.type',
        'v.visitorName',
        'v.validFrom',
        'v.validUntil',
        'v.entryTime',
        'v.createdAt',
        'v.maxUses',
      ])
      .where('v.status IN (:...statuses)', {
        statuses: [
          VisitStatus.AWAITING_APPROVAL,
          VisitStatus.PENDING,
          VisitStatus.ACTIVE,
          VisitStatus.READY_FOR_REENTRY,
          VisitStatus.COMPLETED,
        ],
      })
      .andWhere(
        `(v.status = :awaiting OR v."entryTime" >= :todayStart OR (v."validFrom" < :tomorrowStart AND v."validUntil" >= :todayStart))`,
        {
          awaiting: VisitStatus.AWAITING_APPROVAL,
          todayStart,
          tomorrowStart,
        },
      )
      .orderBy('v."validFrom"', 'ASC')
      .addOrderBy('v.id', 'ASC')
      .limit(LIST_LIMIT);
    applyTenantFilter(query, 'v', {
      organizationId: actor.organizationId,
      isSuperAdmin: false,
    });
    applyVisitFamilyScope(query, 'v', familyScopeOf(actor, household));
    const rows = await query.getMany();
    return rows
      .map((visit): VisitToday | null => {
        const state = visitStateOf(visit);
        if (!state) return null;
        const at =
          state === 'awaiting'
            ? visit.createdAt
            : state === 'expected'
              ? visit.validFrom
              : (visit.entryTime ?? visit.validFrom);
        return {
          id: visit.id,
          visitorName: visit.visitorName,
          at: at.toISOString(),
          state,
          byVehicle: visit.type === VisitType.VEHICULAR,
          validUntil: visit.validUntil ? visit.validUntil.toISOString() : null,
          singleEntry: visit.maxUses === 1,
        };
      })
      .filter((visit): visit is VisitToday => visit !== null);
  }

  /** Vehículos de la familia (también para la respuesta de administración). */
  async vehiclesOf({ memberIds }: HouseholdContext): Promise<VehicleRow[]> {
    if (memberIds.length === 0) {
      return [];
    }
    const rows = await this.vehicles
      .createQueryBuilder('vehicle')
      .where('vehicle."ownerId" IN (:...memberIds)', { memberIds })
      .andWhere('COALESCE(vehicle."active", true) = true')
      .orderBy('vehicle.plate', 'ASC')
      .limit(LIST_LIMIT)
      .getMany();
    if (rows.length === 0) {
      return [];
    }
    const last = await this.lastMovements(
      rows.map((row) => row.id),
      1,
    );
    return rows.map((vehicle) => {
      const movement = last.find((entry) => entry.vehicleId === vehicle.id);
      const direction =
        movement && isDirection(movement.direction) ? movement.direction : null;
      return {
        id: vehicle.id,
        plate: vehicle.plate,
        label: vehicleLabel(vehicle),
        lastMovement:
          movement && direction
            ? { at: new Date(movement.at).toISOString(), direction }
            : null,
        away: direction === 'exit',
      };
    });
  }

  /**
   * Último paso con dirección conocida de cada vehículo (`perVehicle` = 1) o
   * los últimos de todos (para la bitácora de la casa), solo desde que el
   * vehículo es de la familia (`scopeSince`), igual que el resto de la app.
   */
  private async lastMovements(
    vehicleIds: string[],
    perVehicle: number,
    limit?: number,
  ): Promise<VehicleMovementRow[]> {
    const rows: VehicleMovementRow[] = await this.vehicles.query(
      `SELECT v.id AS "vehicleId", p.id AS "passageId", p.direction AS direction, p."lastSeenAt" AS at
         FROM vehicles v
         JOIN LATERAL (
           SELECT vp.id, vp.direction, vp."lastSeenAt"
             FROM vehicle_passages vp
            WHERE vp."organizationId" = v."organizationId"
              AND vp.plate = v.plate
              AND vp."anonymizedAt" IS NULL
              AND vp.direction IN ('entry', 'exit')
              AND vp."lastSeenAt" >= v."scopeSince"
            ORDER BY vp."lastSeenAt" DESC
            LIMIT $2
         ) p ON true
        WHERE v.id = ANY($1::uuid[])
        ORDER BY p."lastSeenAt" DESC
        LIMIT $3`,
      [vehicleIds, perVehicle, limit ?? vehicleIds.length * perVehicle],
    );
    return rows;
  }

  /** Visitas de la familia con ingreso o salida recientes (misma regla de alcance que VisitsService). */
  private async recentVisits(
    actor: TenantActor,
    household: Household,
    since: Date,
  ): Promise<Visit[]> {
    const visitsQuery = this.visits
      .createQueryBuilder('v')
      .select(['v.id', 'v.visitorName', 'v.entryTime', 'v.exitTime'])
      .where('(v."entryTime" >= :since OR v."exitTime" >= :since)', {
        since,
      })
      .orderBy('GREATEST(v."entryTime", v."exitTime")', 'DESC', 'NULLS LAST')
      .limit(MOVEMENTS_LIMIT);
    applyTenantFilter(visitsQuery, 'v', {
      organizationId: actor.organizationId,
      isSuperAdmin: false,
    });
    applyVisitFamilyScope(visitsQuery, 'v', familyScopeOf(actor, household));
    return visitsQuery.getMany();
  }

  private async movements(
    actor: TenantActor,
    { household, memberIds }: HouseholdContext,
    now: Date,
  ): Promise<Movement[]> {
    const since = new Date(now.getTime() - MOVEMENTS_WINDOW_DAYS * DAY_MS);
    const reader = {
      isSuperAdmin: false,
      organizationId: actor.organizationId,
    };
    const canVisits = hasActorPermission(actor, VISITS_READ_PERMISSION);
    const canVehicles =
      hasActorPermission(actor, VEHICLES_READ_PERMISSION) &&
      memberIds.length > 0;
    const familyVehicles = canVehicles
      ? await this.vehicles
          .createQueryBuilder('vehicle')
          .select([
            'vehicle.id',
            'vehicle.brand',
            'vehicle.model',
            'vehicle.plate',
          ])
          .where('vehicle."ownerId" IN (:...memberIds)', { memberIds })
          .andWhere('COALESCE(vehicle."active", true) = true')
          .getMany()
      : [];

    const [visitList, passageRows, openings] = await Promise.all([
      canVisits
        ? this.recentVisits(actor, household, since)
        : Promise.resolve([]),
      familyVehicles.length > 0
        ? this.lastMovements(
            familyVehicles.map((vehicle) => vehicle.id),
            MOVEMENTS_LIMIT,
            MOVEMENTS_LIMIT,
          )
        : Promise.resolve<VehicleMovementRow[]>([]),
      // Solo las aperturas del propio usuario (no las de los demás miembros).
      canManualOpen(actor)
        ? this.audit.recentManualOpeningsBy(
            [actor.userId],
            since,
            MOVEMENTS_LIMIT,
            reader,
          )
        : Promise.resolve([]),
    ]);

    const subjects = new Map(
      familyVehicles.map((vehicle) => [
        vehicle.id,
        vehicleLabel(vehicle) ?? vehicle.plate,
      ]),
    );
    const events: Movement[] = [];
    for (const visit of visitList) {
      if (visit.entryTime && visit.entryTime >= since) {
        events.push({
          id: `visit-entry:${visit.id}`,
          at: visit.entryTime.toISOString(),
          kind: 'visit-entry',
          subject: visit.visitorName,
        });
      }
      if (visit.exitTime && visit.exitTime >= since) {
        events.push({
          id: `visit-exit:${visit.id}`,
          at: visit.exitTime.toISOString(),
          kind: 'visit-exit',
          subject: visit.visitorName,
        });
      }
    }
    for (const passage of passageRows) {
      if (!isDirection(passage.direction)) continue;
      events.push({
        id: `vehicle-${passage.direction}:${passage.passageId}`,
        at: new Date(passage.at).toISOString(),
        kind: passage.direction === 'entry' ? 'vehicle-entry' : 'vehicle-exit',
        subject: subjects.get(passage.vehicleId) ?? '',
      });
    }
    for (const opening of openings) {
      events.push({
        id: `manual-open:${opening.id}`,
        at: opening.at.toISOString(),
        kind: 'manual-open',
        subject: doorLabelFor(opening.type ?? undefined) ?? 'Acceso',
        own: true,
      });
    }
    return events
      .sort(
        (a, b) =>
          new Date(b.at).getTime() - new Date(a.at).getTime() ||
          a.id.localeCompare(b.id),
      )
      .slice(0, MOVEMENTS_LIMIT);
  }
}

/** Alcance por familia de las visitas del usuario (misma regla que `VisitsService`). */
function familyScopeOf(
  actor: TenantActor,
  household: Household,
): { userId: string; familyId: string } {
  return { userId: actor.userId, familyId: household.familyId };
}

/** Estado de la visita para la tarjeta de hoy; `null` = no corresponde mostrarla. */
export function visitStateOf(
  visit: Pick<Visit, 'status' | 'exitTime' | 'entryTime'>,
): VisitToday['state'] | null {
  switch (visit.status) {
    case VisitStatus.AWAITING_APPROVAL:
      return 'awaiting';
    case VisitStatus.PENDING:
      return 'expected';
    case VisitStatus.ACTIVE:
      return 'inside';
    case VisitStatus.READY_FOR_REENTRY:
    case VisitStatus.COMPLETED:
      return 'left';
    default:
      return null;
  }
}
