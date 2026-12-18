import {
  Injectable,
  NotFoundException,
  forwardRef,
  Inject,
  Logger,
  Optional,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'node:crypto';
import { hasActiveVisitHost } from '../visits/visit-host';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository, type SelectQueryBuilder } from 'typeorm';
import { MediaService, type MediaImage } from '../storage/media.service';
import { decodeOptionalJpegBase64 } from '../storage/jpeg-image';
import { plateCropKey, plateFrameKey } from '../storage/object-keys';
import { toDetectionView, withDetectionView } from './detection-view';
import { PlateDetection } from './entities/plate-detection.entity';
import { AccessAttempt } from './entities/access-attempt.entity';
import { Camera } from '../cameras/entities/camera.entity';
import { loadCameraNames } from '../cameras/camera-names';
import { containsPattern } from '../common/utils/like-pattern.util';
import { CreatePlateDetectionDto } from './dto/create-plate-detection.dto';
import { CreateAccessAttemptDto } from './dto/create-access-attempt.dto';
import { RespondPendingDetectionDto } from './dto/respond-pending-detection.dto';
import { VehiclesService } from '../vehicles/vehicles.service';
import { VisitsService } from '../visits/visits.service';
import { User } from '../users/entities/user.entity';
import { NotificationsService } from '../notifications/notifications.service';
import { UsersService } from '../users/users.service';
import { HubGateway } from '../hub/hub.gateway';
import {
  DoorOpenAuditor,
  type DoorOpenAuditEntry,
} from '../hub/door-open-auditor';
import { GateSafetyService } from '../gate-safety/gate-safety.service';
import {
  HELD_START_SUFFIX_PATTERN,
  heldOpenOutcomeText,
  approvalGateWarningText,
  heldOpenStartText,
  type GateSafetyStatus,
  type HeldOpenOutcome,
  type OpenDisposition,
} from '../gate-safety/gate-safety.types';
import {
  applyTenantFilter,
  scopeWhere,
} from '../common/tenant/tenant-context.util';
import type { TenantContext } from '../common/tenant/tenant-context.types';
import type { FamilyScope } from '../common/tenant/tenant-actor';
import { Visit, VisitStatus } from '../visits/entities/visit.entity';
import { Vehicle } from '../vehicles/entities/vehicle.entity';
import {
  VehicleAccessLevel,
  vehicleAccessRuleFor,
} from '../vehicles/vehicle-access';
import {
  CHECKIN_FROM,
  describeVisitStatus,
} from '../visits/visit-state-machine';
import { VisitEntryAlreadyRegisteredException } from '../visits/visit-entry-already-registered.exception';
import { VisitExitAlreadyRegisteredException } from '../visits/visit-exit-already-registered.exception';
import { errorMessage } from '../common/utils/error-message.util';
import { maskPlate } from '../common/privacy/pii-mask';
import {
  expirePendingAttempts,
  fireAndForgetPendingAttemptsExpired,
} from './pending-attempt-expiry';
import { parseVisitExitCooldownMinutes } from '../config/env.validation';
import {
  DUPLICATE_ACCESS_DECISION,
  PENDING_DECISION_TTL_MINUTES,
  REGISTERED_ACCESS_DECISION,
  type AccessDecision,
} from './access-decision';
import {
  DEFAULT_ATTEMPTS_LIMIT,
  MAX_ATTEMPTS_LIMIT,
  type AttemptStatsQueryDto,
  type ListAttemptsQueryDto,
} from './dto/list-attempts-query.dto';
import { normalizeChileanPlate } from '../common/utils/chilean-format.util';
import {
  emitsOnLineCrossing,
  fixedAccessDirection,
  isRegisterOnly,
} from '../cameras/lpr-settings';
import { VehiclePassage } from './entities/vehicle-passage.entity';
import { VehiclePassagesService } from './vehicle-passages.service';
import { VehicleCrossingsService } from './vehicle-crossings.service';
import { attemptTimingOf } from './access-timing';
import type { DoorOpenConfirmation } from '../hub/hub.gateway';
import {
  directionMismatchReason,
  lineCrossingBlockReason,
  methodForDirection,
  readDirection,
  verifyReadingSource,
} from './vehicle-passage-direction';

/** Tope de órdenes de apertura automática recordadas hasta su confirmación. */
const ORDERED_ATTEMPTS_MAX = 500;

/** Un solo aviso por vehículo de residente sin propietario cada 24 h (no en cada pasada). */
const RESIDENT_WITHOUT_OWNER_DEDUPE_SECONDS = 24 * 60 * 60;

/**
 * Una misma patente no autorizada frente a la misma cámara y en el mismo
 * sentido es UN aviso por ventana (el LPR la lee muchas veces).
 */
export const UNAUTHORIZED_DEDUPE_SECONDS = 120;

/** Clave de dedupe de `vehicle.unauthorized`: cámara + hash de la patente (nunca la patente) + sentido. */
export function unauthorizedDedupeKey(
  cameraId: string | null,
  plate: string,
  isExit: boolean,
): string {
  const plateHash = createHash('sha256')
    .update(plate.toUpperCase().replace(/[^A-Z0-9]/g, ''))
    .digest('hex')
    .slice(0, 24);
  return `unauthorized:${cameraId ?? 'sin-camara'}:${isExit ? 'out' : 'in'}:${plateHash}`;
}

/** Usuario de la sesión que responde una detección pendiente. */
export interface PendingDetectionResponder {
  id: string;
  name: string;
  /**
   * The actor may open the gate (`access.manual-open` or super-admin).
   * Approving a pass opens the gate, so approving requires it.
   */
  canOpenGate: boolean;
}

/** 403 when a responder without the opening permission tries to approve. */
export const APPROVE_WITHOUT_OPEN_PERMISSION_MESSAGE =
  'Aprobar este paso abre el portón y tu cuenta no tiene el permiso de apertura manual (access.manual-open). Pide a un administrador que te lo asigne, o rechaza el paso.';

/**
 * Result of the physical gate order triggered by approving a pending pass.
 * `modules` is how many physical hubs received the order; `opened` is
 * `modules > 0` (delivery, not a confirmation from the firmware).
 */
export interface GateOpenResult {
  opened: boolean;
  modules: number;
  /**
   * Raw gate-safety interlock status when the order was issued (additive; absent
   * if it could not be read). A human-triggered opening never waits for it.
   */
  gateSafety?: GateSafetyStatus;
}

/**
 * Contract of `PATCH /detections/pending/:id/respond`. `gate` is ALWAYS
 * present: an object when the pass was approved AND the gate was ordered,
 * `null` when no order was issued (denied, or approved with `openGate: false`).
 */
export interface RespondPendingDetectionResult {
  attempt: ReturnType<typeof withDetectionView<AccessAttempt>>;
  decision: RespondPendingDetectionDto['decision'];
  gate: GateOpenResult | null;
}

/**
 * Camera whose reading asked for the concierge's approval, as the API shows
 * it. `null` when the attempt did not request one (or predates the column).
 * Differs from `detection.cameraName` when an access camera promoted a pass
 * started by a register-only camera.
 */
export interface RequestedByCamera {
  id: string;
  name: string | null;
}

function requestedByCamera(
  attempt: Pick<AccessAttempt, 'requestedByCameraId'>,
  names: ReadonlyMap<string, string>,
): RequestedByCamera | null {
  const id = attempt.requestedByCameraId;
  return id ? { id, name: names.get(id) ?? null } : null;
}

/** Motivo con el que escala una visita cuyo anfitrión ya no está activo. */
const INACTIVE_HOST_REASON =
  'Anfitrión de la visita inactivo o fuera del condominio - requiere aprobación';

/** `method` de un intento de solo registro cuando no se conoce la dirección. */
const REGISTER_UNKNOWN_METHOD = 'Patente - Registro';
/** `method` de un intento de acceso de residente cuando no se conoce la dirección. */
const ACCESS_UNKNOWN_METHOD = 'Patente - Entrada';

interface AccessOutcome {
  decision: AccessDecision;
  reason: string;
  residente: User | null;
  isExit: boolean;
}

/** Resultado de la subida de las dos imágenes de una detección. */
type ImageUploads = Promise<{
  cropKey: string | null;
  frameKey: string | null;
  cropOk: boolean;
  frameOk: boolean;
}>;

const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** Motivo del intento `Registrado` de una cámara desactivada o sin Patentes. */
export const CAMERA_NOT_ANALYZING_REASON =
  'Cámara desactivada o con Patentes apagado: no se evalúa acceso';

/**
 * ¿Esta cámara puede decidir acceso (y por tanto abrir el portón o promover
 * una pasada)? Solo si está activa, tiene Patentes encendido y no es de solo
 * registro. Es el único criterio: la ingesta no confía en que el manager haya
 * dado de baja el worker de una cámara apagada.
 */
function cameraDecidesAccess(
  camera: Pick<Camera, 'active' | 'enableLpr' | 'lprSettings'>,
): boolean {
  return (
    camera.active === true &&
    camera.enableLpr === true &&
    !isRegisterOnly(camera.lprSettings)
  );
}

@Injectable()
export class DetectionsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DetectionsService.name);
  /** Subidas de imágenes en vuelo (no bloquean la decisión de acceso). */
  private readonly inFlightUploads = new Set<Promise<void>>();
  /**
   * Espera tras el ingreso (o la salida) de una visita en la que el LPR no
   * registra el paso contrario (ms, VISIT_EXIT_COOLDOWN_MINUTES).
   */
  private readonly exitCooldownMs: number;

  constructor(
    @InjectRepository(PlateDetection)
    private readonly detectionsRepo: Repository<PlateDetection>,
    @InjectRepository(AccessAttempt)
    private readonly attemptsRepo: Repository<AccessAttempt>,
    @InjectRepository(Camera)
    private readonly cameraRepository: Repository<Camera>,
    private readonly vehiclesService: VehiclesService,
    private readonly notificationsService: NotificationsService,
    private readonly usersService: UsersService,
    private readonly hubGateway: HubGateway,
    private readonly doorOpenAuditor: DoorOpenAuditor,
    @Inject(forwardRef(() => VisitsService))
    private readonly visitsService: VisitsService,
    private readonly media: MediaService,
    configService: ConfigService,
    private readonly passages: VehiclePassagesService,
    private readonly gateSafety: GateSafetyService,
    // Cruces de vehículo (re-vinculación tardía al guardar una pasada). Opcional: los
    // specs que construyen el servicio a mano no lo necesitan.
    @Optional() private readonly crossings?: VehicleCrossingsService,
  ) {
    this.exitCooldownMs =
      parseVisitExitCooldownMinutes(
        configService.get<string>('VISIT_EXIT_COOLDOWN_MINUTES'),
      ) *
      60 *
      1000;
  }

  /**
   * Cámara de una detección (id UUID o mountPath, limpiando el sufijo
   * `_guardia` del worker manager). Réplica minimalista de
   * `CamerasService.resolveCameraByIdOrMount` para no acoplar módulos.
   */
  private async resolveCamera(cameraIdOrMount: string): Promise<Camera | null> {
    if (!cameraIdOrMount) return null;
    const cleanId = cameraIdOrMount.replace('_guardia', '');
    const isUuid =
      /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(
        cleanId,
      );

    return isUuid
      ? this.cameraRepository.findOne({ where: { id: cleanId } })
      : this.cameraRepository.findOne({ where: { mountPath: cleanId } });
  }

  /**
   * Hallazgo A2 (Fase 4 · P2): la ingesta usa el condominio de la API key de
   * servicio. La cámara debe existir y ser de ESE condominio antes de
   * cualquier efecto (guardar, check-in/out, notificar, abrir el portón);
   * si no, 403 y nada más. Una key del condominio A ya no puede inyectar
   * eventos en una cámara de B. Inexistente y ajena responden igual (no
   * revela qué cámaras existen en otros condominios).
   */
  private async requireCameraOfOrganization(
    cameraIdOrMount: string,
    keyOrganizationId: string,
  ): Promise<Camera> {
    const camera = await this.resolveCamera(cameraIdOrMount);
    if (!camera || camera.organizationId !== keyOrganizationId) {
      this.logger.warn(
        `Ingesta rechazada: la cámara ${cameraIdOrMount} no pertenece al condominio de la API key`,
      );
      throw new ForbiddenException(
        'La cámara no pertenece al condominio de la API key de servicio',
      );
    }
    return camera;
  }

  /**
   * D11: la patente se normaliza (mayúsculas, sin espacios ni símbolos) antes
   * de persistir y de buscar el vehículo/visita (la búsqueda es por igualdad
   * exacta). Si la normalización cambia el texto y el worker no mandó
   * `plate_raw`, se conserva lo recibido ahí. Una patente que queda vacía se
   * rechaza (400): no puede coincidir con nada.
   */
  private normalizeIncomingPlate(
    input: CreatePlateDetectionDto,
  ): CreatePlateDetectionDto {
    const plate = normalizeChileanPlate(input.plate);
    if (plate.length === 0) {
      throw new BadRequestException(
        'La patente no contiene caracteres válidos',
      );
    }
    if (plate === input.plate) return input;
    return {
      ...input,
      plate,
      plate_raw: input.plate_raw ?? input.plate.slice(0, 64),
    };
  }

  /**
   * D8 — cámara en modo "solo registrar" (`lprSettings.action = 'register'`).
   * Guarda la detección y un intento `Registrado` y NADA más: sin búsqueda de
   * vehículo/visita, sin aprobación del conserje, sin check-in/out, sin
   * notificación de acceso y sin `sendDoorOpen`. Es la única salida de
   * `createDetection` para estas cámaras y se evalúa antes de cualquier efecto.
   */
  private async registerOnly(
    saved: PlateDetection,
    passage: VehiclePassage,
    reason = 'Cámara en modo solo registro: no se evalúa acceso',
  ) {
    const att = this.attemptsRepo.create({
      detection: saved,
      decision: REGISTERED_ACCESS_DECISION,
      reason,
      // La dirección es la de la PASADA (la mejor fuente de todas las cámaras).
      method: methodForDirection(passage.direction, REGISTER_UNKNOWN_METHOD),
      residente: null,
      // No es una decisión de acceso: sin tiempo de respuesta, no cuenta en las
      // métricas de SLA del dashboard.
      responseTimeMs: null,
      organizationId: saved.organizationId,
    });
    const result = await this.passages.saveAttempt(att, passage, {
      decidesAccess: false,
      followsDirection: true,
      unknownMethod: REGISTER_UNKNOWN_METHOD,
    });
    if (!result.written) {
      return this.asEvidence(saved, result.attempt, passage);
    }
    const savedAtt = result.attempt;
    this.logger.log(
      `Detección ${saved.id} (${maskPlate(saved.plate)}) registrada en cámara de solo registro`,
    );
    return {
      detection: saved,
      attempt: savedAtt,
      isExit: passage.direction === 'exit',
      passage: this.passages.summarize(passage),
      deduplicated: false,
    };
  }

  /**
   * El llamador perdió el liderazgo de la pasada (otra lectura la tomó) o la
   * pasada ya tiene una decisión de acceso: su lectura es evidencia. Responde
   * como tal, SIN abrir, notificar ni tocar visitas o conserje.
   */
  private asEvidence(
    detection: PlateDetection,
    attempt: AccessAttempt | null,
    passage: VehiclePassage,
  ) {
    this.logger.warn(
      `Detección ${detection.id} (${maskPlate(detection.plate)}): la pasada ${passage.id} ya no la lidera esta petición o ya tiene decisión; queda como evidencia`,
    );
    return {
      detection,
      attempt,
      isExit: passage.direction === 'exit',
      passage: this.passages.summarize(passage),
      deduplicated: true,
    };
  }

  /**
   * `POST /detections/plates`. La respuesta sale SIN imágenes, rutas ni claves
   * (`toDetectionView`): el worker solo mira el código HTTP y la detección
   * embebida en el intento no debe arrastrar nada de R2.
   */
  async createDetection(
    input: CreatePlateDetectionDto,
    keyOrganizationId: string,
  ) {
    const result = await this.ingestDetection(input, keyOrganizationId);
    return {
      ...result,
      detection: toDetectionView(result.detection),
      attempt: result.attempt ? withDetectionView(result.attempt) : null,
    };
  }

  /**
   * Valida las imágenes del worker (400 si no son JPEG base64 dentro del tope)
   * y devuelve el DTO LIMPIO: sin `meta.snapshot_jpeg_b64`, sin
   * `meta.full_frame_jpeg_b64` y sin `full_frame_path` (deprecado, ignorado
   * a propósito: un worker anterior que aún lo manda no debe recibir 400).
   */
  private extractImages(dto: CreatePlateDetectionDto): {
    clean: CreatePlateDetectionDto;
    crop: Buffer | undefined;
    frame: Buffer | undefined;
  } {
    const crop = decodeOptionalJpegBase64(
      dto.meta?.snapshot_jpeg_b64,
      'meta.snapshot_jpeg_b64',
    );
    const frame = decodeOptionalJpegBase64(
      dto.meta?.full_frame_jpeg_b64,
      'meta.full_frame_jpeg_b64',
    );
    const { full_frame_path: _ignoredLegacyPath, meta, ...rest } = dto;
    void _ignoredLegacyPath;
    if (!meta) {
      return { clean: rest, crop, frame };
    }
    const {
      snapshot_jpeg_b64: _crop,
      full_frame_jpeg_b64: _frame,
      ...cleanMeta
    } = meta;
    void _crop;
    void _frame;
    return { clean: { ...rest, meta: cleanMeta }, crop, frame };
  }

  /**
   * Asigna AHORA las claves de R2 del recorte y del cuadro (quedan en la fila
   * que `claim` persiste) y lanza la subida SIN esperarla: abrir el portón no
   * puede depender de la latencia de R2 (la velocidad del LPR es prioridad).
   * Si R2 falla o tarda, `MediaService.storeImage` deja la imagen en la cola de
   * respaldo y la clave sigue valiendo. Solo si ni la cola la recibe
   * (`dropped`) `settleImages` vacía esa clave de la fila. La promesa devuelta
   * nunca rechaza.
   */
  private startImageUploads(
    ent: PlateDetection,
    crop: Buffer | undefined,
    frame: Buffer | undefined,
    organizationId: string,
  ): ImageUploads {
    const now = new Date();
    ent.plateCropKey = crop ? plateCropKey(organizationId, now) : null;
    ent.fullFrameKey = frame ? plateFrameKey(organizationId, now) : null;
    const upload = async (
      body: Buffer | undefined,
      key: string | null,
    ): Promise<boolean> => {
      if (!body || !key) return true;
      try {
        return (await this.media.storeImage(key, body)) !== 'dropped';
      } catch (error) {
        this.logger.error(
          `Falló la subida de una imagen: ${errorMessage(error)}`,
        );
        return false;
      }
    };
    const done = Promise.all([
      upload(crop, ent.plateCropKey),
      upload(frame, ent.fullFrameKey),
    ]).then(([cropOk, frameOk]) => ({
      cropKey: ent.plateCropKey,
      frameKey: ent.fullFrameKey,
      cropOk,
      frameOk,
    }));
    this.track(done.then(() => undefined));
    return done;
  }

  /**
   * Cuando la subida termina: si la cola tampoco aceptó una imagen, vacía su
   * clave en la fila (condicionado a que siga siendo esa) para no prometer una
   * imagen que no existe. En segundo plano; nunca rechaza.
   */
  private settleImages(uploads: ImageUploads, detectionId: string): void {
    this.track(
      uploads
        .then(async (result) => {
          if (!result.cropOk && result.cropKey) {
            await this.detectionsRepo.update(
              { id: detectionId, plateCropKey: result.cropKey },
              { plateCropKey: null },
            );
          }
          if (!result.frameOk && result.frameKey) {
            await this.detectionsRepo.update(
              { id: detectionId, fullFrameKey: result.frameKey },
              { fullFrameKey: null },
            );
          }
        })
        .catch((error: unknown) => {
          this.logger.error(
            `No se pudo reconciliar las imágenes de la detección ${detectionId}: ${errorMessage(error)}`,
          );
        }),
    );
  }

  /** Si la ingesta falla tras lanzar la subida, no deja los objetos huérfanos. */
  private discardImages(uploads: ImageUploads): void {
    this.track(
      uploads
        .then(async (result) => {
          const keys = [result.cropKey, result.frameKey].filter(
            (key): key is string => typeof key === 'string',
          );
          await this.media.deleteImages(keys);
        })
        .catch(() => undefined),
    );
  }

  private track(promise: Promise<void>): void {
    this.inFlightUploads.add(promise);
    void promise.finally(() => this.inFlightUploads.delete(promise));
  }

  /** Espera las subidas en vuelo (cierre ordenado y tests). */
  async flushImageUploads(): Promise<void> {
    while (this.inFlightUploads.size > 0) {
      await Promise.all([...this.inFlightUploads]);
    }
  }

  /** Confirmación del módulo (`relay_pulsed`) -> `openConfirmedAt` del intento que originó la orden. */
  private unsubscribeConfirmations: (() => void) | null = null;
  /**
   * `commandId` de las órdenes de apertura AUTOMÁTICA aún sin confirmar -> id del
   * intento que las originó (solo en memoria: la confirmación llega en segundos;
   * acotado, igual que las órdenes pendientes del hub).
   */
  private readonly orderedAttempts = new Map<string, string>();

  onModuleInit(): void {
    if (typeof this.hubGateway.onDoorOpenConfirmed === 'function') {
      this.unsubscribeConfirmations = this.hubGateway.onDoorOpenConfirmed(
        (confirmation) => this.recordOpenConfirmed(confirmation),
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.unsubscribeConfirmations?.();
    this.unsubscribeConfirmations = null;
    await this.flushImageUploads();
  }

  /**
   * Guarda el instante en que el ESP32 confirmó la apertura (`relay_pulsed`) en
   * el intento ligado a la orden, solo la PRIMERA vez (condicionado a
   * `openConfirmedAt IS NULL`). Fire-and-forget y a prueba de fallos: la
   * métrica nunca puede afectar al hub.
   */
  private recordOpenConfirmed(confirmation: DoorOpenConfirmation): void {
    const attemptId = this.orderedAttempts.get(confirmation.commandId);
    if (!attemptId) return;
    this.orderedAttempts.delete(confirmation.commandId);
    // `Promise.resolve().then`: un fallo (incluso síncrono) nunca llega al hub.
    const task = Promise.resolve()
      .then(() =>
        this.attemptsRepo.update(
          { id: attemptId, openConfirmedAt: IsNull() },
          { openConfirmedAt: new Date(confirmation.confirmedAt) },
        ),
      )
      .then(() => undefined)
      .catch((error: unknown) => {
        this.logger.error(
          `No se pudo guardar la confirmación de la apertura del intento ${attemptId}: ${errorMessage(error)}`,
        );
      });
    this.track(task);
  }

  private async ingestDetection(
    input: CreatePlateDetectionDto,
    keyOrganizationId: string,
  ) {
    const camera = await this.requireCameraOfOrganization(
      input.cameraId,
      keyOrganizationId,
    );
    const normalized = this.normalizeIncomingPlate(input);
    const { clean: dto, crop, frame } = this.extractImages(normalized);

    // Mapear DTO (ya sin imágenes) a la entidad PlateDetection. `meta` es JSONB
    // y guarda bbox y estadísticas de caracteres; las imágenes viven en R2.
    const ent = this.detectionsRepo.create(dto);
    // Tarea #19 + A2: el condominio es el de la cámara, que ya se verificó
    // igual al de la API key.
    ent.organizationId = camera.organizationId;
    // Las claves se asignan antes de `claim` (quedan en la fila que persiste) y
    // la subida corre en paralelo: NO se espera antes de decidir el acceso.
    const uploads = this.startImageUploads(ent, crop, frame, keyOrganizationId);

    // Pasadas (E6): ANTES de cualquier efecto, bajo el advisory lock de
    // (condominio, patente), se guarda la detección y se decide si es una
    // pasada nueva (esta petición decide el acceso) o evidencia de una ya
    // abierta (no crea intento, no notifica, no abre, no toca visitas).
    // La fuente de la dirección que declara el worker se valida contra la
    // configuración de la cámara (ver `verifyReadingSource`). Una cámara de
    // solo registro no decide el acceso: otra de acceso puede promover su
    // pasada (ver `VehiclePassagesService.claim`).
    const reading = verifyReadingSource(
      readDirection(dto.meta?.direction, dto.meta?.direction_source),
      camera.lprSettings,
    );
    if (
      reading.source !== dto.meta?.direction_source &&
      dto.meta?.direction_source !== undefined &&
      dto.meta.direction !== 'unknown'
    ) {
      this.logger.debug(
        `direction_source '${dto.meta.direction_source}' no respaldada por la configuración de la cámara ${camera.id}: se usa '${reading.source}'`,
      );
    }
    // La detección guarda la fuente EFECTIVA (la verificada): es la que ve la
    // trazabilidad. Lo declarado por el worker se conserva aparte si difiere.
    if (ent.meta && dto.meta?.direction !== undefined) {
      const declared = dto.meta.direction_source;
      ent.meta = {
        ...ent.meta,
        direction: reading.direction,
        direction_source: reading.source,
        ...(declared !== undefined && declared !== reading.source
          ? { direction_source_declared: declared }
          : {}),
      };
    }
    let claim: Awaited<ReturnType<VehiclePassagesService['claim']>>;
    try {
      claim = await this.passages.claim(ent, reading, {
        decidesAccess: cameraDecidesAccess(camera),
        fixedDirection: fixedAccessDirection(camera.lprSettings) ?? undefined,
      });
    } catch (error) {
      this.discardImages(uploads);
      throw error;
    }
    this.settleImages(uploads, claim.detection.id);
    // Cruces de vehículo sin patente que esperaban esta pasada (fire-and-forget).
    this.crossings?.relinkPassage(claim.passage.id);
    if (claim.kind === 'sighting') {
      this.logger.log(
        `Detección ${claim.detection.id} (${maskPlate(dto.plate)}) agregada como evidencia de la pasada ${claim.passage.id}`,
      );
      return {
        detection: claim.detection,
        attempt: claim.attempt,
        passage: this.passages.summarize(claim.passage),
        deduplicated: true,
      };
    }

    try {
      return await this.decideAccess(
        claim.detection,
        claim.passage,
        dto,
        camera,
        keyOrganizationId,
      );
    } catch (error) {
      // Si falló antes de guardar el intento, la pasada no puede quedar
      // "ocupada" sin intento: se descarta para que la próxima lectura decida.
      // Una promoción fallida solo vuelve a "solo registro" (su intento
      // Registrado se conserva).
      if (claim.promoted) {
        await this.passages.demote(claim.passage);
      } else {
        await this.passages.release(claim.passage);
      }
      throw error;
    }
  }

  /**
   * Flujo de decisión del líder de la pasada (antes el cuerpo de
   * `createDetection` tras guardar la detección). Corre FUERA del lock.
   */
  private async decideAccess(
    saved: PlateDetection,
    passage: VehiclePassage,
    dto: CreatePlateDetectionDto,
    camera: Camera,
    keyOrganizationId: string,
  ) {
    // D8: cámara de solo registro -> salida temprana y fail-closed (ver
    // `isRegisterOnly`), antes de cualquier búsqueda o efecto de acceso.
    if (isRegisterOnly(camera.lprSettings)) {
      return this.registerOnly(saved, passage);
    }
    // Una cámara desactivada, o con Patentes apagado, NUNCA decide acceso ni
    // abre el portón, aunque su worker siga leyendo (reinicio, carrera con la
    // baja del worker, ingesta directa con la API key): solo registra.
    if (!cameraDecidesAccess(camera)) {
      return this.registerOnly(saved, passage, CAMERA_NOT_ANALYZING_REASON);
    }
    // Cámara con `emitOn: 'lineCrossing'`: solo una lectura con cruce de línea
    // verificado (fuente efectiva `line`, ya validada contra la configuración)
    // y en el sentido configurado puede abrir. El worker ya descarta el resto;
    // esto cubre a un worker desactualizado que emita sin exigir el cruce.
    if (emitsOnLineCrossing(camera.lprSettings)) {
      const effective = verifyReadingSource(
        readDirection(saved.meta?.direction, saved.meta?.direction_source),
        camera.lprSettings,
      );
      const blockReason = lineCrossingBlockReason(
        camera.lprSettings?.direction,
        effective,
      );
      if (blockReason !== null) {
        return this.registerOnly(saved, passage, blockReason);
      }
    }
    // Cámara de acceso con sentido fijo (`entry`/`exit`) a la que OTRAS cámaras
    // le establecieron el sentido contrario en la pasada: `claim` ya la dejó
    // sin decidir (`passage.decidesAccess = false`, p. ej. una pasada huérfana
    // tomada sin promover). Solo registra, igual que una de solo registro.
    const fixedDirection = fixedAccessDirection(camera.lprSettings);
    if (fixedDirection !== null && !passage.decidesAccess) {
      return this.registerOnly(
        saved,
        passage,
        directionMismatchReason(fixedDirection),
      );
    }

    const pending = (reason: string) =>
      this.createPendingDetectionForConcierge(saved, reason, passage, camera);

    // FIX aislamiento cross-tenant en la apertura física autónoma del portón
    // (rama feature/cierre-fases-1-2, hallazgo reportado): hasta acá, la
    // búsqueda de vehículo/visita para decidir si abrir el portón se hacía
    // con `skipTenantScope: true` (TODOS los condominios) — una visita o
    // vehículo pre-aprobado del condominio B abría el portón físico del
    // condominio A si una cámara de A leía esa patente. El `organizationId`
    // de la CÁMARA (resource-derived, `saved.organizationId` arriba) es la
    // fuente de tenant confiable en este flujo (el worker LPR no tiene
    // `request.user`), así que se usa para acotar ambas búsquedas al MISMO
    // condominio de la cámara — ver `VehiclesService.findByPlate` y
    // `VisitsService.findByPlate`/`validateAccess`, que ahora aceptan este
    // scope explícito además de `skipTenantScope`.
    //
    // Una cámara sin organizationId (legacy, pre-tarea #19) ya no llega acá:
    // `requireCameraOfOrganization` la rechaza con 403 (A2), porque nunca
    // coincide con el condominio de la API key.
    const cameraOrganizationId = keyOrganizationId;

    // Validar acceso siguiendo este orden de prioridad (Fase 4 · P3, D4:
    // fail-closed — "Permitido" SOLO en las ramas explícitas de abajo). Fase
    // 4 · P5.C: la regla de un vehículo registrado sale SOLO de su
    // `accessLevel` (`vehicleAccessRuleFor`); la carrocería (`vehicleType`)
    // no interviene.
    // 1. Vehículo registrado y activo con nivel `residente`
    // 2. Visita vehicular válida y dentro del período:
    //    - entrada: PENDING/READY_FOR_REENTRY → check-in, salvo una
    //      READY_FOR_REENTRY dentro de la espera posterior a la salida
    //      (VISIT_EXIT_COOLDOWN_MINUTES) → Duplicado, sin efectos
    //    - salida: ACTIVE → check-out, salvo dentro de la espera posterior al
    //      ingreso (VISIT_EXIT_COOLDOWN_MINUTES) → Duplicado, sin efectos
    //    - check-in o check-out que pierde la carrera con otra detección →
    //      Duplicado
    //    - cualquier otro estado → Denegado
    // 3. Vehículo activo de `servicio` o sin nivel de acceso, inactivo, o
    //    patente sin vehículo ni visita válida → aprobación del conserje
    // 4. Denegado en cualquier otro caso

    let outcome: AccessOutcome;
    // `true` solo si el `method` del intento sale de la dirección de la pasada
    // (residentes). Las visitas fijan su método por estado + espera.
    let followsDirection = false;

    // 1. Verificar si es un vehículo registrado (scopeado al condominio de la cámara)
    const vehicle = await this.vehiclesService.findByPlate(dto.plate, {
      organizationId: cameraOrganizationId,
    });

    if (vehicle && vehicle.active) {
      const accessRule = vehicleAccessRuleFor(vehicle.accessLevel);
      if (
        accessRule === 'allow' &&
        !(await this.hasActiveOwner(vehicle, cameraOrganizationId))
      ) {
        // Corrección P5 (cyber A1): un vehículo de residente abre solo si su
        // propietario sigue siendo miembro ACTIVO del condominio de la
        // cámara. Sin propietario, propietario deshabilitado o que dejó el
        // condominio -> lo decide el conserje (el portón no abre solo).
        const escalated = await pending(
          'Vehículo de residente sin propietario activo en el condominio - requiere aprobación',
        );
        // No es un "no autorizado": el vehículo SÍ es de un residente, lo que
        // falló es que su propietario ya no está activo. Se avisa aparte a
        // administración (portería ya recibe la espera de aprobación).
        await this.notifyResidentWithoutOwner(
          vehicle,
          cameraOrganizationId,
          escalated.attempt?.id,
        );
        return escalated;
      }
      if (accessRule === 'allow') {
        // Vehículo con nivel de acceso de residente y propietario activo
        // Los residentes no tienen estado dentro/fuera: la dirección es solo
        // informativa y sale de la pasada.
        followsDirection = true;
        outcome = {
          decision: 'Permitido',
          reason: 'Vehículo residente registrado y activo',
          residente: vehicle.owner,
          isExit: passage.direction === 'exit',
        };
      } else if (accessRule === 'requires-visit') {
        // Vehículo de visitante, verificar si tiene visita válida
        try {
          // Fix cross-tenant (rama feature/cierre-fases-1-2 — ver docstring
          // grande arriba, sobre `saved`): el worker LPR sin sesión de
          // usuario (ServiceApiKeyGuard, no puebla request.user) no puede
          // resolver el tenant vía TenantContextService, pero SÍ conoce el
          // organizationId de la cámara (resource-derived). Se acota la
          // búsqueda de la visita a ESE condominio en vez de saltarse el
          // scoping (antes `skipTenantScope: true` buscaba en TODOS los
          // condominios — la causa raíz del leak).
          const visitValidation = await this.visitsService.validateAccess(
            dto.plate,
            'plate',
            { organizationId: cameraOrganizationId },
          );

          if (
            visitValidation.valid &&
            visitValidation.visit &&
            !(await this.hasActiveHost(
              visitValidation.visit,
              cameraOrganizationId,
            ))
          ) {
            return await pending(INACTIVE_HOST_REASON);
          }
          if (visitValidation.valid && visitValidation.visit) {
            outcome = await this.applyVisitPassage(
              visitValidation.visit,
              cameraOrganizationId,
            );
          } else {
            outcome = {
              decision: 'Denegado',
              reason: visitValidation.message || 'Visita no válida o expirada',
              residente: null,
              isExit: false,
            };
          }
        } catch (error) {
          this.logger.error(
            `Error al validar visita para vehículo visitante ${maskPlate(dto.plate)}: ${errorMessage(error)}`,
          );
          outcome = {
            decision: 'Denegado',
            reason: 'Error al validar visita',
            residente: null,
            isExit: false,
          };
        }
      } else {
        // D4: un vehículo activo de servicio o SIN nivel de acceso no se
        // permite por defecto (fail-closed): lo decide el conserje.
        return await pending(
          vehicle.accessLevel === VehicleAccessLevel.SERVICE
            ? 'Vehículo de servicio - requiere aprobación'
            : 'Vehículo registrado sin nivel de acceso - requiere aprobación',
        );
      }
    } else if (!vehicle) {
      // No existe el vehículo, verificar si hay una visita programada. Una
      // solicitud del conserje digital sin aprobar (AWAITING_APPROVAL) cae
      // acá: no tiene Vehicle y `validateAccess` no la encuentra → conserje.
      try {
        // Ver comentario equivalente más arriba: mismo fix cross-tenant,
        // scopeado explícitamente al condominio de la cámara.
        const visitValidation = await this.visitsService.validateAccess(
          dto.plate,
          'plate',
          { organizationId: cameraOrganizationId },
        );

        if (
          visitValidation.valid &&
          visitValidation.visit &&
          !(await this.hasActiveHost(
            visitValidation.visit,
            cameraOrganizationId,
          ))
        ) {
          return await pending(INACTIVE_HOST_REASON);
        }
        if (visitValidation.valid && visitValidation.visit) {
          outcome = await this.applyVisitPassage(
            visitValidation.visit,
            cameraOrganizationId,
          );
        } else {
          // No hay visita válida, enviar a aprobación del conserje
          return await pending(
            visitValidation.message ||
              'Vehículo no registrado y sin visita autorizada',
          );
        }
      } catch (error) {
        this.logger.error(
          `Error al validar visita para patente ${maskPlate(dto.plate)}: ${errorMessage(error)}`,
        );
        // En caso de error, enviar a aprobación del conserje
        return await pending('Error al validar - requiere aprobación manual');
      }
    } else {
      // Vehículo existe pero está inactivo, enviar a aprobación del conserje
      return await pending('Vehículo inactivo - requiere aprobación');
    }

    const { decision, reason, residente, isExit } = outcome;

    // Calcular tiempo de respuesta: T2 (ahora) - T1 (detectionTimestamp del LPR o createdAt como fallback)
    // Si el LPR envió detectionTimestamp, usar ese valor para mayor precisión
    // Sino, usar createdAt (timestamp de recepción en backend)
    const t1 = saved.detectionTimestamp || saved.createdAt.getTime();
    const decidedAtMs = Date.now();
    const responseTimeMs = decidedAtMs - t1;

    const att = this.attemptsRepo.create({
      detection: saved,
      decision,
      reason,
      method: followsDirection
        ? methodForDirection(passage.direction, ACCESS_UNKNOWN_METHOD)
        : isExit
          ? 'Patente - Salida'
          : 'Patente - Entrada',
      residente,
      responseTimeMs, // Guardar métrica de tiempo de respuesta
      organizationId: saved.organizationId, // Tarea #19: hereda de la detección
      // Instantes del camino de apertura automática (gateResponse). `openOrderedAt` y
      // `openConfirmedAt` los completan `openGateWhenSafe` y el hub después.
      ...attemptTimingOf(dto.meta?.timing, saved.detectionTimestamp),
      decidedAt: new Date(decidedAtMs),
    });

    const result = await this.passages.saveAttempt(att, passage, {
      decidesAccess: true,
      followsDirection,
      unknownMethod: ACCESS_UNKNOWN_METHOD,
    });
    // Solo quien ESCRIBIÓ la decisión notifica y abre el portón.
    if (!result.written) {
      return this.asEvidence(saved, result.attempt, passage);
    }
    const savedAtt = result.attempt;

    // Log de rendimiento si el tiempo supera el umbral de 5 segundos
    if (responseTimeMs > 5000) {
      this.logger.warn(
        `⚠️ Tiempo de respuesta alto: ${responseTimeMs}ms para detección ${saved.id} (${maskPlate(dto.plate)})`,
      );
    }

    // Enviar notificaciones según el tipo de detección. Una lectura duplicada
    // no notifica: el paso original ya avisó al anfitrión y a los conserjes.
    if (decision !== DUPLICATE_ACCESS_DECISION) {
      await this.sendDetectionNotifications(
        dto.plate,
        decision,
        isExit,
        residente,
        vehicle,
        saved.organizationId,
        savedAtt.id,
        saved.id,
        saved.cameraId,
      );
    }

    // AUTO-APERTURA INTEGRADADA AL HUB:
    // Si la placa está autorizada, mandamos evento directo a la Raspberry Pi saltándonos a Sofía
    if (decision === 'Permitido') {
      this.logger.log(
        `🚗 Placa autorizada (${maskPlate(dto.plate)}) detectada en la detección ${saved.id}. Enviando comando de apertura al Portón Vehicular...`,
      );
      // Interlock con la puerta peatonal (`gate-safety`): la hoja del portón
      // corre hacia ella, así que si hay una persona en esa zona la apertura
      // espera EN SEGUNDO PLANO (la respuesta al worker LPR, con timeout de
      // 10 s, no la espera). Sin zona configurada, o con la puerta libre, se
      // abre acá mismo como siempre.
      await this.openGateWhenSafe(saved, savedAtt, dto.plate);
    }

    return {
      detection: saved,
      attempt: savedAtt,
      isExit,
      passage: this.passages.summarize(passage),
      deduplicated: false,
    };
  }

  /**
   * Orders the vehicular gate to open (hubs of the condominium) and audits it.
   * Shared by the automatic LPR opening and the concierge approval, so both
   * use the same path. `sendDoorOpen` throwing propagates to the caller; the
   * audit is best-effort (`record` never throws). Returns how many physical
   * hubs received the order.
   */
  private orderVehicularOpen(
    organizationId: string | null,
    plate: string,
    commandId: string,
    audit: Pick<
      DoorOpenAuditEntry,
      'source' | 'detectionId' | 'userId' | 'attemptId' | 'gateSafetyStatus'
    >,
  ): number {
    // Fase 1, Bloque A1.1 (H2): dirigido por el `organizationId` de la
    // detección, nunca un broadcast global. Fase 4 · P4 (D7): `sendDoorOpen`
    // entrega solo a los hubs FÍSICOS del condominio, nunca a un kiosko web.
    const modules = this.hubGateway.sendDoorOpen(
      { hubId: null, organizationId },
      { type: 'vehicular', plate, commandId },
    );
    // Auditoría best-effort de la apertura física (no la retrasa ni la
    // impide; la patente se enmascara al guardarse).
    this.doorOpenAuditor.record({
      ...audit,
      accessType: 'vehicular',
      organizationId,
      modules,
      commandId,
      plate,
    });
    return modules;
  }

  /**
   * Gate order after the concierge APPROVED a pending pass (the atomic claim
   * was already won and persisted). Never throws: a failure to order or audit
   * the opening does not undo the approval; it is logged and `opened` is false.
   *
   * A human-triggered opening NEVER waits for the gate-safety interlock: it
   * opens at once and the raw interlock status is recorded (audit + result).
   */
  private async openGateForApproval(
    attempt: AccessAttempt,
    responder: PendingDetectionResponder,
  ): Promise<GateOpenResult> {
    // Only the attempt's own condominium: a legacy attempt without one opens
    // nothing (no fallback to the detection's).
    const organizationId = attempt.organizationId;
    const plate = attempt.detection?.plate;
    if (!organizationId || !plate) {
      this.logger.warn(
        `Aprobación ${attempt.id}: sin condominio o patente, no se ordena la apertura`,
      );
      return { opened: false, modules: 0 };
    }
    const gateSafety = await this.gateSafety.statusForHuman(organizationId);
    const commandId = randomUUID();
    const audit = {
      source: 'lpr-approval' as const,
      detectionId: attempt.detection?.id ?? null,
      userId: responder.id,
      attemptId: attempt.id,
      gateSafetyStatus: gateSafety,
    };
    try {
      const modules = this.orderVehicularOpen(
        organizationId,
        plate,
        commandId,
        audit,
      );
      return {
        opened: modules > 0,
        modules,
        ...(gateSafety ? { gateSafety } : {}),
      };
    } catch (error) {
      this.logger.error(
        `No se pudo ordenar la apertura tras aprobar el intento ${attempt.id} (commandId=${commandId}): ${errorMessage(error)}`,
        error instanceof Error ? error.stack : undefined,
      );
      try {
        this.doorOpenAuditor.record({
          ...audit,
          accessType: 'vehicular',
          organizationId,
          modules: 0,
          commandId,
          plate,
        });
      } catch (auditError) {
        this.logger.warn(
          `No se pudo auditar la apertura fallida (commandId=${commandId}): ${errorMessage(auditError)}`,
        );
      }
      return {
        opened: false,
        modules: 0,
        ...(gateSafety ? { gateSafety } : {}),
      };
    }
  }

  /**
   * Abre el portón por una patente autorizada respetando el interlock de la
   * puerta peatonal. Si tiene que esperar, deja el rastro: auditoría de cada
   * etapa y el `reason` del intento (sin tocar su `decision`). No lanza: la
   * decisión de acceso ya está guardada y la respuesta al worker no depende de
   * este registro.
   */
  private async openGateWhenSafe(
    saved: PlateDetection,
    attempt: AccessAttempt,
    plate: string,
  ): Promise<void> {
    // Cadena por intento: el texto final nunca se escribe antes que el inicial.
    let written: Promise<void> = Promise.resolve();
    let resolved = false;
    // Si `open()` lanza en la rama inmediata es el mismo fallo que tenía la
    // apertura directa: se propaga igual.
    const disposition: OpenDisposition = await this.gateSafety.openWhenClear(
      saved.organizationId,
      () => {
        const commandId = randomUUID();
        // Instante de la orden (tras el interlock, si lo hubo): fin del tramo "decisión -> orden".
        const orderedAt = new Date();
        this.rememberOrderedAttempt(commandId, attempt.id);
        this.orderVehicularOpen(saved.organizationId, plate, commandId, {
          source: 'lpr',
          detectionId: saved.id,
        });
        this.recordOpenOrdered(attempt.id, orderedAt);
        return commandId;
      },
      (outcome) => {
        resolved = true;
        written = written.then(() =>
          this.recordHeldOpenOutcome(saved, attempt, plate, outcome),
        );
        return written;
      },
    );
    if (disposition === 'opened') return;

    const joined = disposition === 'joined';
    this.doorOpenAuditor.recordHold({
      event: joined ? 'joined' : 'held',
      organizationId: saved.organizationId,
      detectionId: saved.id,
      plate,
    });
    if (!resolved) {
      written = written.then(() =>
        this.writeAttemptReason(attempt, heldOpenStartText(joined)),
      );
    }
    await written;
  }

  private rememberOrderedAttempt(commandId: string, attemptId: string): void {
    while (this.orderedAttempts.size >= ORDERED_ATTEMPTS_MAX) {
      const oldest = this.orderedAttempts.keys().next();
      if (oldest.done) break;
      this.orderedAttempts.delete(oldest.value);
    }
    this.orderedAttempts.set(commandId, attemptId);
  }

  /** Guarda `openOrderedAt` del intento (best-effort, fuera del camino crítico). */
  private recordOpenOrdered(attemptId: string, orderedAt: Date): void {
    // `Promise.resolve().then`: un fallo (incluso síncrono) nunca interrumpe la apertura.
    const task = Promise.resolve()
      .then(() =>
        this.attemptsRepo.update(
          { id: attemptId },
          { openOrderedAt: orderedAt },
        ),
      )
      .then(() => undefined)
      .catch((error: unknown) => {
        this.logger.error(
          `No se pudo guardar el instante de la orden de apertura del intento ${attemptId}: ${errorMessage(error)}`,
        );
      });
    this.track(task);
  }

  /** Desenlace de una apertura retenida: auditoría, texto del intento y aviso. */
  private async recordHeldOpenOutcome(
    saved: PlateDetection,
    attempt: AccessAttempt,
    plate: string,
    outcome: HeldOpenOutcome,
  ): Promise<void> {
    this.doorOpenAuditor.recordHold({
      event: outcome.kind,
      organizationId: saved.organizationId,
      detectionId: saved.id,
      plate,
      heldMs: outcome.heldMs,
      commandId: outcome.kind === 'released' ? outcome.commandId : undefined,
    });

    const text = heldOpenOutcomeText(outcome);
    await this.writeAttemptReason(attempt, text, true);

    if (outcome.kind === 'released') return;
    await this.notifyGateOpenCancelled(saved.organizationId, plate, text);
  }

  /**
   * Agrega `gateText` al FINAL del `reason` del intento con UN solo UPDATE
   * atómico en SQL (`reason || ' - ' || texto`, acotado por id y condominio):
   * no reescribe el valor desde una copia vieja, así que un cambio concurrente
   * del `reason` no se pisa. Con `replaceStart`, si el `reason` termina en el
   * sufijo de "retenida" que escribió esta misma retención, se quita en la
   * misma sentencia antes de agregar el desenlace: queda exactamente UN sufijo
   * del interlock al final (si otro texto se agregó después, el de inicio ya no
   * es el último, no se toca y el desenlace se agrega igual). La columna es
   * `text` (sin tope de largo).
   */
  private async writeAttemptReason(
    attempt: AccessAttempt,
    gateText: string,
    replaceStart = false,
  ): Promise<void> {
    try {
      const base = replaceStart
        ? `regexp_replace(COALESCE("reason", ''), CAST(:strip AS text), '')`
        : `COALESCE("reason", '')`;
      const qb = this.attemptsRepo
        .createQueryBuilder()
        .update(AccessAttempt)
        .set({
          reason: () => `${base} || ' - ' || CAST(:suffix AS text)`,
        })
        .where('"id" = :attemptId', { attemptId: attempt.id });
      if (attempt.organizationId) {
        qb.andWhere('"organizationId" = :organizationId', {
          organizationId: attempt.organizationId,
        });
      }
      qb.setParameters({ suffix: gateText, strip: HELD_START_SUFFIX_PATTERN });
      await qb.execute();
    } catch (error) {
      this.logger.error(
        `No se pudo registrar el estado de la apertura en el intento ${attempt.id}: ${errorMessage(error)}`,
      );
    }
  }

  /**
   * Aviso al personal de portería del condominio de que una patente autorizada
   * NO abrió el portón (evento `gate.not-opened`). No hay un evento propio en
   * el feed de seguridad en tiempo real (`sendToOrganizationSecurity`), así que
   * va por la tubería de avisos.
   */
  private async notifyGateOpenCancelled(
    organizationId: string | null,
    plate: string,
    reason: string,
  ): Promise<void> {
    try {
      await this.notificationsService.notify({
        eventKey: 'gate.not-opened',
        recipients: { organizationId },
        title: 'Apertura automática del portón no realizada',
        message: `El vehículo con patente ${maskPlate(plate)} estaba autorizado, pero el portón no se abrió. ${reason}.`,
      });
    } catch (error) {
      this.logger.error(
        `No se pudo avisar a portería de la apertura no realizada: ${errorMessage(error)}`,
      );
    }
  }

  /**
   * Avisa `vehicle.resident-without-owner` a administración. Como mucho UNO por
   * vehículo cada 24 h (`dedupe`), para que no avise en cada pasada del mismo
   * auto. Nunca lanza: la decisión de acceso ya está tomada.
   */
  private async notifyResidentWithoutOwner(
    vehicle: Vehicle,
    organizationId: string,
    attemptId: string | undefined,
  ): Promise<void> {
    try {
      await this.notificationsService.notify({
        eventKey: 'vehicle.resident-without-owner',
        recipients: { organizationId },
        message: `El vehículo con patente ${maskPlate(vehicle.plate)} figura como de un residente, pero su propietario ya no está activo en el condominio. Revisa a quién pertenece.`,
        data: {
          vehicleId: vehicle.id,
          plate: maskPlate(vehicle.plate),
          ...(attemptId ? { attemptId } : {}),
        },
        dedupe: {
          key: `resident-without-owner:${vehicle.id}`,
          windowSeconds: RESIDENT_WITHOUT_OWNER_DEDUPE_SECONDS,
        },
      });
    } catch (error) {
      this.logger.warn(
        `No se pudo avisar el vehículo sin propietario ${vehicle.id}: ${errorMessage(error)}`,
      );
    }
  }

  /**
   * Corrección P5 (cyber A1): ¿el propietario del vehículo es miembro ACTIVO
   * (membresía + cuenta no deshabilitada) del condominio de la cámara?
   * Fail-closed: sin propietario, `false`.
   */
  private async hasActiveOwner(
    vehicle: Vehicle,
    organizationId: string,
  ): Promise<boolean> {
    const ownerId = vehicle.ownerId ?? vehicle.owner?.id ?? null;
    if (!ownerId) {
      return false;
    }
    return this.usersService.isActiveMemberOfOrganization(
      ownerId,
      organizationId,
    );
  }

  /**
   * Corrección P5 (cyber A1, rama de visitas): `validateAccess` valida el
   * estado y la ventana de la visita, pero NO que su anfitrión siga activo
   * (solo se validó al crearla). Una visita cuyo anfitrión fue deshabilitado
   * (el join lo excluye: `visit.host` null) o dejó el condominio no abre
   * sola: la decide el conserje.
   */
  private async hasActiveHost(
    visit: Visit,
    organizationId: string,
  ): Promise<boolean> {
    return hasActiveVisitHost(visit, organizationId, this.usersService);
  }

  /**
   * Fase 4 · P3 (D4): decide el paso de una visita YA validada por
   * `validateAccess`, según su estado. "Permitido" solo sale de las dos ramas
   * explícitas, y solo después de que el check-in/check-out se registró (si
   * lanza, el caller lo trata como error: nunca abre):
   *  - entrada: `CHECKIN_FROM` (PENDING, READY_FOR_REENTRY) → `checkIn`;
   *  - salida: ACTIVE → `checkOut`.
   * Cualquier otro estado → "Denegado" (sin `hub:door_open`).
   *
   * "Duplicado" (sin cambio de estado, sin apertura ni alertas):
   *  - ACTIVE dentro de la espera posterior al ingreso: las cámaras no saben
   *    si miran la entrada o la salida, y esa lectura casi siempre es el mismo
   *    auto que todavía está pasando (decisión de Benjamin);
   *  - READY_FOR_REENTRY dentro de la espera posterior a la salida: el caso
   *    simétrico, el mismo auto saliendo no se lee como reingreso;
   *  - el check-in o el check-out pierde la carrera con otra detección que ya
   *    registró ese paso (seguridad B4 / QA N5).
   */
  private async applyVisitPassage(
    visit: Visit,
    organizationId: string,
  ): Promise<AccessOutcome> {
    if (CHECKIN_FROM.includes(visit.status)) {
      if (
        visit.status === VisitStatus.READY_FOR_REENTRY &&
        this.isWithinCooldown(visit.exitTime)
      ) {
        return this.duplicateOutcome(
          visit,
          'Salida ya registrada, dentro del período de espera',
          true,
        );
      }
      try {
        await this.visitsService.checkIn(visit.id, { organizationId });
      } catch (error) {
        if (error instanceof VisitEntryAlreadyRegisteredException) {
          return this.duplicateOutcome(
            visit,
            'Ingreso ya registrado por otra detección',
            false,
          );
        }
        throw error;
      }
      return {
        decision: 'Permitido',
        reason:
          visit.status === VisitStatus.PENDING
            ? `Entrada autorizada - ${visit.visitorName}`
            : `Reingreso autorizado - ${visit.visitorName}`,
        residente: visit.host ?? null,
        isExit: false,
      };
    }

    if (visit.status === VisitStatus.ACTIVE) {
      if (this.isWithinCooldown(visit.entryTime)) {
        return this.duplicateOutcome(
          visit,
          'Ingreso ya registrado, dentro del período de espera',
          false,
        );
      }
      try {
        await this.visitsService.checkOut(visit.id, { organizationId });
      } catch (error) {
        if (error instanceof VisitExitAlreadyRegisteredException) {
          return this.duplicateOutcome(
            visit,
            'Salida ya registrada por otra detección',
            true,
          );
        }
        throw error;
      }
      return {
        decision: 'Permitido',
        reason: `Salida registrada - ${visit.visitorName}`,
        residente: visit.host ?? null,
        isExit: true,
      };
    }

    return {
      decision: 'Denegado',
      reason: `Visita ${describeVisitStatus(visit.status)} - ${visit.visitorName}`,
      residente: visit.host ?? null,
      isExit: false,
    };
  }

  /**
   * `true` si `since` (el ingreso o la salida de la visita) fue hace menos de
   * `VISIT_EXIT_COOLDOWN_MINUTES`; en el borde exacto ya no hay espera. Sin
   * marca (`null`, solo datos previos a P3: `checkIn`/`checkOut` siempre la
   * escriben) no hay paso reciente que proteger.
   */
  private isWithinCooldown(since: Date | null): boolean {
    if (!since) {
      return false;
    }
    return Date.now() - since.getTime() < this.exitCooldownMs;
  }

  /** `isExit`: la lectura repite una salida (no una entrada). */
  private duplicateOutcome(
    visit: Visit,
    reason: string,
    isExit: boolean,
  ): AccessOutcome {
    return {
      decision: DUPLICATE_ACCESS_DECISION,
      reason: `${reason} - ${visit.visitorName}`,
      residente: visit.host ?? null,
      isExit,
    };
  }

  /**
   * Patentes (en mayúsculas) de los vehículos de la familia de un actor
   * acotado a su familia (Fase 4 · P5.C), con la fecha desde la que la
   * familia puede ver su historial: `Vehicle.scopeSince` (registro del vehículo
   * o último cambio de dueño/patente; corrección P5, cyber M3). Sin familia, ninguna: un residente sin familia no ve
   * detecciones. Si la familia registró dos veces la misma patente, cuenta la
   * fecha más antigua.
   */
  private async familyPlates(
    scope: FamilyScope,
  ): Promise<Array<{ plate: string; since: Date }>> {
    if (!scope.familyId) {
      return [];
    }
    const members = await this.usersService.findByFamily(scope.familyId);
    const ownerIds = members.map((member) => member.id);
    if (ownerIds.length === 0) {
      return [];
    }
    const vehicles = await this.vehiclesService.findByOwnerIds(ownerIds);
    const sinceByPlate = new Map<string, Date>();
    for (const vehicle of vehicles) {
      const plate = vehicle.plate.toUpperCase();
      // `scopeSince` (not `createdAt`): it also moves when the owner or the
      // plate changes, so a family never sees history from before it owned it.
      const since = vehicle.scopeSince;
      const current = sinceByPlate.get(plate);
      if (!current || since < current) {
        sinceByPlate.set(plate, since);
      }
    }
    return [...sinceByPlate].map(([plate, since]) => ({ plate, since }));
  }

  /**
   * Restringe `query` a las detecciones de las patentes de la familia del
   * actor (`detection.plate`), y solo las POSTERIORES al registro de cada
   * vehículo (`detection.createdAt`, corrección P5 · cyber M3): registrar la
   * patente de un tercero no revela su historial anterior en el condominio.
   * `false` si no hay patentes: el caller responde vacío.
   */
  private async restrictToFamilyPlates<T extends object>(
    query: SelectQueryBuilder<T>,
    scope: FamilyScope | null,
  ): Promise<boolean> {
    if (!scope) {
      return true;
    }
    const plates = await this.familyPlates(scope);
    if (plates.length === 0) {
      return false;
    }
    const conditions: string[] = [];
    const parameters: Record<string, string | Date> = {};
    plates.forEach(({ plate, since }, index) => {
      conditions.push(
        `(UPPER(detection.plate) = :familyPlate${index} AND detection.createdAt >= :familyPlateSince${index})`,
      );
      parameters[`familyPlate${index}`] = plate;
      parameters[`familyPlateSince${index}`] = since;
    });
    query.andWhere(`(${conditions.join(' OR ')})`, parameters);
    return true;
  }

  /**
   * Detecciones del condominio del actor (Fase 4 · P5.B, D12: `tenantScope`
   * lo pasa el controller; super-admin: todas).
   *
   * Fase 4 · P5.C: con `familyScope` (actor sin `condominium.view-all`),
   * solo las de las patentes de los vehículos de su familia; sin familia,
   * vacío. El filtro se SUMA al de tenant. Reemplaza al
   * `UserFilterInterceptor` (por nombre de rol, y sin filtro para un no-admin
   * sin familia).
   */
  async listDetections(
    tenantScope: TenantContext,
    familyScope: FamilyScope | null,
    limit = 50,
  ) {
    const query = this.detectionsRepo
      .createQueryBuilder('detection')
      .leftJoinAndSelect('detection.accessAttempts', 'attempts')
      .orderBy('detection.createdAt', 'DESC')
      .take(limit);

    applyTenantFilter(query, 'detection', tenantScope);

    if (!(await this.restrictToFamilyPlates(query, familyScope))) {
      return [];
    }

    return (await query.getMany()).map(toDetectionView);
  }

  /**
   * Hallazgo A2: la detección debe ser del condominio de la API key. Una
   * detección de otro condominio responde igual que una inexistente (404).
   */
  async createAttempt(dto: CreateAccessAttemptDto, keyOrganizationId: string) {
    const det = await this.detectionsRepo.findOne({
      where: { id: dto.detectionId, organizationId: keyOrganizationId },
    });
    if (!det) throw new NotFoundException('detection not found');

    // Calcular tiempo de respuesta usando detectionTimestamp si está disponible
    const t1 = det.detectionTimestamp || det.createdAt.getTime();
    const responseTimeMs = Date.now() - t1;

    const att = this.attemptsRepo.create({
      detection: det,
      decision: dto.decision,
      reason: dto.reason ?? null,
      method: dto.method ?? null,
      responseTimeMs,
      organizationId: det.organizationId, // Tarea #19: hereda de la detección
    });
    if (dto.residenteId) {
      // Referencia por id: TypeORM solo necesita la clave foránea.
      att.residente = { id: dto.residenteId } as User;
    }
    // La detección cargada trae base64, claves de R2 y rutas: sale su vista pública.
    return withDetectionView(await this.attemptsRepo.save(att));
  }

  /**
   * Intentos de acceso del condominio de `tenantScope` (super-admin: todos).
   *
   * Fase 4 · P5.B (D12): `tenantScope` pasa a ser OBLIGATORIO. Antes era
   * opcional y `DetectionsController` llamaba sin él (sin filtro: intentos de
   * todos los condominios). Lo pasan el controller (contexto del actor) y la
   * tool `consultar_accesos_recientes` (su `AuthorizedContext`).
   *
   * Fase 4 · P5.C: con `familyScope` (actor sin `condominium.view-all`, que
   * pasa el controller), solo los intentos de las patentes de su familia,
   * igual que `listDetections`. La tool no lo pasa: exige
   * `digital-concierge.manage` y ve todo el condominio.
   */
  async listAttempts(
    limit: number,
    tenantScope: TenantContext,
    familyScope: FamilyScope | null = null,
    options: { withPassages?: boolean } = {},
  ) {
    const query = this.attemptsRepo
      .createQueryBuilder('attempt')
      .leftJoinAndSelect('attempt.detection', 'detection')
      .leftJoinAndSelect('attempt.residente', 'residente')
      .leftJoinAndSelect('residente.family', 'family')
      .orderBy('attempt.createdAt', 'DESC')
      .take(limit);

    applyTenantFilter(query, 'attempt', tenantScope);

    if (!(await this.restrictToFamilyPlates(query, familyScope))) {
      return [];
    }

    const attempts = await query.getMany();
    // Sin pasadas (p. ej. la tool del agente, que solo lee la decisión): se
    // evitan las dos consultas extra y `passage` va en `null`.
    if (options.withPassages === false) {
      return attempts.map((attempt) => ({
        ...withDetectionView(attempt),
        passage: null,
      }));
    }
    // Cada intento expone su pasada (dirección, fuente y últimas lecturas de
    // todas las cámaras); `passage: null` si es anterior a las pasadas.
    return (await this.passages.attachPassages(attempts)).map((attempt) =>
      withDetectionView(attempt),
    );
  }

  /**
   * `GET /detections/plates/attempts`: una página `{ items, total }` de
   * intentos de acceso (del más nuevo al más antiguo) con filtros por
   * decisión, cámara, rango de fechas y patente. Mismo alcance que
   * `listAttempts`: condominio del actor y, sin `condominium.view-all`, solo
   * las patentes de su familia. Cada intento trae el nombre de la cámara de su
   * detección y de cada avistamiento de su pasada.
   */
  async findAttemptsPage(
    query: ListAttemptsQueryDto,
    tenantScope: TenantContext,
    familyScope: FamilyScope | null = null,
  ) {
    const qb = this.attemptsRepo
      .createQueryBuilder('attempt')
      .leftJoinAndSelect('attempt.detection', 'detection')
      .leftJoinAndSelect('attempt.residente', 'residente')
      .leftJoinAndSelect('residente.family', 'family')
      .orderBy('attempt.createdAt', 'DESC')
      .addOrderBy('attempt.id', 'DESC')
      .take(Math.min(query.limit ?? DEFAULT_ATTEMPTS_LIMIT, MAX_ATTEMPTS_LIMIT))
      .skip(query.offset ?? 0);

    applyTenantFilter(qb, 'attempt', tenantScope);
    if (!(await this.restrictToFamilyPlates(qb, familyScope))) {
      return { items: [], total: 0 };
    }
    this.applyAttemptRange(qb, query.from, query.to);
    if (query.decision) {
      qb.andWhere('attempt.decision = :decisionFilter', {
        decisionFilter: query.decision,
      });
    }
    if (query.cameraId) {
      qb.andWhere('detection.cameraId IN (:...cameraRefs)', {
        cameraRefs: await this.cameraReferences(query.cameraId),
      });
    }
    // Patente: se normaliza (mayúsculas, sin espacios ni símbolos) y se acota
    // antes de armar el patrón; los comodines de LIKE se escapan.
    const plate = containsPattern(
      normalizeChileanPlate((query.search ?? '').slice(0, 100)),
    );
    if (plate) {
      qb.andWhere('UPPER(detection.plate) LIKE :plateSearch', {
        plateSearch: plate,
      });
    }

    const [attempts, total] = await qb.getManyAndCount();
    return { items: await this.presentAttempts(attempts), total };
  }

  /**
   * `GET /detections/plates/attempts/:id`: un intento con la misma forma que
   * un item del listado y el MISMO alcance (condominio y familia). 404 si no
   * existe o está fuera de alcance (no revela qué ids existen).
   */
  async findAttemptById(
    id: string,
    tenantScope: TenantContext,
    familyScope: FamilyScope | null = null,
  ) {
    const qb = this.attemptsRepo
      .createQueryBuilder('attempt')
      .leftJoinAndSelect('attempt.detection', 'detection')
      .leftJoinAndSelect('attempt.residente', 'residente')
      .leftJoinAndSelect('residente.family', 'family')
      .where('attempt.id = :attemptId', { attemptId: id });

    applyTenantFilter(qb, 'attempt', tenantScope);
    if (!(await this.restrictToFamilyPlates(qb, familyScope))) {
      throw new NotFoundException('Intento de acceso no encontrado');
    }
    const attempt = await qb.getOne();
    if (!attempt) {
      throw new NotFoundException('Intento de acceso no encontrado');
    }
    return (await this.presentAttempts([attempt]))[0];
  }

  /**
   * `GET /detections/plates/attempts/stats`: totales del rango con el mismo
   * alcance que el listado. `pending` son los que esperan al conserje AHORA
   * (los vencidos no cuentan: ya no se pueden responder).
   * OJO: la LISTA (`listAttempts`) sí puede traer pendientes ya vencidos (el
   * frontend los muestra como "Sin respuesta"), así que `stats.pending` puede ser
   * menor que la cantidad de filas "Pendiente" de la lista.
   */
  async attemptStats(
    query: AttemptStatsQueryDto,
    tenantScope: TenantContext,
    familyScope: FamilyScope | null = null,
  ): Promise<{ total: number; denied: number; pending: number }> {
    const qb = this.attemptsRepo
      .createQueryBuilder('attempt')
      .leftJoin('attempt.detection', 'detection')
      .select('COUNT(*)', 'total')
      .addSelect(
        'COUNT(*) FILTER (WHERE attempt.decision = :deniedDecision)',
        'denied',
      )
      .addSelect(
        'COUNT(*) FILTER (WHERE attempt.decision = :pendingDecision AND (attempt."expiresAt" IS NULL OR attempt."expiresAt" >= :statsNow))',
        'pending',
      )
      .setParameters({
        deniedDecision: 'Denegado',
        pendingDecision: 'Pendiente',
        statsNow: new Date(),
      });

    applyTenantFilter(qb, 'attempt', tenantScope);
    if (!(await this.restrictToFamilyPlates(qb, familyScope))) {
      return { total: 0, denied: 0, pending: 0 };
    }
    this.applyAttemptRange(qb, query.from, query.to);

    const row = await qb.getRawOne<{
      total: string;
      denied: string;
      pending: string;
    }>();
    return {
      total: Number(row?.total ?? 0),
      denied: Number(row?.denied ?? 0),
      pending: Number(row?.pending ?? 0),
    };
  }

  /** Rango `[from, to]` (inclusivo) sobre la fecha del intento; 400 si está invertido. */
  private applyAttemptRange<T extends object>(
    qb: SelectQueryBuilder<T>,
    from: string | undefined,
    to: string | undefined,
  ): void {
    if (from && to && new Date(from).getTime() > new Date(to).getTime()) {
      throw new BadRequestException('from no puede ser posterior a to');
    }
    if (from) {
      qb.andWhere('attempt.createdAt >= :rangeFrom', {
        rangeFrom: new Date(from),
      });
    }
    if (to) {
      qb.andWhere('attempt.createdAt <= :rangeTo', { rangeTo: new Date(to) });
    }
  }

  /**
   * Valores con los que las detecciones guardan una cámara: su id y, como el
   * worker a veces manda el `mountPath` (con o sin `_guardia`), también ese.
   */
  private async cameraReferences(cameraId: string): Promise<string[]> {
    const references = new Set([cameraId]);
    if (UUID_PATTERN.test(cameraId)) {
      const camera = await this.cameraRepository.findOne({
        where: { id: cameraId },
        select: { id: true, mountPath: true },
      });
      if (camera?.mountPath) {
        references.add(camera.mountPath);
        references.add(`${camera.mountPath}_guardia`);
      }
    }
    return [...references];
  }

  /**
   * Intentos como los ve la API de trazabilidad: pasada con sus avistamientos,
   * detección en su vista pública y el nombre actual de cada cámara
   * (`detection.cameraName` y `passage.sightings[].cameraName`; `null` si la
   * cámara ya no existe).
   */
  private async presentAttempts(attempts: AccessAttempt[]) {
    const views = (await this.passages.attachPassages(attempts)).map(
      (attempt) => withDetectionView(attempt),
    );
    const references = views.flatMap((attempt) => [
      ...(attempt.detection ? [attempt.detection.cameraId] : []),
      ...(attempt.requestedByCameraId ? [attempt.requestedByCameraId] : []),
      ...(attempt.passage?.sightings.map((s) => s.cameraId) ?? []),
    ]);
    const names = await loadCameraNames(this.cameraRepository, references);
    return views.map((attempt) => ({
      ...attempt,
      requestedByCamera: requestedByCamera(attempt, names),
      detection: attempt.detection
        ? {
            ...attempt.detection,
            cameraName: names.get(attempt.detection.cameraId) ?? null,
          }
        : attempt.detection,
      passage: attempt.passage
        ? {
            ...attempt.passage,
            sightings: attempt.passage.sightings.map((sighting) => ({
              ...sighting,
              cameraName: names.get(sighting.cameraId) ?? null,
            })),
          }
        : null,
    }));
  }

  /**
   * Avisos de una lectura de patente ya decidida:
   *  - vehículo de visita con anfitrión: aviso al anfitrión
   *    (`visit.vehicle-detected`);
   *  - lectura permitida: `plate.read-allowed` al personal de portería
   *    (viene APAGADO de fábrica: cada quien lo enciende);
   *  - cualquier otra decisión: `vehicle.unauthorized` a portería y
   *    administración.
   *
   * Los destinatarios los resuelve la tubería por permiso y SIEMPRE dentro del
   * condominio de la cámara (cámara legacy sin condominio: no se avisa a
   * nadie, fail-closed). El texto lleva la patente enmascarada y no repite el
   * `reason` (puede traer el nombre del visitante): el detalle se ve en la
   * trazabilidad del intento.
   */
  private async sendDetectionNotifications(
    plate: string,
    decision: string,
    isExit: boolean,
    residente: User | null,
    vehicle: Vehicle | null,
    organizationId: string | null,
    attemptId: string,
    detectionId: string,
    cameraId: string | null,
  ) {
    try {
      const action = isExit ? 'salida' : 'entrada';
      const allowed = decision === 'Permitido';
      const maskedPlate = maskPlate(plate);

      // Si el vehículo es de visitante y hay un residente (host) asociado
      // (P5.C: por su nivel de acceso; la carrocería no dice si es de visita)
      if (vehicle?.accessLevel === VehicleAccessLevel.VISITOR && residente) {
        await this.notificationsService.notify({
          eventKey: 'visit.vehicle-detected',
          recipients: { organizationId, hostId: residente.id },
          title: `${isExit ? 'Salida' : 'Entrada'} de tu visita detectada`,
          message: `Se detectó la ${action} del vehículo de tu visita (patente ${maskedPlate}). ${allowed ? 'Se permitió el acceso.' : 'No se permitió el acceso.'}`,
          data: { attemptId, detectionId, decision, isExit },
        });
        this.logger.log(
          `Aviso de visita enviado al host para patente ${maskedPlate}`,
        );
      }

      // Cámara legacy sin condominio (pre-tarea #19): no se avisa a nadie.
      if (organizationId === null) {
        this.logger.warn(
          `Detección de patente ${maskedPlate} sin organizationId (cámara legacy) — no se avisa a portería (fail-closed)`,
        );
        return;
      }

      await this.notificationsService.notify({
        eventKey: allowed ? 'plate.read-allowed' : 'vehicle.unauthorized',
        recipients: { organizationId },
        title: allowed
          ? `Patente leída: ${isExit ? 'salida' : 'entrada'} permitida`
          : `Vehículo no autorizado: ${action}`,
        message: allowed
          ? `Se leyó la patente ${maskedPlate} en la ${action}: acceso permitido.`
          : `Un vehículo con patente ${maskedPlate} intentó la ${action} y no fue autorizado.`,
        data: { attemptId, detectionId, decision, isExit },
        routeParams: { attemptId },
        // Un vehículo no autorizado frente a la cámara se lee muchas veces:
        // misma patente + misma cámara (+ dirección) dentro de la ventana es
        // UN aviso. La clave lleva un hash de la patente, nunca la patente.
        ...(allowed
          ? {}
          : {
              dedupe: {
                key: unauthorizedDedupeKey(cameraId, plate, isExit),
                windowSeconds: UNAUTHORIZED_DEDUPE_SECONDS,
              },
            }),
      });
      this.logger.log(
        `Aviso enviado a portería por la detección ${maskedPlate}`,
      );
    } catch (error) {
      this.logger.error(
        `Error al enviar avisos de detección: ${errorMessage(error)}`,
        error instanceof Error ? error.stack : undefined,
      );
      // No lanzar el error para no interrumpir el flujo de detección
    }
  }

  /**
   * Crear una detección pendiente que requiere aprobación del conserje
   */
  private async createPendingDetectionForConcierge(
    detection: PlateDetection,
    reason: string,
    passage: VehiclePassage,
    camera: Pick<Camera, 'id' | 'name'>,
  ) {
    // Fase 4 · P7.L: sin `reason` (puede traer el nombre del visitante) y con
    // la patente parcial.
    this.logger.log(
      `🔔 Creando detección pendiente para la detección ${detection.id} (patente ${maskPlate(detection.plate)})`,
    );

    // Calcular tiempo de respuesta: tiempo desde detección hasta envío de notificación al conserje
    const t1 = detection.detectionTimestamp || detection.createdAt.getTime();
    const responseTimeMs = Date.now() - t1;

    // Crear AccessAttempt con decisión "Pendiente" (expira en `PENDING_DECISION_TTL_MINUTES`)
    const expiresAt = new Date();
    expiresAt.setMinutes(expiresAt.getMinutes() + PENDING_DECISION_TTL_MINUTES);

    const attempt = this.attemptsRepo.create({
      detection,
      decision: 'Pendiente',
      reason,
      method: 'Patente - Requiere Aprobación',
      residente: null,
      expiresAt,
      respondedBy: null,
      respondedAt: null,
      // The camera whose reading asked for the decision (an access camera). If
      // it promoted a pass started by a register-only camera, `detection`
      // still points to that first reading; this field names the real asker.
      requestedByCameraId: camera.id,
      responseTimeMs, // Tiempo hasta notificación al conserje
      organizationId: detection.organizationId, // Tarea #19: hereda de la detección
    });

    // El `method` de un pendiente no depende de la dirección.
    const result = await this.passages.saveAttempt(attempt, passage, {
      decidesAccess: true,
      followsDirection: false,
      unknownMethod: 'Patente - Requiere Aprobación',
    });
    if (!result.written) {
      return this.asEvidence(detection, result.attempt, passage);
    }
    const savedAttempt = result.attempt;

    // Log de rendimiento si el tiempo supera el umbral de 5 segundos
    if (responseTimeMs > 5000) {
      this.logger.warn(
        `⚠️ Tiempo de respuesta alto para notificación pendiente: ${responseTimeMs}ms para detección ${detection.id} (${maskPlate(detection.plate)})`,
      );
    }

    // Aviso que PIDE RESPUESTA (`vehicle.pending`) al personal de portería del
    // condominio de la detección (por permiso, nunca por nombre de rol; solo
    // de ese condominio). La espera vence con el intento (`expiresAt`), y
    // cuando UNO responde (`respondToPendingDetection`) el aviso queda
    // resuelto para todos. Sin el `reason` (puede traer el nombre del
    // visitante) ni la patente completa: el detalle se ve por id al abrirlo.
    const notifications = await this.notificationsService.notify({
      eventKey: 'vehicle.pending',
      recipients: { organizationId: detection.organizationId },
      title: 'Vehículo esperando respuesta',
      message: `Hay un vehículo con patente ${maskPlate(detection.plate)} esperando en el portón. Revisa y decide si entra.`,
      data: {
        attemptId: savedAttempt.id,
        detectionId: detection.id,
        plate: maskPlate(detection.plate),
        // Camera whose reading asked for the approval (the deciding one).
        cameraId: camera.id,
        cameraName: camera.name ?? null,
        // Sin ruta ni clave: el cuadro se pide con `detectionId` a
        // `GET /detections/plates/:id/frame` solo si `hasFrame`.
        hasFrame: Boolean(detection.fullFrameKey),
      },
      routeParams: { attemptId: savedAttempt.id },
      response: {
        expiresAt,
        ref: { type: 'detection-attempt', id: savedAttempt.id },
      },
    });

    // Guardar el ID de la notificación (tomamos la primera: hay una por destinatario)
    if (notifications && notifications.length > 0) {
      savedAttempt.notificationId = notifications[0].id;
      await this.attemptsRepo.save(savedAttempt);
    }

    this.logger.log(`✅ Detección pendiente creada con ID ${savedAttempt.id}`);

    return {
      detection,
      attempt: savedAttempt,
      requiresApproval: true,
      passage: this.passages.summarize(passage),
      deduplicated: false,
    };
  }

  /**
   * Responder a una detección pendiente (aprobar o rechazar).
   *
   * Fase 4 · P5.B: el intento debe ser del condominio del actor
   * (`tenantScope`, super-admin: cualquiera); uno de otro condominio responde
   * 404, igual que uno inexistente. `responder` es el usuario de la sesión
   * (lo pasa el controller): `respondedBy` se guarda y se devuelve solo con
   * `id` y `name`.
   *
   * Fase 4 · P5.C: claim ATÓMICO. La respuesta se escribe con un único
   * `UPDATE … WHERE id AND decision = 'Pendiente' AND no vencido AND
   * condominio`: si dos conserjes responden a la vez, solo uno afecta la fila
   * y el otro recibe 409 (antes ambos leían "Pendiente" y el segundo
   * sobrescribía la decisión del primero). Uno vencido responde 400 y queda
   * `Expirado`.
   */
  async respondToPendingDetection(
    attemptId: string,
    responder: PendingDetectionResponder,
    dto: RespondPendingDetectionDto,
    tenantScope: TenantContext,
  ): Promise<RespondPendingDetectionResult> {
    // Approving opens the gate: same permission as the manual opening. A
    // denial only needs `detections.approve` (checked by the controller).
    // `openGate` defaults to true and only matters when approving (ignored on
    // a denial). Approving WITHOUT opening never touches the gate, so it only
    // needs `detections.approve`.
    const opensGate = dto.decision === 'approved' && dto.openGate !== false;
    if (opensGate && !responder.canOpenGate) {
      throw new ForbiddenException(APPROVE_WITHOUT_OPEN_PERMISSION_MESSAGE);
    }
    const scopedWhere = scopeWhere({ id: attemptId }, tenantScope);
    const attempt = await this.attemptsRepo.findOne({
      where: scopedWhere,
      relations: ['detection'],
    });

    if (!attempt) {
      throw new NotFoundException('Intento de acceso no encontrado');
    }

    if (attempt.decision !== 'Pendiente') {
      throw this.alreadyProcessed(attempt.decision);
    }

    const decision = dto.decision === 'approved' ? 'Permitido' : 'Denegado';
    const approvedWithoutOpening =
      dto.decision === 'approved' && dto.openGate === false;
    const finalReason = approvedWithoutOpening
      ? dto.response
        ? `${dto.response} - Aprobado sin abrir el portón`
        : 'Aprobado manualmente por conserje sin abrir el portón'
      : dto.response ||
        (dto.decision === 'approved'
          ? 'Aprobado manualmente por conserje'
          : 'Rechazado manualmente por conserje');
    const respondedAt = new Date();

    const claimed = await this.claimPendingAttempt(
      attempt,
      tenantScope,
      {
        decision,
        reason: `${attempt.reason} - ${finalReason}`,
        method: 'Manual - Conserje',
        respondedBy: { id: responder.id },
        respondedAt,
      },
      respondedAt,
    );
    if (!claimed) {
      await this.rejectLostClaim(attempt, tenantScope, respondedAt);
    }

    // Usuario que responde (conserje): solo id (FK) y nombre.
    attempt.decision = decision;
    attempt.reason = `${attempt.reason} - ${finalReason}`;
    attempt.method = 'Manual - Conserje';
    attempt.respondedBy = { id: responder.id, name: responder.name } as User;
    attempt.respondedAt = respondedAt;

    // ORDEN: la decisión ya está guardada (el claim de arriba es el UPDATE que
    // la persiste, y solo llega acá quien lo ganó) y RECIÉN ahora se resuelven
    // los avisos. El primero que responde gana: el aviso queda resuelto para
    // TODO el personal de portería (antes los demás lo seguían viendo
    // pendiente). Si el aviso falla, la decisión no se pierde.
    await this.notificationsService.resolveByRef(
      { type: 'detection-attempt', id: attempt.id },
      {
        resolution: dto.decision === 'approved' ? 'approved' : 'rejected',
        resolvedById: responder.id,
      },
    );

    this.logger.log(
      `✅ Detección ${attemptId} ${dto.decision === 'approved' ? 'aprobada' : 'rechazada'} por el usuario ${responder.id}`,
    );

    // The decision is already persisted (claim won). Only an approval that won
    // the claim and asked to open orders the gate; a denial or an approval
    // with `openGate: false` never does and reports `gate: null` (no order
    // was issued, unlike `{ opened: false }`, which means "no hub answered").
    const gate = opensGate
      ? await this.openGateForApproval(attempt, responder)
      : null;
    if (gate) {
      const warning = approvalGateWarningText(gate.gateSafety);
      if (warning) {
        // The gate opened with a person at the door / no signal: leave it in
        // the attempt's reason (stable prefix "Apertura con aviso").
        await this.writeAttemptReason(attempt, warning);
        attempt.reason = `${attempt.reason} - ${warning}`;
      }
    }

    return {
      attempt: withDetectionView(attempt),
      decision: dto.decision,
      gate,
    };
  }

  /** 409: el intento ya tiene una decisión (otra respuesta ganó el claim). */
  private alreadyProcessed(decision: string): ConflictException {
    return new ConflictException(
      `Este intento ya fue procesado con decisión: ${decision}`,
    );
  }

  /**
   * `UPDATE` condicional del claim: solo si sigue `Pendiente`, no venció y es
   * del condominio del actor. `true` si esta respuesta ganó.
   */
  private async claimPendingAttempt(
    attempt: AccessAttempt,
    tenantScope: TenantContext,
    patch: Pick<
      AccessAttempt,
      'decision' | 'reason' | 'method' | 'respondedAt'
    > & {
      respondedBy: { id: string };
    },
    now: Date,
  ): Promise<boolean> {
    const query = this.attemptsRepo
      .createQueryBuilder()
      .update(AccessAttempt)
      .set(patch)
      .where('id = :attemptId', { attemptId: attempt.id })
      .andWhere('decision = :pending', { pending: 'Pendiente' })
      // A pending attempt without a deadline is never answerable.
      .andWhere('("expiresAt" IS NOT NULL AND "expiresAt" >= :now)', { now });
    if (!tenantScope.isSuperAdmin) {
      query.andWhere('"organizationId" = :claimOrgId', {
        claimOrgId: attempt.organizationId,
      });
    }
    const result = await query.execute();
    return Boolean(result.affected);
  }

  /**
   * El claim no afectó la fila: lee el estado real y responde. Otra respuesta
   * ganó → 409; venció → se marca `Expirado` (condicionado a que siga
   * `Pendiente`) y 400; desapareció → 404.
   */
  private async rejectLostClaim(
    attempt: AccessAttempt,
    tenantScope: TenantContext,
    now: Date,
  ): Promise<never> {
    const current = await this.attemptsRepo.findOne({
      where: scopeWhere({ id: attempt.id }, tenantScope),
    });
    if (!current) {
      throw new NotFoundException('Intento de acceso no encontrado');
    }
    if (current.decision !== 'Pendiente') {
      throw this.alreadyProcessed(current.decision);
    }
    if (!current.expiresAt || now > current.expiresAt) {
      const expired = await this.attemptsRepo.update(
        { id: current.id, decision: 'Pendiente' },
        { decision: 'Expirado', reason: 'Tiempo de decisión expirado' },
      );
      if (expired.affected) {
        // Sin esperar: el aviso no demora la respuesta de error al conserje.
        fireAndForgetPendingAttemptsExpired(
          this.attemptsRepo,
          this.notificationsService,
          [current.id],
        );
      }
      throw new BadRequestException('Esta detección ha expirado');
    }
    throw new ConflictException(
      'La detección cambió mientras se respondía; vuelve a intentarlo',
    );
  }

  /**
   * Listar detecciones pendientes del condominio del actor (super-admin:
   * todas).
   *
   * Fase 4 · P5.B: el listado se acota con `tenantScope` y `respondedBy` sale
   * solo con `id` y `name` (antes era el `User` completo). El UPDATE previo
   * que marca las vencidas como `Expirado` sigue GLOBAL a propósito: es
   * mantenimiento idempotente (solo toca filas `Pendiente` con `expiresAt`
   * pasado, sin devolver nada) y da igual qué condominio lo dispare.
   */
  async listPendingDetections(tenantScope: TenantContext) {
    const now = new Date();

    // Primero marcar las expiradas (global, ver docstring) y avisar de las
    // que vencen ahora (`vehicle.pending-expired`, un solo aviso por intento).
    // Es una lectura: los avisos de lo que vence ahora salen en segundo plano
    // (`background`), no demoran el listado.
    await expirePendingAttempts(this.attemptsRepo, this.notificationsService, {
      now,
      reason: 'Tiempo de decisión expirado',
      background: true,
    });

    // Luego obtener las que siguen pendientes, del condominio del actor
    const query = this.attemptsRepo
      .createQueryBuilder('attempt')
      .leftJoinAndSelect('attempt.detection', 'detection')
      .leftJoin('attempt.respondedBy', 'respondedBy')
      .addSelect(['respondedBy.id', 'respondedBy.name'])
      .where('attempt.decision = :pending', { pending: 'Pendiente' })
      .orderBy('attempt.createdAt', 'DESC');

    applyTenantFilter(query, 'attempt', tenantScope);

    const attempts = (await query.getMany()).map((attempt) =>
      withDetectionView(attempt),
    );
    const names = await loadCameraNames(
      this.cameraRepository,
      attempts.flatMap((attempt) =>
        attempt.requestedByCameraId ? [attempt.requestedByCameraId] : [],
      ),
    );
    return attempts.map((attempt) => ({
      ...attempt,
      requestedByCamera: requestedByCamera(attempt, names),
    }));
  }

  /**
   * Imagen de una detección (`crop` = recorte de la patente, `frame` =
   * cuadro completo). MISMO alcance que `listDetections`: condominio del
   * actor (super-admin: todos) y, sin `condominium.view-all`, solo las
   * patentes de los vehículos de su familia posteriores a su registro. Ajena,
   * de otra familia, anonimizada, inexistente o sin imagen: `null` (el
   * controller responde el mismo 404 en todos los casos).
   */
  async findDetectionImage(
    id: string,
    kind: 'crop' | 'frame',
    tenantScope: TenantContext,
    familyScope: FamilyScope | null,
  ): Promise<MediaImage | null> {
    const query = this.detectionsRepo
      .createQueryBuilder('detection')
      .where('detection.id = :detectionId', { detectionId: id })
      .andWhere('detection.anonymizedAt IS NULL');
    applyTenantFilter(query, 'detection', tenantScope);
    if (!(await this.restrictToFamilyPlates(query, familyScope))) {
      return null;
    }
    const detection = await query.getOne();
    if (!detection) return null;
    if (kind === 'frame') {
      return detection.fullFrameKey
        ? await this.media.readImage(detection.fullFrameKey)
        : null;
    }
    // El recorte legacy (base64 en `meta`) se sirve hasta que el traspaso lo mueva.
    return await this.media.resolveImage({
      key: detection.plateCropKey,
      legacyBase64: detection.meta?.snapshot_jpeg_b64 ?? null,
    });
  }

  /**
   * Verificar estado de una detección pendiente.
   *
   * Fase 4 · P5.B: acotado al condominio del actor; uno de otro condominio
   * responde igual que uno inexistente.
   */
  async checkPendingDetectionStatus(
    attemptId: string,
    tenantScope: TenantContext,
  ) {
    const attempt = await this.attemptsRepo.findOne({
      where: scopeWhere({ id: attemptId }, tenantScope),
    });

    if (!attempt) {
      return { active: false, reason: 'Intento de acceso no encontrado' };
    }

    if (attempt.decision !== 'Pendiente') {
      return {
        active: false,
        reason: `Intento ya procesado: ${attempt.decision}`,
      };
    }

    if (attempt.expiresAt && new Date() > attempt.expiresAt) {
      // Marcar como expirado SOLO si sigue pendiente: si un conserje respondió
      // entre la lectura y este UPDATE, su decisión no se pisa ni se avisa un
      // "el portón no se abrió" falso.
      const expired = await this.attemptsRepo.update(
        { id: attempt.id, decision: 'Pendiente' },
        { decision: 'Expirado', reason: 'Tiempo de decisión expirado' },
      );
      if (expired.affected) {
        fireAndForgetPendingAttemptsExpired(
          this.attemptsRepo,
          this.notificationsService,
          [attempt.id],
        );
        return { active: false, reason: 'Detección expirada' };
      }
      const current = await this.attemptsRepo.findOne({
        where: scopeWhere({ id: attempt.id }, tenantScope),
      });
      return {
        active: false,
        reason: current
          ? `Intento ya procesado: ${current.decision}`
          : 'Intento de acceso no encontrado',
      };
    }

    return { active: true };
  }
}
