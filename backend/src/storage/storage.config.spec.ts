import { R2_ENV_NAMES, loadStorageConfig } from './storage.config';

function reader(values: Record<string, string>) {
  return { get: (name: string) => values[name] };
}

const R2 = {
  R2_ENDPOINT: 'https://acct.r2.cloudflarestorage.com',
  R2_BUCKET: 'vigilia-media',
  R2_ACCESS_KEY_ID: 'akid',
  R2_SECRET_ACCESS_KEY: 'secret',
};

describe('loadStorageConfig', () => {
  it('con las cuatro R2_* usa R2', () => {
    const config = loadStorageConfig(reader({ ...R2, NODE_ENV: 'production' }));
    expect(config.r2).toEqual({
      endpoint: R2.R2_ENDPOINT,
      bucket: R2.R2_BUCKET,
      accessKeyId: R2.R2_ACCESS_KEY_ID,
      secretAccessKey: R2.R2_SECRET_ACCESS_KEY,
    });
  });

  it('el contrato lista exactamente esas cuatro variables', () => {
    expect([...R2_ENV_NAMES]).toEqual(Object.keys(R2));
  });

  it('todas o ninguna: una configuración parcial lanza (también fuera de producción)', () => {
    for (const name of R2_ENV_NAMES) {
      const partial = { ...R2 } as Record<string, string>;
      delete partial[name];
      expect(() => loadStorageConfig(reader(partial))).toThrow(
        /cuatro|ninguna/,
      );
    }
  });

  it('un valor en blanco cuenta como ausente', () => {
    expect(() =>
      loadStorageConfig(reader({ ...R2, R2_BUCKET: '   ' })),
    ).toThrow();
  });

  it('sin R2 en producción lanza (el backend no arranca)', () => {
    expect(() => loadStorageConfig(reader({ NODE_ENV: 'production' }))).toThrow(
      /obligatorias en producción/,
    );
  });

  it('sin R2 pero con BETTER_AUTH_URL o FRONTEND_URL https lanza (servidor real sin NODE_ENV)', () => {
    expect(() =>
      loadStorageConfig(reader({ FRONTEND_URL: 'https://app.vigilia.test' })),
    ).toThrow(/parece un servidor real/);
    expect(() =>
      loadStorageConfig(
        reader({ BETTER_AUTH_URL: 'HTTPS://api.vigilia.test' }),
      ),
    ).toThrow(/BETTER_AUTH_URL/);
    expect(() =>
      loadStorageConfig(reader({ FRONTEND_URL: 'http://localhost:5173' })),
    ).not.toThrow();
  });

  it('sin R2 fuera de producción usa el directorio local', () => {
    expect(
      loadStorageConfig(reader({ NODE_ENV: 'development' })),
    ).toMatchObject({ r2: null });
    expect(
      loadStorageConfig(reader({ STORAGE_LOCAL_DIR: '/tmp/media' })).localDir,
    ).toBe('/tmp/media');
    expect(loadStorageConfig(reader({})).localDir).toContain(
      'vigilia-media-dev',
    );
  });
});
