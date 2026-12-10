import { join } from 'path';

/**
 * Fuente ÚNICA de opciones de TypeORM (P2, D1): la usan el runtime de Nest
 * (`AppModule`, vía `forRootAsync`) y el CLI de migraciones (`data-source.ts`).
 *
 * - `synchronize` solo si `DB_SYNCHRONIZE === 'true'` (prototipos). Nunca en
 *   producción: el arranque falla con un error explícito.
 * - `migrationsRun: false`: el despliegue corre `npm run migration:run`
 *   explícitamente, no como efecto lateral de arrancar la app.
 * - Entidades por glob (`**\/*.entity.{ts,js}`): runtime y CLI ven EXACTAMENTE
 *   el mismo set, así `migration:check` detecta drift de cualquier entidad,
 *   esté o no registrada con `forFeature`. `autoLoadEntities` se mantiene
 *   (inocuo: TypeORM deduplica por clase).
 * - Las migraciones se toman por glob de un solo nivel: `migrations/legacy/`
 *   queda excluido a propósito (esquema histórico que ya no se ejecuta).
 * - `uuidExtension: 'pgcrypto'` -> `gen_random_uuid()`, sin depender de
 *   `uuid-ossp`.
 */

const SRC_ROOT = join(__dirname, '..');

/** Subconjunto de `ConfigService` / process.env que necesita el builder. */
export interface ConfigReader {
  get(key: string): string | undefined;
}

export function readerFromEnv(env: NodeJS.ProcessEnv): ConfigReader {
  return { get: (key: string) => env[key] };
}

export interface BuiltTypeOrmOptions {
  type: 'postgres';
  host: string | undefined;
  port: number;
  username: string | undefined;
  password: string | undefined;
  database: string | undefined;
  uuidExtension: 'pgcrypto';
  autoLoadEntities: true;
  entities: string[];
  synchronize: boolean;
  migrationsRun: false;
  migrations: string[];
  /** Opciones del driver `pg` (topes de espera; vacío en el CLI). */
  extra: Record<string, number>;
}

/**
 * Topes de espera de la conexión (red de seguridad; `0` = sin tope). Evitan que
 * una espera que nadie va a resolver (lock que no se libera, transacción
 * abierta que quedó esperando a JavaScript) retenga conexiones del pool hasta
 * agotarlo y tumbe todo el backend.
 *  - `DB_LOCK_TIMEOUT_MS` (15 s): un `SELECT ... FOR ...`/`UPDATE` que espera un
 *    lock de otra transacción falla (55P03) en vez de esperar sin fin. Las
 *    esperas legítimas duran milisegundos.
 *  - `DB_STATEMENT_TIMEOUT_MS` (60 s): ninguna consulta de la app corre tanto
 *    (los barridos de retención van en lotes acotados).
 *  - `DB_IDLE_IN_TRANSACTION_TIMEOUT_MS` (60 s): Postgres cierra la sesión de
 *    una transacción que lleva ese tiempo sin recibir consultas.
 * Solo rigen en el runtime: el CLI de migraciones (`data-source.ts`) NO los
 * aplica, porque un `CREATE INDEX` o un `ALTER TABLE` largo es legítimo.
 */
export const DB_TIMEOUT_DEFAULTS_MS = Object.freeze({
  DB_LOCK_TIMEOUT_MS: 15_000,
  DB_STATEMENT_TIMEOUT_MS: 60_000,
  DB_IDLE_IN_TRANSACTION_TIMEOUT_MS: 60_000,
});
export type DbTimeoutName = keyof typeof DB_TIMEOUT_DEFAULTS_MS;
export const MAX_DB_TIMEOUT_MS = 3_600_000;

/** Interpreta un tope en ms; vacío -> default; inválido lanza (fail-closed). */
export function parseDbTimeoutMs(
  name: DbTimeoutName,
  raw: string | undefined,
): number {
  const value = raw?.trim() ?? '';
  if (value === '') {
    return DB_TIMEOUT_DEFAULTS_MS[name];
  }
  if (!/^\d+$/.test(value) || Number.parseInt(value, 10) > MAX_DB_TIMEOUT_MS) {
    throw new Error(
      `${name}: debe ser un entero de milisegundos entre 0 y ${MAX_DB_TIMEOUT_MS} (0 = sin tope)`,
    );
  }
  return Number.parseInt(value, 10);
}

/** Opciones del driver `pg` (vía `extra`) con los topes; los `0` se omiten. */
function connectionTimeouts(config: ConfigReader): Record<string, number> {
  const timeouts: Record<string, number> = {};
  const map: Array<[DbTimeoutName, string]> = [
    ['DB_LOCK_TIMEOUT_MS', 'lock_timeout'],
    ['DB_STATEMENT_TIMEOUT_MS', 'statement_timeout'],
    [
      'DB_IDLE_IN_TRANSACTION_TIMEOUT_MS',
      'idle_in_transaction_session_timeout',
    ],
  ];
  for (const [name, option] of map) {
    const ms = parseDbTimeoutMs(name, config.get(name));
    if (ms > 0) {
      timeouts[option] = ms;
    }
  }
  return timeouts;
}

export function buildTypeOrmOptions(
  config: ConfigReader,
  target: 'runtime' | 'cli' = 'runtime',
): BuiltTypeOrmOptions {
  const synchronize = config.get('DB_SYNCHRONIZE') === 'true';

  if (synchronize && config.get('NODE_ENV') === 'production') {
    throw new Error(
      'DB_SYNCHRONIZE=true no está permitido con NODE_ENV=production: synchronize puede alterar o ' +
        'borrar datos de forma destructiva. Ejecuta `npm run migration:run` y quita DB_SYNCHRONIZE.',
    );
  }

  const rawPort = config.get('DB_PORT');
  const port = rawPort ? Number.parseInt(rawPort, 10) : 5432;

  return {
    type: 'postgres',
    host: config.get('DB_HOST'),
    port,
    username: config.get('DB_USER'),
    password: config.get('DB_PASSWORD'),
    database: config.get('DB_NAME'),
    uuidExtension: 'pgcrypto',
    autoLoadEntities: true,
    entities: [join(SRC_ROOT, '**', '*.entity.{ts,js}')],
    synchronize,
    migrationsRun: false,
    // Un solo nivel: NO recursa a `migrations/legacy/`.
    migrations: [join(SRC_ROOT, 'migrations', '*.{ts,js}')],
    extra: target === 'runtime' ? connectionTimeouts(config) : {},
  };
}
