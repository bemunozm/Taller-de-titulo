import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditService } from '../audit/audit.service';
import { AuditAction, AuditModule } from '../audit/entities/audit-log.entity';
import { resolvePaging } from '../common/validation/paged-query.dto';
import type { TenantActor } from '../common/tenant/tenant-actor';
import { MailService } from '../mail/mail.service';
import { hasJpegSignature } from '../storage/jpeg-image';
import type { MediaImage } from '../storage/media.service';
import { MediaService } from '../storage/media.service';
import { faceEnrollmentKey } from '../storage/object-keys';
import { StorageService } from '../storage/storage.service';
import {
  FaceAnalysisBusyError,
  FaceAnalysisImageError,
  FaceAnalysisInvalidResponseError,
  FaceAnalysisUnavailableError,
  type FaceAnalysis,
} from '../workers/face-analysis';
import { WorkerNotifierService } from '../workers/worker-notifier.service';
import {
  BIOMETRIC_CONSENT_TEXT,
  BIOMETRIC_CONSENT_TEXT_SHA256,
  BIOMETRIC_CONSENT_TEXT_VERSION,
} from './biometric-consent-version';
import {
  releasePurgedPhotos,
  type BiometricPurgeOutcome,
  type PendingPhoto,
} from './biometric-purge';
import {
  CONSENT_REQUIRED_CODE,
  ENROLLMENT_MAX_UPLOAD_BYTES,
  FACE_POSES,
  FACE_SAME_PERSON_MIN_SIMILARITY,
  FACE_UNAVAILABLE_CODE,
  FRONT_REQUIRED_CODE,
  MAX_ENROLLMENTS,
  MIN_ENROLLMENT_AGE,
  MIN_POSES,
  REJECTION_BURST_THRESHOLD,
  REJECTION_BURST_WINDOW_HOURS,
  REQUIRED_POSES,
  REVOKE_NOTE_MAX_LENGTH,
  type FacePose,
  type FaceRejectionReason,
} from './biometrics.constants';
import { FaceAnalysisLimiter, faceBusy } from './face-analysis-limiter';
import {
  formatFacePoseLog,
  NO_CLIENT_ANGLES,
  type ClientPoseAngles,
} from './face-pose-calibration';
import { isFaceEnrollmentEnabled } from './face-enrollment-flag';
import {
  FaceDerivedService,
  type DerivedJobResult,
} from './face-derived.service';
import {
  BiometricsRepository,
  ConsentGoneError,
  DifferentPersonError,
  EnrollmentLimitError,
  FrontRequiredError,
  isUniqueViolation,
  type ConsentRecord,
  type EnrollmentRecord,
  type LearnedVectorsSummary,
} from './biometrics.repository';
import type {
  GrantBiometricConsentDto,
  ListBiometricUsersQueryDto,
  RegenerateDerivedGalleryDto,
} from './dto/biometrics.dto';

/** Estado del enrolamiento facial de la persona de la sesión (`GET /biometrics/me`). */
export interface BiometricsState {
  enabled: boolean;
  eligible: boolean;
  ineligibleReason: 'underage' | null;
  /**
   * El consentimiento exige SIEMPRE `adultDeclared: true` (también si la
   * cuenta registra una edad >= 18): `true` mientras la persona sea elegible.
   */
  adultDeclarationRequired: boolean;
  consentTextVersion: string;
  /** Texto exacto de la versión vigente: la pantalla debe mostrar ESTE texto. */
  consentText: string;
  consent: {
    grantedAt: Date;
    textVersion: string;
    current: boolean;
  } | null;
  enrollments: Array<{
    id: string;
    pose: FacePose;
    quality: number;
    createdAt: Date;
  }>;
  poses: readonly FacePose[];
  requiredPoses: readonly FacePose[];
  minPoses: number;
  maxEnrollments: number;
  enrolled: boolean;
  /**
   * Vectores que la persona NO subió: los que el sistema aprendió de recortes de
   * la cámara que un administrador confirmó como ella (`cameraConfirmed`) y los
   * derivados de sus propias selfies (`derived`). Solo conteo y fecha del último;
   * nunca imágenes ni vectores. Revocar el consentimiento los borra.
   */
  learnedVectors: LearnedVectorsSummary;
}

export interface ConsentChange {
  state: BiometricsState;
  /** El consentimiento afectado (para la auditoría). `null` si no había nada. */
  consent: ConsentRecord | null;
  /** `false` = idempotente, no cambió nada (no se audita). */
  changed: boolean;
  /** Poses que se purgaron (solo al revocar). */
  purgedEnrollments: number;
}

export type EnrollOutcome =
  | {
      kind: 'enrolled';
      enrollment: EnrollmentRecord;
      state: BiometricsState;
    }
  | {
      kind: 'rejected';
      reason: FaceRejectionReason;
      detectedPose: string | null;
      /** Medidas de la foto rechazada (4 decimales) para guiar al navegador; nunca se persisten. */
      yaw: number | null;
      pitch: number | null;
    };

function round4(value: number | null): number | null {
  return value === null ? null : Math.round(value * 10000) / 10000;
}

/** IP y user-agent de la request del consentimiento (evidencia). */
export interface ConsentEvidence {
  ip: string | null;
  userAgent: string | null;
}

export interface AdminRevokeResult {
  userId: string;
  revoked: boolean;
  purgedEnrollments: number;
  consent: ConsentRecord | null;
  note: string | null;
}

export interface BiometricUsersPage {
  items: Array<{
    userId: string;
    name: string;
    /** Condominio del consentimiento (el super-administrador ve varios). */
    organization: { id: string; name: string };
    /** Unidad de la familia de la persona en ese condominio, o null. */
    unit: { id: string; identifier: string } | null;
    /** Familia (hogar) de la persona en ese condominio, o null. */
    family: { id: string; name: string } | null;
    consentGrantedAt: Date;
    activePoses: number;
    enrolled: boolean;
  }>;
  total: number;
  page: number;
  limit: number;
}

function unavailable(message: string): ServiceUnavailableException {
  return new ServiceUnavailableException({
    code: FACE_UNAVAILABLE_CODE,
    message,
  });
}

function frontRequired(): ConflictException {
  return new ConflictException({
    code: FRONT_REQUIRED_CODE,
    message:
      'Primero registra la foto de frente: es la que identifica tu rostro',
  });
}

function consentRequired(message: string): ConflictException {
  return new ConflictException({ code: CONSENT_REQUIRED_CODE, message });
}

/**
 * Consentimiento biométrico y enrolamiento del rostro del residente.
 *
 * Reglas (docs/modulos/biometria.md):
 *  - Sin consentimiento vigente de la versión actual del texto no se registra
 *    ninguna pose (409). La base lo impone también con un trigger.
 *  - La foto original NUNCA se guarda: solo el vector y el recorte alineado.
 *  - Todas las poses son de UNA sola persona: se exige `front` y el vector de
 *    cada pose debe parecerse al de `front` (similitud coseno).
 *  - Un análisis en curso por persona y un tope global de análisis simultáneos.
 *  - El consentimiento y las poses son por persona Y condominio.
 *  - Revocar purga TODAS las poses en la misma operación y funciona aunque el
 *    interruptor global (`FACE_ENROLLMENT_ENABLED`) esté apagado.
 *  - El usuario y el condominio salen SIEMPRE de la sesión (`TenantActor`).
 *  - Nada del rostro (imagen, vector, recorte, clave del objeto) llega a un
 *    log ni a la auditoría.
 */
@Injectable()
export class BiometricsService {
  private readonly logger = new Logger(BiometricsService.name);

  constructor(
    private readonly repository: BiometricsRepository,
    private readonly config: ConfigService,
    private readonly workers: WorkerNotifierService,
    private readonly storage: StorageService,
    private readonly media: MediaService,
    private readonly limiter: FaceAnalysisLimiter,
    private readonly audit: AuditService,
    private readonly mail: MailService,
    private readonly derived: FaceDerivedService,
  ) {}

  /** Interruptor global `FACE_ENROLLMENT_ENABLED` (default apagado). */
  isEnabled(): boolean {
    return isFaceEnrollmentEnabled(this.config);
  }

  // ---------------------------------------------------------------------
  // Residente (rutas `me`)
  // ---------------------------------------------------------------------

  async getState(actor: TenantActor): Promise<BiometricsState> {
    const organizationId = this.requireOrganization(actor);
    return this.buildState(actor.userId, organizationId);
  }

  async grantConsent(
    actor: TenantActor,
    dto: GrantBiometricConsentDto,
    evidence: ConsentEvidence = { ip: null, userAgent: null },
  ): Promise<ConsentChange> {
    const organizationId = this.requireOrganization(actor);
    this.assertEnabled();
    if (dto.textVersion !== BIOMETRIC_CONSENT_TEXT_VERSION) {
      throw new BadRequestException(
        'El texto de consentimiento que aceptaste no es el vigente. Recarga la pantalla e inténtalo de nuevo.',
      );
    }
    const age = await this.requireAge(actor.userId);
    if (age !== null && age < MIN_ENROLLMENT_AGE) {
      throw new ForbiddenException(
        'Solo las personas mayores de 18 años pueden registrar su rostro',
      );
    }
    // Siempre: la edad de la cuenta es un dato que la propia persona o la
    // administración pueden haber escrito mal; la declaración es de ahora.
    if (dto.adultDeclared !== true) {
      throw new BadRequestException(
        'Debes declarar que eres mayor de 18 años (adultDeclared: true)',
      );
    }
    const { consent, changed } = await this.repository.grantConsent({
      userId: actor.userId,
      organizationId,
      textVersion: dto.textVersion,
      textSha256: BIOMETRIC_CONSENT_TEXT_SHA256,
      adultDeclared: true,
      ageAtGrant: age,
      ip: evidence.ip,
      userAgent: evidence.userAgent,
    });
    // Tras el commit de `grantConsent`; solo con un consentimiento NUEVO (la
    // repetición idempotente devuelve `changed: false` y no avisa).
    if (changed) {
      this.notifyFace(this.mail.faceConsentGranted(actor.userId));
    }
    return {
      state: await this.buildState(actor.userId, organizationId),
      consent,
      changed,
      purgedEnrollments: 0,
    };
  }

  /** Revoca el consentimiento y purga TODAS las poses. Idempotente. Funciona con el interruptor apagado. */
  async revokeOwnConsent(actor: TenantActor): Promise<ConsentChange> {
    const organizationId = this.requireOrganization(actor);
    const outcome = await this.repository.revokeAndPurge(
      [actor.userId],
      'self',
      null,
      organizationId,
    );
    // Tras el commit de `revokeAndPurge`; solo si se revocó un consentimiento.
    if (outcome.consentIds.length > 0) {
      this.notifyFace(this.mail.faceConsentRevoked(actor.userId, 'self'));
    }
    await this.releasePhotos(outcome);
    const consent =
      outcome.consentIds.length > 0
        ? await this.repository.findLatestConsent(actor.userId, organizationId)
        : null;
    return {
      state: await this.buildState(actor.userId, organizationId),
      consent,
      changed: outcome.consentIds.length > 0 || outcome.enrollmentsPurged > 0,
      purgedEnrollments: outcome.enrollmentsPurged,
    };
  }

  async enroll(
    actor: TenantActor,
    file: Pick<Express.Multer.File, 'buffer' | 'size'> | undefined,
    pose: FacePose,
    clientAngles: ClientPoseAngles = NO_CLIENT_ANGLES,
  ): Promise<EnrollOutcome> {
    const organizationId = this.requireOrganization(actor);
    this.assertEnabled();
    if (!FACE_POSES.includes(pose)) {
      throw new BadRequestException(
        `La pose debe ser una de: ${FACE_POSES.join(', ')}`,
      );
    }
    if (!file?.buffer || file.buffer.length === 0) {
      throw new BadRequestException('No se proporcionó una imagen');
    }
    if (file.buffer.length > ENROLLMENT_MAX_UPLOAD_BYTES) {
      throw new BadRequestException('La imagen no puede exceder los 2 MB');
    }
    if (!hasJpegSignature(file.buffer)) {
      throw new BadRequestException('La imagen debe ser un JPEG válido');
    }
    // Antes de gastar un análisis (CPU del servidor de visión): consentimiento
    // vigente y de la versión actual, y persona elegible.
    await this.requireUsableConsent(actor.userId, organizationId);

    // Un solo registro en curso por persona (429 sin llamar al manager). El
    // cupo cubre análisis Y guardado: así dos poses de la misma persona no se
    // comparan ni se guardan en paralelo. Se libera siempre.
    const releaseUser = this.limiter.acquireUser(actor.userId);
    try {
      return await this.enrollExclusive(
        actor.userId,
        organizationId,
        file.buffer,
        pose,
        clientAngles,
      );
    } finally {
      releaseUser();
    }
  }

  private async enrollExclusive(
    userId: string,
    organizationId: string,
    image: Buffer,
    pose: FacePose,
    clientAngles: ClientPoseAngles,
  ): Promise<EnrollOutcome> {
    // Barato y antes del análisis: toda pose distinta de `front` necesita una
    // `front` activa (la que fija «quién es»).
    if (pose !== 'front') {
      const active = await this.repository.listActiveEnrollments(
        userId,
        organizationId,
      );
      if (!active.some((e) => e.pose === 'front')) {
        throw frontRequired();
      }
    }

    const analysis = await this.analyze(image, pose);
    // Una línea por análisis para calibrar los umbrales de pose: sin userId,
    // organización ni IP, y sin guardarse en base ni en auditoría.
    const logPose = (result: string): void =>
      this.logger.log(
        formatFacePoseLog({
          expected: pose,
          result,
          detected: analysis.detectedPose,
          yaw: analysis.yaw,
          pitch: analysis.pitch,
          client: clientAngles,
        }),
      );
    if (!analysis.accepted) {
      logPose(analysis.reason ?? 'low_quality');
      await this.recordRejection(userId, organizationId);
      return {
        kind: 'rejected',
        reason: analysis.reason ?? 'low_quality',
        detectedPose: analysis.detectedPose,
        yaw: round4(analysis.yaw),
        pitch: round4(analysis.pitch),
      };
    }
    if (
      !analysis.embedding ||
      !analysis.alignedJpeg ||
      analysis.quality === null
    ) {
      // `parseFaceAnalysis` lo impide; defensa por si cambia.
      throw unavailable(
        'El análisis de rostro devolvió una respuesta incompleta',
      );
    }

    const photoKey = faceEnrollmentKey(userId);
    try {
      await this.storage.put(photoKey, analysis.alignedJpeg, 'image/jpeg');
    } catch {
      this.logger.error(
        'Almacenamiento no disponible al guardar un recorte biométrico',
      );
      throw unavailable(
        'No se pudo guardar el registro en este momento. Inténtalo de nuevo.',
      );
    }

    let stored: { enrollment: EnrollmentRecord; replaced: PendingPhoto[] };
    try {
      stored = await this.repository.storeEnrollment({
        organizationId,
        userId,
        pose,
        embedding: analysis.embedding,
        model: analysis.model,
        photoKey,
        quality: analysis.quality,
        source: 'selfie',
        currentTextVersion: BIOMETRIC_CONSENT_TEXT_VERSION,
        minSimilarity: FACE_SAME_PERSON_MIN_SIMILARITY,
      });
    } catch (error) {
      // El objeto nunca llegó a referenciarse: se borra (si falla, queda en el
      // log y la próxima purga de la persona barre el prefijo).
      await this.discardCrop(photoKey);
      if (error instanceof DifferentPersonError) {
        logPose('different_person');
        await this.recordRejection(userId, organizationId);
        return {
          kind: 'rejected',
          reason: 'different_person',
          detectedPose: analysis.detectedPose,
          yaw: round4(analysis.yaw),
          pitch: round4(analysis.pitch),
        };
      }
      if (error instanceof FrontRequiredError) {
        throw frontRequired();
      }
      if (error instanceof ConsentGoneError) {
        throw consentRequired(
          'Necesitas un consentimiento biométrico vigente para registrar tu rostro',
        );
      }
      if (error instanceof EnrollmentLimitError) {
        throw new ConflictException({
          code: 'ENROLLMENT_LIMIT',
          message: `Ya tienes el máximo de ${MAX_ENROLLMENTS} poses registradas`,
        });
      }
      if (isUniqueViolation(error)) {
        throw new ConflictException({
          code: 'ENROLLMENT_CONFLICT',
          message:
            'Otra subida de la misma pose está en curso. Inténtalo de nuevo.',
        });
      }
      throw error;
    }
    logPose('accepted');
    await this.releasePhotos({ photos: stored.replaced, userIds: [] });
    return {
      kind: 'enrolled',
      enrollment: stored.enrollment,
      state: await this.buildState(userId, organizationId),
    };
  }

  /** Purga una pose propia (404 si no es suya). Funciona con el interruptor apagado. */
  async deleteEnrollment(
    actor: TenantActor,
    id: string,
  ): Promise<{ enrollment: EnrollmentRecord; state: BiometricsState }> {
    const organizationId = this.requireOrganization(actor);
    const deleted = await this.repository.deleteEnrollment(
      id,
      actor.userId,
      organizationId,
    );
    if (!deleted) {
      throw new NotFoundException('Registro no encontrado');
    }
    await this.releasePhotos({
      photos: deleted.photos,
      userIds: [],
    });
    return {
      enrollment: deleted.enrollment,
      state: await this.buildState(actor.userId, organizationId),
    };
  }

  /** Recorte alineado de una pose propia. 404 si no es suya, está purgada o no existe. */
  async readOwnImage(
    actor: TenantActor,
    id: string,
  ): Promise<MediaImage | null> {
    const organizationId = this.requireOrganization(actor);
    const key = await this.repository.findOwnPhotoKey(
      id,
      actor.userId,
      organizationId,
    );
    return key ? this.media.readImage(key) : null;
  }

  // ---------------------------------------------------------------------
  // Administración (acotada al condominio del actor)
  // ---------------------------------------------------------------------

  async listConsentedUsers(
    actor: TenantActor,
    query: ListBiometricUsersQueryDto,
  ): Promise<BiometricUsersPage> {
    const scope = this.adminScope(actor);
    const { page, limit, offset } = resolvePaging(query);
    const { items, total } = await this.repository.listConsentedUsers(
      scope,
      BIOMETRIC_CONSENT_TEXT_VERSION,
      limit,
      offset,
      query.userId,
    );
    return {
      items: items.map((item) => ({
        userId: item.userId,
        name: item.name,
        organization: item.organization,
        unit: item.unit,
        family: item.family,
        consentGrantedAt: item.consentGrantedAt,
        activePoses: item.activePoses,
        enrolled: item.enrolled,
      })),
      total,
      page,
      limit,
    };
  }

  /** Revoca y purga a pedido de la persona. 404 si no tiene biometría en este condominio. */
  async revokeForAdmin(
    actor: TenantActor,
    userId: string,
    reason?: string,
    organizationId?: string,
  ): Promise<AdminRevokeResult> {
    const scope = this.revokeScope(actor, organizationId);
    const known = await this.repository.findLatestConsent(userId, scope);
    if (!known) {
      throw new NotFoundException('La persona no tiene biometría registrada');
    }
    const outcome = await this.repository.revokeAndPurge(
      [userId],
      'admin_on_request',
      actor.userId,
      scope,
    );
    const revokedNow = outcome.consentIds.length > 0;
    // Tras el commit de `revokeAndPurge`; solo si se revocó un consentimiento.
    if (revokedNow) {
      this.notifyFace(this.mail.faceConsentRevoked(userId, 'administration'));
    }
    await this.releasePhotos(outcome);
    const note = reason?.trim().slice(0, REVOKE_NOTE_MAX_LENGTH) || null;
    return {
      userId,
      revoked: revokedNow,
      purgedEnrollments: outcome.enrollmentsPurged,
      consent: revokedNow
        ? await this.repository.findLatestConsent(userId, scope)
        : null,
      note,
    };
  }

  /**
   * Job de la galería degradada: genera los vectores derivados de las selfies
   * de hasta `limit` personas registradas (ver `FaceDerivedService`). 409 si
   * `FACE_GALLERY_DERIVED_ENABLED` está apagado. Alcance como la revocación de
   * administración: el administrador usa el condominio de su sesión; el
   * super-administrador debe indicarlo.
   */
  async regenerateDerivedGallery(
    actor: TenantActor,
    dto: RegenerateDerivedGalleryDto,
  ): Promise<{ organizationId: string; result: DerivedJobResult }> {
    const organizationId = this.revokeScope(actor, dto.organizationId);
    if (!this.derived.isEnabled()) {
      throw new ConflictException({
        code: 'FACE_DERIVED_DISABLED',
        message:
          'La galería degradada está apagada (FACE_GALLERY_DERIVED_ENABLED)',
      });
    }
    const result = await this.derived.regenerateForOrganization(
      organizationId,
      dto.afterUserId ?? null,
      dto.limit,
    );
    return { organizationId, result };
  }

  // ---------------------------------------------------------------------
  // Internos
  // ---------------------------------------------------------------------

  /**
   * Aviso por correo sin esperar (`void`). `MailService` no rechaza, pero un
   * rechazo inesperado no debe romper la respuesta ni quedar sin manejar. El
   * log no lleva datos personales.
   */
  private notifyFace(sending: Promise<void>): void {
    sending.catch(() => {
      this.logger.warn('No se pudo despachar un aviso de rostro por correo');
    });
  }

  private requireOrganization(actor: TenantActor): string {
    if (!actor.organizationId) {
      throw new ForbiddenException(
        'Tu cuenta no pertenece a ningún condominio todavía.',
      );
    }
    return actor.organizationId;
  }

  /**
   * Alcance de una revocación de administración. El administrador de
   * condominio usa SIEMPRE el de su sesión (un `organizationId` del cliente se
   * ignora). El super-administrador no tiene condominio en la sesión y una
   * persona puede tener consentimiento en varios: debe indicar CUÁL
   * (`organizationId`), para no revocar en otro condominio por error.
   */
  private revokeScope(actor: TenantActor, organizationId?: string): string {
    if (!actor.isSuperAdmin) {
      return this.requireOrganization(actor);
    }
    if (!organizationId) {
      throw new BadRequestException(
        'Indica el condominio (organizationId) del consentimiento que se revoca',
      );
    }
    return organizationId;
  }

  /** Super-admin: todo (`null`); el resto, solo su condominio. */
  private adminScope(actor: TenantActor): string | null {
    if (actor.isSuperAdmin) {
      return null;
    }
    return this.requireOrganization(actor);
  }

  private assertEnabled(): void {
    if (!this.isEnabled()) {
      throw unavailable('El registro facial no está habilitado');
    }
  }

  private async requireAge(userId: string): Promise<number | null> {
    const age = await this.repository.findUserAge(userId);
    if (age === undefined) {
      throw new NotFoundException('Usuario no encontrado');
    }
    return age;
  }

  private async requireUsableConsent(
    userId: string,
    organizationId: string,
  ): Promise<void> {
    const age = await this.requireAge(userId);
    if (age !== null && age < MIN_ENROLLMENT_AGE) {
      throw new ForbiddenException(
        'Solo las personas mayores de 18 años pueden registrar su rostro',
      );
    }
    const consent = await this.repository.findActiveConsent(
      userId,
      organizationId,
    );
    if (!consent) {
      throw consentRequired(
        'Necesitas un consentimiento biométrico vigente para registrar tu rostro',
      );
    }
    if (consent.textVersion !== BIOMETRIC_CONSENT_TEXT_VERSION) {
      throw consentRequired(
        'El texto de consentimiento cambió: acéptalo de nuevo para seguir registrando tu rostro',
      );
    }
  }

  /**
   * Llama al manager (con un cupo global de análisis simultáneos) y traduce sus
   * errores tipados a respuestas HTTP. El cupo se libera siempre.
   */
  private async analyze(image: Buffer, pose: FacePose): Promise<FaceAnalysis> {
    const release = this.limiter.acquireGlobal();
    try {
      return await this.workers.analyzeFace(image, pose);
    } catch (error) {
      if (error instanceof FaceAnalysisBusyError) {
        throw faceBusy();
      }
      if (error instanceof FaceAnalysisImageError) {
        throw new BadRequestException(
          error.status === 413
            ? 'La imagen es demasiado grande'
            : 'La imagen no es válida',
        );
      }
      if (error instanceof FaceAnalysisUnavailableError) {
        throw unavailable(
          'El servicio de rostro no está disponible. Inténtalo más tarde.',
        );
      }
      if (error instanceof FaceAnalysisInvalidResponseError) {
        // El manager respondió algo que no cumple el contrato (sin contenido en el log).
        this.logger.error(error.message);
        throw unavailable(
          'El servicio de rostro respondió de forma inesperada. Inténtalo más tarde.',
        );
      }
      throw error;
    } finally {
      release();
    }
  }

  /**
   * Cuenta el rechazo (solo un número por persona) y, al cruzar el umbral de la
   * ventana, deja UNA entrada de auditoría. Nunca lanza ni cambia la respuesta.
   */
  private async recordRejection(
    userId: string,
    organizationId: string,
  ): Promise<void> {
    try {
      const counted = await this.repository.recordRejection(
        userId,
        organizationId,
        REJECTION_BURST_WINDOW_HOURS,
      );
      if (counted?.rejectedCount === REJECTION_BURST_THRESHOLD) {
        await this.audit.log({
          module: AuditModule.BIOMETRICS,
          action: AuditAction.FACE_ENROLL_REJECTED_BURST,
          userId,
          organizationId,
          entityType: 'BiometricConsent',
          entityId: counted.consentId,
          newValue: {
            rejectedCount: counted.rejectedCount,
            windowHours: REJECTION_BURST_WINDOW_HOURS,
          },
          description: `La persona acumuló ${REJECTION_BURST_THRESHOLD} fotos rechazadas en ${REJECTION_BURST_WINDOW_HOURS} horas al registrar su rostro`,
        });
      }
    } catch (error) {
      this.logger.warn(
        `No se pudo contar un rechazo de foto: ${error instanceof Error ? error.name : 'error'}`,
      );
    }
  }

  /** Borra un recorte que nunca llegó a referenciarse; si falla, queda registrado (lo barre la próxima purga). */
  private async discardCrop(photoKey: string): Promise<void> {
    let deleted = false;
    try {
      deleted = await this.media.deleteImage(photoKey);
    } catch {
      deleted = false;
    }
    if (!deleted) {
      this.logger.warn(
        'No se pudo borrar un recorte biométrico sin fila; la próxima purga de la persona lo barre',
      );
    }
  }

  private async releasePhotos(
    outcome: Pick<BiometricPurgeOutcome, 'photos' | 'userIds'>,
  ): Promise<void> {
    const pending = await releasePurgedPhotos(
      this.media,
      this.repository.execute,
      outcome.photos,
      outcome.userIds,
    );
    if (pending > 0) {
      this.logger.warn(
        `${pending} recortes biométricos quedan pendientes de borrado (los reintenta la retención)`,
      );
    }
  }

  private async buildState(
    userId: string,
    organizationId: string,
  ): Promise<BiometricsState> {
    const age = await this.requireAge(userId);
    const [consent, enrollments, learnedVectors] = await Promise.all([
      this.repository.findActiveConsent(userId, organizationId),
      this.repository.listActiveEnrollments(userId, organizationId),
      this.repository.summarizeLearnedVectors(userId, organizationId),
    ]);
    const underage = age !== null && age < MIN_ENROLLMENT_AGE;
    const current =
      consent !== null &&
      consent.textVersion === BIOMETRIC_CONSENT_TEXT_VERSION;
    const poses = new Set(enrollments.map((e) => e.pose));
    const enrolled =
      current &&
      REQUIRED_POSES.every((pose) => poses.has(pose)) &&
      enrollments.length >= MIN_POSES;
    return {
      enabled: this.isEnabled(),
      eligible: !underage,
      ineligibleReason: underage ? 'underage' : null,
      adultDeclarationRequired: !underage,
      consentTextVersion: BIOMETRIC_CONSENT_TEXT_VERSION,
      consentText: BIOMETRIC_CONSENT_TEXT,
      consent: consent
        ? {
            grantedAt: consent.grantedAt,
            textVersion: consent.textVersion,
            current,
          }
        : null,
      enrollments: enrollments.map((e) => ({
        id: e.id,
        pose: e.pose,
        quality: e.quality,
        createdAt: e.createdAt,
      })),
      poses: FACE_POSES,
      requiredPoses: REQUIRED_POSES,
      minPoses: MIN_POSES,
      maxEnrollments: MAX_ENROLLMENTS,
      enrolled,
      learnedVectors,
    };
  }
}
