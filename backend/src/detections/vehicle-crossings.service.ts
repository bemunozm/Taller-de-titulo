import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository, type SelectQueryBuilder } from 'typeorm';
import { METRICS_EXPORT_MAX_ROWS } from '../dashboard/metrics/metrics.constants';
import { Camera } from '../cameras/entities/camera.entity';
import { loadCameraNames } from '../cameras/camera-names';
import {
  parseLprCrossingMatchAfterSeconds,
  parseLprCrossingMatchBeforeSeconds,
} from '../config/env.validation';
import type { FamilyScope } from '../common/tenant/tenant-actor';
import { applyTenantFilter } from '../common/tenant/tenant-context.util';
import type { TenantContext } from '../common/tenant/tenant-context.types';
import { normalizeChileanPlate } from '../common/utils/chilean-format.util';
import { errorMessage } from '../common/utils/error-message.util';
import { MediaService, type MediaImage } from '../storage/media.service';
import { decodeJpegBase64 } from '../storage/jpeg-image';
import {
  vehicleCrossingFrameKey,
  vehicleCrossingSnapshotKey,
} from '../storage/object-keys';
import type { CreateVehicleCrossingDto } from './dto/create-vehicle-crossing.dto';
import type { ListVehicleCrossingsQueryDto } from './dto/list-vehicle-crossings-query.dto';
import {
  DEFAULT_ATTEMPTS_LIMIT,
  MAX_ATTEMPTS_LIMIT,
} from './dto/list-attempts-query.dto';
import {
  VehicleCrossing,
  type CrossingReadBy,
} from './entities/vehicle-crossing.entity';

/** Cuánto en el futuro / pasado puede estar `crossedAt` (reloj del worker vs. backend). */
export const CROSSING_MAX_FUTURE_MS = 60_000;
export const CROSSING_MAX_PAST_MS = 24 * 60 * 60 * 1000;

const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** Código de Postgres de una violación de índice único. */
const UNIQUE_VIOLATION = '23505';

/** Lo que devuelve la ingesta (`201`): el worker solo mira el código HTTP. */
export interface IngestedCrossing {
  id: string;
  readBy: CrossingReadBy;
  counted: boolean;
  passageId: string | null;
}

/** Un cruce como lo ve la API de trazabilidad (contracts/vehicle-crossings.json -> list.item). */
export interface VehicleCrossingItem {
  id: string;
  cameraId: string;
  cameraName: string | null;
  direction: VehicleCrossing['direction'];
  crossedAt: string;
  firstSeenAt: string;
  wokeAt: string | null;
  readBy: CrossingReadBy;
  counted: boolean;
  passageId: string | null;
  hasSnapshot: boolean;
  hasFrame: boolean;
}

interface PassageRow {
  id: string;
  organizationId: string;
  plate: string;
  direction: string;
  anonymizedAt: Date | null;
}

interface CandidateRow {
  id: string;
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === UNIQUE_VIOLATION
  );
}

/**
 * Cruces de vehículo (`contracts/vehicle-crossings.json`): ingesta del worker
 * LPR, vinculación con las pasadas (lecturas de patente) y lectura para la
 * trazabilidad.
 *
 * Vinculación (solo cruces CONTADOS, `lprSettings.countsTraffic`): un cruce con
 * patente se enlaza a la pasada de esa patente; sin patente, a la pasada más
 * cercana del mismo condominio y sentido dentro de la ventana que ningún otro
 * cruce tenga. La ventana es asimétrica, porque la cámara que lee ve al
 * vehículo antes de que cruce: la última lectura de la pasada (`lastSeenAt`, no
 * `updatedAt`, que también cambia al enmascarar) no puede ser anterior a
 * `firstSeenAt` del cruce menos `LPR_CROSSING_MATCH_BEFORE_SECONDS`, y la
 * primera (`firstSeenAt`) no puede ser posterior a `crossedAt` más
 * `LPR_CROSSING_MATCH_AFTER_SECONDS`. Cuando llega (o se actualiza) una pasada se
 * reintenta con los cruces pendientes (`relinkPassage`). Una pasada se enlaza
 * a lo sumo a UN cruce: lo garantiza la BD (índice único parcial sobre
 * `passageId`) y el candado de la fila de la pasada (`FOR UPDATE`) en cada
 * enlace. Los cruces de cámaras que no cuentan no consumen pasadas.
 */
@Injectable()
export class VehicleCrossingsService implements OnModuleDestroy {
  private readonly logger = new Logger(VehicleCrossingsService.name);
  private readonly beforeSeconds: number;
  private readonly afterSeconds: number;
  private readonly inFlight = new Set<Promise<void>>();

  constructor(
    @InjectRepository(VehicleCrossing)
    private readonly crossings: Repository<VehicleCrossing>,
    @InjectRepository(Camera)
    private readonly cameras: Repository<Camera>,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly media: MediaService,
    configService: ConfigService,
  ) {
    this.beforeSeconds = parseLprCrossingMatchBeforeSeconds(
      configService.get<string>('LPR_CROSSING_MATCH_BEFORE_SECONDS'),
    );
    this.afterSeconds = parseLprCrossingMatchAfterSeconds(
      configService.get<string>('LPR_CROSSING_MATCH_AFTER_SECONDS'),
      configService.get<string>('LPR_CROSSING_MATCH_SECONDS'),
    );
  }

  /** Espera los reenlaces en vuelo (cierre ordenado y tests). */
  async flush(): Promise<void> {
    while (this.inFlight.size > 0) {
      await Promise.all([...this.inFlight]);
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.flush();
  }

  // ------------------------------------------------------------------ ingesta

  async ingest(
    dto: CreateVehicleCrossingDto,
    keyOrganizationId: string,
    now: Date = new Date(),
  ): Promise<IngestedCrossing> {
    const camera = await this.requireCameraOfOrganization(
      dto.cameraId,
      keyOrganizationId,
    );
    this.assertPlausibleTimes(dto, now.getTime());

    const crossedAt = new Date(dto.crossedAt);
    const existing = await this.crossings.findOne({
      where: {
        organizationId: keyOrganizationId,
        cameraId: camera.id,
        vehicleUid: dto.vehicleUid,
        crossedAt,
      },
    });
    if (existing) return this.toIngested(existing);

    const plate = this.normalizePlate(dto.plate);
    const counted = camera.lprSettings?.countsTraffic === true;
    const snapshot = this.decodeImage(
      dto.snapshot_jpeg_b64,
      'snapshot_jpeg_b64',
    );
    const frame = this.decodeImage(
      dto.full_frame_jpeg_b64,
      'full_frame_jpeg_b64',
    );
    const snapshotKey = snapshot
      ? vehicleCrossingSnapshotKey(keyOrganizationId, now)
      : null;
    const frameKey = frame
      ? vehicleCrossingFrameKey(keyOrganizationId, now)
      : null;
    const stored = await Promise.all([
      this.upload(snapshotKey, snapshot),
      this.upload(frameKey, frame),
    ]);

    const entity = this.crossings.create({
      organizationId: keyOrganizationId,
      cameraId: camera.id,
      vehicleUid: dto.vehicleUid,
      direction: dto.direction,
      crossedAt,
      firstSeenAt: new Date(dto.firstSeenAt),
      wokeAt: dto.wokeAt === undefined ? null : new Date(dto.wokeAt),
      plate,
      passageId: null,
      readBy: plate ? 'self' : 'none',
      counted,
      snapshotKey: stored[0] ? snapshotKey : null,
      frameKey: stored[1] ? frameKey : null,
      anonymizedAt: null,
    });

    let saved: VehicleCrossing;
    try {
      saved = await this.crossings.save(entity);
    } catch (error) {
      // Imágenes huérfanas: nadie las referencia.
      await this.discardImages([entity.snapshotKey, entity.frameKey]);
      if (isUniqueViolation(error)) {
        const winner = await this.crossings.findOne({
          where: {
            organizationId: keyOrganizationId,
            cameraId: camera.id,
            vehicleUid: dto.vehicleUid,
            crossedAt,
          },
        });
        if (winner) return this.toIngested(winner);
      }
      throw error;
    }

    if (counted) {
      try {
        await this.linkCrossing(saved, camera);
        saved =
          (await this.crossings.findOne({ where: { id: saved.id } })) ?? saved;
      } catch (error) {
        // El cruce ya está guardado: sin enlace queda como lo dejó la ingesta
        // y se reintenta cuando llegue una pasada (`relinkPassage`).
        this.logger.error(
          `No se pudo vincular el cruce ${saved.id}: ${errorMessage(error)}`,
        );
      }
    }
    return this.toIngested(saved);
  }

  /**
   * Llamado tras guardar o actualizar una pasada: enlaza a ella el cruce
   * contado pendiente que le corresponda. Fire-and-forget y a prueba de
   * fallos: la apertura del portón no puede depender de esto.
   */
  relinkPassage(passageId: string): void {
    const task = this.linkPassage(passageId).catch((error: unknown) => {
      this.logger.error(
        `No se pudo re-vincular la pasada ${passageId}: ${errorMessage(error)}`,
      );
    });
    this.inFlight.add(task);
    void task.finally(() => this.inFlight.delete(task));
  }

  // ----------------------------------------------------------- vinculación

  /**
   * Enlaza un cruce contado a su pasada (ver la doc de la clase). Una
   * transacción: bloquea la pasada candidata (`FOR UPDATE SKIP LOCKED`, así
   * dos cruces simultáneos nunca toman la misma) y escribe el enlace.
   */
  async linkCrossing(crossing: VehicleCrossing, camera: Camera): Promise<void> {
    try {
      await this.linkCrossingOnce(crossing, camera);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      // Otra transacción tomó esa pasada entre la selección y el enlace (el índice único
      // impidió el doble enlace). La transacción abortó: se reintenta UNA vez con la
      // siguiente candidata; si vuelve a chocar, el cruce queda pendiente (lo toma
      // `relinkPassage`) sin error.
      try {
        await this.linkCrossingOnce(crossing, camera);
      } catch (retryError) {
        if (!isUniqueViolation(retryError)) throw retryError;
        this.logger.warn(
          `Cruce ${crossing.id}: su pasada candidata fue tomada por otro cruce dos veces seguidas; queda pendiente de re-vinculación`,
        );
      }
    }
  }

  private async linkCrossingOnce(
    crossing: VehicleCrossing,
    camera: Camera,
  ): Promise<void> {
    const cameraRefs = this.cameraReferences(camera);
    await this.dataSource.transaction(async (manager) => {
      const candidates: CandidateRow[] = await manager.query(
        `SELECT p."id" FROM "vehicle_passages" p
         WHERE p."organizationId" = $1
           AND p."anonymizedAt" IS NULL
           AND (p."direction" = $2 OR ($5::text IS NOT NULL AND p."direction" = 'unknown'))
           AND p."firstSeenAt" <= $3::timestamptz + make_interval(secs => $4::double precision)
           AND p."lastSeenAt" >= $6::timestamptz - make_interval(secs => $7::double precision)
           AND ($5::text IS NULL OR p."plate" = $5)
           AND NOT EXISTS (SELECT 1 FROM "vehicle_crossings" c WHERE c."passageId" = p."id")
           AND ($5::text IS NOT NULL OR NOT EXISTS (
                 SELECT 1 FROM "vehicle_crossings" s
                 WHERE s."organizationId" = p."organizationId" AND s."counted" = true
                   AND s."passageId" IS NULL AND s."plate" = p."plate"
                   AND (s."direction" = p."direction" OR p."direction" = 'unknown')
                   AND s."crossedAt" >= p."firstSeenAt" - make_interval(secs => $4::double precision)
                   AND s."firstSeenAt" <= p."lastSeenAt" + make_interval(secs => $7::double precision)))
         ORDER BY GREATEST(0, EXTRACT(EPOCH FROM (p."firstSeenAt" - $3::timestamptz)),
                              EXTRACT(EPOCH FROM ($3::timestamptz - p."lastSeenAt"))) ASC,
                  (p."firstSeenAt" <= $3::timestamptz) DESC,
                  ABS(EXTRACT(EPOCH FROM (p."firstSeenAt" - $3::timestamptz))) ASC,
                  p."id" ASC
         LIMIT 1
         FOR UPDATE OF p SKIP LOCKED`,
        [
          crossing.organizationId,
          crossing.direction,
          crossing.crossedAt,
          this.afterSeconds,
          crossing.plate,
          crossing.firstSeenAt,
          this.beforeSeconds,
        ],
      );
      const passageId = candidates[0]?.id;
      if (!passageId) return;
      const readBy = await this.readByFor(
        manager,
        crossing.plate,
        passageId,
        cameraRefs,
      );
      await manager.query(
        `UPDATE "vehicle_crossings" SET "passageId" = $2, "readBy" = $3
         WHERE "id" = $1 AND "passageId" IS NULL AND "anonymizedAt" IS NULL`,
        [crossing.id, passageId, readBy],
      );
    });
  }

  /** Lado de la pasada: enlaza a ella el cruce contado pendiente que le corresponda. */
  async linkPassage(passageId: string): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const passages: PassageRow[] = await manager.query(
        `SELECT "id", "organizationId", "plate", "direction", "anonymizedAt"
         FROM "vehicle_passages" WHERE "id" = $1 FOR UPDATE`,
        [passageId],
      );
      const passage = passages[0];
      if (!passage || passage.anonymizedAt) return;
      const taken: CandidateRow[] = await manager.query(
        `SELECT "id" FROM "vehicle_crossings" WHERE "passageId" = $1 LIMIT 1`,
        [passageId],
      );
      if (taken.length > 0) return;
      const candidates: Array<
        CandidateRow & { cameraId: string; plate: string | null }
      > = await manager.query(
        `SELECT c."id", c."cameraId", c."plate"
           FROM "vehicle_crossings" c, "vehicle_passages" p
           WHERE p."id" = $1
             AND c."organizationId" = p."organizationId"
             AND c."counted" = true AND c."passageId" IS NULL AND c."anonymizedAt" IS NULL
             AND c."crossedAt" >= p."firstSeenAt" - make_interval(secs => $2::double precision)
             AND c."firstSeenAt" <= p."lastSeenAt" + make_interval(secs => $3::double precision)
             AND (
               (c."plate" IS NOT NULL AND c."plate" = p."plate"
                  AND (c."direction" = p."direction" OR p."direction" = 'unknown'))
               OR (c."plate" IS NULL AND c."direction" = p."direction")
             )
           ORDER BY (c."plate" IS NOT NULL) DESC,
                    GREATEST(0, EXTRACT(EPOCH FROM (p."firstSeenAt" - c."crossedAt")),
                                EXTRACT(EPOCH FROM (c."crossedAt" - p."lastSeenAt"))) ASC,
                    (p."firstSeenAt" <= c."crossedAt") DESC,
                    ABS(EXTRACT(EPOCH FROM (p."firstSeenAt" - c."crossedAt"))) ASC,
                    c."id" ASC
           LIMIT 1
           FOR UPDATE OF c SKIP LOCKED`,
        [passageId, this.afterSeconds, this.beforeSeconds],
      );
      const crossing = candidates[0];
      if (!crossing) return;
      const camera = await this.cameras.findOne({
        where: { id: crossing.cameraId },
        select: { id: true, mountPath: true },
      });
      const readBy = await this.readByFor(
        manager,
        crossing.plate,
        passageId,
        camera ? this.cameraReferences(camera) : [crossing.cameraId],
      );
      await manager.query(
        `UPDATE "vehicle_crossings" SET "passageId" = $2, "readBy" = $3
         WHERE "id" = $1 AND "passageId" IS NULL AND "anonymizedAt" IS NULL`,
        [crossing.id, passageId, readBy],
      );
    });
  }

  /**
   * `self` si el cruce trajo patente, o si la propia cámara del cruce leyó la
   * pasada; `other_camera` si la leyó otra.
   */
  private async readByFor(
    manager: { query: (sql: string, params?: unknown[]) => Promise<unknown> },
    plate: string | null,
    passageId: string,
    cameraRefs: string[],
  ): Promise<CrossingReadBy> {
    if (plate) return 'self';
    const rows = (await manager.query(
      `SELECT EXISTS (SELECT 1 FROM "plate_detections" d
                      WHERE d."passageId" = $1 AND d."cameraId" = ANY($2::text[])) AS "own"`,
      [passageId, cameraRefs],
    )) as Array<{ own: boolean }>;
    return rows[0]?.own === true ? 'self' : 'other_camera';
  }

  // ----------------------------------------------------------------- lectura

  /**
   * `GET /detections/vehicle-crossings`. Solo para quien ve TODO el
   * condominio: con alcance de familia (`familyScope` no nulo) no hay cruces
   * que mostrar (no están ligados a ninguna de sus patentes) y la página sale
   * vacía.
   */
  async findPage(
    query: ListVehicleCrossingsQueryDto,
    tenantScope: TenantContext,
    familyScope: FamilyScope | null,
  ): Promise<{ items: VehicleCrossingItem[]; total: number }> {
    if (familyScope !== null) return { items: [], total: 0 };
    const qb = this.crossings
      .createQueryBuilder('crossing')
      .orderBy('crossing.crossedAt', 'DESC')
      .addOrderBy('crossing.id', 'ASC')
      .take(Math.min(query.limit ?? DEFAULT_ATTEMPTS_LIMIT, MAX_ATTEMPTS_LIMIT))
      .skip(query.offset ?? 0);
    applyTenantFilter(qb, 'crossing', tenantScope);
    this.applyFilters(qb, query);
    const [rows, total] = await qb.getManyAndCount();
    return { items: await this.toItems(rows), total };
  }

  /**
   * `GET /detections/vehicle-crossings/export`: los mismos filtros, alcance y
   * forma de ítem que la lista, sin paginar, con tope duro de
   * `METRICS_EXPORT_MAX_ROWS` filas (el más nuevo primero). Para el CSV.
   */
  async exportItems(
    query: ListVehicleCrossingsQueryDto,
    tenantScope: TenantContext,
    familyScope: FamilyScope | null,
  ): Promise<{ items: VehicleCrossingItem[] }> {
    if (familyScope !== null) return { items: [] };
    const qb = this.crossings
      .createQueryBuilder('crossing')
      .orderBy('crossing.crossedAt', 'DESC')
      .addOrderBy('crossing.id', 'ASC')
      .take(METRICS_EXPORT_MAX_ROWS);
    applyTenantFilter(qb, 'crossing', tenantScope);
    this.applyFilters(qb, query);
    return { items: await this.toItems(await qb.getMany()) };
  }

  private applyFilters(
    qb: SelectQueryBuilder<VehicleCrossing>,
    query: ListVehicleCrossingsQueryDto,
  ): void {
    if (query.from) {
      qb.andWhere('crossing.crossedAt >= :from', {
        from: new Date(query.from),
      });
    }
    if (query.to) {
      qb.andWhere('crossing.crossedAt <= :to', { to: new Date(query.to) });
    }
    if (query.cameraId) {
      qb.andWhere('crossing.cameraId = :cameraId', {
        cameraId: query.cameraId,
      });
    }
    if (query.readBy) {
      qb.andWhere('crossing.readBy = :readBy', { readBy: query.readBy });
    }
    if (query.counted !== undefined) {
      qb.andWhere('crossing.counted = :counted', { counted: query.counted });
    }
  }

  private async toItems(
    rows: VehicleCrossing[],
  ): Promise<VehicleCrossingItem[]> {
    const names = await loadCameraNames(
      this.cameras,
      rows.map((row) => row.cameraId),
    );
    return rows.map((row) => this.toItem(row, names.get(row.cameraId) ?? null));
  }

  /** Imagen de un cruce con el mismo alcance que el listado; `null` = 404. */
  async findImage(
    id: string,
    kind: 'snapshot' | 'frame',
    tenantScope: TenantContext,
    familyScope: FamilyScope | null,
  ): Promise<MediaImage | null> {
    if (familyScope !== null) return null;
    const qb = this.crossings
      .createQueryBuilder('crossing')
      .where('crossing.id = :id', { id })
      .andWhere('crossing.anonymizedAt IS NULL');
    applyTenantFilter(qb, 'crossing', tenantScope);
    const crossing = await qb.getOne();
    if (!crossing) return null;
    const key = kind === 'snapshot' ? crossing.snapshotKey : crossing.frameKey;
    return key ? await this.media.readImage(key) : null;
  }

  // ----------------------------------------------------------------- helpers

  private toItem(
    row: VehicleCrossing,
    cameraName: string | null,
  ): VehicleCrossingItem {
    return {
      id: row.id,
      cameraId: row.cameraId,
      cameraName,
      direction: row.direction,
      crossedAt: row.crossedAt.toISOString(),
      firstSeenAt: row.firstSeenAt.toISOString(),
      wokeAt: row.wokeAt ? row.wokeAt.toISOString() : null,
      readBy: row.readBy,
      counted: row.counted,
      passageId: row.passageId,
      hasSnapshot: row.snapshotKey !== null,
      hasFrame: row.frameKey !== null,
    };
  }

  private toIngested(row: VehicleCrossing): IngestedCrossing {
    return {
      id: row.id,
      readBy: row.readBy,
      counted: row.counted,
      passageId: row.passageId,
    };
  }

  private cameraReferences(camera: Pick<Camera, 'id' | 'mountPath'>): string[] {
    const refs = new Set([camera.id]);
    if (camera.mountPath) {
      refs.add(camera.mountPath);
      refs.add(`${camera.mountPath}_guardia`);
    }
    return [...refs];
  }

  private normalizePlate(raw: string | undefined): string | null {
    if (raw === undefined) return null;
    const plate = normalizeChileanPlate(raw);
    return plate.length > 0 ? plate : null;
  }

  private assertPlausibleTimes(
    dto: CreateVehicleCrossingDto,
    nowMs: number,
  ): void {
    if (
      dto.crossedAt > nowMs + CROSSING_MAX_FUTURE_MS ||
      dto.crossedAt < nowMs - CROSSING_MAX_PAST_MS
    ) {
      throw new BadRequestException(
        'crossedAt fuera de la ventana creíble (hasta 60 s en el futuro y 24 h en el pasado)',
      );
    }
    if (dto.firstSeenAt > dto.crossedAt) {
      throw new BadRequestException(
        'firstSeenAt no puede ser posterior a crossedAt',
      );
    }
  }

  /** Una imagen inválida NO pierde el cruce: se descarta y se guarda sin ella. */
  private decodeImage(value: string | undefined, field: string): Buffer | null {
    if (value === undefined) return null;
    try {
      return decodeJpegBase64(value, field);
    } catch (error) {
      this.logger.warn(
        `Cruce de vehículo: ${field} inválida, se guarda sin ella (${errorMessage(error)})`,
      );
      return null;
    }
  }

  /** `true` si la imagen quedó en R2 o en la cola de respaldo. Nunca lanza. */
  private async upload(
    key: string | null,
    body: Buffer | null,
  ): Promise<boolean> {
    if (!key || !body) return false;
    try {
      return (await this.media.storeImage(key, body)) !== 'dropped';
    } catch (error) {
      this.logger.error(
        `Cruce de vehículo: falló la subida de una imagen: ${errorMessage(error)}`,
      );
      return false;
    }
  }

  private async discardImages(keys: Array<string | null>): Promise<void> {
    const present = keys.filter((key): key is string => key !== null);
    if (present.length === 0) return;
    try {
      await this.media.deleteImages(present);
    } catch {
      // Best-effort: el lifecycle del bucket barre los huérfanos.
    }
  }

  /** 403 si la cámara no existe o no es del condominio de la API key (no revela qué existe). */
  private async requireCameraOfOrganization(
    cameraIdOrMount: string,
    keyOrganizationId: string,
  ): Promise<Camera> {
    const cleanId = cameraIdOrMount.replace('_guardia', '');
    const camera = await this.cameras.findOne({
      where: UUID_PATTERN.test(cleanId)
        ? { id: cleanId }
        : { mountPath: cleanId },
    });
    if (!camera || camera.organizationId !== keyOrganizationId) {
      this.logger.warn(
        `Cruce rechazado: la cámara ${cameraIdOrMount.slice(0, 64)} no pertenece al condominio de la API key`,
      );
      throw new ForbiddenException(
        'La cámara no pertenece al condominio de la API key de servicio',
      );
    }
    return camera;
  }
}
