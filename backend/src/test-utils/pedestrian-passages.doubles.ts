import { FindOperator } from 'typeorm';
import type { Camera } from '../cameras/entities/camera.entity';
import type { PedestrianPassage } from '../pedestrian-passages/entities/pedestrian-passage.entity';

/**
 * Dobles en memoria de los repositorios para los specs de la bitácora
 * peatonal (el servicio real corre contra ellos). Evalúan los `where` objeto
 * de TypeORM que usa el servicio: igualdad, `In`, `Between`,
 * `MoreThanOrEqual` y `LessThanOrEqual` (y la forma de arreglo = OR).
 * Solo para tests: no es parte de la app.
 */

type Row = Record<string, unknown>;

function comparable(value: unknown): unknown {
  return value instanceof Date ? value.getTime() : value;
}

function matchesValue(actual: unknown, expected: unknown): boolean {
  if (!(expected instanceof FindOperator)) {
    return actual === expected;
  }
  const value = expected.value as unknown;
  if (expected.type === 'not') {
    // `Not(IsNull())`: el operador hijo es un `IsNull` (`value` lo desenvuelve).
    const child = expected.child;
    if (child instanceof FindOperator && child.type === 'isNull') {
      return actual !== null && actual !== undefined;
    }
    return !matchesValue(actual, child ?? value);
  }
  const a = comparable(actual) as number;
  switch (expected.type) {
    case 'in':
      return (value as unknown[]).includes(actual);
    case 'between': {
      const [from, to] = value as [unknown, unknown];
      return (
        a >= (comparable(from) as number) && a <= (comparable(to) as number)
      );
    }
    case 'moreThanOrEqual':
      return a >= (comparable(value) as number);
    case 'lessThanOrEqual':
      return a <= (comparable(value) as number);
    default:
      throw new Error(`Operador no soportado por el doble: ${expected.type}`);
  }
}

export function matchesWhere(
  row: Row,
  where: Row | Row[] | undefined,
): boolean {
  if (where === undefined) return true;
  const clauses = Array.isArray(where) ? where : [where];
  return clauses.some((clause) =>
    Object.entries(clause).every(([key, expected]) =>
      matchesValue(row[key], expected),
    ),
  );
}

function project(row: Row, select: Record<string, boolean> | undefined): Row {
  if (!select) return { ...row };
  return Object.fromEntries(
    Object.entries(row).filter(([key]) => select[key] === true),
  );
}

interface FindOptions {
  where?: Row | Row[];
  select?: Record<string, boolean>;
  order?: Record<string, 'ASC' | 'DESC'>;
  take?: number;
  skip?: number;
}

function sortRows(rows: Row[], order: FindOptions['order']): Row[] {
  if (!order) return rows;
  const entries = Object.entries(order);
  return [...rows].sort((left, right) => {
    for (const [key, direction] of entries) {
      const l = comparable(left[key]) as number | string;
      const r = comparable(right[key]) as number | string;
      if (l === r) continue;
      const result = l < r ? -1 : 1;
      return direction === 'DESC' ? -result : result;
    }
    return 0;
  });
}

/** Repositorio en memoria de `PedestrianPassage`. */
export function createPassagesRepositoryDouble(initial: PedestrianPassage[]) {
  const rows: PedestrianPassage[] = [...initial];
  let nextId = 1;
  const double = {
    rows,
    create: jest.fn((data: Partial<PedestrianPassage>) => ({ ...data })),
    save: jest.fn((entity: Partial<PedestrianPassage>) => {
      const saved = {
        id: `99999999-0000-4000-8000-${String(nextId++).padStart(12, '0')}`,
        createdAt: new Date(),
        ...entity,
      } as PedestrianPassage;
      rows.push(saved);
      return Promise.resolve(saved);
    }),
    update: jest.fn(
      (
        criteria: Partial<PedestrianPassage>,
        patch: Partial<PedestrianPassage>,
      ) => {
        for (const row of rows) {
          if (row.snapshotKey && row.snapshotKey === criteria.snapshotKey) {
            Object.assign(row, patch);
          }
        }
        return Promise.resolve({ affected: 1 });
      },
    ),
    findAndCount: jest.fn((options: FindOptions) => {
      const filtered = rows.filter((row) =>
        matchesWhere(row as unknown as Row, options.where),
      );
      const page = sortRows(filtered as unknown as Row[], options.order).slice(
        options.skip ?? 0,
        (options.skip ?? 0) + (options.take ?? filtered.length),
      );
      return Promise.resolve([
        page.map((row) => project(row, options.select)),
        filtered.length,
      ] as [Row[], number]);
    }),
    findOne: jest.fn((options: FindOptions) => {
      const found = rows.find((row) =>
        matchesWhere(row as unknown as Row, options.where),
      );
      return Promise.resolve(
        found ? project(found as unknown as Row, options.select) : null,
      );
    }),
    find: jest.fn((options: FindOptions) =>
      Promise.resolve(
        rows
          .filter((row) => matchesWhere(row as unknown as Row, options.where))
          .map((row) => project(row as unknown as Row, options.select)),
      ),
    ),
    count: jest.fn((options: FindOptions) =>
      Promise.resolve(
        rows.filter((row) => matchesWhere(row as unknown as Row, options.where))
          .length,
      ),
    ),
  };
  return double;
}

/** Repositorio en memoria de `Camera` (solo `findOne` y `find`). */
export function createCamerasRepositoryDouble(initial: Partial<Camera>[]) {
  const rows = [...initial];
  return {
    rows,
    findOne: jest.fn((options: FindOptions) => {
      const found = rows.find((row) =>
        matchesWhere(row as unknown as Row, options.where),
      );
      return Promise.resolve(
        found ? project(found as unknown as Row, options.select) : null,
      );
    }),
    find: jest.fn((options: FindOptions) =>
      Promise.resolve(
        rows
          .filter((row) => matchesWhere(row as unknown as Row, options.where))
          .map((row) => project(row as unknown as Row, options.select)),
      ),
    ),
  };
}
