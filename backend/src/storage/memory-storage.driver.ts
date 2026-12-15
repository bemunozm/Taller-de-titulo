import { Readable } from 'node:stream';
import {
  StorageUnavailableError,
  type DeleteManyResult,
  type StorageDriver,
  type StoredObjectStream,
} from './storage.types';

interface MemoryObject {
  body: Buffer;
  contentType: string;
}

/**
 * Driver en memoria para tests (y para quien necesite un almacenamiento
 * efímero): permite simular que el almacenamiento está caído (`failing`) o
 * que borrar una clave concreta falla (`failDeleteOf`).
 */
export class MemoryStorageDriver implements StorageDriver {
  readonly name = 'memory' as const;
  readonly objects = new Map<string, MemoryObject>();
  /** `true`: toda operación lanza `StorageUnavailableError`. */
  failing = false;
  /** Claves cuyo borrado falla (simula un R2 que rechaza solo algunas). */
  readonly failDeleteOf = new Set<string>();

  private guard(operation: string): void {
    if (this.failing) {
      throw new StorageUnavailableError(operation, { name: 'SimulatedOutage' });
    }
  }

  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    this.guard('put');
    this.objects.set(key, { body: Buffer.from(body), contentType });
    return Promise.resolve();
  }

  async getStream(key: string): Promise<StoredObjectStream | null> {
    this.guard('get');
    const object = this.objects.get(key);
    if (!object) return Promise.resolve(null);
    return Promise.resolve({
      stream: Readable.from([object.body]),
      contentType: object.contentType,
      contentLength: object.body.length,
    });
  }

  async delete(key: string): Promise<void> {
    this.guard('delete');
    if (this.failDeleteOf.has(key)) {
      throw new StorageUnavailableError('delete', { name: 'SimulatedReject' });
    }
    this.objects.delete(key);
    return Promise.resolve();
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
    this.guard('list');
    return Promise.resolve(
      [...this.objects.keys()].filter((key) => key.startsWith(prefix)),
    );
  }

  async exists(key: string): Promise<boolean> {
    this.guard('exists');
    return Promise.resolve(this.objects.has(key));
  }
}
