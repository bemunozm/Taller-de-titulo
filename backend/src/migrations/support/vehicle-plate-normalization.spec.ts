import type { QueryRunner } from 'typeorm';
import { NormalizeVehiclePlates1791700000000 } from '../1791700000000-NormalizeVehiclePlates';
import {
  CREATE_LOG_INDEX_SQL,
  CREATE_LOG_TABLE_SQL,
  INSERT_LOG_SQL,
  NORMALIZE_PLATE_SQL,
  SELECT_UNNORMALIZED_PLATES_SQL,
  normalizeStoredPlate,
} from './vehicle-plate-normalization';
import { normalizeChileanPlate } from '../../common/utils/chilean-format.util';

interface Row {
  id: string;
  organizationId: string | null;
  plate: string;
  accessLevel?: string | null;
  active?: boolean | null;
}

interface LogEntry {
  vehicleId: string;
  organizationId: string | null;
  oldPlate: string;
  newPlate: string | null;
  outcome: string;
  accessLevel: string | null;
  active: boolean | null;
}

/**
 * In-memory emulation of the statements the migration runs, with the
 * semantics of the SQL (`!~ '^[A-Z0-9]+$'` candidates, guarded UPDATE, unique
 * `(vehicleId, oldPlate, outcome)` log with `ON CONFLICT DO NOTHING`).
 */
function fakeRunner(rows: Row[], log: LogEntry[] = []) {
  const statements: string[] = [];
  const query = jest.fn((sql: string, params?: unknown[]) => {
    statements.push(sql);
    if (sql === CREATE_LOG_TABLE_SQL || sql === CREATE_LOG_INDEX_SQL) {
      return Promise.resolve([]);
    }
    if (sql === SELECT_UNNORMALIZED_PLATES_SQL) {
      return Promise.resolve(
        rows
          .filter((row) => !/^[A-Z0-9]+$/.test(row.plate))
          .map((row) => ({
            accessLevel: null,
            active: true,
            ...row,
          })),
      );
    }
    if (sql === NORMALIZE_PLATE_SQL) {
      const [plate, id] = params as [string, string];
      const target = rows.find((row) => row.id === id);
      const taken = rows.some(
        (row) =>
          row.id !== id &&
          row.plate === plate &&
          row.organizationId === target?.organizationId,
      );
      if (!target || target.plate === plate || taken) {
        return Promise.resolve([]);
      }
      target.plate = plate;
      return Promise.resolve([{ id }]);
    }
    if (sql === INSERT_LOG_SQL) {
      const [
        vehicleId,
        organizationId,
        oldPlate,
        newPlate,
        outcome,
        accessLevel,
        active,
      ] = params as [
        string,
        string | null,
        string,
        string | null,
        string,
        string | null,
        boolean | null,
      ];
      const exists = log.some(
        (entry) =>
          entry.vehicleId === vehicleId &&
          entry.oldPlate === oldPlate &&
          entry.outcome === outcome,
      );
      if (!exists) {
        log.push({
          vehicleId,
          organizationId,
          oldPlate,
          newPlate,
          outcome,
          accessLevel,
          active,
        });
      }
      return Promise.resolve([]);
    }
    throw new Error(`unexpected statement: ${sql}`);
  });
  return {
    runner: { query } as unknown as QueryRunner,
    statements,
    query,
    log,
  };
}

const ORG_A = 'org-a';
const ORG_B = 'org-b';

describe('NormalizeVehiclePlates1791700000000', () => {
  const migration = new NormalizeVehiclePlates1791700000000();

  it('normalizeStoredPlate es idéntico a normalizeChileanPlate de la app', () => {
    for (const sample of ['kj-tr 42', 'ab.12', 'ÑU-12', 'abcd12', '  ', 'ß1']) {
      expect(normalizeStoredPlate(sample)).toBe(normalizeChileanPlate(sample));
    }
  });

  it('normaliza las patentes con guiones, espacios o minúsculas', async () => {
    const rows: Row[] = [
      { id: '1', organizationId: ORG_A, plate: 'kj-tr 42' },
      { id: '2', organizationId: ORG_A, plate: 'ab·12' },
      { id: '3', organizationId: ORG_A, plate: 'ABCD12' },
    ];
    const { runner } = fakeRunner(rows);

    await migration.up(runner);

    expect(rows.map((row) => row.plate)).toEqual(['KJTR42', 'AB12', 'ABCD12']);
  });

  it('crea la tabla de respaldo y su índice único antes de tocar nada', async () => {
    const { runner, statements } = fakeRunner([]);

    await migration.up(runner);

    expect(statements.slice(0, 2)).toEqual([
      CREATE_LOG_TABLE_SQL,
      CREATE_LOG_INDEX_SQL,
    ]);
    expect(CREATE_LOG_TABLE_SQL).toContain('IF NOT EXISTS');
    expect(CREATE_LOG_INDEX_SQL).toContain('UNIQUE INDEX IF NOT EXISTS');
  });

  it('salta las filas que quedarían vacías y lo deja en el log', async () => {
    const rows: Row[] = [{ id: '1', organizationId: ORG_A, plate: '---' }];
    const { runner, statements, log } = fakeRunner(rows);

    await migration.up(runner);

    expect(rows[0].plate).toBe('---');
    expect(statements).not.toContain(NORMALIZE_PLATE_SQL);
    expect(log).toEqual([
      expect.objectContaining({
        vehicleId: '1',
        oldPlate: '---',
        newPlate: null,
        outcome: 'skipped_empty',
      }),
    ]);
  });

  it('salta las que chocarían con otra patente del MISMO condominio; no así con otro condominio', async () => {
    const rows: Row[] = [
      { id: '1', organizationId: ORG_A, plate: 'ABCD12' },
      { id: '2', organizationId: ORG_A, plate: 'ab-cd12' },
      { id: '3', organizationId: ORG_B, plate: 'ab-cd12' },
      { id: '4', organizationId: null, plate: 'ab-cd12' },
    ];
    const { runner, log } = fakeRunner(rows);

    await migration.up(runner);

    expect(rows.map((row) => row.plate)).toEqual([
      'ABCD12',
      'ab-cd12', // collides with the already-clean row 1 in ORG_A: untouched
      'ABCD12', // another condominium: normalised
      'ABCD12', // no condominium: its own plate space
    ]);
    expect(log.map((entry) => [entry.vehicleId, entry.outcome])).toEqual([
      ['2', 'skipped_conflict'],
      ['3', 'normalized'],
      ['4', 'normalized'],
    ]);
  });

  it('dos filas sucias que normalizan a lo mismo: se procesa primero la más antigua (orden del SELECT); la otra se salta sin violar el UNIQUE', async () => {
    const rows: Row[] = [
      { id: '1', organizationId: ORG_A, plate: 'ab-12' },
      { id: '2', organizationId: ORG_A, plate: 'AB 12' },
    ];
    const { runner, log } = fakeRunner(rows);

    await migration.up(runner);

    expect(rows.map((row) => row.plate)).toEqual(['AB12', 'AB 12']);
    expect(log.map((entry) => entry.outcome)).toEqual([
      'normalized',
      'skipped_conflict',
    ]);
    expect(SELECT_UNNORMALIZED_PLATES_SQL).toContain(
      'ORDER BY "createdAt" ASC, "id" ASC',
    );
  });

  it('el log conserva la patente original, el nivel de acceso y si estaba activo', async () => {
    const rows: Row[] = [
      {
        id: '1',
        organizationId: ORG_A,
        plate: 'kj-tr 42',
        accessLevel: 'residente',
        active: false,
      },
    ];
    const { runner, log } = fakeRunner(rows);

    await migration.up(runner);

    expect(log).toEqual([
      {
        vehicleId: '1',
        organizationId: ORG_A,
        oldPlate: 'kj-tr 42',
        newPlate: 'KJTR42',
        outcome: 'normalized',
        accessLevel: 'residente',
        active: false,
      },
    ]);
  });

  it('es idempotente: una segunda corrida no cambia nada ni duplica el log', async () => {
    const rows: Row[] = [
      { id: '1', organizationId: ORG_A, plate: 'kj-tr 42' },
      { id: '2', organizationId: ORG_A, plate: 'ab-12' },
      { id: '3', organizationId: ORG_A, plate: 'AB 12' },
      { id: '4', organizationId: ORG_A, plate: '---' },
    ];
    const log: LogEntry[] = [];
    await migration.up(fakeRunner(rows, log).runner);
    const platesAfterFirst = rows.map((row) => row.plate);
    const logAfterFirst = log.length;

    await migration.up(fakeRunner(rows, log).runner);

    expect(rows.map((row) => row.plate)).toEqual(platesAfterFirst);
    expect(log).toHaveLength(logAfterFirst);
  });

  it('el UPDATE y el INSERT del log van enlazados por parámetros', () => {
    expect(NORMALIZE_PLATE_SQL).toContain('SET "plate" = $1');
    expect(NORMALIZE_PLATE_SQL).toContain('WHERE v."id" = $2');
    expect(NORMALIZE_PLATE_SQL).toContain(
      'o."organizationId" IS NOT DISTINCT FROM v."organizationId"',
    );
    expect(INSERT_LOG_SQL).toContain('VALUES ($1, $2, $3, $4, $5, $6, $7)');
    expect(INSERT_LOG_SQL).toContain('ON CONFLICT');
  });

  it('down no hace nada (la grafía original queda en el log)', async () => {
    const { statements, query } = fakeRunner([]);

    await migration.down();

    expect(statements).toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });
});
