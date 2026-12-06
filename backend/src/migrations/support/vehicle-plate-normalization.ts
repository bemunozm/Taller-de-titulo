/**
 * Data conversion of the `NormalizeVehiclePlates1791700000000` migration.
 * It lives outside `migrations/*.ts` on purpose: TypeORM loads EVERY exported
 * function of those files as a migration, so these helpers would break the
 * loading (the migrations glob is single-level and does not enter `support/`).
 * Self-contained: it does not import the app's normaliser, so the migration
 * does not change if that helper changes later.
 */

/** Plates that are already normalised (what `up` leaves untouched). */
export const NORMALIZED_PLATE_SQL_PATTERN = '^[A-Z0-9]+$';

/** What happened to a candidate row (column `outcome` of the log table). */
export type PlateNormalizationOutcome =
  | 'normalized'
  | 'skipped_conflict'
  | 'skipped_empty';

/** Mirror of `normalizeChileanPlate`: upper case, letters and digits only. */
export function normalizeStoredPlate(rawPlate: string): string {
  return rawPlate.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * Backup/audit table: one row per candidate vehicle with its ORIGINAL plate, so
 * the change is reversible by hand and the skipped rows are easy to find. The
 * unique index makes the log idempotent (a skipped row that is a candidate again
 * on a later run is not logged twice). No FK on purpose: the log outlives the
 * vehicle. It holds plates, i.e. the same personal data as `vehicles`; it is not
 * covered by the retention job (see the migration docstring).
 */
export const CREATE_LOG_TABLE_SQL = `CREATE TABLE IF NOT EXISTS "vehicle_plate_normalization_log" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "vehicleId" uuid NOT NULL,
  "organizationId" uuid,
  "oldPlate" character varying(16) NOT NULL,
  "newPlate" character varying(16),
  "outcome" character varying(32) NOT NULL,
  "accessLevel" character varying(64),
  "active" boolean,
  "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  CONSTRAINT "PK_vehicle_plate_normalization_log" PRIMARY KEY ("id")
)`;

export const CREATE_LOG_INDEX_SQL = `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_vehicle_plate_normalization_log_entry" ON "vehicle_plate_normalization_log" ("vehicleId", "oldPlate", "outcome")`;

/** Rows whose plate is not normalised, oldest first. */
export const SELECT_UNNORMALIZED_PLATES_SQL = `SELECT "id", "organizationId", "plate", "accessLevel", "active" FROM "vehicles" WHERE "plate" !~ '${NORMALIZED_PLATE_SQL_PATTERN}' ORDER BY "createdAt" ASC, "id" ASC`;

/**
 * One guarded UPDATE per row: it only writes if no OTHER vehicle of the same
 * condominium already holds the normalised plate (`IS NOT DISTINCT FROM` also
 * covers vehicles without condominium, which share one plate space). Because
 * rows are processed one statement at a time, a row normalised earlier in the
 * same run counts as "taken" for the next one. So: a dirty row that collides
 * with a vehicle that was ALREADY clean is skipped; between two dirty rows that
 * normalise to the same plate, the one processed first (the older by
 * `createdAt`) takes it and the other is skipped.
 */
export const NORMALIZE_PLATE_SQL = `UPDATE "vehicles" AS v SET "plate" = $1 WHERE v."id" = $2 AND v."plate" <> $1 AND NOT EXISTS (SELECT 1 FROM "vehicles" AS o WHERE o."id" <> v."id" AND o."plate" = $1 AND o."organizationId" IS NOT DISTINCT FROM v."organizationId") RETURNING v."id"`;

export const INSERT_LOG_SQL = `INSERT INTO "vehicle_plate_normalization_log" ("vehicleId", "organizationId", "oldPlate", "newPlate", "outcome", "accessLevel", "active") VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT ("vehicleId", "oldPlate", "outcome") DO NOTHING`;

/**
 * Rows affected by an `UPDATE ... RETURNING`: depending on the TypeORM version
 * the driver returns the rows or `[rows, count]`.
 */
export function updatedRowCount(result: unknown): number {
  if (!Array.isArray(result)) {
    return 0;
  }
  const first: unknown = result[0];
  return Array.isArray(first) ? first.length : result.length;
}
