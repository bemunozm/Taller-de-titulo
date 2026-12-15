import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { Readable } from 'node:stream';
import {
  LIST_KEYS_MAX,
  StorageUnavailableError,
  type DeleteManyResult,
  type PutOptions,
  type StorageDriver,
  type StoredObjectStream,
} from './storage.types';

/** Credenciales y destino de R2 (las cuatro `R2_*`). */
export interface R2Config {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

/** Plazos y reintentos acotados del cliente S3. */
export const R2_CONNECTION_TIMEOUT_MS = 3_000;
export const R2_REQUEST_TIMEOUT_MS = 15_000;
export const R2_MAX_ATTEMPTS = 3;
/** Concurrencia del borrado masivo. */
const DELETE_CONCURRENCY = 10;

/** Cliente S3 para R2: `region: 'auto'`, path-style y checksums solo si hacen falta. */
export function createR2Client(config: R2Config): S3Client {
  return new S3Client({
    region: 'auto',
    endpoint: config.endpoint,
    forcePathStyle: true,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
    maxAttempts: R2_MAX_ATTEMPTS,
    // R2 no acepta los checksums opcionales que el SDK agrega por defecto.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    requestHandler: {
      connectionTimeout: R2_CONNECTION_TIMEOUT_MS,
      requestTimeout: R2_REQUEST_TIMEOUT_MS,
    },
  });
}

interface S3ErrorShape {
  name?: string;
  $metadata?: { httpStatusCode?: number };
}

function isNotFound(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { name, $metadata } = error as S3ErrorShape;
  return (
    name === 'NoSuchKey' ||
    name === 'NotFound' ||
    $metadata?.httpStatusCode === 404
  );
}

/** Driver de Cloudflare R2 por la API S3. */
export class R2StorageDriver implements StorageDriver {
  readonly name = 'r2' as const;

  constructor(
    private readonly bucket: string,
    private readonly client: S3Client,
  ) {}

  async put(
    key: string,
    body: Buffer,
    contentType: string,
    options: PutOptions = {},
  ): Promise<void> {
    try {
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
          ContentLength: body.length,
        }),
        options.timeoutMs !== undefined
          ? { abortSignal: AbortSignal.timeout(options.timeoutMs) }
          : undefined,
      );
    } catch (error) {
      throw new StorageUnavailableError('put', error);
    }
  }

  async getStream(key: string): Promise<StoredObjectStream | null> {
    try {
      const result = await this.client.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      if (!result.Body) return null;
      return {
        stream: result.Body as Readable,
        contentType: result.ContentType ?? 'application/octet-stream',
        contentLength: result.ContentLength ?? null,
      };
    } catch (error) {
      if (isNotFound(error)) return null;
      throw new StorageUnavailableError('get', error);
    }
  }

  async delete(key: string): Promise<void> {
    try {
      // S3/R2: borrar una clave inexistente responde 204 (idempotente).
      await this.client.send(
        new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
      );
    } catch (error) {
      if (isNotFound(error)) return;
      throw new StorageUnavailableError('delete', error);
    }
  }

  async deleteMany(keys: readonly string[]): Promise<DeleteManyResult> {
    const result: DeleteManyResult = { deleted: [], failed: [] };
    const queue = [...keys];
    const worker = async (): Promise<void> => {
      for (let key = queue.shift(); key !== undefined; key = queue.shift()) {
        try {
          await this.delete(key);
          result.deleted.push(key);
        } catch {
          result.failed.push(key);
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(DELETE_CONCURRENCY, queue.length) }, () =>
        worker(),
      ),
    );
    return result;
  }

  async listKeys(prefix: string): Promise<string[]> {
    const keys: string[] = [];
    try {
      let token: string | undefined;
      do {
        const page = await this.client.send(
          new ListObjectsV2Command({
            Bucket: this.bucket,
            Prefix: prefix,
            MaxKeys: Math.min(LIST_KEYS_MAX, 1_000),
            ContinuationToken: token,
          }),
        );
        for (const object of page.Contents ?? []) {
          if (object.Key) keys.push(object.Key);
        }
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (token && keys.length < LIST_KEYS_MAX);
    } catch (error) {
      throw new StorageUnavailableError('list', error);
    }
    return keys.slice(0, LIST_KEYS_MAX);
  }

  async exists(key: string): Promise<boolean> {
    try {
      await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      return true;
    } catch (error) {
      if (isNotFound(error)) return false;
      throw new StorageUnavailableError('exists', error);
    }
  }
}
