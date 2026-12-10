import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Readable } from 'node:stream';
import { Repository } from 'typeorm';
import { errorMessage } from '../common/utils/error-message.util';
import { MediaOutboxItem } from './entities/media-outbox-item.entity';
import { StorageService } from './storage.service';
import {
  StorageUnavailableError,
  describe,
  isImageContentType,
  type DeleteManyResult,
} from './storage.types';

/** Plazo de la subida a R2 dentro de la ingesta; pasado esto, a la cola. */
export const MEDIA_UPLOAD_TIMEOUT_MS = 4_000;
/** Tope defensivo de la cola de respaldo (filas y bytes). */
export const MEDIA_OUTBOX_MAX_ROWS = 2_000;
export const MEDIA_OUTBOX_MAX_BYTES = 512 * 1024 * 1024;
/**
 * Tope de las subidas en vuelo que se retienen en memoria para poder leerlas
 * antes de que lleguen a R2. Superado, esa subida va directo a la cola.
 */
export const MEDIA_IN_FLIGHT_MAX_ENTRIES = 200;
export const MEDIA_IN_FLIGHT_MAX_BYTES = 128 * 1024 * 1024;
/** Desde cuántas filas en cola se alerta en el log. */
export const MEDIA_OUTBOX_ALERT_ROWS = 100;

/** Claves por consulta al limpiar la cola. */
const OUTBOX_DELETE_CHUNK = 500;

/** Dónde quedó una imagen tras `storeImage`. */
export type StoreOutcome = 'stored' | 'queued' | 'dropped';

/** Una imagen lista para enviarse por HTTP. */
export interface MediaImage {
  stream: Readable;
  /** Siempre un `image/*` conocido (si no, `application/octet-stream`). */
  contentType: string;
  contentLength: number | null;
}

/** Origen de una imagen: la clave de R2 y/o la columna legacy en base64. */
export interface ImageSource {
  key?: string | null;
  /** Columna legacy (`snapshotJpegB64`...): solo durante la transición. */
  legacyBase64?: string | null;
}

/** Quita un prefijo `data:image/...;base64,` si lo trae (datos legacy). */
function stripDataPrefix(value: string): string {
  const match = /^data:[^;,]+;base64,/i.exec(value);
  return match ? value.slice(match[0].length) : value;
}

function safeContentType(value: string): string {
  return isImageContentType(value) ? value : 'application/octet-stream';
}

/**
 * Capa de imágenes sobre `StorageService`: sube con plazo corto, cae a la cola
 * de respaldo si R2 falla, lee desde R2 / cola / columna legacy y borra por
 * clave. La clave NUNCA se loguea ni sale en una respuesta.
 */
@Injectable()
export class MediaService implements OnModuleDestroy {
  private readonly logger = new Logger(MediaService.name);
  /** Subidas en segundo plano en vuelo (`storeImageInBackground`). */
  private readonly inFlight = new Set<Promise<void>>();
  /**
   * Imágenes cuya subida está en curso (clave -> bytes). La ingesta ya guardó la
   * clave en la fila y el aviso (WebSocket) llega en milisegundos: una lectura en
   * esa ventana, antes de que el objeto esté en R2 o en la cola, se sirve de acá.
   * Se vacía al terminar la subida (R2 confirmó, o ya quedó en la cola).
   */
  private readonly uploading = new Map<
    string,
    { body: Buffer; contentType: string }
  >();
  private uploadingBytes = 0;

  constructor(
    private readonly storage: StorageService,
    @InjectRepository(MediaOutboxItem)
    private readonly outbox: Repository<MediaOutboxItem>,
  ) {}

  /**
   * Sube una imagen de la INGESTA. Nunca lanza: si R2 falla o tarda más de
   * `MEDIA_UPLOAD_TIMEOUT_MS`, la imagen queda en la cola (`queued`) y el
   * registro que la referencia se guarda igual. Si la cola también está llena
   * (o la BD falla), devuelve `dropped`: el llamador debe guardar el registro
   * SIN la clave (vale más el registro que la foto).
   */
  async storeImage(
    key: string,
    body: Buffer,
    contentType = 'image/jpeg',
  ): Promise<StoreOutcome> {
    // Se registra ANTES de cualquier `await`: desde que la clave existe hasta que
    // el objeto está en R2 (o en la cola) una lectura la encuentra acá.
    const registered = this.registerUploading(key, body, contentType);
    try {
      if (!registered) {
        // Demasiadas subidas en vuelo: directo a la cola, sin retenerla en memoria.
        return await this.enqueue(key, body, contentType);
      }
      try {
        // El plazo (`timeoutMs`) acota el tiempo en el registro si R2 se cuelga.
        await this.storage.put(key, body, contentType, {
          timeoutMs: MEDIA_UPLOAD_TIMEOUT_MS,
        });
        return 'stored';
      } catch (error) {
        this.logger.warn(
          `R2 no respondió al subir una imagen (${describe(error)}): queda en la cola de respaldo`,
        );
      }
      return await this.enqueue(key, body, contentType);
    } finally {
      // Solo aquí: el `put` ya confirmó, o la cola ya terminó de escribir.
      if (registered) this.releaseUploading(key, body.length);
    }
  }

  private registerUploading(
    key: string,
    body: Buffer,
    contentType: string,
  ): boolean {
    if (
      this.uploading.has(key) ||
      this.uploading.size >= MEDIA_IN_FLIGHT_MAX_ENTRIES ||
      this.uploadingBytes + body.length > MEDIA_IN_FLIGHT_MAX_BYTES
    ) {
      return false;
    }
    this.uploading.set(key, { body, contentType });
    this.uploadingBytes += body.length;
    return true;
  }

  private releaseUploading(key: string, size: number): void {
    if (this.uploading.delete(key)) this.uploadingBytes -= size;
  }

  /**
   * Como `storeImage` pero SIN esperar: la ingesta asigna la clave, guarda su
   * registro y responde sin depender de la latencia de R2 (el portón no puede
   * esperar a un bucket lento). Devuelve la tarea (nunca rechaza) por si el
   * llamador debe encadenar algo: si la imagen termina `dropped` (ni R2 ni la
   * cola la recibieron) se invoca `onDropped` para que el registro deje de
   * apuntar a ella.
   */
  storeImageInBackground(
    key: string,
    body: Buffer,
    onDropped: () => Promise<void>,
    contentType = 'image/jpeg',
  ): Promise<void> {
    const task = this.storeImage(key, body, contentType)
      .then(async (outcome) => {
        if (outcome === 'dropped') await onDropped();
      })
      .catch((error: unknown) => {
        this.logger.error(
          `Falló la subida en segundo plano: ${errorMessage(error)}`,
        );
      });
    this.inFlight.add(task);
    void task.finally(() => this.inFlight.delete(task));
    return task;
  }

  /** Espera las subidas en segundo plano (cierre ordenado y tests). */
  async flushBackgroundUploads(): Promise<void> {
    while (this.inFlight.size > 0) {
      await Promise.all([...this.inFlight]);
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.flushBackgroundUploads();
  }

  private async enqueue(
    key: string,
    body: Buffer,
    contentType: string,
  ): Promise<StoreOutcome> {
    try {
      const totals = await this.outbox
        .createQueryBuilder('item')
        .select('COUNT(*)', 'rows')
        .addSelect('COALESCE(SUM(item.sizeBytes), 0)', 'bytes')
        .getRawOne<{ rows: string; bytes: string }>();
      const rows = Number(totals?.rows ?? 0);
      const bytes = Number(totals?.bytes ?? 0);
      if (
        rows >= MEDIA_OUTBOX_MAX_ROWS ||
        bytes + body.length > MEDIA_OUTBOX_MAX_BYTES
      ) {
        this.logger.error(
          `La cola de respaldo de imágenes está llena (${rows} filas, ${bytes} bytes): la imagen se descarta y el registro se guarda sin foto`,
        );
        return 'dropped';
      }
      await this.outbox.insert({
        objectKey: key,
        contentType,
        body,
        sizeBytes: body.length,
      });
      if (rows + 1 >= MEDIA_OUTBOX_ALERT_ROWS) {
        this.logger.error(
          `La cola de respaldo de imágenes crece (${rows + 1} filas): R2 lleva un rato sin responder`,
        );
      }
      return 'queued';
    } catch (error) {
      this.logger.error(
        `No se pudo encolar la imagen (${errorMessage(error)}): el registro se guarda sin foto`,
      );
      return 'dropped';
    }
  }

  /**
   * Lee la imagen de una clave: primero la cola de respaldo (aún no subida),
   * luego R2. `null` si no existe en ninguna. Si R2 está caído lanza 503 (no se
   * confunde "caído" con "no existe").
   */
  async readImage(key: string): Promise<MediaImage | null> {
    // 1) Subida en vuelo (aún no está en R2 ni en la cola).
    const uploading = this.uploading.get(key);
    if (uploading) {
      return {
        stream: Readable.from([uploading.body]),
        contentType: safeContentType(uploading.contentType),
        contentLength: uploading.body.length,
      };
    }
    // 2) Cola de respaldo (consultarla antes que R2 permite servir desde la cola
    //    aunque R2 esté caído); 3) R2.
    const queued = await this.outbox.findOne({
      where: { objectKey: key },
      select: { id: true, contentType: true, body: true },
    });
    if (queued) {
      return {
        stream: Readable.from([queued.body]),
        contentType: safeContentType(queued.contentType),
        contentLength: queued.body.length,
      };
    }
    try {
      const object = await this.storage.getStream(key);
      if (!object) return null;
      return {
        stream: object.stream,
        contentType: safeContentType(object.contentType),
        contentLength: object.contentLength,
      };
    } catch (error) {
      if (error instanceof StorageUnavailableError) {
        this.logger.error(
          `R2 no disponible al leer una imagen: ${describe(error)}`,
        );
        throw new ServiceUnavailableException(
          'La imagen no está disponible por ahora',
        );
      }
      throw error;
    }
  }

  /**
   * Resuelve la imagen de un registro: su clave de R2 o, durante la
   * transición (hasta que el traspaso la mueva), la columna legacy en base64.
   * Si la clave no tiene objeto y hay legacy, sirve el legacy.
   */
  async resolveImage(source: ImageSource): Promise<MediaImage | null> {
    if (source.key) {
      const image = await this.readImage(source.key);
      if (image) return image;
    }
    if (source.legacyBase64) {
      const bytes = Buffer.from(stripDataPrefix(source.legacyBase64), 'base64');
      if (bytes.length > 0) {
        return {
          stream: Readable.from([bytes]),
          contentType: 'image/jpeg',
          contentLength: bytes.length,
        };
      }
    }
    return null;
  }

  /**
   * Borra el objeto y su fila de la cola. `true` si quedó borrado; `false` si
   * falló (el llamador CONSERVA la referencia para reintentar). Nunca lanza.
   */
  async deleteImage(key: string): Promise<boolean> {
    const { failed } = await this.deleteImages([key]);
    return failed.length === 0;
  }

  /** Claves del almacenamiento bajo un prefijo (lanza si el almacenamiento falla). */
  listKeys(prefix: string): Promise<string[]> {
    return this.storage.listKeys(prefix);
  }

  /** Borra varias imágenes; devuelve cuáles no se pudieron borrar. */
  async deleteImages(keys: readonly string[]): Promise<DeleteManyResult> {
    const unique = [...new Set(keys.filter((key) => key.length > 0))];
    if (unique.length === 0) return { deleted: [], failed: [] };
    const failed = new Set<string>();
    try {
      // La cola primero: así el job no vuelve a subir un objeto que se borra.
      // Por tandas: una lista de parámetros enorme rompe la consulta.
      for (let i = 0; i < unique.length; i += OUTBOX_DELETE_CHUNK) {
        await this.outbox
          .createQueryBuilder()
          .delete()
          .where('"objectKey" IN (:...keys)', {
            keys: unique.slice(i, i + OUTBOX_DELETE_CHUNK),
          })
          .execute();
      }
    } catch (error) {
      this.logger.error(
        `No se pudo limpiar la cola de respaldo: ${errorMessage(error)}`,
      );
      unique.forEach((key) => failed.add(key));
    }
    const toDelete = unique.filter((key) => !failed.has(key));
    try {
      const result = await this.storage.deleteMany(toDelete);
      result.failed.forEach((key) => failed.add(key));
    } catch (error) {
      this.logger.error(`Falló el borrado en R2: ${describe(error)}`);
      toDelete.forEach((key) => failed.add(key));
    }
    if (failed.size > 0) {
      this.logger.warn(
        `${failed.size} imagen(es) no se pudieron borrar: se conserva la referencia para reintentar`,
      );
    }
    return {
      deleted: unique.filter((key) => !failed.has(key)),
      failed: [...failed],
    };
  }
}
