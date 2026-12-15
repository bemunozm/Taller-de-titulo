import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { parseBooleanFlag } from '../config/env.validation';
import {
  anomalySnapshotKey,
  pedestrianPassageSnapshotKey,
  plateCropKey,
  profilePictureKey,
  type UuidSource,
} from '../storage/object-keys';
import { hasJpegSignature } from '../storage/jpeg-image';
import { StorageService } from '../storage/storage.service';
import { describe } from '../storage/storage.types';
import {
  PROFILE_IMAGE_DOWNLOADER,
  type ProfileImageDownloader,
} from './profile-image-downloader';

/**
 * Traspaso a Cloudflare R2 de lo que hoy vive en la BD / Cloudinary
 * (contracts/media-storage.json -> columns.legacy). Mueve y deja el origen en
 * null:
 *   - anomaly_events.snapshotJpegB64            -> snapshotKey
 *   - pedestrian_passages.snapshotJpegB64       -> snapshotKey
 *   - plate_detections.meta.snapshot_jpeg_b64   -> plateCropKey (y lo retira de meta)
 *   - user.profilePicture (URL de Cloudinary)   -> profilePictureKey (se DESCARGA por HTTPS)
 *   - plate_detections.full_frame_path          -> null (ruta local del worker o URL
 *                                                 de Cloudinary: no hay archivo accesible)
 *
 * IDEMPOTENTE y REANUDABLE: cada fila es independiente. Orden: subir a R2 ->
 * UPDATE condicionado a que el origen siga ahí y la clave siga en null. Si el
 * UPDATE no afecta filas (otra instancia ganó, o el dato cambió) se BORRA el
 * objeto recién subido (sin huérfanos). Si R2 falla la fila queda intacta y la
 * corrida termina (reintento con backoff; nunca un bucle caliente). Varias
 * instancias a la vez son seguras: el UPDATE condicionado decide el ganador.
 *
 * No bloquea el arranque (setTimeout + unref, no @Cron), trabaja por lotes
 * chicos con pausa entre lotes y un tope de duración por corrida. Los datos
 * inválidos (base64 corrupto, imagen que no es JPEG, descarga 404) se OMITEN
 * con un log y NO se borran; un cursor por id evita re-seleccionarlos dentro
 * de la corrida. Cuando no queda nada, la corrida termina y queda inerte
 * (una consulta barata por tabla al arrancar).
 *
 * TODO (PR posterior): eliminar las columnas legacy (`snapshotJpegB64`,
 * `meta.snapshot_jpeg_b64`, `full_frame_path`, `user.profilePicture`) y este
 * módulo cuando ninguna instancia tenga trabajo pendiente.
 */

export const BACKFILL_BATCH_SIZE = 10;
export const BACKFILL_BATCH_PAUSE_MS = 250;
export const BACKFILL_INITIAL_DELAY_MS = 45_000;
export const BACKFILL_MAX_RUN_MS = 10 * 60_000;
export const BACKFILL_MAX_RETRIES = 12;
const RETRY_BASE_MS = 5 * 60_000;
const RETRY_MAX_MS = 60 * 60_000;
const FULL_FRAME_CLEAN_BATCH = 500;
const UPLOAD_TIMEOUT_MS = 15_000;
const FIRST_UUID = '00000000-0000-0000-0000-000000000000';
const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** Conteos de una tarea (o de la corrida entera, sumados). */
export interface BackfillCounts {
  moved: number;
  skipped: number;
  /** Fallas pasajeras (R2 caído, descarga con error): se reintenta luego. */
  failed: number;
  lostRace: number;
}

export interface BackfillReport {
  anomalies: BackfillCounts;
  pedestrianPassages: BackfillCounts;
  plateCrops: BackfillCounts;
  profilePictures: BackfillCounts;
  fullFramePathsCleared: number;
  /** `true` si hubo algo pasajero pendiente: conviene reintentar luego. */
  retry: boolean;
  /** La corrida se cortó por el tope de duración. */
  timedOut: boolean;
}

const emptyCounts = (): BackfillCounts => ({
  moved: 0,
  skipped: 0,
  failed: 0,
  lostRace: 0,
});

interface LegacyImageRow {
  id: string;
  organizationId: string | null;
  b64: string;
  at: Date | string;
  existing: string | null;
}

/** Tabla de imágenes en base64 por traspasar. */
interface ImageTask {
  label: string;
  select: string;
  /** UPDATE condicionado que fija la clave y limpia el origen: `[key, id]`. */
  set: string;
  /** Limpia el origen cuando la fila ya tenía clave (o el dato era vacío): `[id]`. */
  clear: string;
  buildKey(organizationId: string, at: Date, uuid?: UuidSource): string;
}

const IMAGE_TASKS = {
  anomalies: {
    label: 'anomalías',
    select: `SELECT id, "organizationId", "snapshotJpegB64" AS b64, "timestamp" AS at, "snapshotKey" AS existing
             FROM anomaly_events WHERE "snapshotJpegB64" IS NOT NULL AND id > $1 ORDER BY id LIMIT $2`,
    set: `WITH u AS (UPDATE anomaly_events SET "snapshotKey" = $1, "snapshotJpegB64" = NULL
                     WHERE id = $2 AND "snapshotKey" IS NULL AND "snapshotJpegB64" IS NOT NULL RETURNING id)
          SELECT count(*)::int AS n FROM u`,
    clear: `WITH u AS (UPDATE anomaly_events SET "snapshotJpegB64" = NULL
                      WHERE id = $1 AND "snapshotJpegB64" IS NOT NULL RETURNING id)
            SELECT count(*)::int AS n FROM u`,
    buildKey: anomalySnapshotKey,
  },
  pedestrianPassages: {
    label: 'pasos peatonales',
    select: `SELECT id, "organizationId", "snapshotJpegB64" AS b64, "crossedAt" AS at, "snapshotKey" AS existing
             FROM pedestrian_passages WHERE "snapshotJpegB64" IS NOT NULL AND id > $1 ORDER BY id LIMIT $2`,
    set: `WITH u AS (UPDATE pedestrian_passages SET "snapshotKey" = $1, "snapshotJpegB64" = NULL
                     WHERE id = $2 AND "snapshotKey" IS NULL AND "snapshotJpegB64" IS NOT NULL RETURNING id)
          SELECT count(*)::int AS n FROM u`,
    clear: `WITH u AS (UPDATE pedestrian_passages SET "snapshotJpegB64" = NULL
                      WHERE id = $1 AND "snapshotJpegB64" IS NOT NULL RETURNING id)
            SELECT count(*)::int AS n FROM u`,
    buildKey: pedestrianPassageSnapshotKey,
  },
  plateCrops: {
    label: 'recortes de patentes',
    select: `SELECT id, "organizationId", meta ->> 'snapshot_jpeg_b64' AS b64, "createdAt" AS at, "plateCropKey" AS existing
             FROM plate_detections WHERE "anonymizedAt" IS NULL AND meta ->> 'snapshot_jpeg_b64' IS NOT NULL AND id > $1 ORDER BY id LIMIT $2`,
    set: `WITH u AS (UPDATE plate_detections SET "plateCropKey" = $1, meta = meta - 'snapshot_jpeg_b64'
                     WHERE id = $2 AND "anonymizedAt" IS NULL AND "plateCropKey" IS NULL AND meta ->> 'snapshot_jpeg_b64' IS NOT NULL RETURNING id)
          SELECT count(*)::int AS n FROM u`,
    clear: `WITH u AS (UPDATE plate_detections SET meta = meta - 'snapshot_jpeg_b64'
                      WHERE id = $1 AND meta ->> 'snapshot_jpeg_b64' IS NOT NULL RETURNING id)
            SELECT count(*)::int AS n FROM u`,
    buildKey: plateCropKey,
  },
} satisfies Record<string, ImageTask>;

const FULL_FRAME_CLEAR_SQL = `WITH u AS (UPDATE plate_detections SET full_frame_path = NULL
  WHERE id IN (SELECT id FROM plate_detections WHERE full_frame_path IS NOT NULL LIMIT ${FULL_FRAME_CLEAN_BATCH})
  RETURNING id) SELECT count(*)::int AS n FROM u`;

const PROFILE_SELECT = `SELECT id, "profilePicture" AS url FROM "user"
  WHERE "anonymizedAt" IS NULL AND "profilePicture" IS NOT NULL AND "profilePictureKey" IS NULL AND id > $1 ORDER BY id LIMIT $2`;
// Solo cuentas NO anonimizadas ("viva"): una cuenta ya suprimida no resucita su
// foto; si la baja ganó la carrera, el UPDATE no afecta filas y se borra el objeto.
// `image` (campo nativo de better-auth) se limpia solo si repetía la misma URL.
const PROFILE_SET = `WITH u AS (UPDATE "user" SET "profilePictureKey" = $1, "profilePicture" = NULL,
    "image" = CASE WHEN "image" = $3 THEN NULL ELSE "image" END
  WHERE id = $2 AND "anonymizedAt" IS NULL AND "profilePictureKey" IS NULL AND "profilePicture" = $3 RETURNING id)
  SELECT count(*)::int AS n FROM u`;

/** SQL crudo del traspaso (expuesto para el test de contrato de parámetros). */
export const BACKFILL_SQL = {
  IMAGE_TASKS,
  FULL_FRAME_CLEAR_SQL,
  PROFILE_SELECT,
  PROFILE_SET,
} as const;

/** El almacenamiento falló: corta la corrida (la fila queda intacta). */
class StorageDownError extends Error {}

function strip(value: string): string {
  const match = /^data:[^;,]+;base64,/i.exec(value);
  return match ? value.slice(match[0].length) : value;
}

@Injectable()
export class MediaBackfillService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(MediaBackfillService.name);
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  private running = false;
  /** Pausa entre lotes (los tests la ponen en 0). */
  batchPauseMs = BACKFILL_BATCH_PAUSE_MS;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly storage: StorageService,
    private readonly config: ConfigService,
    @Inject(PROFILE_IMAGE_DOWNLOADER)
    private readonly downloader: ProfileImageDownloader,
  ) {}

  onApplicationBootstrap(): void {
    const enabled = parseBooleanFlag(
      'MEDIA_BACKFILL_ENABLED',
      this.config.get<string>('MEDIA_BACKFILL_ENABLED'),
      true,
    );
    if (!enabled) {
      this.logger.log(
        'Traspaso de imágenes a R2 desactivado (MEDIA_BACKFILL_ENABLED=false)',
      );
      return;
    }
    this.schedule(BACKFILL_INITIAL_DELAY_MS, 0);
  }

  onModuleDestroy(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule(delayMs: number, attempt: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      void this.run()
        .then((report) => {
          if (report.retry && attempt < BACKFILL_MAX_RETRIES) {
            this.schedule(
              Math.min(RETRY_BASE_MS * 2 ** attempt, RETRY_MAX_MS),
              attempt + 1,
            );
          }
        })
        .catch((error: unknown) => {
          this.logger.warn(`Falló el traspaso de imágenes: ${describe(error)}`);
          if (attempt < BACKFILL_MAX_RETRIES) {
            this.schedule(
              Math.min(RETRY_BASE_MS * 2 ** attempt, RETRY_MAX_MS),
              attempt + 1,
            );
          }
        });
    }, delayMs);
    this.timer.unref();
  }

  /** Una corrida completa. No lanza por datos ni por R2; sí por la BD. */
  async run(now: () => number = Date.now): Promise<BackfillReport> {
    const report: BackfillReport = {
      anomalies: emptyCounts(),
      pedestrianPassages: emptyCounts(),
      plateCrops: emptyCounts(),
      profilePictures: emptyCounts(),
      fullFramePathsCleared: 0,
      retry: false,
      timedOut: false,
    };
    if (this.running) return report;
    this.running = true;
    const deadline = now() + BACKFILL_MAX_RUN_MS;
    try {
      try {
        await this.moveImages(
          IMAGE_TASKS.anomalies,
          report.anomalies,
          deadline,
          now,
        );
        await this.moveImages(
          IMAGE_TASKS.pedestrianPassages,
          report.pedestrianPassages,
          deadline,
          now,
        );
        await this.moveImages(
          IMAGE_TASKS.plateCrops,
          report.plateCrops,
          deadline,
          now,
        );
        await this.moveProfilePictures(report.profilePictures, deadline, now);
      } catch (error) {
        if (!(error instanceof StorageDownError)) throw error;
        report.retry = true;
        this.logger.warn(
          'R2 no respondió durante el traspaso: se reintenta más tarde',
        );
      }
      report.fullFramePathsCleared = await this.clearFullFramePaths();
      report.timedOut = now() >= deadline;
      const all = [
        report.anomalies,
        report.pedestrianPassages,
        report.plateCrops,
        report.profilePictures,
      ];
      if (all.some((c) => c.failed > 0) || report.timedOut) report.retry = true;
      this.logSummary(report, all);
      return report;
    } finally {
      this.running = false;
    }
  }

  private logSummary(report: BackfillReport, all: BackfillCounts[]): void {
    const total = all.reduce(
      (sum, c) => ({
        moved: sum.moved + c.moved,
        skipped: sum.skipped + c.skipped,
        failed: sum.failed + c.failed,
        lostRace: sum.lostRace + c.lostRace,
      }),
      emptyCounts(),
    );
    if (
      total.moved + total.skipped + total.failed + total.lostRace === 0 &&
      report.fullFramePathsCleared === 0
    ) {
      return; // nada pendiente: inerte y silencioso
    }
    this.logger.log(
      `Traspaso a R2: ${total.moved} movidas, ${total.skipped} omitidas (datos inválidos), ${total.failed} con falla pasajera, ${total.lostRace} ganadas por otra instancia, ${report.fullFramePathsCleared} rutas full_frame_path limpiadas${report.retry ? ' (queda trabajo: se reintenta)' : ''}`,
    );
  }

  private async pause(): Promise<void> {
    if (this.batchPauseMs > 0) {
      await new Promise<void>((resolve) =>
        setTimeout(resolve, this.batchPauseMs),
      );
    }
  }

  private async count(sql: string, params: unknown[]): Promise<number> {
    const rows = await this.dataSource.query<Array<{ n: number }>>(sql, params);
    return Number(rows[0]?.n ?? 0);
  }

  /** Sube; si falla, corta la corrida con la fila intacta. */
  private async upload(
    key: string,
    body: Buffer,
    contentType: string,
  ): Promise<void> {
    try {
      await this.storage.put(key, body, contentType, {
        timeoutMs: UPLOAD_TIMEOUT_MS,
      });
    } catch {
      throw new StorageDownError();
    }
  }

  /** El UPDATE perdió: borra el objeto recién subido (mejor esfuerzo). */
  private async discard(key: string): Promise<void> {
    try {
      await this.storage.delete(key);
    } catch (error) {
      // Sin la clave en el log: el lifecycle del bucket barre lo que quede.
      this.logger.warn(
        `No se pudo borrar un objeto subido de más: ${describe(error)}`,
      );
    }
  }

  private async moveImages(
    task: ImageTask,
    counts: BackfillCounts,
    deadline: number,
    now: () => number,
  ): Promise<void> {
    let cursor = FIRST_UUID;
    for (;;) {
      if (now() >= deadline) return;
      const rows = await this.dataSource.query<LegacyImageRow[]>(task.select, [
        cursor,
        BACKFILL_BATCH_SIZE,
      ]);
      if (rows.length === 0) return;
      for (const row of rows) {
        cursor = row.id;
        await this.moveImage(task, row, counts);
      }
      if (rows.length < BACKFILL_BATCH_SIZE) return;
      await this.pause();
    }
  }

  private async moveImage(
    task: ImageTask,
    row: LegacyImageRow,
    counts: BackfillCounts,
  ): Promise<void> {
    const raw = strip(row.b64).trim();
    // Origen vacío, o la fila ya tiene clave: solo se limpia el origen.
    if (raw === '' || row.existing) {
      await this.count(task.clear, [row.id]);
      return;
    }
    const bytes = Buffer.from(raw, 'base64');
    if (!hasJpegSignature(bytes)) {
      counts.skipped += 1;
      this.logger.warn(
        `Traspaso (${task.label}): imagen legacy inválida, se omite y se conserva`,
      );
      return;
    }
    if (!row.organizationId || !UUID_PATTERN.test(row.organizationId)) {
      counts.skipped += 1;
      this.logger.warn(
        `Traspaso (${task.label}): fila sin condominio, se omite y se conserva`,
      );
      return;
    }
    const at = new Date(row.at);
    const key = task.buildKey(
      row.organizationId,
      Number.isNaN(at.getTime()) ? new Date() : at,
    );
    await this.upload(key, bytes, 'image/jpeg');
    if ((await this.count(task.set, [key, row.id])) > 0) {
      counts.moved += 1;
    } else {
      counts.lostRace += 1;
      await this.discard(key);
    }
  }

  private async moveProfilePictures(
    counts: BackfillCounts,
    deadline: number,
    now: () => number,
  ): Promise<void> {
    let cursor = FIRST_UUID;
    for (;;) {
      if (now() >= deadline) return;
      const rows = await this.dataSource.query<
        Array<{ id: string; url: string }>
      >(PROFILE_SELECT, [cursor, BACKFILL_BATCH_SIZE]);
      if (rows.length === 0) return;
      for (const row of rows) {
        cursor = row.id;
        await this.moveProfilePicture(row, counts);
      }
      if (rows.length < BACKFILL_BATCH_SIZE) return;
      await this.pause();
    }
  }

  private async moveProfilePicture(
    row: { id: string; url: string },
    counts: BackfillCounts,
  ): Promise<void> {
    const download = await this.downloader.download(row.url);
    if (download.kind === 'permanent') {
      counts.skipped += 1;
      // Sin la URL (puede ser personal): solo el motivo.
      this.logger.warn(
        `Traspaso (fotos de perfil): no se puede descargar (${download.reason}), se conserva la referencia`,
      );
      return;
    }
    if (download.kind === 'transient') {
      counts.failed += 1;
      this.logger.warn(
        `Traspaso (fotos de perfil): descarga fallida (${download.reason}), se reintenta`,
      );
      return;
    }
    const contentType =
      download.extension === 'jpg'
        ? 'image/jpeg'
        : `image/${download.extension}`;
    const key = profilePictureKey(row.id, download.extension);
    await this.upload(key, download.bytes, contentType);
    if ((await this.count(PROFILE_SET, [key, row.id, row.url])) > 0) {
      counts.moved += 1;
    } else {
      counts.lostRace += 1;
      await this.discard(key);
    }
  }

  /** `full_frame_path` no tiene archivo accesible: se limpia por lotes. */
  private async clearFullFramePaths(): Promise<number> {
    let total = 0;
    for (;;) {
      const cleared = await this.count(FULL_FRAME_CLEAR_SQL, []);
      total += cleared;
      if (cleared < FULL_FRAME_CLEAN_BATCH) return total;
      await this.pause();
    }
  }
}
