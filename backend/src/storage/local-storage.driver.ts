import { createReadStream } from 'node:fs';
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import {
  LIST_KEYS_MAX,
  StorageUnavailableError,
  type DeleteManyResult,
  type StorageDriver,
  type StoredObjectStream,
} from './storage.types';

/** Extensiones -> content-type del driver local (que no guarda metadatos). */
const CONTENT_TYPE_BY_EXTENSION: Readonly<Record<string, string>> = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

/**
 * Driver local de DESARROLLO y tests: los objetos viven bajo un directorio
 * configurable. Nunca se usa en producción (el arranque exige R2). Rechaza
 * cualquier clave que salga del directorio base.
 */
export class LocalStorageDriver implements StorageDriver {
  readonly name = 'local' as const;
  private readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
  }

  private pathOf(key: string): string {
    const full = resolve(join(this.root, key));
    if (!full.startsWith(this.root + sep)) {
      throw new Error('Clave de objeto fuera del directorio de almacenamiento');
    }
    return full;
  }

  async put(key: string, body: Buffer): Promise<void> {
    const path = this.pathOf(key);
    try {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, body);
    } catch (error) {
      throw new StorageUnavailableError('put', error);
    }
  }

  async getStream(key: string): Promise<StoredObjectStream | null> {
    const path = this.pathOf(key);
    try {
      const info = await stat(path);
      const extension = key.split('.').pop() ?? '';
      return {
        stream: createReadStream(path),
        contentType:
          CONTENT_TYPE_BY_EXTENSION[extension] ?? 'application/octet-stream',
        contentLength: info.size,
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw new StorageUnavailableError('get', error);
    }
  }

  async delete(key: string): Promise<void> {
    try {
      await rm(this.pathOf(key), { force: true });
    } catch (error) {
      throw new StorageUnavailableError('delete', error);
    }
  }

  async deleteMany(keys: readonly string[]): Promise<DeleteManyResult> {
    const result: DeleteManyResult = { deleted: [], failed: [] };
    for (const key of keys) {
      try {
        await this.delete(key);
        result.deleted.push(key);
      } catch {
        result.failed.push(key);
      }
    }
    return result;
  }

  async listKeys(prefix: string): Promise<string[]> {
    // El prefijo es un directorio (termina en `/`); los objetos de esta
    // aplicación cuelgan directamente de él.
    const dir = this.pathOf(prefix.endsWith('/') ? `${prefix}x` : prefix);
    const base = prefix.endsWith('/') ? prefix : `${prefix}/`;
    try {
      const names = await readdir(dirname(dir));
      return names.slice(0, LIST_KEYS_MAX).map((name) => `${base}${name}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw new StorageUnavailableError('list', error);
    }
  }

  async exists(key: string): Promise<boolean> {
    try {
      await stat(this.pathOf(key));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw new StorageUnavailableError('exists', error);
    }
  }
}
