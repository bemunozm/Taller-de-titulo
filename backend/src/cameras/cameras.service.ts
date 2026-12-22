import {
  ConflictException,
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  InternalServerErrorException,
  Logger,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { isFaceEnrollmentEnabled } from '../biometrics/face-enrollment-flag';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { CreateCameraDto } from './dto/create-camera.dto';
import { UpdateCameraDto } from './dto/update-camera.dto';
import {
  toStoredDirectionLine,
  toStoredLprSettings,
  type LprSettingsDto,
} from './dto/lpr-settings.dto';
import type {
  LprDirectionLine,
  LprSettings,
  WorkerLprSettingsView,
} from './lpr-settings';
import { Camera } from './entities/camera.entity';
import { BIOMETRICS_MANAGE_PERMISSION } from '../common/constants/default-permissions.constant';
import {
  guardianFaceModeIdentifies,
  type GuardianFaceMode,
} from './guardian-face-mode';
import {
  normalizeGuardianZones,
  type GuardianZoneConfig,
} from './guardian-zones';
import { Role } from 'src/roles/entities/role.entity';
import { encryptString, decryptString } from 'src/utils/crypto.util';
import { MediamtxService } from 'src/mediamtx/mediamtx.service';
import { WorkerNotifierService } from 'src/workers/worker-notifier.service';
import {
  resolveWorkerStreamUrls,
  type WorkerStreamUrls,
} from 'src/workers/worker-stream-url';
import { isWorkersReadFromMediamtxEnabled } from 'src/mediamtx/mediamtx-credentials';
import { isMediamtxRegistrationEnabled } from './mediamtx-registration.util';
import { v4 as uuidv4 } from 'uuid';
import {
  companionSubSource,
  isPreviewSubStreamEnabled,
  previewSubSource,
  SUB_PATH_SUFFIX,
  subMountOf,
} from './camera-sub-stream';
import {
  CAMERA_SOURCE_POINTS_AT_MEDIAMTX_MESSAGE,
  pointsAtOwnMediamtx,
} from './camera-source-url';
import { MediaService } from '../storage/media.service';
import { TenantContextService } from 'src/common/tenant/tenant-context.service';
import { CrossingRecountService } from '../detections/crossing-recount.service';
import { scopeWhere } from 'src/common/tenant/tenant-context.util';
import {
  getUserPermissionNames,
  type UserWithPermissions,
} from 'src/auth/utils/permissions.util';
import {
  CAMERA_ADMIN_PERMISSION,
  CAMERA_ENABLE_IA_PERMISSION,
  isCameraAssignedToRoles,
  roleIdsOf,
  toCameraSummary,
  type CameraActor,
  type CameraAnalysisActor,
  type CameraSummary,
} from './camera-visibility';

/** Mensajes de error que ve el usuario (el frontend los muestra tal cual). */
export const CAMERA_NEEDS_ROLE_MESSAGE =
  'La cámara debe tener al menos un rol asignado para que alguien pueda verla.';
export const CAMERA_REACTIVATE_FORBIDDEN_MESSAGE =
  'Reactivar esta cámara vuelve a encender su análisis y tu cuenta no tiene ese permiso. Pídele a un administrador que la active, o que apague Patentes y Guardián primero.';
export const CAMERA_INACTIVE_REGISTER_REASON =
  'La cámara está desactivada. Actívala para reconectarla.';
export const CAMERA_REGISTER_FAILED_REASON =
  'MediaMTX no aceptó la cámara. Revisa la dirección de video y que el servidor de video esté disponible.';
export const CAMERA_FACE_SHADOW_FORBIDDEN_MESSAGE =
  'Poner el rostro del Guardián en modo sombra compara a quien cruza con los rostros registrados de los residentes: además de "cameras.enable-ia" exige el permiso "biometrics.manage". Pídele a un administrador que lo haga.';
export const CAMERA_FACE_SHADOW_DISABLED_MESSAGE =
  'El reconocimiento facial está apagado en este sistema (FACE_ENROLLMENT_ENABLED): no se puede poner el rostro del Guardián en modo sombra hasta que se encienda.';
export const CAMERA_ANALYSIS_FORBIDDEN_MESSAGE =
  'No tienes permiso para encender, apagar ni cambiar el análisis de la cámara (patentes o Guardián). Pídele a un administrador que lo haga.';

/** Cámara de la lista de administración; el super-admin recibe además el nombre del condominio. */
export type CameraWithOrganization = Camera & {
  organizationName?: string | null;
  hasSubStream: boolean;
};

/** Cámara completa con `hasSubStream` (vista previa en sub-stream disponible). */
export type CameraWithSubStream = Camera & { hasSubStream: boolean };

/**
 * Fase 4 · P5.B (D12): todo método que atiende una request HTTP resuelve la
 * cámara ACOTADA al condominio del actor (`TenantContextService` +
 * `scopeWhere`, super-admin: todas). Una cámara de otro condominio responde
 * 404, igual que una inexistente (no revela su existencia).
 *
 * Variantes SIN scope, solo para callers internos sin contexto de actor:
 *  - `getCameraByIdOrMount`: `CameraViewGuard`, que compara él mismo el
 *    condominio de la cámara con el del actor (ver su docstring).
 *  - `findAllByOrganization` / `getDecryptedSourceUrlForOrganization`:
 *    `WorkersController` (API key de servicio), con el condominio EXPLÍCITO de
 *    la key.
 */
@Injectable()
export class CamerasService {
  private readonly logger = new Logger(CamerasService.name);
  constructor(
    @InjectRepository(Camera)
    private readonly cameraRepository: Repository<Camera>,
    @InjectRepository(Role)
    private readonly roleRepository: Repository<Role>,
    // Tarea #19 / P5.B: scoping por tenant de todo método de request (ver
    // docstring de la clase).
    private readonly tenantContext: TenantContextService,
    private readonly mediamtxService?: MediamtxService,
    private readonly dataSource?: DataSource,
    private readonly workerNotifier?: WorkerNotifierService,
    // Cloudflare R2: la FK `pedestrian_passages.cameraId` es ON DELETE CASCADE,
    // así que las fotos de sus pasos se borran ANTES de la cámara.
    @Optional() private readonly media?: MediaService,
    // Interruptor global del reconocimiento facial (`shadow` exige que esté encendido).
    @Optional() private readonly config?: ConfigService,
    // Cruces de vehículo: recalcula el histórico de la cámara que pasa a contar.
    @Optional() private readonly crossingRecount?: CrossingRecountService,
  ) {}

  // Ayudante: comprobación rápida tipo UUID v4 para evitar consultar la columna UUID con cadenas no UUID
  private isUuid(val: string) {
    if (!val || typeof val !== 'string') return false;
    return /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(
      val,
    );
  }

  /**
   * Cámara por id (UUID) o mountPath, ACOTADA al condominio del actor de la
   * request (super-admin: cualquiera). `null` si no existe o es de otro
   * condominio. Limpia el sufijo `_guardia` del worker manager, igual que
   * `resolveCameraByIdOrMount`.
   */
  private async loadScoped(cameraIdOrMount: string): Promise<Camera | null> {
    if (!cameraIdOrMount || typeof cameraIdOrMount !== 'string') return null;
    const ctx = await this.tenantContext.getContext();
    const cleanId = cameraIdOrMount.replace('_guardia', '');

    if (this.isUuid(cleanId)) {
      const byId = await this.cameraRepository.findOne({
        where: scopeWhere({ id: cleanId }, ctx),
        relations: ['roles'],
      });
      if (byId) return byId;
    }
    return this.cameraRepository.findOne({
      where: scopeWhere({ mountPath: cleanId }, ctx),
      relations: ['roles'],
    });
  }

  /** Igual que `loadScoped`, pero 404 si no existe o es de otro condominio. */
  private async loadScopedOrFail(cameraIdOrMount: string): Promise<Camera> {
    const camera = await this.loadScoped(cameraIdOrMount);
    if (!camera) {
      throw new NotFoundException(
        `Cámara con ID o mount '${cameraIdOrMount}' no encontrada`,
      );
    }
    return camera;
  }

  /** URL de origen descifrada de una cámara ya cargada (`null` si no tiene). */
  private decryptSourceOf(
    camera: Pick<Camera, 'encryptedSourceUrl'>,
  ): string | null {
    if (!camera.encryptedSourceUrl) return null;
    try {
      return decryptString(camera.encryptedSourceUrl);
    } catch {
      // Sin detalle del error: podría incluir datos del payload cifrado.
      throw new InternalServerErrorException('Error al desencriptar sourceUrl');
    }
  }

  /** Mount de la cámara en MediaMTX: `mountPath` o, sin él, su id. */
  private mountOf(camera: Pick<Camera, 'id' | 'mountPath'>): string {
    return camera.mountPath && camera.mountPath.length > 0
      ? camera.mountPath
      : camera.id;
  }

  /**
   * URL(s) que ve un worker de visión de esta cámara (ver
   * `resolveWorkerStreamUrls`). `withSubStream`: solo el LPR; el Guardián
   * nunca recibe sub-stream. Lanza si falta `MEDIAMTX_VISION_SECRET` con el
   * interruptor encendido (los llamadores ya lo capturan: nunca se cae a la
   * URL de origen).
   */
  private workerStreamsOf(
    camera: Pick<Camera, 'id' | 'mountPath'>,
    sourceUrl: string | null,
    withSubStream: boolean,
  ): WorkerStreamUrls {
    return resolveWorkerStreamUrls({
      cameraId: camera.id,
      sourceUrl,
      mount: this.mountOf(camera),
      withSubStream,
    });
  }

  /** `registerCamera` del LPR con las URLs correctas (principal + sub opcional). */
  private async registerLprWorker(
    camera: Camera,
    sourceUrl: string | null,
  ): Promise<void> {
    if (!this.workerNotifier) return;
    const { rtspUrl, subRtspUrl } = this.workerStreamsOf(
      camera,
      sourceUrl,
      true,
    );
    if (subRtspUrl) {
      await this.workerNotifier.registerCamera(
        camera.id,
        rtspUrl,
        camera.mountPath,
        undefined,
        subRtspUrl,
      );
      return;
    }
    await this.workerNotifier.registerCamera(
      camera.id,
      rtspUrl,
      camera.mountPath,
    );
  }

  /** `registerCamera` del Guardián (`<id>_guardia`, modo `guardia`, sin sub-stream). */
  private async registerGuardianWorker(
    camera: Camera,
    sourceUrl: string | null,
  ): Promise<void> {
    if (!this.workerNotifier) return;
    const { rtspUrl } = this.workerStreamsOf(camera, sourceUrl, false);
    await this.workerNotifier.registerCamera(
      `${camera.id}_guardia`,
      rtspUrl,
      camera.mountPath,
      'guardia',
    );
  }

  /**
   * ¿Se manejan paths compañeros (sub-stream) en MediaMTX? Con el registro
   * automático activo y al menos un consumidor: la vista previa de la app
   * (`CAMERAS_PREVIEW_SUB_STREAM`) o el LPR (`WORKERS_READ_FROM_MEDIAMTX`).
   * QUÉ cámaras lo tienen lo decide `companionSubSource`.
   */
  private companionPathsEnabled(): boolean {
    return (
      isMediamtxRegistrationEnabled() &&
      (isPreviewSubStreamEnabled() || isWorkersReadFromMediamtxEnabled()) &&
      this.mediamtxService !== undefined
    );
  }

  /**
   * Deja el path compañero (`<mount>__sub`) como corresponde: registrado si
   * `companionSubSource` lo exige (cámara ACTIVA con sub-stream derivable, y
   * vista previa encendida o LPR con visión central); borrado si no. `previousMount`: el mount anterior si la cámara se renombró
   * (su compañero viejo se borra). Best-effort: nunca lanza (un fallo se loguea
   * redactado). Devuelve `false` solo si debía registrarlo y falló.
   */
  private async syncCompanionPath(
    camera: Pick<Camera, 'id' | 'mountPath' | 'active' | 'enableLpr'>,
    sourceUrl: string | null,
    previousMount?: string,
  ): Promise<boolean> {
    if (!this.companionPathsEnabled() || !this.mediamtxService) return true;
    const mount = this.mountOf(camera);
    try {
      if (previousMount !== undefined && previousMount !== mount) {
        await this.deregisterSubIfOwned(previousMount);
      }
      // Ante colisión gana el mount real: si `<mount>__sub` es el mount de
      // OTRA cámara, no se registra encima ni se borra (sería su principal).
      if (await this.realMountExists(subMountOf(mount))) {
        this.logger.warn(
          `El path sub '${subMountOf(mount)}' de la cámara ${camera.id} coincide con el mountPath de otra cámara: no se registra el compañero`,
        );
        return true;
      }
      const subSource = companionSubSource(camera, sourceUrl);
      if (subSource === null) {
        await this.mediamtxService.deregisterSource(subMountOf(mount));
        return true;
      }
      await this.mediamtxService.registerSource(subMountOf(mount), subSource);
      return true;
    } catch (err) {
      this.logger.warn(
        `No se pudo dejar el path sub de la cámara ${camera.id} en MediaMTX: ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
  }

  /**
   * ¿Algún mountPath de una cámara (de cualquier condominio y estado) es
   * exactamente `path`? Sirve para que un compañero `<mount>__sub` nunca pise
   * ni borre el stream principal real de otra cámara.
   */
  private async realMountExists(path: string): Promise<boolean> {
    const found = await this.cameraRepository.findOne({
      where: { mountPath: path },
      select: { id: true },
    });
    return found !== null && found !== undefined;
  }

  /** Borra `<mount>__sub` salvo que sea el mount real de otra cámara. */
  private async deregisterSubIfOwned(mount: string): Promise<void> {
    if (!this.mediamtxService) return;
    if (await this.realMountExists(subMountOf(mount))) return;
    await this.mediamtxService.deregisterSource(subMountOf(mount));
  }

  /** Borra el path compañero de un mount (cámara desactivada o eliminada). Nunca lanza. */
  private async removeCompanionPath(mount: string): Promise<void> {
    if (!this.companionPathsEnabled() || !this.mediamtxService) return;
    try {
      await this.deregisterSubIfOwned(mount);
    } catch (err) {
      this.logger.warn(
        `No se pudo borrar el path sub '${subMountOf(mount)}' en MediaMTX: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Resuelve una cámara por su id (UUID) o por su mountPath (slug), SIN scope
   * de tenant. Devuelve null si no existe. Solo para las variantes internas
   * listadas en el docstring de la clase.
   */
  private async resolveCameraByIdOrMount(cameraIdOrMount: string) {
    if (!cameraIdOrMount) return null;

    // El worker manager usa un ID con sufijo '_guardia' para evitar colisiones.
    // Lo limpiamos para buscar en la BD.
    const cleanId = cameraIdOrMount.replace('_guardia', '');

    // Intentar por id cuando el valor parezca un UUID
    if (this.isUuid(cleanId)) {
      const byId = await this.cameraRepository.findOne({
        where: { id: cleanId },
        relations: ['roles'],
      });
      if (byId) return byId;
    }
    // Alternativa: intentar por mountPath
    const byMount = await this.cameraRepository.findOne({
      where: { mountPath: cleanId },
      relations: ['roles'],
    });
    if (byMount) return byMount;

    // Como último recurso, si el input parecía un UUID pero lo anterior falló, intentar por id sin relaciones
    if (this.isUuid(cleanId)) {
      return await this.cameraRepository.findOne({ where: { id: cleanId } });
    }
    return null;
  }

  /**
   * Entidad cámara por id o mountPath (null si no existe), SIN scope de
   * tenant. Solo para `CameraViewGuard`, que compara el condominio de la
   * cámara con el del actor antes de cualquier otro chequeo.
   */
  async getCameraByIdOrMount(cameraIdOrMount: string) {
    return await this.resolveCameraByIdOrMount(cameraIdOrMount);
  }

  /**
   * Encender o cambiar `enableLpr` / `enableGuardian` exige
   * `cameras.enable-ia` (la política de apertura del portón depende de
   * ellos). Enviar el valor que la cámara ya tiene NO es un cambio. Sin
   * `current` (alta) la cámara parte con ambos apagados. `actor` ausente =
   * llamador interno de confianza (la ruta HTTP siempre lo pasa).
   */
  private assertCanChangeAnalysis(
    actor: CameraAnalysisActor | undefined,
    requested: { enableLpr?: boolean; enableGuardian?: boolean },
    current?: Pick<Camera, 'enableLpr' | 'enableGuardian'>,
  ): void {
    if (!actor || actor.permissionNames.has(CAMERA_ENABLE_IA_PERMISSION)) {
      return;
    }
    const changesLpr =
      requested.enableLpr !== undefined &&
      requested.enableLpr !== (current?.enableLpr ?? false);
    const changesGuardian =
      requested.enableGuardian !== undefined &&
      requested.enableGuardian !== (current?.enableGuardian ?? false);
    if (changesLpr || changesGuardian) {
      throw new ForbiddenException(CAMERA_ANALYSIS_FORBIDDEN_MESSAGE);
    }
  }

  private assertCanReactivate(
    actor: CameraAnalysisActor | undefined,
    requested: {
      active?: boolean;
      enableLpr?: boolean;
      enableGuardian?: boolean;
    },
    current: Pick<Camera, 'active' | 'enableLpr' | 'enableGuardian'>,
  ): void {
    if (!actor || actor.permissionNames.has(CAMERA_ENABLE_IA_PERMISSION)) {
      return;
    }
    const reactivating = !current.active && requested.active === true;
    const analysisOn =
      (requested.enableLpr ?? current.enableLpr) ||
      (requested.enableGuardian ?? current.enableGuardian);
    if (reactivating && analysisOn) {
      throw new ForbiddenException(CAMERA_REACTIVATE_FORBIDDEN_MESSAGE);
    }
  }

  /**
   * Roles de la cámara a partir de `roleIds`: al menos uno y todos
   * existentes (los roles son del catálogo global, no de un condominio: la
   * validación de pertenencia que existía era solo de existencia y se
   * mantiene).
   */
  private async resolveCameraRoles(roleIds: string[]): Promise<Role[]> {
    const roles = await this.roleRepository.findBy({ id: In(roleIds) });
    if (roles.length !== roleIds.length) {
      throw new BadRequestException('Algunos roles no existen');
    }
    return roles;
  }

  async create(createCameraDto: CreateCameraDto, actor?: CameraAnalysisActor) {
    const {
      roleIds,
      organizationId: requestedOrganizationId,
      ...data
    } = createCameraDto;
    this.assertCanChangeAnalysis(actor, data);
    // Fase 4 · P5.C (creación estricta), ANTES del try (que convierte en 500
    // todo lo que no sea 400): el condominio es el del actor; el super-admin
    // debe indicar `organizationId` (400 sin él; 403 si lo envía otro actor o
    // si el actor no tiene condominio).
    const organizationId =
      await this.tenantContext.resolveCreationOrganizationId(
        requestedOrganizationId,
      );
    try {
      // Una cámara sin roles no la ve nadie salvo quien administra cámaras.
      if (!Array.isArray(roleIds) || roleIds.length === 0) {
        throw new BadRequestException(CAMERA_NEEDS_ROLE_MESSAGE);
      }
      const roles = await this.resolveCameraRoles(roleIds);

      const camera = this.cameraRepository.create(data);
      camera.organizationId = organizationId;

      // Un origen que apunta al propio MediaMTX (con credenciales de visión)
      // haría que MediaMTX se lea a sí mismo: se rechaza antes de guardar.
      if (data.sourceUrl && pointsAtOwnMediamtx(data.sourceUrl)) {
        throw new BadRequestException(CAMERA_SOURCE_POINTS_AT_MEDIAMTX_MESSAGE);
      }
      // Si se proporcionó sourceUrl, encriptarla antes de guardar
      if (data.sourceUrl) {
        camera.encryptedSourceUrl = encryptString(data.sourceUrl);
      }

      // Generar mountPath (slug) automáticamente a partir del nombre si no se proporcionó
      const desired = data.name ? this.slugify(data.name) : uuidv4();
      camera.mountPath = await this.generateUniqueMountPath(desired);

      camera.roles = roles;

      const registerEnabled =
        (process.env.CAMERAS_REGISTER_IN_MEDIAMTX || '').toLowerCase() ===
        'true';
      const strict =
        (process.env.CAMERAS_STRICT_REGISTRATION || '').toLowerCase() ===
        'true';

      // Si el modo strict está activado, usar una transacción en la BD y requerir el registro en MediaMTX
      if (
        registerEnabled &&
        strict &&
        this.mediamtxService &&
        this.dataSource
      ) {
        const queryRunner = this.dataSource.createQueryRunner();
        await queryRunner.connect();
        await queryRunner.startTransaction();
        try {
          const savedTx = await queryRunner.manager.save(camera);
          const mount =
            savedTx.mountPath && savedTx.mountPath.length > 0
              ? savedTx.mountPath
              : savedTx.id;
          const decrypted = data.sourceUrl
            ? data.sourceUrl
            : this.decryptSourceOf(savedTx);
          if (!decrypted) {
            // nada que registrar; confirmar
            await queryRunner.commitTransaction();
            return savedTx;
          }
          // intentar registro
          await this.mediamtxService.registerSource(mount, decrypted);
          // marcar como registrada dentro de la transacción
          savedTx.registeredInMediamtx = true;
          await queryRunner.manager.save(savedTx);
          try {
            await queryRunner.commitTransaction();
            // Path sub (solo con WORKERS_READ_FROM_MEDIAMTX): best-effort.
            await this.syncCompanionPath(savedTx, decrypted);
            return savedTx;
          } catch (commitErr) {
            // El commit falló después de un registro exitoso: intentar limpiar desregistrando
            try {
              await this.mediamtxService.deregisterSource(mount);
            } catch (cleanupErr) {
              this.logger.error(
                `Commit falló y el cleanup (deregister) también falló para mount '${mount}': ${cleanupErr?.message || cleanupErr}`,
              );
            }
            throw commitErr;
          }
        } catch (err) {
          await queryRunner.rollbackTransaction();
          // rethrow as user-friendly error
          this.logger.warn(
            `Registro estricto falló durante la creación: ${err?.message || err}`,
          );
          throw new InternalServerErrorException(
            'No fue posible registrar la cámara en MediaMTX. Operación cancelada.',
          );
        } finally {
          await queryRunner.release();
        }
      }

      // Comportamiento por defecto (no strict): guardar e intentar el registro de forma best-effort
      const saved = await this.cameraRepository.save(camera);
      // Primero MediaMTX y después los workers: con WORKERS_READ_FROM_MEDIAMTX
      // el worker lee del path que se registra acá.
      if (registerEnabled && this.mediamtxService) {
        try {
          const mount =
            saved.mountPath && saved.mountPath.length > 0
              ? saved.mountPath
              : saved.id;
          const decrypted = this.decryptSourceOf(saved);
          if (decrypted) {
            await this.mediamtxService.registerSource(mount, decrypted);
            // marcar flag persistente
            saved.registeredInMediamtx = true;
            await this.cameraRepository.save(saved);
            await this.syncCompanionPath(saved, decrypted);
          }
        } catch (err) {
          this.logger.warn(
            `Fallo al registrar cámara en MediaMTX (no-strict): ${err?.message || err}`,
          );
          // marcar como no registrada
          try {
            saved.registeredInMediamtx = false;
            await this.cameraRepository.save(saved);
          } catch {}
        }
      }
      // notify worker manager if LPR or Guardian enabled
      try {
        if (this.workerNotifier) {
          const decrypted = this.decryptSourceOf(saved);
          if (saved.enableLpr) {
            await this.registerLprWorker(saved, decrypted);
          }
          if (saved.enableGuardian) {
            await this.registerGuardianWorker(saved, decrypted);
          }
        }
      } catch (err) {
        this.logger.warn(
          `No se pudo notificar al worker manager tras crear cámara: ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      return saved;
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw new InternalServerErrorException('Error al crear la cámara');
    }
  }

  private slugify(input: string): string {
    return input
      .toLowerCase()
      .normalize('NFD')
      .replace(/\p{Diacritic}/gu, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '')
      .slice(0, 140);
  }

  private async generateUniqueMountPath(
    base: string,
    excludeId?: string,
  ): Promise<string> {
    let attempt = 0;
    let candidate = base;
    while (true) {
      // Nunca un mount que termine en `__sub`: chocaría con el compañero de otra cámara.
      const reserved = candidate.endsWith(SUB_PATH_SUFFIX);
      const existing = reserved
        ? null
        : await this.cameraRepository.findOne({
            where: { mountPath: candidate },
          });
      if (
        !reserved &&
        (!existing || (excludeId && existing.id === excludeId))
      ) {
        return candidate;
      }
      attempt += 1;
      candidate = `${base}-${attempt}`;
      if (attempt > 50) {
        // fallback
        return `${base}-${Date.now()}`;
      }
    }
  }

  async findAll() {
    try {
      const ctx = await this.tenantContext.getContext();
      return await this.cameraRepository.find({
        where: scopeWhere({}, ctx),
        relations: ['roles'],
        order: { name: 'ASC' },
      });
    } catch (error) {
      throw new InternalServerErrorException('Error al obtener cámaras');
    }
  }

  async findOne(id: string) {
    try {
      const ctx = await this.tenantContext.getContext();
      const camera = await this.cameraRepository.findOne({
        where: scopeWhere({ id }, ctx),
        relations: ['roles'],
      });
      if (!camera)
        throw new NotFoundException(`Cámara con ID ${id} no encontrada`);
      return camera;
    } catch (error) {
      if (error instanceof NotFoundException) throw error;
      throw new InternalServerErrorException('Error al obtener la cámara');
    }
  }

  /**
   * `true` si el actor recibe la entidad completa: super-admin o permiso
   * `cameras.update` (el panel de administración la necesita, con `roles`).
   */
  private async hasFullCameraView(actor: CameraActor): Promise<boolean> {
    const ctx = await this.tenantContext.getContext();
    return (
      ctx.isSuperAdmin ||
      getUserPermissionNames(actor as UserWithPermissions).includes(
        CAMERA_ADMIN_PERMISSION,
      )
    );
  }

  /**
   * `GET /cameras`. Con `cameras.update` (o super-admin): la entidad completa de
   * las cámaras del condominio. Sin él: solo las cámaras asignadas a algún rol
   * del actor (mismo criterio que `CameraViewGuard`), en vista reducida.
   */
  async findAllForActor(
    actor: CameraActor,
  ): Promise<CameraWithOrganization[] | CameraSummary[]> {
    const cameras = await this.findAll();
    // Mounts reales del listado: un compañero que choque con uno no se ofrece.
    const mounts = new Set(
      cameras.map((camera) => camera.mountPath).filter(Boolean),
    );
    if (await this.hasFullCameraView(actor)) {
      const withFlag = this.withSubStreamFlag(cameras, mounts);
      return (await this.tenantContext.getContext()).isSuperAdmin
        ? this.withOrganizationNames(withFlag)
        : withFlag;
    }
    const roleIds = roleIdsOf(actor);
    return cameras
      .filter((camera) => isCameraAssignedToRoles(camera, roleIds))
      .map((camera) =>
        toCameraSummary(camera, this.hasSubStreamOf(camera, mounts)),
      );
  }

  /** Conjunto con el compañero de `camera` si choca con el mount real de otra cámara (consulta solo si hace falta). */
  private async subCollisionSet(
    camera: Pick<Camera, 'id' | 'mountPath' | 'active'>,
  ): Promise<ReadonlySet<string>> {
    if (!camera.active || !isPreviewSubStreamEnabled()) return new Set();
    const sub = subMountOf(this.mountOf(camera));
    return (await this.realMountExists(sub)) ? new Set([sub]) : new Set();
  }

  /**
   * `hasSubStream`: la app puede pedir el sub-stream de esta cámara
   * (`previewSubSource`: activa, origen con sub derivable y vista previa
   * encendida). Descifra la URL de origen (sin consultas extra ni llamadas a
   * MediaMTX) y nunca la expone; si no se puede descifrar, `false`.
   */
  private hasSubStreamOf(
    camera: Pick<
      Camera,
      'id' | 'mountPath' | 'active' | 'enableLpr' | 'encryptedSourceUrl'
    >,
    realMounts: ReadonlySet<string>,
  ): boolean {
    if (!isPreviewSubStreamEnabled() || !camera.active) return false;
    // Ante colisión gana el mount real de otra cámara.
    if (realMounts.has(subMountOf(this.mountOf(camera)))) return false;
    try {
      return previewSubSource(camera, this.decryptSourceOf(camera)) !== null;
    } catch {
      return false;
    }
  }

  /** Asigna `hasSubStream` sobre cada entidad (conserva su `toJSON`, que omite la URL cifrada). */
  private withSubStreamFlag(
    cameras: Camera[],
    realMounts: ReadonlySet<string>,
  ): CameraWithSubStream[] {
    const flagged = cameras as CameraWithSubStream[];
    for (const camera of flagged) {
      camera.hasSubStream = this.hasSubStreamOf(camera, realMounts);
    }
    return flagged;
  }

  /**
   * Agrega `organizationName` a cada cámara (solo lo pide el super-admin, que
   * ve varios condominios). UNA consulta por lote a la tabla `organization`
   * de better-auth, sin N+1. Se asigna sobre la entidad (no se copia con
   * spread) para conservar su `toJSON`, que omite la URL de origen cifrada.
   * Si la consulta falla la lista sale igual, con `organizationName: null`.
   */
  private async withOrganizationNames(
    cameras: CameraWithSubStream[],
  ): Promise<CameraWithOrganization[]> {
    const ids = [
      ...new Set(
        cameras
          .map((camera) => camera.organizationId)
          .filter((id): id is string => typeof id === 'string'),
      ),
    ];
    const names = new Map<string, string>();
    if (ids.length > 0 && this.dataSource) {
      try {
        const rows: unknown = await this.dataSource.query(
          'SELECT id, name FROM organization WHERE id = ANY($1::uuid[])',
          [ids],
        );
        for (const row of Array.isArray(rows) ? rows : []) {
          const { id, name } = row as { id?: unknown; name?: unknown };
          if (typeof id === 'string' && typeof name === 'string') {
            names.set(id, name);
          }
        }
      } catch (err) {
        this.logger.warn(
          `No se pudieron leer los nombres de los condominios: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    const named: CameraWithOrganization[] = cameras;
    for (const camera of named) {
      camera.organizationName = camera.organizationId
        ? (names.get(camera.organizationId) ?? null)
        : null;
    }
    return named;
  }

  /**
   * `GET /cameras/:id`. Misma regla que `findAllForActor`; una cámara no
   * asignada a los roles del actor responde 404 igual que una inexistente.
   */
  async findOneForActor(
    id: string,
    actor: CameraActor,
  ): Promise<CameraWithSubStream | CameraSummary> {
    const camera = await this.findOne(id);
    const collisions = await this.subCollisionSet(camera);
    if (await this.hasFullCameraView(actor)) {
      return this.withSubStreamFlag([camera], collisions)[0];
    }
    if (!isCameraAssignedToRoles(camera, roleIdsOf(actor))) {
      throw new NotFoundException(`Cámara con ID ${id} no encontrada`);
    }
    return toCameraSummary(camera, this.hasSubStreamOf(camera, collisions));
  }

  async update(
    id: string,
    updateCameraDto: UpdateCameraDto,
    actor?: CameraAnalysisActor,
  ) {
    try {
      const ctx = await this.tenantContext.getContext();
      const camera = await this.cameraRepository.findOne({
        where: scopeWhere({ id }, ctx),
        relations: ['roles'],
      });
      if (!camera)
        throw new NotFoundException(`Cámara con ID ${id} no encontrada`);

      const { roleIds, ...data } = updateCameraDto;

      // 403 antes de tocar nada: cambiar el análisis exige `cameras.enable-ia`.
      this.assertCanChangeAnalysis(actor, data, camera);
      // Desactivar solo pide `cameras.update`; REACTIVAR una cámara con
      // análisis encendido reanuda el análisis (y la apertura del portón):
      // exige además `cameras.enable-ia`.
      this.assertCanReactivate(actor, data, camera);
      // Una cámara no puede quedar sin roles (sin `roleIds` no se tocan).
      if (
        roleIds !== undefined &&
        (!Array.isArray(roleIds) || roleIds.length === 0)
      ) {
        throw new BadRequestException(CAMERA_NEEDS_ROLE_MESSAGE);
      }

      const wasActive = camera.active;
      const nameChanged = data.name !== undefined && data.name !== camera.name;

      const oldDecrypted = camera.encryptedSourceUrl
        ? decryptString(camera.encryptedSourceUrl)
        : null;
      const oldMount =
        camera.mountPath && camera.mountPath.length > 0
          ? camera.mountPath
          : camera.id;

      // Evitar cambiar mountPath via update (autoslug gestionado por el sistema)
      if (data.mountPath) {
        delete data.mountPath;
      }

      // `sourceUrl` (texto plano del DTO) NO es una columna: copiarlo a la
      // entidad lo devolvería en la respuesta del PATCH. Solo se guarda cifrado
      // en `encryptedSourceUrl` (más abajo).
      const { sourceUrl: plainSourceUrl, ...entityFields } = data;
      void plainSourceUrl;
      Object.assign(camera, entityFields);

      if (data.sourceUrl) {
        if (pointsAtOwnMediamtx(data.sourceUrl)) {
          throw new BadRequestException(
            CAMERA_SOURCE_POINTS_AT_MEDIAMTX_MESSAGE,
          );
        }
        // validar sourceUrl antes de guardar
        if (!this.isValidSourceUrl(data.sourceUrl)) {
          throw new BadRequestException(
            'sourceUrl inválida. Debe usar esquemas permitidos (rtsp, rtmp, srt, http, https)',
          );
        }
        camera.encryptedSourceUrl = encryptString(data.sourceUrl);
      }

      if (roleIds !== undefined) {
        camera.roles = await this.resolveCameraRoles(roleIds);
      }

      // El mountPath solo se regenera si el NOMBRE cambió de verdad: reenviar
      // el mismo nombre (el formulario manda todos los campos) no debe mover
      // el path de MediaMTX de una cámara cuyo mountPath ya no coincide con
      // el slug de su nombre.
      let willChangeMount = false;
      if (nameChanged && data.name) {
        const desired = this.slugify(data.name);
        const newMountCandidate = await this.generateUniqueMountPath(
          desired,
          camera.id,
        );
        if (newMountCandidate !== oldMount) {
          willChangeMount = true;
          camera.mountPath = newMountCandidate;
        }
      }

      const registerEnabled =
        (process.env.CAMERAS_REGISTER_IN_MEDIAMTX || '').toLowerCase() ===
        'true';
      const strict =
        (process.env.CAMERAS_STRICT_REGISTRATION || '').toLowerCase() ===
        'true';

      const reactivated = !wasActive && camera.active;

      // Desactivar corta todo: una cámara que queda inactiva no se vuelve a
      // registrar en MediaMTX ni se avisa a los workers (analizarla sería
      // procesar video de una cámara apagada). Si venía activa, se da de baja
      // lo que tenía; al reactivarla, el flujo normal de abajo lo registra.
      if (!camera.active) {
        return await this.saveDeactivatedCamera(camera, {
          wasActive,
          oldMount,
          registerEnabled,
        });
      }

      // Si strict + registerEnabled, realizar la actualización dentro de una transacción y requerir operaciones en mediamtx
      if (
        registerEnabled &&
        strict &&
        this.mediamtxService &&
        this.dataSource
      ) {
        const queryRunner = this.dataSource.createQueryRunner();
        await queryRunner.connect();
        await queryRunner.startTransaction();
        try {
          const savedTx = await queryRunner.manager.save(camera);
          const newMount =
            savedTx.mountPath && savedTx.mountPath.length > 0
              ? savedTx.mountPath
              : savedTx.id;
          const newDecrypted = data.sourceUrl
            ? data.sourceUrl
            : this.decryptSourceOf(savedTx);

          // If mount changed, deregister old mount first then register new
          if (willChangeMount) {
            await this.mediamtxService.deregisterSource(oldMount);
            if (newDecrypted) {
              await this.mediamtxService.registerSource(newMount, newDecrypted);
              // mark registered
              savedTx.registeredInMediamtx = true;
              await queryRunner.manager.save(savedTx);
            } else {
              savedTx.registeredInMediamtx = false;
              await queryRunner.manager.save(savedTx);
            }
          } else {
            // Mount sin cambios: se vuelve a registrar el mismo mount si la
            // URL cambió O si la cámara se REACTIVA (al desactivarla se dio de
            // baja su path en MediaMTX).
            const sourceChanged =
              data.sourceUrl && oldDecrypted !== data.sourceUrl;
            if ((sourceChanged || reactivated) && newDecrypted) {
              await this.mediamtxService.registerSource(newMount, newDecrypted);
              savedTx.registeredInMediamtx = true;
              await queryRunner.manager.save(savedTx);
            }
          }

          try {
            await queryRunner.commitTransaction();
          } catch (commitErr) {
            // commit falló después de operaciones en mediamtx; intentar limpiar
            try {
              // If we registered new mount, try to deregister it
              const cleanupMount =
                savedTx.mountPath && savedTx.mountPath.length > 0
                  ? savedTx.mountPath
                  : savedTx.id;
              await this.mediamtxService.deregisterSource(cleanupMount);
            } catch (cleanupErr) {
              this.logger.error(
                `Commit falló y el cleanup (deregister) también falló para mount tras update: ${cleanupErr?.message || cleanupErr}`,
              );
            }
            throw commitErr;
          }
          // Path sub (solo con WORKERS_READ_FROM_MEDIAMTX): se deja como
          // corresponde (renombrado, URL nueva, LPR on/off), best-effort.
          await this.syncCompanionPath(savedTx, newDecrypted, oldMount);
          // Reactivada: los workers vuelven según los flags (también en modo
          // estricto; antes este camino no avisaba a ningún worker).
          if (reactivated) {
            await this.syncWorkersAfterUpdate(savedTx, false);
          }
          return savedTx;
        } catch (err) {
          await queryRunner.rollbackTransaction();
          this.logger.warn(
            `Registro estricto falló durante update: ${err?.message || err}`,
          );
          throw new InternalServerErrorException(
            'No fue posible actualizar la cámara en MediaMTX. Operación cancelada.',
          );
        } finally {
          await queryRunner.release();
        }
      }

      // Comportamiento por defecto (no strict): guardar e intentar registro/deregistro de forma best-effort
      const saved = await this.cameraRepository.save(camera);
      if (registerEnabled && this.mediamtxService) {
        try {
          const newMount =
            saved.mountPath && saved.mountPath.length > 0
              ? saved.mountPath
              : saved.id;
          const decrypted = this.decryptSourceOf(saved);
          if (willChangeMount) {
            try {
              await this.mediamtxService.deregisterSource(oldMount);
            } catch (err) {
              this.logger.warn(
                `Fallo al deregistrar el path antiguo en MediaMTX '${oldMount}' tras update: ${err?.message || err}`,
              );
            }
          }
          if (decrypted) {
            try {
              await this.mediamtxService.registerSource(newMount, decrypted);
              saved.registeredInMediamtx = true;
              await this.cameraRepository.save(saved);
            } catch (err) {
              this.logger.warn(
                `Fallo al registrar cámara actualizada en MediaMTX: ${err?.message || err}`,
              );
              saved.registeredInMediamtx = false;
              await this.cameraRepository.save(saved);
            }
          }
          // Path sub (solo con WORKERS_READ_FROM_MEDIAMTX): también cuando
          // la cámara se queda sin fuente (se borra el compañero).
          await this.syncCompanionPath(
            saved,
            decrypted,
            willChangeMount ? oldMount : undefined,
          );
        } catch (err) {
          this.logger.warn(
            `Fallo al registrar cámara actualizada en MediaMTX: ${err?.message || err}`,
          );
        }
      }
      // Después de MediaMTX: con WORKERS_READ_FROM_MEDIAMTX el worker lee del
      // path que se acaba de registrar.
      await this.syncWorkersAfterUpdate(
        saved,
        Boolean(data.sourceUrl) && oldDecrypted !== data.sourceUrl,
      );

      return saved;
    } catch (error) {
      if (
        error instanceof NotFoundException ||
        error instanceof BadRequestException ||
        error instanceof ForbiddenException
      )
        throw error;
      throw new InternalServerErrorException('Error al actualizar la cámara');
    }
  }

  /**
   * Alinea los workers (LPR y Guardián) con los flags de una cámara ACTIVA
   * recién guardada. E10: el manager responde 'already_running' a un register
   * de una cámara viva y el worker seguiría leyendo la URL vieja; si la URL
   * cambió (`sourceChanged`) se da de baja el worker antes de registrarlo de
   * nuevo. Best-effort: un fallo del manager se loguea y no rompe el guardado.
   */
  private async syncWorkersAfterUpdate(
    saved: Camera,
    sourceChanged: boolean,
  ): Promise<void> {
    try {
      if (!this.workerNotifier) return;
      if (saved.enableLpr) {
        const decrypted = this.decryptSourceOf(saved);
        if (sourceChanged) {
          await this.workerNotifier.unregisterCamera(saved.id);
        }
        await this.registerLprWorker(saved, decrypted);
      } else {
        await this.workerNotifier.unregisterCamera(saved.id);
      }

      if (saved.enableGuardian) {
        const decrypted = this.decryptSourceOf(saved);
        if (sourceChanged) {
          await this.workerNotifier.unregisterCamera(`${saved.id}_guardia`);
        }
        await this.registerGuardianWorker(saved, decrypted);
      } else {
        await this.workerNotifier.unregisterCamera(`${saved.id}_guardia`);
      }
    } catch (err) {
      this.logger.warn(
        `No se pudo notificar al worker manager tras actualizar cámara: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Guarda una cámara que queda inactiva. Sin llamadas externas si ya estaba
   * inactiva. Si estaba activa: se da de baja el worker LPR y el del Guardián
   * y se desregistra su path de MediaMTX (best-effort: un fallo se loguea y
   * no revierte el guardado). `oldMount` es el path que estaba registrado
   * (antes de un posible renombrado en el mismo PATCH).
   */
  private async saveDeactivatedCamera(
    camera: Camera,
    context: { wasActive: boolean; oldMount: string; registerEnabled: boolean },
  ): Promise<Camera> {
    const { wasActive, oldMount, registerEnabled } = context;
    if (wasActive && registerEnabled) {
      camera.registeredInMediamtx = false;
    }
    const saved = await this.cameraRepository.save(camera);
    if (!wasActive) return saved;

    await this.unregisterWorkersOf(saved.id, 'tras desactivar');
    if (registerEnabled && this.mediamtxService) {
      try {
        await this.mediamtxService.deregisterSource(oldMount);
      } catch (err) {
        this.logger.warn(
          `Fallo al deregistrar el path '${oldMount}' en MediaMTX tras desactivar la cámara: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      await this.removeCompanionPath(oldMount);
    }
    return saved;
  }

  private isValidSourceUrl(url: string): boolean {
    try {
      const parsed = new URL(url);
      const allowed = [
        'rtsp:',
        'rtsps:',
        'rtmp:',
        'rtmps:',
        'srt:',
        'http:',
        'https:',
      ];
      return allowed.includes(parsed.protocol);
    } catch (err) {
      return false;
    }
  }

  /**
   * `pedestrian_passages` cascadea al borrar la cámara (FK ON DELETE CASCADE):
   * sin esto los objetos de sus fotos quedarían huérfanos en R2, sin ninguna
   * fila que los referencie. Se borran los objetos ANTES de la cámara. Si R2
   * falla para alguno NO se borra la cámara (503 reintentable): borrarla
   * perdería las claves y dejaría esas fotos sin forma de encontrarlas.
   * Antes de abortar se vacían las claves ya borradas, así el reintento solo
   * repite lo pendiente.
   */
  private async purgePassageSnapshots(cameraId: string): Promise<void> {
    if (!this.media) return;
    const rows: unknown = await this.cameraRepository.query(
      'SELECT "snapshotKey", "faceKey" FROM "pedestrian_passages" WHERE "cameraId" = $1 AND ("snapshotKey" IS NOT NULL OR "faceKey" IS NOT NULL)',
      [cameraId],
    );
    // Recortes de auditoría (`face_shots`): también cascadean con el paso.
    const shotRows: unknown = await this.cameraRepository.query(
      'SELECT s."key" FROM "pedestrian_passage_face_shots" s JOIN "pedestrian_passages" p ON p."id" = s."passageId" WHERE p."cameraId" = $1',
      [cameraId],
    );
    const keys = [
      ...(Array.isArray(rows) ? rows : []).flatMap(
        (row: { snapshotKey?: unknown; faceKey?: unknown }) => [
          row.snapshotKey,
          row.faceKey,
        ],
      ),
      ...(Array.isArray(shotRows) ? shotRows : []).map(
        (row: { key?: unknown }) => row.key,
      ),
    ].filter((key): key is string => typeof key === 'string');
    if (keys.length === 0) return;
    const { deleted, failed } = await this.media.deleteImages(keys);
    if (failed.length === 0) return;
    if (deleted.length > 0) {
      await this.cameraRepository.query(
        'UPDATE "pedestrian_passages" SET "snapshotKey" = CASE WHEN "snapshotKey" = ANY($2::text[]) THEN NULL ELSE "snapshotKey" END, "faceKey" = CASE WHEN "faceKey" = ANY($2::text[]) THEN NULL ELSE "faceKey" END WHERE "cameraId" = $1 AND ("snapshotKey" = ANY($2::text[]) OR "faceKey" = ANY($2::text[]))',
        [cameraId, deleted],
      );
      await this.cameraRepository.query(
        'DELETE FROM "pedestrian_passage_face_shots" s USING "pedestrian_passages" p WHERE p."id" = s."passageId" AND p."cameraId" = $1 AND s."key" = ANY($2::text[])',
        [cameraId, deleted],
      );
    }
    this.logger.warn(
      `No se pudieron borrar ${failed.length} foto(s) de pasos peatonales de la cámara ${cameraId}: la cámara no se eliminó`,
    );
    throw new ServiceUnavailableException(
      'No fue posible eliminar las fotos de la bitácora peatonal de la cámara; la cámara no se eliminó. Vuelve a intentarlo.',
    );
  }

  async remove(id: string) {
    try {
      // P5.B: acotada al condominio del actor. El DELETE de abajo usa el id
      // de ESTA cámara, ya verificada.
      const ctx = await this.tenantContext.getContext();
      const camera = await this.cameraRepository.findOne({
        where: scopeWhere({ id }, ctx),
      });
      if (!camera)
        throw new NotFoundException(`Cámara con ID ${id} no encontrada`);

      await this.purgePassageSnapshots(camera.id);

      const registerEnabled =
        (process.env.CAMERAS_REGISTER_IN_MEDIAMTX || '').toLowerCase() ===
        'true';
      const strict =
        (process.env.CAMERAS_STRICT_REGISTRATION || '').toLowerCase() ===
        'true';
      const mount =
        camera.mountPath && camera.mountPath.length > 0
          ? camera.mountPath
          : camera.id;

      // If strict mode and registerEnabled, require successful deregistration before delete
      if (
        registerEnabled &&
        strict &&
        this.mediamtxService &&
        this.dataSource
      ) {
        const queryRunner = this.dataSource.createQueryRunner();
        await queryRunner.connect();
        await queryRunner.startTransaction();
        try {
          await this.mediamtxService.deregisterSource(mount);
          await queryRunner.manager.delete(Camera, id);
          await queryRunner.commitTransaction();
          await this.removeCompanionPath(mount);
          // notify worker manager to unregister LPR + Guardián (best-effort)
          await this.unregisterWorkersOf(id, 'tras delete (strict)');
          return { message: 'Cámara eliminada' };
        } catch (err) {
          await queryRunner.rollbackTransaction();
          this.logger.warn(
            `Deregistro estricto falló durante eliminación: ${err?.message || err}`,
          );
          throw new InternalServerErrorException(
            'No fue posible eliminar la cámara porque no se pudo deregistrar en MediaMTX',
          );
        } finally {
          await queryRunner.release();
        }
      }

      // Non-strict/default behaviour: best-effort deregister then delete
      if (registerEnabled && this.mediamtxService) {
        try {
          this.logger.log(
            `Intentando deregistrar path '${mount}' en MediaMTX antes de eliminar la cámara ${id}`,
          );
          await this.mediamtxService.deregisterSource(mount);
          this.logger.log(`Path '${mount}' deregistrado en MediaMTX`);
          await this.removeCompanionPath(mount);
        } catch (err) {
          this.logger.warn(
            `Fallo al deregistrar path '${mount}' en MediaMTX: ${err?.message || err}`,
          );
        }
      }

      const result = await this.cameraRepository.delete(id);
      if (result.affected === 0)
        throw new NotFoundException(`Cámara con ID ${id} no encontrada`);
      // notify worker manager to unregister LPR + Guardián (best-effort)
      await this.unregisterWorkersOf(id, 'tras delete');
      return { message: 'Cámara eliminada' };
    } catch (error) {
      if (
        error instanceof NotFoundException ||
        error instanceof ServiceUnavailableException
      ) {
        throw error;
      }
      throw new InternalServerErrorException('Error al eliminar la cámara');
    }
  }

  /**
   * Desregistra los workers de una cámara borrada: el LPR (`<id>`) y el
   * Guardián (`<id>_guardia`). Best-effort: cada uno en su propio try para
   * que el fallo de uno no deje al otro corriendo contra una cámara que ya no
   * existe. Nunca lanza.
   */
  private async unregisterWorkersOf(
    cameraId: string,
    context: string,
  ): Promise<void> {
    if (!this.workerNotifier) return;
    for (const workerId of [cameraId, `${cameraId}_guardia`]) {
      try {
        await this.workerNotifier.unregisterCamera(workerId);
      } catch (err) {
        this.logger.warn(
          `No se pudo notificar al worker manager para desregistrar ${workerId} ${context}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  /** Reintenta registrar la cámara en MediaMTX (pull). Devuelve true si fue registrado. */
  async registerInMediamtx(cameraId: string): Promise<boolean> {
    return (await this.registerInMediamtxWithReason(cameraId)).registered;
  }

  /**
   * Igual que `registerInMediamtx`, con un motivo legible cuando no se
   * registró. Una cámara DESACTIVADA no se registra ni avisa a workers.
   */
  async registerInMediamtxWithReason(
    cameraId: string,
  ): Promise<{ registered: boolean; reason?: string }> {
    const camera = await this.loadScopedOrFail(cameraId);
    if (!camera.active) {
      return { registered: false, reason: CAMERA_INACTIVE_REGISTER_REASON };
    }
    const decrypted = this.decryptSourceOf(camera);
    const mount =
      camera.mountPath && camera.mountPath.length > 0
        ? camera.mountPath
        : camera.id;
    if (!decrypted)
      throw new InternalServerErrorException(
        'No existe sourceUrl para esta cámara',
      );
    if (!this.mediamtxService)
      throw new InternalServerErrorException('MediamtxService no configurado');
    try {
      await this.mediamtxService.registerSource(mount, decrypted);
      camera.registeredInMediamtx = true;
      await this.cameraRepository.save(camera);
      // Path sub (solo con WORKERS_READ_FROM_MEDIAMTX) antes de avisar al LPR.
      await this.syncCompanionPath(camera, decrypted);
      // if camera has LPR enabled, notify worker manager to (re)start analysis
      try {
        if (camera.enableLpr && this.workerNotifier) {
          await this.registerLprWorker(camera, decrypted);
        }
      } catch (err) {
        this.logger.warn(
          `No se pudo notificar al worker manager tras registerInMediamtx: ${err?.message || err}`,
        );
      }
      return { registered: true };
    } catch {
      camera.registeredInMediamtx = false;
      await this.cameraRepository.save(camera);
      return { registered: false, reason: CAMERA_REGISTER_FAILED_REASON };
    }
  }

  /**
   * Fase 4 · P6.M (corrección QA): vuelve a registrar en MediaMTX una cámara
   * ACTIVA del condominio del actor (otra o inexistente: 404), con su URL
   * descifrada. Lo usa el forward WHEP cuando MediaMTX responde que el path no
   * existe (los paths viven en memoria y se pierden al reiniciarlo). A
   * diferencia de `registerInMediamtx`, no avisa al manager LPR: la cámara no
   * cambió. Actualiza `registeredInMediamtx`. `true` si quedó registrada.
   */
  async reregisterInMediamtx(cameraIdOrMount: string): Promise<boolean> {
    const camera = await this.loadScopedOrFail(cameraIdOrMount);
    if (!camera.active || !this.mediamtxService) {
      return false;
    }
    let source: string | null;
    try {
      source = this.decryptSourceOf(camera);
    } catch {
      this.logger.warn(
        `No se pudo descifrar la fuente de la cámara ${camera.id}: no se re-registra`,
      );
      return false;
    }
    if (!source) {
      return false;
    }
    const mount =
      camera.mountPath && camera.mountPath.length > 0
        ? camera.mountPath
        : camera.id;
    let registered = false;
    try {
      await this.mediamtxService.registerSource(mount, source);
      registered = true;
    } catch {
      // `registerSource` ya logueó el motivo (redactado).
      registered = false;
    }
    if (camera.registeredInMediamtx !== registered) {
      await this.cameraRepository.update(
        { id: camera.id },
        { registeredInMediamtx: registered },
      );
    }
    if (registered) {
      // También el path sub (MediaMTX reiniciado: se pierden los dos). Best-effort.
      await this.syncCompanionPath(camera, source);
    }
    return registered;
  }

  /**
   * URL de origen descifrada (credencial RTSP) de una cámara del condominio
   * del actor, o `null` si no tiene. Otro condominio o inexistente: 404.
   * `cameraId` puede ser id o mountPath. La ruta HTTP exige `cameras.update`.
   */
  async getDecryptedSourceUrl(cameraId: string): Promise<string | null> {
    const camera = await this.loadScopedOrFail(cameraId);
    return this.decryptSourceOf(camera);
  }

  /**
   * Cámaras ACTIVAS de UN condominio, para credenciales de máquina (service
   * API key del manager LPR). No usa `TenantContextService`: el endpoint de
   * workers no tiene `request.user`, el condominio viene de los
   * `permissions` de la key. Las cámaras inactivas se excluyen: el manager
   * solo las usa para arrancar análisis, y una cámara desactivada no debe
   * analizarse.
   */
  async findAllByOrganization(organizationId: string): Promise<Camera[]> {
    try {
      return await this.cameraRepository.find({
        where: { organizationId, active: true },
        order: { name: 'ASC' },
      });
    } catch (error) {
      this.logger.error(
        'Error al listar cámaras por organización',
        error instanceof Error ? error.stack : String(error),
      );
      throw new InternalServerErrorException('Error al obtener cámaras');
    }
  }

  /**
   * Ids de TODAS las cámaras de un condominio (activas o no). Lo usa
   * `GET /workers/ia-health` para acotar el estado de los workers al
   * condominio del actor (corrección P5, cyber B4).
   */
  async findIdsByOrganization(organizationId: string): Promise<string[]> {
    const cameras = await this.cameraRepository.find({
      where: { organizationId },
      select: { id: true },
    });
    return cameras.map((camera) => camera.id);
  }

  /**
   * Igual que `getDecryptedSourceUrl` pero acotado a un condominio EXPLÍCITO
   * (el de la API key de servicio, sin actor humano): una cámara de otra
   * organización responde como inexistente (404, sin filtrar su existencia).
   * `cameraId` puede ser id o mountPath.
   */
  async getDecryptedSourceUrlForOrganization(
    cameraId: string,
    organizationId: string,
  ): Promise<string | null> {
    const camera = await this.resolveCameraByIdOrMount(cameraId);
    if (!camera || camera.organizationId !== organizationId) {
      throw new NotFoundException(`Cámara '${cameraId}' no encontrada`);
    }
    if (!camera.encryptedSourceUrl) return null;
    try {
      return decryptString(camera.encryptedSourceUrl);
    } catch {
      // Sin detalle del error: podría incluir datos del payload cifrado.
      throw new InternalServerErrorException('Error al desencriptar sourceUrl');
    }
  }

  /**
   * Lo que el worker de visión (manager LPR, reconciliación de arranque) debe
   * abrir para una cámara DEL CONDOMINIO de la service key: la URL de origen
   * (interruptor apagado) o la del MediaMTX central (+ sub-stream del LPR si lo
   * hay). Es la MISMA decisión que toma `registerCamera` hacia el manager
   * (`resolveWorkerStreamUrls`): con `WORKERS_READ_FROM_MEDIAMTX` nunca
   * devuelve la URL de origen. Otro condominio o inexistente: 404.
   */
  async getWorkerStreamsForOrganization(
    cameraId: string,
    organizationId: string,
  ): Promise<{ sourceUrl: string | null; subSourceUrl?: string }> {
    const camera = await this.resolveCameraByIdOrMount(cameraId);
    if (!camera || camera.organizationId !== organizationId) {
      throw new NotFoundException(`Cámara '${cameraId}' no encontrada`);
    }
    const source = this.decryptSourceOf(camera);
    if (!source) return { sourceUrl: null };
    const { rtspUrl, subRtspUrl } = this.workerStreamsOf(
      camera,
      source,
      camera.enableLpr,
    );
    return subRtspUrl
      ? { sourceUrl: rtspUrl, subSourceUrl: subRtspUrl }
      : { sourceUrl: rtspUrl };
  }

  /** Indica si la cámara (del condominio del actor) tiene un sourceUrl guardado (sin desencriptar) */
  async hasSource(cameraId: string): Promise<boolean> {
    const camera = await this.loadScopedOrFail(cameraId);
    return !!camera.encryptedSourceUrl;
  }

  /** Actualiza el estado de LPR (reconocimiento de placas) de una cámara */
  async updateLprStatus(cameraId: string, enableLpr: boolean) {
    try {
      const camera = await this.loadScopedOrFail(cameraId);

      camera.enableLpr = enableLpr;
      const updated = await this.cameraRepository.save(camera);

      this.logger.log(
        `LPR ${enableLpr ? 'habilitado' : 'deshabilitado'} para cámara ${camera.name} (${camera.id})`,
      );

      // Notificar a los workers siguiendo la misma lógica que el método update
      try {
        if (this.workerNotifier) {
          if (enableLpr && updated.active) {
            // Si se habilita LPR, registrar la cámara en el worker manager
            const decrypted = this.decryptSourceOf(updated);
            // Path sub antes de registrar el worker (lee de ahí).
            await this.syncCompanionPath(updated, decrypted);
            await this.registerLprWorker(updated, decrypted);
            this.logger.log(
              `Cámara ${updated.id} registrada en worker manager (LPR habilitado)`,
            );
          } else if (enableLpr) {
            // Cámara DESACTIVADA: el valor queda guardado pero no se registra
            // ningún worker; al reactivarla se registra según los flags.
            this.logger.log(
              `Cámara ${updated.id} desactivada: LPR guardado sin registrar worker`,
            );
          } else {
            // Si se deshabilita LPR, desregistrar la cámara del worker manager
            await this.workerNotifier.unregisterCamera(updated.id);
            // LPR apagado: el sub-stream ya no se necesita.
            await this.syncCompanionPath(updated, null);
            this.logger.log(
              `Cámara ${updated.id} desregistrada del worker manager (LPR deshabilitado)`,
            );
          }
        }
      } catch (err) {
        this.logger.warn(
          `No se pudo notificar al worker manager sobre cambio de LPR: ${err?.message || err}`,
        );
      }

      return {
        id: updated.id,
        name: updated.name,
        enableLpr: updated.enableLpr,
      };
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      this.logger.error(
        `Error al actualizar estado LPR de cámara ${cameraId}:`,
        error,
      );
      throw new InternalServerErrorException(
        'Error al actualizar estado de IA',
      );
    }
  }

  /** Actualiza el estado de Guardián (YOLO Intrusión) de una cámara */
  async updateGuardianStatus(cameraId: string, enableGuardian: boolean) {
    try {
      const camera = await this.loadScopedOrFail(cameraId);

      camera.enableGuardian = enableGuardian;
      const updated = await this.cameraRepository.save(camera);

      this.logger.log(
        `Guardián Visual ${enableGuardian ? 'habilitado' : 'deshabilitado'} para cámara ${camera.name} (${camera.id})`,
      );

      try {
        if (this.workerNotifier) {
          if (enableGuardian && !updated.active) {
            // Cámara DESACTIVADA: guardado sin registrar el worker (ver LPR).
            this.logger.log(
              `Cámara ${updated.id} desactivada: Guardián guardado sin registrar worker`,
            );
          } else if (enableGuardian) {
            const decrypted = this.decryptSourceOf(updated);
            // El worker manager debe recibir el modo 'guardia' y un ID diferenciado para no colisionar
            await this.registerGuardianWorker(updated, decrypted);
            this.logger.log(
              `Cámara ${updated.id} registrada en worker manager (Guardián Visual)`,
            );
          } else {
            await this.workerNotifier.unregisterCamera(`${updated.id}_guardia`);
            this.logger.log(
              `Cámara ${updated.id} desregistrada del worker manager (Guardián Visual)`,
            );
          }
        }
      } catch (err) {
        this.logger.warn(
          `No se pudo notificar al worker manager sobre cambio de Guardián: ${err?.message || err}`,
        );
      }

      return {
        id: updated.id,
        name: updated.name,
        enableGuardian: updated.enableGuardian,
      };
    } catch (error) {
      if (error instanceof NotFoundException) throw error;
      this.logger.error(
        `Error al actualizar estado Guardián de cámara ${cameraId}:`,
        error,
      );
      throw new InternalServerErrorException(
        'Error al actualizar Guardián Visual',
      );
    }
  }

  /**
   * Actualiza los polígonos/zonas del Guardián Visual. Fase 4 · P9: `zones`
   * llega validado por `UpdateGuardianZonesDto`; se guardan siempre en
   * formato nuevo (`{ points, type, loiterSeconds? }`, solo `x`/`y` en los
   * puntos). Se normaliza otra vez acá por si el llamador no pasó por el DTO
   * (zonas legacy `[[{x,y}]]` pasan a `type: 'intrusion'`).
   */
  async updateGuardianZones(cameraId: string, zones: unknown) {
    try {
      const camera = await this.loadScopedOrFail(cameraId);

      camera.guardianZones = normalizeGuardianZones(zones).map(
        (zone): GuardianZoneConfig => ({
          points: zone.points.map(({ x, y }) => ({ x, y })),
          type: zone.type,
          ...(zone.loiterSeconds !== undefined
            ? { loiterSeconds: zone.loiterSeconds }
            : {}),
        }),
      );
      const updated = await this.cameraRepository.save(camera);

      this.logger.log(
        `Zonas de Guardián actualizadas para la cámara ${camera.name} (${camera.id})`,
      );

      // Opcional: Reiniciar el worker o notificarle en vivo sobre los nuevos polígonos

      return {
        id: updated.id,
        name: updated.name,
        guardianZones: updated.guardianZones,
      };
    } catch (error) {
      if (error instanceof NotFoundException) throw error;
      this.logger.error(
        `Error al actualizar zonas en la cámara ${cameraId}:`,
        error,
      );
      throw new InternalServerErrorException(
        'Error al guardar las zonas de intrusión',
      );
    }
  }

  /**
   * Fija el nivel del módulo de rostro del Guardián (`off` | `bestshot` |
   * `shadow`) en una cámara del condominio del actor (otra o inexistente:
   * 404). El nivel ya llega validado por `UpdateGuardianFaceDto`. NO notifica
   * al worker manager: el worker Guardián lo recoge por pull en
   * `GET /anomalies/cameras/:id/zones`, y el backend lo vuelve a aplicar al
   * recibir cada paso.
   *
   * Subir a `shadow` (identificar a quien cruza contra los rostros
   * registrados) exige ADEMÁS `biometrics.manage`; sin actor (o sin ese
   * permiso) responde 403 y no cambia nada (falla cerrado). Y exige el
   * interruptor global `FACE_ENROLLMENT_ENABLED` encendido: apagado responde
   * 409 (la ingesta tampoco guardaría nada). Bajar de `shadow` a `bestshot`/`off` solo exige lo de siempre
   * (`cameras.enable-ia`, que ya comprobó el guard) y NO borra los resultados
   * ya guardados: siguen su retención.
   */
  async updateGuardianFace(
    cameraId: string,
    faceMode: GuardianFaceMode,
    actor?: CameraAnalysisActor,
  ) {
    if (
      guardianFaceModeIdentifies(faceMode) &&
      !actor?.permissionNames.has(BIOMETRICS_MANAGE_PERMISSION)
    ) {
      throw new ForbiddenException(CAMERA_FACE_SHADOW_FORBIDDEN_MESSAGE);
    }
    if (
      guardianFaceModeIdentifies(faceMode) &&
      !(this.config && isFaceEnrollmentEnabled(this.config))
    ) {
      throw new ConflictException(CAMERA_FACE_SHADOW_DISABLED_MESSAGE);
    }
    const camera = await this.loadScopedOrFail(cameraId);
    camera.guardianFaceMode = faceMode;
    try {
      const updated = await this.cameraRepository.save(camera);
      this.logger.log(
        `Nivel de rostro del Guardián ${updated.guardianFaceMode} en la cámara ${camera.name} (${camera.id})`,
      );
      return {
        id: updated.id,
        name: updated.name,
        guardianFaceMode: updated.guardianFaceMode,
      };
    } catch (error) {
      this.logger.error(
        `Error al guardar el nivel de rostro de la cámara ${cameraId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw new InternalServerErrorException(
        'Error al guardar el nivel de rostro',
      );
    }
  }

  /**
   * Fija (o quita, con `null`) la línea de paso de la bitácora peatonal del
   * Guardián en una cámara del condominio del actor (otra o inexistente: 404).
   * `passageLine` llega validado por `UpdateGuardianPassageLineDto` (misma
   * validación que `directionLine`); se guarda como JSON plano. NO notifica
   * al worker manager: el worker Guardián recoge la línea por pull en
   * `GET /anomalies/cameras/:id/zones`.
   */
  async updateGuardianPassageLine(
    cameraId: string,
    passageLine: LprDirectionLine | null,
  ) {
    const camera = await this.loadScopedOrFail(cameraId);
    camera.guardianPassageLine = passageLine
      ? toStoredDirectionLine(passageLine)
      : null;
    try {
      const updated = await this.cameraRepository.save(camera);
      this.logger.log(
        `Línea de paso de la bitácora peatonal ${updated.guardianPassageLine ? 'actualizada' : 'quitada'} en la cámara ${camera.name} (${camera.id})`,
      );
      return {
        id: updated.id,
        name: updated.name,
        guardianPassageLine: updated.guardianPassageLine,
      };
    } catch (error) {
      this.logger.error(
        `Error al guardar la línea de paso de la cámara ${cameraId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw new InternalServerErrorException(
        'Error al guardar la línea de paso',
      );
    }
  }

  /**
   * Reemplaza la configuración de visión LPR de una cámara del condominio del
   * actor. `dto` llega validado por `UpdateLprSettingsDto`; `{}` la resetea
   * a `null` (= defaults del worker). NO notifica al worker manager: el
   * worker hace pull de `GET /workers/cameras/:id/lpr-settings`.
   */
  async updateLprSettings(cameraId: string, dto: LprSettingsDto) {
    const camera = await this.loadScopedOrFail(cameraId);
    camera.lprSettings = toStoredLprSettings(dto);
    try {
      const updated = await this.cameraRepository.save(camera);
      this.logger.log(
        `Configuración LPR actualizada para la cámara ${camera.name} (${camera.id})`,
      );
      // En segundo plano e idempotente. Al APAGAR la bandera no se toca el histórico.
      if (updated.lprSettings?.countsTraffic === true) {
        this.crossingRecount?.schedule(updated.id);
      }
      return {
        id: updated.id,
        name: updated.name,
        enableLpr: updated.enableLpr,
        lprSettings: updated.lprSettings,
      };
    } catch (error) {
      this.logger.error(
        `Error al guardar la configuración LPR de la cámara ${cameraId}:`,
        error,
      );
      throw new InternalServerErrorException(
        'Error al guardar la configuración LPR',
      );
    }
  }

  /** Configuración de visión LPR de una cámara del condominio del actor. */
  async getLprSettings(cameraId: string): Promise<{
    id: string;
    name: string;
    enableLpr: boolean;
    lprSettings: LprSettings | null;
  }> {
    const camera = await this.loadScopedOrFail(cameraId);
    return {
      id: camera.id,
      name: camera.name,
      enableLpr: camera.enableLpr,
      lprSettings: camera.lprSettings ?? null,
    };
  }

  /**
   * Igual que `getLprSettings` pero acotado a un condominio EXPLÍCITO (el de
   * la API key de servicio, sin actor humano): una cámara de otra
   * organización responde como inexistente (404). `cameraId` puede ser id o
   * mountPath. Solo devuelve la configuración: nunca la URL de origen ni roles.
   */
  async getLprSettingsForOrganization(
    cameraId: string,
    organizationId: string,
  ): Promise<WorkerLprSettingsView> {
    const camera = await this.resolveCameraByIdOrMount(cameraId);
    if (!camera || camera.organizationId !== organizationId) {
      throw new NotFoundException(`Cámara '${cameraId}' no encontrada`);
    }
    return {
      cameraId: camera.id,
      enableLpr: camera.enableLpr,
      lprSettings: camera.lprSettings ?? null,
    };
  }

  /**
   * mountPath a usar en MediaMTX para una cámara del condominio del actor (si
   * no tiene mountPath, su id). Otro condominio o inexistente: 404. Antes caía
   * al string crudo del cliente, que podía apuntar a cualquier path de
   * MediaMTX.
   */
  async getMountPath(cameraId: string): Promise<string> {
    const camera = await this.loadScopedOrFail(cameraId);
    return this.mountOf(camera);
  }

  /**
   * Paths de MediaMTX para negociar WHEP con una cámara del condominio del
   * actor: el mount principal y, si la vista previa puede usar el sub-stream
   * (`previewSubSource`), el path compañero (`<mount>__sub`); si no, `null`.
   * Otro condominio o inexistente: 404.
   */
  async getWhepPaths(cameraId: string): Promise<{
    cameraId: string;
    mountPath: string;
    subMountPath: string | null;
  }> {
    const camera = await this.loadScopedOrFail(cameraId);
    const mountPath = this.mountOf(camera);
    const collisions = await this.subCollisionSet(camera);
    return {
      cameraId: camera.id,
      mountPath,
      subMountPath: this.hasSubStreamOf(camera, collisions)
        ? subMountOf(mountPath)
        : null,
    };
  }
}
