import { Inject, Injectable } from '@nestjs/common';
import {
  STORAGE_DRIVER,
  type DeleteManyResult,
  type PutOptions,
  type StorageDriver,
  type StoredObjectStream,
} from './storage.types';

/** Un objeto leído completo. */
export interface StoredObjectBuffer {
  body: Buffer;
  contentType: string;
}

/**
 * Fachada del almacenamiento de objetos. Esconde el driver (R2 o local) y
 * es lo que inyectan los demás módulos. Interfaz chica a propósito:
 * `put`, `getStream`/`get`, `delete`, `deleteMany`, `exists`.
 */
@Injectable()
export class StorageService {
  constructor(@Inject(STORAGE_DRIVER) private readonly driver: StorageDriver) {}

  /** Nombre del driver activo (para logs de arranque). */
  get driverName(): StorageDriver['name'] {
    return this.driver.name;
  }

  put(
    key: string,
    body: Buffer,
    contentType: string,
    options?: PutOptions,
  ): Promise<void> {
    return this.driver.put(key, body, contentType, options);
  }

  getStream(key: string): Promise<StoredObjectStream | null> {
    return this.driver.getStream(key);
  }

  /** Lee el objeto completo (imágenes de hasta pocos MB). */
  async get(key: string): Promise<StoredObjectBuffer | null> {
    const object = await this.driver.getStream(key);
    if (!object) return null;
    const chunks: Buffer[] = [];
    for await (const chunk of object.stream) {
      chunks.push(
        Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string),
      );
    }
    return { body: Buffer.concat(chunks), contentType: object.contentType };
  }

  /** Borra un objeto; una clave inexistente no es un error. */
  delete(key: string): Promise<void> {
    return this.driver.delete(key);
  }

  /** Borra varios; devuelve cuáles NO se pudieron borrar (para reintentar). */
  deleteMany(keys: readonly string[]): Promise<DeleteManyResult> {
    return this.driver.deleteMany(keys);
  }

  /** Claves bajo un prefijo (debe terminar en `/`). Lanza si el almacenamiento falla. */
  listKeys(prefix: string): Promise<string[]> {
    return this.driver.listKeys(prefix);
  }

  exists(key: string): Promise<boolean> {
    return this.driver.exists(key);
  }
}
