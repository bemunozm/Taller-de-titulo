import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  CREATE_LOG_INDEX_SQL,
  CREATE_LOG_TABLE_SQL,
  INSERT_LOG_SQL,
  NORMALIZE_PLATE_SQL,
  SELECT_UNNORMALIZED_PLATES_SQL,
  normalizeStoredPlate,
  updatedRowCount,
  type PlateNormalizationOutcome,
} from './support/vehicle-plate-normalization';

interface CandidateRow {
  id: string;
  organizationId: string | null;
  plate: string;
  accessLevel: string | null;
  active: boolean | null;
}

/**
 * Normalises the plates already stored in `vehicles` (upper case, letters and
 * digits only), the same form the LPR worker reports and the API now stores:
 * the gate compares plates for exact equality, so "kj-tr 42" never opened.
 *
 *  - Rows that would end up empty are skipped.
 *  - Rows that would collide with ANOTHER vehicle of the same condominium
 *    (unique index `UQ_vehicles_organization_plate`) are skipped and keep their
 *    original plate. Rows are processed oldest first, one guarded UPDATE each:
 *    a dirty row that collides with an already-clean vehicle is skipped;
 *    between two dirty rows that normalise to the same plate, the first
 *    processed (the older) takes it and the other is skipped. A skipped row is
 *    still a candidate on the next run, so an administrator can resolve it.
 *  - Every candidate (changed or skipped) is recorded in
 *    `vehicle_plate_normalization_log` with its original plate, access level
 *    and active flag (a vehicle whose plate changes may start or stop matching
 *    the gate, so the original value must not be lost). The log is idempotent:
 *    a unique index on `(vehicleId, oldPlate, outcome)` avoids duplicates on
 *    re-runs. The table holds plates (personal data like `vehicles`) and is NOT
 *    covered by the retention job: it should be dropped once the operation is
 *    reviewed, or added to the retention policy if it must stay.
 *  - Idempotent: only rows whose plate is not already `^[A-Z0-9]+$` are
 *    touched, and each UPDATE is guarded, so re-running changes nothing.
 *  - `down` is a no-op on purpose: restoring "KJ-TR-42" would break the gate
 *    again; the original spelling stays in the log table.
 */
export class NormalizeVehiclePlates1791700000000 implements MigrationInterface {
  name = 'NormalizeVehiclePlates1791700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(CREATE_LOG_TABLE_SQL);
    await queryRunner.query(CREATE_LOG_INDEX_SQL);

    const rows = (await queryRunner.query(
      SELECT_UNNORMALIZED_PLATES_SQL,
    )) as CandidateRow[];

    for (const row of rows) {
      const normalized = normalizeStoredPlate(row.plate);
      let outcome: PlateNormalizationOutcome;
      if (normalized.length === 0) {
        outcome = 'skipped_empty';
      } else {
        const result: unknown = await queryRunner.query(NORMALIZE_PLATE_SQL, [
          normalized,
          row.id,
        ]);
        outcome =
          updatedRowCount(result) > 0 ? 'normalized' : 'skipped_conflict';
      }
      await queryRunner.query(INSERT_LOG_SQL, [
        row.id,
        row.organizationId,
        row.plate,
        outcome === 'skipped_empty' ? null : normalized,
        outcome,
        row.accessLevel,
        row.active,
      ]);
    }
  }

  public async down(): Promise<void> {
    // Intentionally empty: see the class docstring.
  }
}
