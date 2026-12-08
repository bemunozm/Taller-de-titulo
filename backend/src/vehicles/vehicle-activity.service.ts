import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { Camera } from '../cameras/entities/camera.entity';
import { loadCameraNames } from '../cameras/camera-names';
import type { PassageDirection } from '../detections/vehicle-passage-direction';
import { PASSAGE_DIRECTIONS } from '../detections/vehicle-passage-direction';
import { LPR_MATCHABLE } from '../visits/visit-state-machine';
import { GATE_HOLD_REASON_PREFIXES } from '../gate-safety/gate-safety.types';
import { normalizeChileanPlate } from '../common/utils/chilean-format.util';
import type { FamilyScope } from '../common/tenant/tenant-actor';
import { VehicleAccessLevel } from './vehicle-access';
import { DEFAULT_PASSAGES_LIMIT } from './dto/list-vehicles-query.dto';
import type { Vehicle } from './entities/vehicle.entity';

/** Days covered by the `last30Days` counter of the passages endpoint. */
export const PASSAGES_RECENT_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface LastPassage {
  at: Date;
  direction: PassageDirection;
}

/** Gate activity that decorates a vehicle in the list and in the detail. */
export interface VehicleActivity {
  lastPassage: LastPassage | null;
  /** Label of the owner's household (`Unit.identifier`), never the family itself. */
  household: string | null;
  /**
   * Only computed for visitor-level vehicles (the only ones the gate opens
   * for by visit); `false` for every other level.
   */
  hasActiveVisit: boolean;
}

export interface ActiveVisitSummary {
  id: string;
  visitorName: string;
  validUntil: Date;
}

export interface VehiclePassageItem {
  /** Access attempt of the passage (links to its Traceability record). */
  attemptId: string;
  at: Date;
  direction: PassageDirection;
  cameraName: string | null;
  decision: string;
  /**
   * `reason` of the deciding attempt. Full view (no family scope): the whole
   * text. Family scope: ONLY the gate-interlock suffix ("Apertura retenida…",
   * "Apertura cancelada…", "Apertura fallida…", "Apertura descartada…") or
   * null, because other reasons can carry a visitor's name.
   */
  reason: string | null;
}

export interface VehiclePassagesPage {
  items: VehiclePassageItem[];
  last30Days: number;
}

interface PassageRow {
  organizationId: string;
  plate: string;
  lastSeenAt: Date;
  direction: string;
}

interface PassageItemRow {
  attemptId: string;
  at: Date;
  direction: string;
  decision: string;
  reason: string | null;
  cameraId: string | null;
}

function toDirection(value: string | null | undefined): PassageDirection {
  return (PASSAGE_DIRECTIONS as readonly string[]).includes(value ?? '')
    ? (value as PassageDirection)
    : 'unknown';
}

/**
 * Lower bound of the passages a vehicle's viewer may see: an actor scoped to
 * their family only sees passages since `vehicle.scopeSince` (registration, or
 * the last change of owner or plate; same anchor as
 * `DetectionsService.familyPlates`), so a family that takes a vehicle over, or
 * registers someone else's plate, never sees the earlier history. Actors that
 * see the whole condominium have no lower bound.
 */
function visibleSince(
  vehicle: Pick<Vehicle, 'scopeSince'>,
  scope: FamilyScope | null,
): string | null {
  return scope ? vehicle.scopeSince.toISOString() : null;
}

/**
 * Policy: an actor scoped to their own household WITHOUT a family sees no
 * passages at all (`DetectionsService.familyPlates` returns nothing for them
 * either): without a family there is no administration-verified link between
 * them and the plates, so Traceability and this view stay aligned.
 */
function seesNoPassages(scope: FamilyScope | null): boolean {
  return scope !== null && scope.familyId === null;
}

/**
 * Gate activity per vehicle. Vehicles and passages are linked only by the
 * plate text (no FK), so every query matches on `(organizationId, plate)`,
 * which `IDX_vehicle_passages_org_plate_last_seen` covers. The callers pass
 * vehicles that are already inside the actor's tenant/family scope; this
 * service never widens that scope.
 *
 * All lookups are batched (one query per concern for a whole page): no N+1.
 */
@Injectable()
export class VehicleActivityService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /**
   * `lastPassage`, `household` and `hasActiveVisit` for each vehicle, keyed by
   * vehicle id. A vehicle without condominium has no passages (they belong to
   * a condominium).
   */
  async describe(
    vehicles: readonly Vehicle[],
    scope: FamilyScope | null,
  ): Promise<Map<string, VehicleActivity>> {
    const result = new Map<string, VehicleActivity>();
    if (vehicles.length === 0) {
      return result;
    }
    const [lastPassages, households, withVisit] = await Promise.all([
      this.lastPassages(vehicles, scope),
      this.households(vehicles),
      this.vehiclesWithActiveVisit(vehicles, scope),
    ]);
    for (const vehicle of vehicles) {
      result.set(vehicle.id, {
        lastPassage:
          lastPassages.get(passageKey(vehicle.organizationId, vehicle.plate)) ??
          null,
        household: vehicle.ownerId
          ? (households.get(vehicle.ownerId) ?? null)
          : null,
        hasActiveVisit: withVisit.has(vehicle.id),
      });
    }
    return result;
  }

  /**
   * Most recent passage per `(organizationId, plate)`, one query for the page.
   * Pairs are sent as parallel arrays (`unnest`), always as bound parameters.
   */
  private async lastPassages(
    vehicles: readonly Vehicle[],
    scope: FamilyScope | null,
  ): Promise<Map<string, LastPassage>> {
    const targets = vehicles.filter(
      (vehicle) => vehicle.organizationId !== null,
    );
    const found = new Map<string, LastPassage>();
    if (targets.length === 0 || seesNoPassages(scope)) {
      return found;
    }
    const rows = await this.dataSource.query<PassageRow[]>(
      `SELECT DISTINCT ON (p."organizationId", p."plate")
              p."organizationId", p."plate", p."lastSeenAt", p."direction"
         FROM "vehicle_passages" p
        INNER JOIN unnest($1::uuid[], $2::text[], $3::timestamptz[])
              AS t("organizationId", "plate", "since")
           ON p."organizationId" = t."organizationId" AND p."plate" = t."plate"
        WHERE p."anonymizedAt" IS NULL
          AND (t."since" IS NULL OR p."lastSeenAt" >= t."since")
        ORDER BY p."organizationId", p."plate", p."lastSeenAt" DESC`,
      [
        targets.map((vehicle) => vehicle.organizationId),
        targets.map((vehicle) => normalizeChileanPlate(vehicle.plate)),
        targets.map((vehicle) => visibleSince(vehicle, scope)),
      ],
    );
    for (const row of rows) {
      found.set(passageKey(row.organizationId, row.plate), {
        at: new Date(row.lastSeenAt),
        direction: toDirection(row.direction),
      });
    }
    return found;
  }

  /** `Unit.identifier` of each owner's family, only the label. */
  private async households(
    vehicles: readonly Vehicle[],
  ): Promise<Map<string, string>> {
    const ownerIds = [
      ...new Set(
        vehicles
          .map((vehicle) => vehicle.ownerId)
          .filter((id): id is string => typeof id === 'string'),
      ),
    ];
    const labels = new Map<string, string>();
    if (ownerIds.length === 0) {
      return labels;
    }
    const rows = await this.dataSource.query<
      Array<{ userId: string; household: string | null }>
    >(
      `SELECT u."id" AS "userId", un."identifier" AS "household"
           FROM "user" u
          INNER JOIN "families" f ON f."id" = u."familyId" AND f."deletedAt" IS NULL
          INNER JOIN "units" un ON un."id" = f."unit_id" AND un."deletedAt" IS NULL
          WHERE u."id" = ANY($1::uuid[])`,
      [ownerIds],
    );
    for (const row of rows) {
      if (row.household) {
        labels.set(row.userId, row.household);
      }
    }
    return labels;
  }

  /**
   * Ids of the visitor-level vehicles with a visit the gate would match right
   * now: same rule as `VisitsService.findByPlate` (`LPR_MATCHABLE` status and
   * `validFrom <= now <= validUntil`, not soft-deleted). With a family scope
   * only visits of that family count: the same rule `VisitsService` applies
   * (`familyId` of the actor's family OR hosted by the actor), so a boolean
   * never reveals another household's visit.
   */
  private async vehiclesWithActiveVisit(
    vehicles: readonly Vehicle[],
    scope: FamilyScope | null,
  ): Promise<Set<string>> {
    const visitorIds = vehicles
      .filter((vehicle) => vehicle.accessLevel === VehicleAccessLevel.VISITOR)
      .map((vehicle) => vehicle.id);
    if (visitorIds.length === 0) {
      return new Set();
    }
    const parameters: unknown[] = [visitorIds, [...LPR_MATCHABLE]];
    let familyRule = '';
    if (scope) {
      if (scope.familyId) {
        parameters.push(scope.familyId, scope.userId);
        familyRule = ' AND (v."familyId" = $3 OR v."hostId" = $4)';
      } else {
        parameters.push(scope.userId);
        familyRule = ' AND v."hostId" = $3';
      }
    }
    const rows = await this.dataSource.query<Array<{ vehicleId: string }>>(
      `SELECT DISTINCT v."vehicleId"
         FROM "visits" v
        WHERE v."vehicleId" = ANY($1::uuid[])
          AND v."status"::text = ANY($2::text[])
          AND v."validFrom" <= now()
          AND v."validUntil" >= now()
          AND v."deletedAt" IS NULL${familyRule}`,
      parameters,
    );
    return new Set(rows.map((row) => row.vehicleId));
  }

  /**
   * Visit the gate would match for this vehicle right now (the one that
   * expires first when there are several), or `null`. The caller must only
   * use it for actors that see the whole condominium: it names the visitor.
   */
  async findActiveVisit(vehicle: Vehicle): Promise<ActiveVisitSummary | null> {
    if (vehicle.accessLevel !== VehicleAccessLevel.VISITOR) {
      return null;
    }
    const rows = await this.dataSource.query<
      Array<{ id: string; visitorName: string; validUntil: Date }>
    >(
      `SELECT v."id", v."visitorName", v."validUntil"
         FROM "visits" v
        WHERE v."vehicleId" = $1
          AND v."status"::text = ANY($2::text[])
          AND v."validFrom" <= now()
          AND v."validUntil" >= now()
          AND v."deletedAt" IS NULL
        ORDER BY v."validUntil" ASC, v."id" ASC
        LIMIT 1`,
      [vehicle.id, [...LPR_MATCHABLE]],
    );
    const row = rows[0];
    return row
      ? {
          id: row.id,
          visitorName: row.visitorName,
          validUntil: new Date(row.validUntil),
        }
      : null;
  }

  /**
   * Latest passages of the vehicle's exact plate in its condominium, each with
   * the access attempt it produced and the camera that led it, plus how many
   * there were in the last 30 days. Anonymised passages are excluded; a
   * family-scoped viewer only gets passages since `vehicle.scopeSince`, and a
   * scope without family gets none (see `seesNoPassages`).
   *
   * Only passages that produced an access attempt are listed (inner join), while
   * `lastPassage` in the list counts ANY passage: a passage without attempt
   * (e.g. a leader that never wrote) can make `lastPassage` newer than `items[0]`.
   */
  async findPassages(
    vehicle: Vehicle,
    scope: FamilyScope | null,
    limit: number = DEFAULT_PASSAGES_LIMIT,
    now: Date = new Date(),
  ): Promise<VehiclePassagesPage> {
    if (vehicle.organizationId === null || seesNoPassages(scope)) {
      return { items: [], last30Days: 0 };
    }
    const plate = normalizeChileanPlate(vehicle.plate);
    const since = visibleSince(vehicle, scope);
    const recentFrom = new Date(
      now.getTime() - PASSAGES_RECENT_DAYS * DAY_MS,
    ).toISOString();

    const [rows, counts] = await Promise.all([
      this.dataSource.query<PassageItemRow[]>(
        `SELECT a."id" AS "attemptId", p."lastSeenAt" AS "at", p."direction",
                a."decision", a."reason", d."cameraId"
           FROM "vehicle_passages" p
          INNER JOIN "access_attempts" a ON a."passageId" = p."id"
           LEFT JOIN "plate_detections" d ON d."id" = a."detectionId"
          WHERE p."organizationId" = $1
            AND p."plate" = $2
            AND p."anonymizedAt" IS NULL
            AND ($3::timestamptz IS NULL OR p."lastSeenAt" >= $3::timestamptz)
          ORDER BY p."lastSeenAt" DESC, a."id" DESC
          LIMIT $4`,
        [vehicle.organizationId, plate, since, limit],
      ),
      this.dataSource.query<Array<{ total: string }>>(
        `SELECT COUNT(*) AS "total"
           FROM "vehicle_passages" p
          INNER JOIN "access_attempts" a ON a."passageId" = p."id"
          WHERE p."organizationId" = $1
            AND p."plate" = $2
            AND p."anonymizedAt" IS NULL
            AND ($3::timestamptz IS NULL OR p."lastSeenAt" >= $3::timestamptz)
            AND p."lastSeenAt" >= $4::timestamptz`,
        [vehicle.organizationId, plate, since, recentFrom],
      ),
    ]);

    const names = await loadCameraNames(
      this.dataSource.getRepository(Camera),
      rows
        .map((row) => row.cameraId)
        .filter((id): id is string => typeof id === 'string'),
    );
    return {
      items: rows.map((row) => ({
        attemptId: row.attemptId,
        at: new Date(row.at),
        direction: toDirection(row.direction),
        cameraName: row.cameraId ? (names.get(row.cameraId) ?? null) : null,
        decision: row.decision,
        reason: visibleReason(row.reason, scope),
      })),
      last30Days: Number(counts[0]?.total ?? 0),
    };
  }
}

/**
 * Reason shown in the passages list. Without family scope (full view) it is the
 * stored text. With family scope only the interlock suffix is returned: it
 * contains no personal data, whereas other reasons may name a visitor.
 */
export function visibleReason(
  reason: string | null | undefined,
  scope: FamilyScope | null,
): string | null {
  if (!reason) return null;
  if (scope === null) return reason;
  const starts = GATE_HOLD_REASON_PREFIXES.map((prefix) =>
    reason.lastIndexOf(` - ${prefix}`),
  ).filter((index) => index >= 0);
  if (starts.length === 0) return null;
  return reason.slice(Math.min(...starts) + 3);
}

function passageKey(organizationId: string | null, plate: string): string {
  return `${organizationId ?? ''}|${normalizeChileanPlate(plate)}`;
}
