import type { Repository } from 'typeorm';

/**
 * Ayudas de los tests del resumen de Inicio: un repositorio falso cuyo
 * QueryBuilder registra todo lo que se le pide (sin `any`) y responde lo que
 * el test configure. Sirve para comprobar el aislamiento: el parámetro
 * `tenantOrgId` que agrega `applyTenantFilter` queda en `params`.
 */
export interface RecordedQuery {
  calls: Array<{ method: string; args: unknown[] }>;
  /** Todos los parámetros con nombre que recibió la consulta (de cualquier método). */
  params: Record<string, unknown>;
  /** Fragmentos SQL recibidos (select, where, joins). */
  sql: string[];
}

export interface FakeRepository<T extends object> {
  repository: Repository<T>;
  queries: RecordedQuery[];
  find: jest.Mock;
  findOne: jest.Mock;
  query: jest.Mock;
}

type Rows = unknown;

const TERMINAL = new Set([
  'getRawOne',
  'getRawMany',
  'getMany',
  'getOne',
  'getCount',
]);

export function fakeRepository<T extends object>(
  reply: (query: RecordedQuery, terminal: string) => Rows = () => undefined,
): FakeRepository<T> {
  const queries: RecordedQuery[] = [];
  const find = jest.fn().mockResolvedValue([]);
  const findOne = jest.fn().mockResolvedValue(null);
  const query = jest.fn().mockResolvedValue([]);
  const repository = {
    find,
    findOne,
    query,
    createQueryBuilder: () => {
      const recorded: RecordedQuery = { calls: [], params: {}, sql: [] };
      queries.push(recorded);
      const proxy: object = new Proxy(
        {},
        {
          get: (_target, property: string) => {
            if (TERMINAL.has(property)) {
              return () => {
                const rows = reply(recorded, property);
                return Promise.resolve(
                  rows === undefined && property === 'getRawMany' ? [] : rows,
                );
              };
            }
            return (...args: unknown[]) => {
              recorded.calls.push({ method: property, args });
              for (const arg of args) {
                if (typeof arg === 'string') {
                  recorded.sql.push(arg);
                } else if (
                  typeof arg === 'object' &&
                  arg !== null &&
                  !Array.isArray(arg)
                ) {
                  Object.assign(recorded.params, arg);
                }
              }
              if (property === 'setParameter' && typeof args[0] === 'string') {
                recorded.params[args[0]] = args[1];
              }
              return proxy;
            };
          },
        },
      );
      return proxy;
    },
  };
  return {
    repository: repository as unknown as Repository<T>,
    queries,
    find,
    findOne,
    query,
  };
}
