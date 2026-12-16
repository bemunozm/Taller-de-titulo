import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import {
  Between,
  LessThanOrEqual,
  MoreThanOrEqual,
  Repository,
  type FindOperator,
  type FindOptionsSelect,
  type FindOptionsWhere,
} from 'typeorm';
import { Camera } from '../cameras/entities/camera.entity';
import { loadCameraNames } from '../cameras/camera-names';
import { isFaceEnrollmentEnabled } from '../biometrics/face-enrollment-flag';
import {
  assertCoherentIdentity,
  FaceIdentificationRecorder,
} from '../biometrics/face-identification.recorder';
import {
  guardianFaceModeCapturesFace,
  guardianFaceModeIdentifies,
} from '../cameras/guardian-face-mode';
import {
  canViewWholeCondominium,
  type TenantActor,
} from '../common/tenant/tenant-actor';
import { scopeWhere } from '../common/tenant/tenant-context.util';
import type { CreatePedestrianPassageDto } from './dto/create-pedestrian-passage.dto';
import {
  DEFAULT_PASSAGES_LIMIT,
  MAX_PASSAGES_LIMIT,
  type ListPedestrianPassagesQueryDto,
  type PedestrianPassageStatsQueryDto,
} from './dto/list-pedestrian-passages-query.dto';
import { PedestrianPassage } from './entities/pedestrian-passage.entity';
import { PedestrianPassageFaceShot } from './entities/pedestrian-passage-face-shot.entity';
import {
  sanitizeAggregation,
  sanitizeCrops,
  sanitizeFaceShots,
  type DecodedFaceShot,
} from './face-shots';
import { MediaService, type MediaImage } from '../storage/media.service';
import { decodeOptionalJpegBase64 } from '../storage/jpeg-image';
import {
  pedestrianPassageFaceKey,
  pedestrianPassageFaceShotKey,
  pedestrianPassageSnapshotKey,
} from '../storage/object-keys';
import { loadSnapshotPresence } from '../storage/snapshot-presence';
import { MAX_PASSAGE_FACE_B64_LENGTH } from './pedestrian-passage.types';
import type {
  PedestrianPassageDetail,
  PedestrianPassageListItem,
  PedestrianPassagePage,
  PedestrianPassageStats,
} from './pedestrian-passage.types';

const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** Sufijo con el que el worker manager distingue el worker Guardián de una cámara. */
const GUARDIAN_WORKER_SUFFIX = /_guardia$/;

/** Columnas de un paso SIN la foto (listados). */
const PASSAGE_SUMMARY_SELECT: FindOptionsSelect<PedestrianPassage> = {
  id: true,
  organizationId: true,
  cameraId: true,
  direction: true,
  crossedAt: true,
  faceKey: true,
  faceQuality: true,
};

/**
 * Bitácora peatonal del Guardián: ingesta del worker (API key de servicio) y
 * lectura de la UI (sesión humana).
 *
 * Esto NO es el canal de anomalías, y por eso el servicio no inyecta
 * `VisionAnalysisService` ni `NotificationsGateway`: un paso no pasa por la
 * IA (no consume el presupuesto de visión), no se emite por WebSocket y no
 * genera notificaciones. Tampoco identifica personas.
 */
@Injectable()
export class PedestrianPassagesService {
  private readonly logger = new Logger(PedestrianPassagesService.name);

  constructor(
    @InjectRepository(PedestrianPassage)
    private readonly passagesRepository: Repository<PedestrianPassage>,
    @InjectRepository(Camera)
    private readonly cameraRepository: Repository<Camera>,
    private readonly media: MediaService,
    private readonly faceIdentifications: FaceIdentificationRecorder,
    private readonly config: ConfigService,
    @InjectRepository(PedestrianPassageFaceShot)
    private readonly faceShotsRepository: Repository<PedestrianPassageFaceShot>,
  ) {}

  /**
   * Resuelve la cámara del paso (UUID o mountPath, con o sin `_guardia`)
   * ACOTADA al condominio de la API key: la cámara de otro condominio, la
   * inexistente y la legacy sin condominio responden igual (403, sin revelar
   * qué cámaras existen en otros condominios). Devuelve el id real y si la
   * cámara tiene el rostro encendido (`guardianFaceMode`).
   */
  private async resolveCamera(
    rawCameraId: string,
    keyOrganizationId: string,
  ): Promise<{ id: string; capturesFace: boolean; identifies: boolean }> {
    const cleanId = rawCameraId.replace(GUARDIAN_WORKER_SUFFIX, '');
    const where: FindOptionsWhere<Camera>[] = [];
    if (UUID_PATTERN.test(cleanId)) {
      where.push({ id: cleanId, organizationId: keyOrganizationId });
    }
    where.push({ mountPath: cleanId, organizationId: keyOrganizationId });

    // Solo id, condominio y nivel de rostro: la entidad Camera trae la URL RTSP cifrada.
    const camera = await this.cameraRepository.findOne({
      where,
      select: { id: true, organizationId: true, guardianFaceMode: true },
    });
    if (!camera || camera.organizationId !== keyOrganizationId) {
      this.logger.warn(
        `Paso peatonal rechazado: la cámara ${rawCameraId} no pertenece al condominio de la API key`,
      );
      throw new ForbiddenException(
        'La cámara no pertenece al condominio de la API key de servicio',
      );
    }
    return {
      id: camera.id,
      capturesFace: guardianFaceModeCapturesFace(camera.guardianFaceMode),
      identifies: guardianFaceModeIdentifies(camera.guardianFaceMode),
    };
  }

  /**
   * `POST /pedestrian-passages`: guarda un paso. `cameraId` llega como UUID o
   * como mountPath y se guarda SIEMPRE el id real de la cámara. La cámara debe
   * ser del condominio de la key (si no, 403 y no se guarda nada). `crossedAt`
   * (ms epoch, ya validado por el DTO) se guarda como `timestamptz`.
   */
  async createPassage(
    dto: CreatePedestrianPassageDto,
    keyOrganizationId: string,
  ): Promise<{ id: string }> {
    const {
      id: cameraId,
      capturesFace,
      identifies,
    } = await this.resolveCamera(dto.cameraId, keyOrganizationId);

    // Identificación facial en sombra: solo se guarda con el nivel `shadow` Y
    // el interruptor global `FACE_ENROLLMENT_ENABLED` encendido (el apagado
    // vale en el servidor); si no, se descarta en silencio y el paso se
    // registra igual. Las incoherencias responden 400 ANTES de guardar nada.
    const storesIdentity = identifies && isFaceEnrollmentEnabled(this.config);
    if (!storesIdentity && dto.identity) {
      this.logger.debug(
        `Identidad descartada en un paso de la cámara ${cameraId}: el nivel de rostro no es shadow o la función está apagada`,
      );
    }
    const identity = storesIdentity ? (dto.identity ?? null) : null;

    // Recortes de auditoría (`face_shots`): misma regla de cámara que el recorte
    // del rostro. Dato accesorio: se limpian sin lanzar (un recorte defectuoso se
    // descarta con un aviso acotado y el paso se guarda igual).
    if (
      !capturesFace &&
      Array.isArray(dto.face_shots) &&
      dto.face_shots.length > 0
    ) {
      this.logger.debug(
        `Recortes de auditoría descartados en un paso de la cámara ${cameraId}: el módulo de rostro está apagado`,
      );
    }
    const discard = (reason: string): void =>
      this.logger.warn(
        `Dato de auditoría descartado en un paso de la cámara ${cameraId}: ${reason}`,
      );
    // Minimización: los recortes biométricos solo sirven para auditar una
    // identificación; sin identidad guardada (cámara fuera de shadow, función
    // apagada o paso sin `identity`) se descartan en silencio.
    const keepsShots = capturesFace && identity !== null;
    if (
      !keepsShots &&
      Array.isArray(dto.face_shots) &&
      dto.face_shots.length > 0
    ) {
      this.logger.debug(
        `Recortes de auditoría descartados en un paso de la cámara ${cameraId}: el paso no guarda identificación`,
      );
    }
    const faceShots = keepsShots
      ? sanitizeFaceShots(dto.face_shots, discard)
      : sanitizeFaceShots(undefined, discard);
    const shots = faceShots.shots;
    const identityAggregation = identity
      ? sanitizeAggregation(identity.aggregation, discard)
      : null;
    const identityCrops = identity
      ? sanitizeCrops(identity.crops, faceShots, discard)
      : null;
    if (identity) {
      assertCoherentIdentity({
        userId: identity.userId ?? null,
        candidateUserId: identity.candidateUserId ?? null,
        reason: identity.reason,
        score: identity.score ?? null,
        margin: identity.margin ?? null,
        votes: identity.votes,
        frames: identity.frames,
        threshold: identity.threshold,
        minMargin: identity.minMargin,
        aggregation: identityAggregation,
      });
    }

    // La clave se asigna de antemano; la foto sube a R2 en segundo plano.
    const bytes = decodeOptionalJpegBase64(
      dto.snapshot_jpeg_b64,
      'snapshot_jpeg_b64',
    );
    const snapshotKey = bytes
      ? pedestrianPassageSnapshotKey(keyOrganizationId, new Date(dto.crossedAt))
      : null;

    // Recorte del rostro (nivel bestshot del Guardián): misma ruta que la foto,
    // con su propia clave y su propio tope de tamaño. El apagado vale en el
    // servidor: si la cámara no tiene el rostro encendido se descarta en
    // silencio (el paso se registra igual) y ni se decodifica.
    if (!capturesFace && dto.face_jpeg_b64) {
      this.logger.debug(
        `Rostro descartado en un paso de la cámara ${cameraId}: el módulo de rostro está apagado`,
      );
    }
    const faceBytes = capturesFace
      ? decodeOptionalJpegBase64(
          dto.face_jpeg_b64,
          'face_jpeg_b64',
          MAX_PASSAGE_FACE_B64_LENGTH,
        )
      : null;
    const faceKey = faceBytes
      ? pedestrianPassageFaceKey(keyOrganizationId, new Date(dto.crossedAt))
      : null;

    const passage = this.passagesRepository.create({
      organizationId: keyOrganizationId,
      cameraId,
      direction: dto.direction,
      crossedAt: new Date(dto.crossedAt),
      trackId: dto.trackId ?? null,
      confidence: dto.confidence ?? null,
      snapshotKey,
      faceKey,
      faceQuality: faceKey ? (dto.face_quality ?? null) : null,
    });
    const saved = await this.passagesRepository.save(passage);
    // La subida corre en segundo plano, ya con la fila guardada: responder no
    // espera a R2. Si ni R2 ni la cola la reciben, la fila suelta la clave.
    if (snapshotKey && bytes) {
      void this.media.storeImageInBackground(snapshotKey, bytes, async () => {
        await this.passagesRepository.update(
          { snapshotKey },
          { snapshotKey: null },
        );
      });
    }
    if (faceKey && faceBytes) {
      void this.media.storeImageInBackground(faceKey, faceBytes, async () => {
        await this.passagesRepository.update(
          { faceKey },
          { faceKey: null, faceQuality: null },
        );
      });
    }
    // Los recortes de auditoría van tras el paso (FK) y NUNCA lo estorban: si
    // no se pueden registrar, el paso queda guardado igual.
    await this.storeFaceShots(
      keyOrganizationId,
      saved.id,
      new Date(dto.crossedAt),
      shots,
    );
    // La identidad va DESPUÉS del paso (FK al paso) y nunca lo estorba: el
    // recorder no lanza; si falla, el paso queda registrado igual.
    if (identity) {
      await this.faceIdentifications.record(
        keyOrganizationId,
        saved.id,
        cameraId,
        {
          userId: identity.userId ?? null,
          score: identity.score ?? null,
          margin: identity.margin ?? null,
          votes: identity.votes,
          frames: identity.frames,
          reason: identity.reason,
          model: identity.model,
          galleryVersion: identity.galleryVersion,
          threshold: identity.threshold,
          minMargin: identity.minMargin,
          aggregation: identityAggregation,
          crops: identityCrops
            ? identityCrops.map((crop) => ({
                top1UserId: crop.top1_user_id?.toLowerCase() ?? null,
                top1: crop.top1 ?? null,
                top2: crop.top2 ?? null,
              }))
            : null,
        },
      );
    }
    this.logger.debug(
      `Paso peatonal ${saved.direction} registrado en la cámara ${cameraId}`,
    );
    return { id: saved.id };
  }

  /**
   * Guarda las filas de los recortes de auditoría y sube los objetos en
   * segundo plano (misma ruta que el recorte del rostro). Nunca lanza: un
   * fallo deja el paso sin recortes (se registra sin datos).
   */
  private async storeFaceShots(
    organizationId: string,
    passageId: string,
    crossedAt: Date,
    shots: readonly DecodedFaceShot[],
  ): Promise<void> {
    if (shots.length === 0) return;
    const keyed = shots.map((shot) => ({
      shot,
      key: pedestrianPassageFaceShotKey(organizationId, crossedAt),
    }));
    try {
      await this.faceShotsRepository.insert(
        keyed.map(({ shot, key }) => ({
          organizationId,
          passageId,
          position: shot.position,
          key,
          quality: shot.quality,
          detScore: shot.detScore,
          norm: shot.norm,
          dt: shot.dt,
        })),
      );
    } catch (error) {
      this.logger.warn(
        `No se pudieron registrar los recortes de auditoría de un paso: ${error instanceof Error ? error.name : 'error'}`,
      );
      return;
    }
    for (const { shot, key } of keyed) {
      void this.media.storeImageInBackground(key, shot.bytes, async () => {
        await this.faceShotsRepository.delete({ key });
      });
    }
  }

  /**
   * `GET /pedestrian-passages` (sesión humana): una página de pasos del
   * condominio del actor (super-admin: de todos), del más nuevo al más
   * antiguo, SIN foto. Misma paginación que `GET /anomalies`. Es la bitácora
   * de TODO el condominio: un actor sin `condominium.view-all` (el Residente)
   * o sin condominio recibe una página vacía.
   */
  async findAllForActor(
    actor: TenantActor,
    query: ListPedestrianPassagesQueryDto = {},
  ): Promise<PedestrianPassagePage> {
    if (!canViewWholeCondominium(actor)) {
      return { items: [], total: 0 };
    }
    const filters: FindOptionsWhere<PedestrianPassage> = {};
    if (query.cameraId) filters.cameraId = query.cameraId;
    if (query.direction) filters.direction = query.direction;
    const crossedAt = crossedAtFilter(query.from, query.to);
    if (crossedAt) filters.crossedAt = crossedAt;

    const [rows, total] = await this.passagesRepository.findAndCount({
      select: PASSAGE_SUMMARY_SELECT,
      where: scopeWhere(filters, actor),
      order: { crossedAt: 'DESC', id: 'DESC' },
      take: Math.min(query.limit ?? DEFAULT_PASSAGES_LIMIT, MAX_PASSAGES_LIMIT),
      skip: query.offset ?? 0,
    });
    const [names, withSnapshot] = await Promise.all([
      loadCameraNames(
        this.cameraRepository,
        rows.map((row) => row.cameraId),
      ),
      // Consulta auxiliar solo por id: no se lee el base64 heredado.
      loadSnapshotPresence(
        this.passagesRepository,
        rows.map((row) => row.id),
      ),
    ]);
    return {
      items: rows.map((row) =>
        toListItem(row, names, withSnapshot.has(row.id)),
      ),
      total,
    };
  }

  /**
   * `GET /pedestrian-passages/:id`: un paso con `hasSnapshot` (sin la imagen:
   * ni base64 ni la clave de R2; la foto va por `:id/snapshot`). Misma
   * política que el listado: del condominio del actor (super-admin: de
   * cualquiera) y solo para quien ve el condominio completo. Ajeno,
   * inexistente o sin ese permiso: 404 (no revela qué ids existen).
   */
  async findOneForActor(
    id: string,
    actor: TenantActor,
  ): Promise<PedestrianPassageDetail> {
    const passage = await this.loadVisible(id, actor);
    const names = await loadCameraNames(this.cameraRepository, [
      passage.cameraId,
    ]);
    return toListItem(
      passage,
      names,
      Boolean(passage.snapshotKey) || Boolean(passage.snapshotJpegB64),
    );
  }

  /**
   * `GET /pedestrian-passages/:id/snapshot`: los bytes de la foto, con el
   * MISMO alcance que el detalle. Ajeno, inexistente, sin permiso o sin
   * imagen: `null` (el controller responde el mismo 404). Durante la
   * transición sirve el base64 legacy si aún no se movió a R2.
   */
  async findSnapshotForActor(
    id: string,
    actor: TenantActor,
  ): Promise<MediaImage | null> {
    const passage = await this.loadVisible(id, actor).catch(
      (error: unknown) => {
        if (error instanceof NotFoundException) return null;
        throw error;
      },
    );
    if (!passage) return null;
    return await this.media.resolveImage({
      key: passage.snapshotKey,
      legacyBase64: passage.snapshotJpegB64,
    });
  }

  /**
   * `GET /pedestrian-passages/:id/face`: los bytes del recorte del rostro, con
   * el MISMO alcance que el detalle y el snapshot. Ajeno, inexistente, sin
   * permiso o sin rostro: `null` (el controller responde el mismo 404).
   */
  async findFaceForActor(
    id: string,
    actor: TenantActor,
  ): Promise<MediaImage | null> {
    const passage = await this.loadVisible(id, actor).catch(
      (error: unknown) => {
        if (error instanceof NotFoundException) return null;
        throw error;
      },
    );
    if (!passage?.faceKey) return null;
    return await this.media.resolveImage({
      key: passage.faceKey,
      legacyBase64: null,
    });
  }

  /** El paso completo si el actor lo ve (404 si no). */
  private async loadVisible(
    id: string,
    actor: TenantActor,
  ): Promise<PedestrianPassage> {
    if (!canViewWholeCondominium(actor)) {
      throw new NotFoundException('Paso peatonal no encontrado');
    }
    const passage = await this.passagesRepository.findOne({
      where: scopeWhere<FindOptionsWhere<PedestrianPassage>>({ id }, actor),
    });
    if (!passage) {
      throw new NotFoundException('Paso peatonal no encontrado');
    }
    return passage;
  }

  /**
   * `GET /pedestrian-passages/stats`: cuántas entradas y salidas hubo entre
   * `from` y `to` (ambos inclusive), opcionalmente de una cámara. Mismo alcance
   * que el listado (sin `condominium.view-all`: ceros).
   */
  async statsForActor(
    actor: TenantActor,
    query: PedestrianPassageStatsQueryDto,
  ): Promise<PedestrianPassageStats> {
    if (!canViewWholeCondominium(actor)) {
      return { entries: 0, exits: 0 };
    }
    const crossedAt = crossedAtFilter(query.from, query.to);
    const base: FindOptionsWhere<PedestrianPassage> = {};
    if (crossedAt) base.crossedAt = crossedAt;
    if (query.cameraId) base.cameraId = query.cameraId;

    const [entries, exits] = await Promise.all([
      this.passagesRepository.count({
        where: scopeWhere({ ...base, direction: 'entry' as const }, actor),
      }),
      this.passagesRepository.count({
        where: scopeWhere({ ...base, direction: 'exit' as const }, actor),
      }),
    ]);
    return { entries, exits };
  }
}

function toListItem(
  passage: Pick<
    PedestrianPassage,
    'id' | 'cameraId' | 'direction' | 'crossedAt' | 'faceKey' | 'faceQuality'
  >,
  names: ReadonlyMap<string, string>,
  hasSnapshot: boolean,
): PedestrianPassageListItem {
  return {
    id: passage.id,
    cameraId: passage.cameraId,
    cameraName: names.get(passage.cameraId) ?? null,
    direction: passage.direction,
    crossedAt: new Date(passage.crossedAt).toISOString(),
    hasSnapshot,
    hasFace: Boolean(passage.faceKey),
    faceQuality: passage.faceKey ? (passage.faceQuality ?? null) : null,
  };
}

/**
 * Filtro de `crossedAt` desde `from`/`to` (ISO ya validados por el DTO; ambos
 * extremos inclusive). `from` mayor que `to` -> 400.
 */
function crossedAtFilter(
  from: string | undefined,
  to: string | undefined,
): FindOperator<Date> | undefined {
  const fromDate = from ? new Date(from) : undefined;
  const toDate = to ? new Date(to) : undefined;
  if (fromDate && toDate) {
    if (fromDate.getTime() > toDate.getTime()) {
      throw new BadRequestException('from no puede ser posterior a to');
    }
    return Between(fromDate, toDate);
  }
  if (fromDate) return MoreThanOrEqual(fromDate);
  if (toDate) return LessThanOrEqual(toDate);
  return undefined;
}
