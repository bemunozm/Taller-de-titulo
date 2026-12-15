import type { Readable } from 'node:stream';

/**
 * Almacenamiento de objetos (imágenes) de Vigilia. Contrato:
 * `contracts/media-storage.json`. Dos drivers: Cloudflare R2 (API S3) y uno
 * local de desarrollo/tests. Todo lo que el sistema genera pasa por acá.
 */

/** Tipos de imagen que el sistema guarda y sirve. */
export const IMAGE_CONTENT_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;
export type ImageContentType = (typeof IMAGE_CONTENT_TYPES)[number];

export function isImageContentType(value: unknown): value is ImageContentType {
  return (
    typeof value === 'string' &&
    (IMAGE_CONTENT_TYPES as readonly string[]).includes(value)
  );
}

/** Un objeto leído en streaming. */
export interface StoredObjectStream {
  stream: Readable;
  contentType: string;
  /** Largo en bytes si el driver lo conoce. */
  contentLength: number | null;
}

/** Resultado de un borrado masivo: las claves que NO se pudieron borrar. */
export interface DeleteManyResult {
  deleted: string[];
  failed: string[];
}

/**
 * Driver de almacenamiento. Las claves son las de `object-keys.ts`
 * (opacas, sin datos personales). `delete` de una clave inexistente NO es un
 * error (idempotente). `getStream` devuelve `null` si el objeto no existe y
 * lanza si el almacenamiento falla (no confundir "no existe" con "caído").
 */
export interface StorageDriver {
  readonly name: 'r2' | 'local' | 'memory';
  put(
    key: string,
    body: Buffer,
    contentType: string,
    options?: PutOptions,
  ): Promise<void>;
  getStream(key: string): Promise<StoredObjectStream | null>;
  delete(key: string): Promise<void>;
  deleteMany(keys: readonly string[]): Promise<DeleteManyResult>;
  exists(key: string): Promise<boolean>;
  /**
   * Claves que empiezan con `prefix` (a lo sumo `LIST_KEYS_MAX`; el prefijo
   * debe terminar en `/`). Lanza `StorageUnavailableError` si el
   * almacenamiento falla.
   */
  listKeys(prefix: string): Promise<string[]>;
}

/** Tope de claves que devuelve `listKeys` (defensivo: un prefijo por persona). */
export const LIST_KEYS_MAX = 1_000;

export interface PutOptions {
  /** Corta la subida pasado este plazo (ms). */
  timeoutMs?: number;
}

/** Token de inyección del driver activo. */
export const STORAGE_DRIVER = Symbol('STORAGE_DRIVER');

/** El almacenamiento falló (red, credenciales, 5xx): reintentable. */
export class StorageUnavailableError extends Error {
  constructor(operation: string, cause: unknown) {
    // Sin la clave ni el detalle crudo del proveedor: solo la operación y el
    // nombre/código del error.
    super(`Almacenamiento no disponible en ${operation}: ${describe(cause)}`);
    this.name = 'StorageUnavailableError';
  }
}

/** Nombre/código de un error, sin mensaje (puede traer claves o endpoints). */
export function describe(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    const { name, code } = error as { name?: unknown; code?: unknown };
    const parts = [name, code].filter(
      (part): part is string => typeof part === 'string' && part.length > 0,
    );
    if (parts.length > 0) return parts.join('/');
  }
  return 'error desconocido';
}
