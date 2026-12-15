import { globSync, readdirSync } from 'fs';
import { basename, join } from 'path';
import { buildTypeOrmOptions, readerFromEnv } from './typeorm-options';

function build(env: Record<string, string>) {
  return buildTypeOrmOptions(readerFromEnv(env));
}

const baseEnv = {
  DB_HOST: 'db',
  DB_PORT: '5455',
  DB_USER: 'u',
  DB_PASSWORD: 'p',
  DB_NAME: 'n',
};

describe('buildTypeOrmOptions', () => {
  it('no activa synchronize por defecto, tampoco fuera de producción', () => {
    expect(build(baseEnv).synchronize).toBe(false);
    expect(build({ ...baseEnv, NODE_ENV: 'development' }).synchronize).toBe(
      false,
    );
    expect(build({ ...baseEnv, NODE_ENV: 'production' }).synchronize).toBe(
      false,
    );
  });

  it('activa synchronize solo con DB_SYNCHRONIZE=true', () => {
    expect(build({ ...baseEnv, DB_SYNCHRONIZE: 'true' }).synchronize).toBe(
      true,
    );
    expect(build({ ...baseEnv, DB_SYNCHRONIZE: 'false' }).synchronize).toBe(
      false,
    );
    expect(build({ ...baseEnv, DB_SYNCHRONIZE: '1' }).synchronize).toBe(false);
  });

  it('falla con producción + DB_SYNCHRONIZE=true', () => {
    expect(() =>
      build({ ...baseEnv, NODE_ENV: 'production', DB_SYNCHRONIZE: 'true' }),
    ).toThrow(/DB_SYNCHRONIZE=true no está permitido/);
  });

  it('no ejecuta migraciones al arrancar y usa pgcrypto', () => {
    const options = build(baseEnv);
    expect(options.migrationsRun).toBe(false);
    expect(options.uuidExtension).toBe('pgcrypto');
  });

  it('mapea la conexión y el puerto', () => {
    const options = build(baseEnv);
    expect(options).toMatchObject({
      host: 'db',
      port: 5455,
      username: 'u',
      password: 'p',
      database: 'n',
    });
    expect(build({ ...baseEnv, DB_PORT: '' }).port).toBe(5432);
  });

  describe('topes de espera de la conexión (lock, statement, idle in transaction)', () => {
    it('el runtime aplica los defaults: lock 15 s, statement 60 s, idle in transaction 60 s', () => {
      expect(build(baseEnv).extra).toEqual({
        lock_timeout: 15_000,
        statement_timeout: 60_000,
        idle_in_transaction_session_timeout: 60_000,
      });
    });

    it('el CLI de migraciones NO los aplica (una migración larga es legítima)', () => {
      expect(buildTypeOrmOptions(readerFromEnv(baseEnv), 'cli').extra).toEqual(
        {},
      );
    });

    it('se configuran por env; 0 desactiva ese tope', () => {
      expect(
        build({
          ...baseEnv,
          DB_LOCK_TIMEOUT_MS: '5000',
          DB_STATEMENT_TIMEOUT_MS: '0',
          DB_IDLE_IN_TRANSACTION_TIMEOUT_MS: ' 120000 ',
        }).extra,
      ).toEqual({
        lock_timeout: 5000,
        idle_in_transaction_session_timeout: 120_000,
      });
    });

    it.each(['-1', '1.5', 'abc', '3600001', '1e3'])(
      'un valor inválido (%s) falla al arrancar (fail-closed)',
      (value) => {
        expect(() => build({ ...baseEnv, DB_LOCK_TIMEOUT_MS: value })).toThrow(
          /DB_LOCK_TIMEOUT_MS/,
        );
      },
    );
  });

  it('descubre las entidades por glob (mismo set en runtime y CLI)', () => {
    const [glob] = build(baseEnv).entities;
    expect(glob.replace(/\\/g, '/')).toMatch(/\/\*\*\/\*\.entity\.\{ts,js\}$/);
  });

  it('el glob de migraciones es de un nivel y no incluye legacy/', () => {
    const [glob] = build(baseEnv).migrations;
    const normalized = glob.replace(/\\/g, '/');
    expect(normalized).toMatch(/migrations\/\*\.\{ts,js\}$/);
    expect(normalized).not.toContain('legacy');
    expect(normalized).not.toContain('**');
  });

  it('el glob REAL de migraciones resuelve solo las migraciones de primer nivel (la base), nunca legacy/', () => {
    const [glob] = build(baseEnv).migrations;
    // Misma normalización que hace TypeORM antes de expandir el glob
    // (PlatformTools.pathNormalize): separadores POSIX.
    const resolved = globSync(glob.replace(/\\/g, '/')).map((file) =>
      basename(file),
    );

    const migrationsDir = join(__dirname, '..', 'migrations');
    const topLevel = readdirSync(migrationsDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.(ts|js)$/.test(entry.name))
      .map((entry) => entry.name);
    const legacy = readdirSync(join(migrationsDir, 'legacy')).filter((name) =>
      /\.(ts|js)$/.test(name),
    );

    expect(resolved).toContain(INITIAL_SCHEMA);
    expect(resolved.sort()).toEqual(topLevel.sort());
    // legacy/ existe y tiene migraciones, pero el glob no las alcanza.
    expect(legacy.length).toBeGreaterThan(0);
    for (const name of legacy) {
      expect(resolved).not.toContain(name);
    }
  });
});

const INITIAL_SCHEMA = '1791472216949-InitialSchema.ts';
