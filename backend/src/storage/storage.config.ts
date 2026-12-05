import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { R2Config } from './r2-storage.driver';

/** Las cuatro variables de R2 (contrato `config.env`). Todas o ninguna. */
export const R2_ENV_NAMES = [
  'R2_ENDPOINT',
  'R2_BUCKET',
  'R2_ACCESS_KEY_ID',
  'R2_SECRET_ACCESS_KEY',
] as const;

export interface StorageConfigReader {
  get(name: string): string | undefined;
}

export interface StorageConfig {
  /** `null`: sin R2 (solo fuera de producción: driver local). */
  r2: R2Config | null;
  /** Directorio del driver local de desarrollo. */
  localDir: string;
}

function present(value: string | undefined): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/**
 * Lee la configuración. Fail-closed aunque `validateEnv` ya lo haya revisado:
 * R2 parcial lanza; sin R2 en producción lanza.
 */
export function loadStorageConfig(reader: StorageConfigReader): StorageConfig {
  const values = R2_ENV_NAMES.map((name) => reader.get(name));
  const setCount = values.filter(present).length;
  if (setCount > 0 && setCount < R2_ENV_NAMES.length) {
    throw new Error(
      `Config de R2 incompleta: define las cuatro (${R2_ENV_NAMES.join(', ')}) o ninguna`,
    );
  }
  const localDir = present(reader.get('STORAGE_LOCAL_DIR'))
    ? reader.get('STORAGE_LOCAL_DIR')!.trim()
    : join(tmpdir(), 'vigilia-media-dev');
  if (setCount === 0) {
    if (reader.get('NODE_ENV') === 'production') {
      throw new Error(
        `Las variables de Cloudflare R2 son obligatorias en producción (${R2_ENV_NAMES.join(', ')})`,
      );
    }
    // Sin `NODE_ENV=production` pero con URLs https el servidor parece real: el
    // driver local guardaría en /tmp y perdería las fotos al reiniciar.
    const httpsUrls = ['BETTER_AUTH_URL', 'FRONTEND_URL'].filter((name) =>
      (reader.get(name)?.trim().toLowerCase() ?? '').startsWith('https://'),
    );
    if (httpsUrls.length > 0) {
      throw new Error(
        `R2 no está configurado pero ${httpsUrls.join(' y ')} usa https://: parece un servidor real y el almacenamiento local perdería las fotos al reiniciar. Define las cuatro variables de R2 (${R2_ENV_NAMES.join(', ')})`,
      );
    }
    return { r2: null, localDir };
  }
  const [endpoint, bucket, accessKeyId, secretAccessKey] = values as string[];
  return {
    r2: {
      endpoint: endpoint.trim(),
      bucket: bucket.trim(),
      accessKeyId: accessKeyId.trim(),
      secretAccessKey: secretAccessKey.trim(),
    },
    localDir,
  };
}
