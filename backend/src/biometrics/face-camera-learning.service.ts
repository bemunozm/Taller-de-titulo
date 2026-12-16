import {
  HttpException,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditService } from '../audit/audit.service';
import { AuditAction, AuditModule } from '../audit/entities/audit-log.entity';
import { MediaService, type MediaImage } from '../storage/media.service';
import { faceEnrollmentKey } from '../storage/object-keys';
import { StorageService } from '../storage/storage.service';
import {
  FaceAnalysisBusyError,
  FaceAnalysisImageError,
  FaceAnalysisInvalidResponseError,
  FaceAnalysisUnavailableError,
  type EmbeddedCrop,
} from '../workers/face-analysis';
import { WorkerNotifierService } from '../workers/worker-notifier.service';
import { BIOMETRIC_CONSENT_TEXT_VERSION } from './biometric-consent-version';
import { releasePurgedPhotos, type PendingPhoto } from './biometric-purge';
import {
  MAX_CAMERA_LEARN_SHOTS_PER_CONFIRMATION,
  MIN_CAMERA_LEARN_ACCEPTED_SHOTS,
} from './biometrics.constants';
import { evaluateIdentityGate } from './face-camera-identity-gate';
import { FaceAnalysisLimiter } from './face-analysis-limiter';
import {
  FaceCameraLearningRepository,
  type CameraVectorSummary,
  type NewCameraVector,
  type StoredShot,
} from './face-camera-learning.repository';
import {
  compareConsentVersions,
  faceCameraLearningMinConsentVersion,
  faceCameraLearningMinSimilarity,
  isFaceCameraLearningEnabled,
  isFaceEnrollmentEnabled,
} from './face-enrollment-flag';
import { FACE_GALLERY_MAX_PEOPLE } from './face-identification.constants';
import { findEligibleEnrollments } from './face-identification.repository';
import type { ReviewOutcome } from './face-identification.constants';

/** Cambio de decisión de un revisor (lo que el servicio de revisión entrega al guardar). */
export interface ReviewDecisionChange {
  organizationId: string;
  passageId: string;
  reviewerId: string;
  previous: { outcome: ReviewOutcome | null; confirmedUserId: string | null };
  outcome: ReviewOutcome;
  confirmedUserId: string | null;
}

export type LearnResult =
  /** Se agregaron vectores de cámara. */
  | { kind: 'learned'; added: number; evicted: number }
  /** Nada que hacer y no hay que reintentar (ya aprendido, sin recortes, no registrada...). */
  | { kind: 'skipped'; reason: LearnSkipReason };

export type LearnSkipReason =
  | 'disabled'
  | 'not_confirmed'
  | 'already_learned'
  | 'no_shots'
  | 'not_registered'
  | 'consent_gone'
  | 'consent_version'
  /** Ningún (o un solo) recorte pasó la compuerta de identidad: no se aprende nada. */
  | 'identity_gate'
  | 'stale'
  | 'invalid_crops';

/** Errores del worker/almacenamiento que SÍ vale la pena reintentar. */
function isRetryable(error: unknown): boolean {
  return (
    error instanceof FaceAnalysisBusyError ||
    error instanceof FaceAnalysisUnavailableError ||
    // `acquireGlobal` responde 429 cuando no hay cupo.
    (error instanceof HttpException && error.getStatus() === 429) ||
    error instanceof StorageLearningError
  );
}

/** Falla del almacenamiento al leer o subir un recorte (reintentable). */
class StorageLearningError extends Error {
  constructor() {
    super('Almacenamiento no disponible durante el aprendizaje');
    this.name = 'StorageLearningError';
  }
}

/** Lo más viejo que una confirmación sin procesar puede ser para que el barrido la reintente. */
const PENDING_SWEEP_WINDOW_HOURS = 24;
const PENDING_SWEEP_BATCH = 20;
const SWEEP_INTERVAL_MS = 10 * 60_000;
/** Tope de bytes de un recorte leído de R2 (el alineado mide <= 64 KB). */
const MAX_SHOT_BYTES = 64 * 1024;

async function readAll(
  stream: AsyncIterable<unknown>,
  maxBytes: number,
): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const buffer = Buffer.isBuffer(chunk)
      ? chunk
      : Buffer.from(chunk as Uint8Array);
    total += buffer.length;
    if (total > maxBytes) {
      return null;
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

/**
 * Aprendizaje desde confirmaciones (precisión del reconocimiento facial):
 * cuando un revisor CONFIRMA un paso como una persona registrada, los mejores
 * recortes alineados de ese paso (hasta `MAX_CAMERA_LEARN_SHOTS_PER_CONFIRMATION`)
 * pasan por el manager (`POST /face/embed-aligned`) y se guardan como
 * `face_enrollments` con `source = 'camera_confirmed'` (pose `camera`), ligados
 * al consentimiento vigente de la persona. Así la galería incluye cómo se ve la
 * persona A TRAVÉS DE LA CÁMARA y no solo en sus selfies.
 *
 * Garantías:
 *  - NUNCA bloquea ni falla la revisión: corre en segundo plano, después de
 *    guardar la decisión; todo error se registra sin datos personales.
 *  - Tolerante al manager caído: hasta `retryDelaysMs.length` reintentos con
 *    espera creciente; si siguen fallando, la confirmación queda con
 *    `cameraLearnedAt = NULL` y el barrido (cada 10 min, 24 h hacia atrás) la
 *    retoma.
 *  - Idempotente: repetir la confirmación no duplica vectores; corregirla
 *    retira los que aportó (`retractForPassage`).
 *  - Tope por persona (`MAX_CAMERA_CONFIRMED_PER_PERSON`): al pasarse se dan de
 *    baja los más antiguos (baja lógica + borrado del recorte).
 *  - La persona debe seguir "registrada" (consentimiento vigente de la versión
 *    actual y selfies completas) en el momento de guardar; la transacción
 *    bloquea el consentimiento, así una revocación concurrente gana y lo
 *    aprendido se purga con ella como cualquier otra pose.
 *  - Auditoría: `FACE_CAMERA_LEARN` (quién confirmó -> vectores agregados) y
 *    `FACE_CAMERA_RETRACT`, sin la persona ni imagen alguna.
 */
@Injectable()
export class FaceCameraLearningService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(FaceCameraLearningService.name);
  /** Esperas entre reintentos (ms). Sobrescribible en pruebas. */
  retryDelaysMs: readonly number[] = [5_000, 30_000, 120_000];
  private sweepTimer: NodeJS.Timeout | null = null;
  private sweeping = false;
  private readonly inFlight = new Set<Promise<void>>();

  constructor(
    private readonly repository: FaceCameraLearningRepository,
    private readonly config: ConfigService,
    private readonly workers: WorkerNotifierService,
    private readonly storage: StorageService,
    private readonly media: MediaService,
    private readonly limiter: FaceAnalysisLimiter,
    private readonly audit: AuditService,
  ) {}

  onModuleInit(): void {
    if (!isFaceEnrollmentEnabled(this.config)) {
      return;
    }
    this.sweepTimer = setInterval(() => {
      void this.sweepPending();
    }, SWEEP_INTERVAL_MS);
    this.sweepTimer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
    await this.flush();
  }

  /** Espera las tareas en segundo plano (cierre ordenado y pruebas). */
  async flush(): Promise<void> {
    while (this.inFlight.size > 0) {
      await Promise.all([...this.inFlight]);
    }
  }

  /**
   * Punto de entrada desde la revisión: retira lo que una confirmación
   * anterior hubiera aportado y, si ahora se confirma a alguien, aprende. SIN
   * esperar y sin lanzar nunca.
   */
  onReviewSaved(change: ReviewDecisionChange): void {
    const task = this.processChange(change)
      .catch((error: unknown) => {
        this.logger.warn(
          `No se pudo procesar el aprendizaje de una confirmación: ${error instanceof Error ? error.name : 'error'}`,
        );
      })
      .finally(() => {
        this.inFlight.delete(task);
      });
    this.inFlight.add(task);
  }

  /** Cuerpo de `onReviewSaved` (público para probarlo esperando). Puede lanzar. */
  async processChange(change: ReviewDecisionChange): Promise<void> {
    const { previous } = change;
    const sameConfirmation =
      change.outcome === 'confirmed' &&
      previous.outcome === 'confirmed' &&
      previous.confirmedUserId === change.confirmedUserId;
    if (
      previous.outcome === 'confirmed' &&
      previous.confirmedUserId &&
      !sameConfirmation
    ) {
      await this.retract(
        change.organizationId,
        change.passageId,
        previous.confirmedUserId,
        change.reviewerId,
      );
    }
    if (change.outcome === 'confirmed') {
      await this.learnWithRetry(change.organizationId, change.passageId);
    }
  }

  /** Reintenta (acotado) los fallos del manager o del almacenamiento. */
  async learnWithRetry(
    organizationId: string,
    passageId: string,
  ): Promise<LearnResult | null> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.learnFromPassage(organizationId, passageId);
      } catch (error) {
        const delay = this.retryDelaysMs[attempt];
        if (!isRetryable(error) || delay === undefined) {
          // Queda pendiente (`cameraLearnedAt` NULL): el barrido la retoma.
          this.logger.warn(
            `El aprendizaje de una confirmación quedó pendiente (${error instanceof Error ? error.name : 'error'})`,
          );
          return null;
        }
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, delay);
          timer.unref();
        });
      }
    }
  }

  /**
   * Aprende de UN paso confirmado. Lanza SOLO errores reintentables (manager
   * caído/ocupado, almacenamiento); los demás casos terminan en `skipped`.
   */
  async learnFromPassage(
    organizationId: string,
    passageId: string,
  ): Promise<LearnResult> {
    if (
      !isFaceEnrollmentEnabled(this.config) ||
      !isFaceCameraLearningEnabled(this.config)
    ) {
      return { kind: 'skipped', reason: 'disabled' };
    }
    const candidate = await this.repository.findCandidate(
      organizationId,
      passageId,
    );
    if (
      !candidate ||
      candidate.reviewOutcome !== 'confirmed' ||
      !candidate.confirmedUserId
    ) {
      return { kind: 'skipped', reason: 'not_confirmed' };
    }
    if (candidate.cameraLearnedAt) {
      return { kind: 'skipped', reason: 'already_learned' };
    }
    const userId = candidate.confirmedUserId;

    // La persona debe estar registrada ahora (consentimiento vigente y selfies completas).
    const eligible = await findEligibleEnrollments(this.repository.execute, {
      organizationId,
      textVersion: BIOMETRIC_CONSENT_TEXT_VERSION,
      model: candidate.model,
      userIds: [userId],
      maxPeople: 1,
      withVectors: true,
      sources: ['selfie'],
    });
    if (eligible.length === 0) {
      await this.repository.markLearned(organizationId, passageId);
      return { kind: 'skipped', reason: 'not_registered' };
    }

    // Versión mínima del texto de consentimiento (decisión legal): antes de gastar un análisis.
    const consentVersion = await this.repository.findConsentTextVersion(
      organizationId,
      userId,
    );
    if (
      consentVersion === null ||
      compareConsentVersions(
        consentVersion,
        faceCameraLearningMinConsentVersion(this.config),
      ) < 0
    ) {
      await this.repository.markLearned(organizationId, passageId);
      return { kind: 'skipped', reason: 'consent_version' };
    }

    const shots = await this.repository.findBestShots(
      organizationId,
      passageId,
      MAX_CAMERA_LEARN_SHOTS_PER_CONFIRMATION,
    );
    if (shots.length === 0) {
      await this.repository.markLearned(organizationId, passageId);
      return { kind: 'skipped', reason: 'no_shots' };
    }
    const crops = await this.readCrops(shots);
    if (crops.length === 0) {
      // Los recortes ya no están (retención o borrado): no hay nada que aprender.
      await this.repository.markLearned(organizationId, passageId);
      return { kind: 'skipped', reason: 'no_shots' };
    }

    const embedded = await this.embed(crops.map((crop) => crop.bytes));
    const usable = crops.flatMap((crop, index) => {
      const result: EmbeddedCrop | undefined = embedded[index];
      return result ? [{ crop, result }] : [];
    });
    if (usable.length === 0) {
      await this.repository.markLearned(organizationId, passageId);
      return { kind: 'skipped', reason: 'invalid_crops' };
    }

    // Compuerta de identidad: un revisor puede equivocarse y un recorte puede
    // ser ambiguo; solo se aprende lo que se parece a la persona confirmada y
    // a nadie más del condominio, y solo si al menos dos recortes cumplen.
    const gate = evaluateIdentityGate({
      candidates: usable.map((item) => ({
        embedding: item.result.embedding,
        model: item.result.model,
      })),
      model: candidate.model,
      selfies: eligible.flatMap((row) =>
        row.embedding ? [row.embedding] : [],
      ),
      others: await this.loadOtherPeople(
        organizationId,
        candidate.model,
        userId,
      ),
      minSimilarity: faceCameraLearningMinSimilarity(this.config),
      minAccepted: MIN_CAMERA_LEARN_ACCEPTED_SHOTS,
    });
    if (!gate.passed) {
      await this.repository.markLearned(organizationId, passageId);
      await this.auditLearn(organizationId, passageId, candidate.reviewedById, {
        outcome: 'rejected',
        reason: 'identity_gate',
        vectorsAdded: 0,
        vectorsEvicted: 0,
        accepted: gate.acceptedCount,
        discarded: gate.discardedCount,
        discardedByReason: gate.discardedByReason,
      });
      return { kind: 'skipped', reason: 'identity_gate' };
    }

    // Cada vector con su propio objeto en R2 (los recortes del paso vencen a
    // los 30 días; el vector aprendido no).
    const uploaded: string[] = [];
    const vectors: NewCameraVector[] = [];
    try {
      for (const [index, { crop, result }] of usable.entries()) {
        if (!gate.accepted[index]) {
          continue;
        }
        const photoKey = faceEnrollmentKey(userId);
        try {
          await this.storage.put(photoKey, crop.bytes, 'image/jpeg');
        } catch {
          throw new StorageLearningError();
        }
        uploaded.push(photoKey);
        vectors.push({
          embedding: result.embedding,
          model: result.model,
          photoKey,
          quality: crop.quality,
        });
      }
      if (vectors.length === 0) {
        await this.repository.markLearned(organizationId, passageId);
        return { kind: 'skipped', reason: 'invalid_crops' };
      }
      const outcome = await this.repository.insertLearned({
        organizationId,
        passageId,
        userId,
        currentTextVersion: BIOMETRIC_CONSENT_TEXT_VERSION,
        minConsentVersion: faceCameraLearningMinConsentVersion(this.config),
        vectors,
      });
      if (outcome.kind !== 'inserted') {
        await this.discard(uploaded);
        if (outcome.kind === 'consent_version') {
          await this.repository.markLearned(organizationId, passageId);
        }
        const reason: LearnSkipReason =
          outcome.kind === 'already' ? 'already_learned' : outcome.kind;
        return { kind: 'skipped', reason };
      }
      await this.releasePhotos(outcome.evicted);
      await this.auditLearn(organizationId, passageId, candidate.reviewedById, {
        outcome: 'learned',
        vectorsAdded: outcome.added,
        vectorsEvicted: outcome.evicted.length,
        accepted: gate.acceptedCount,
        discarded: gate.discardedCount,
        discardedByReason: gate.discardedByReason,
      });
      return {
        kind: 'learned',
        added: outcome.added,
        evicted: outcome.evicted.length,
      };
    } catch (error) {
      // Nada quedó referenciado: se borran los recortes subidos.
      await this.discard(uploaded);
      throw error;
    }
  }

  /** Vectores de las OTRAS personas registradas del condominio (selfies y de cámara), por persona. */
  private async loadOtherPeople(
    organizationId: string,
    model: string,
    confirmedUserId: string,
  ): Promise<Map<string, Buffer[]>> {
    const rows = await findEligibleEnrollments(this.repository.execute, {
      organizationId,
      textVersion: BIOMETRIC_CONSENT_TEXT_VERSION,
      model,
      userIds: null,
      maxPeople: FACE_GALLERY_MAX_PEOPLE,
      withVectors: true,
      sources: ['selfie', 'camera_confirmed'],
    });
    const others = new Map<string, Buffer[]>();
    for (const row of rows) {
      if (row.userId === confirmedUserId || !row.embedding) {
        continue;
      }
      const list = others.get(row.userId) ?? [];
      list.push(row.embedding);
      others.set(row.userId, list);
    }
    return others;
  }

  /** Vectores de cámara activos de una persona (sin vector ni imagen), para elegir cuál retirar. */
  async listCameraVectors(
    organizationId: string,
    userId: string,
  ): Promise<CameraVectorSummary[]> {
    return this.repository.listCameraVectors(organizationId, userId);
  }

  /**
   * Retiro administrativo: da de baja todos (o uno, `enrollmentId`) los vectores
   * de cámara de una persona, sin depender de `face_identifications`. Borra los
   * recortes de R2. Devuelve cuántos se retiraron (la ruta audita el conteo).
   */
  async retractCameraVectors(
    organizationId: string,
    userId: string,
    enrollmentId: string | null,
  ): Promise<number> {
    const photos = await this.repository.retractCameraVectors(
      organizationId,
      userId,
      enrollmentId,
    );
    await this.releasePhotos(photos);
    return photos.length;
  }

  /** Retira los vectores que un paso aportó a una persona (la confirmación se corrigió). */
  async retract(
    organizationId: string,
    passageId: string,
    userId: string,
    reviewerId: string,
  ): Promise<number> {
    const photos = await this.repository.retractForPassage(
      organizationId,
      passageId,
      userId,
    );
    if (photos.length === 0) {
      return 0;
    }
    await this.releasePhotos(photos);
    try {
      await this.audit.log({
        module: AuditModule.BIOMETRICS,
        action: AuditAction.FACE_CAMERA_RETRACT,
        userId: reviewerId,
        organizationId,
        entityType: 'FaceIdentification',
        entityId: passageId,
        newValue: { passageId, vectorsRemoved: photos.length },
        description:
          'Un revisor corrigió una confirmación y se retiraron los vectores de cámara que había aportado',
      });
    } catch {
      this.logger.warn('No se pudo auditar el retiro de vectores de cámara');
    }
    return photos.length;
  }

  /** Reintenta las confirmaciones recientes que quedaron sin procesar. */
  async sweepPending(): Promise<number> {
    if (this.sweeping) {
      return 0;
    }
    this.sweeping = true;
    let processed = 0;
    try {
      if (
        !isFaceEnrollmentEnabled(this.config) ||
        !isFaceCameraLearningEnabled(this.config)
      ) {
        return 0;
      }
      const pending = await this.repository.findPending(
        PENDING_SWEEP_WINDOW_HOURS,
        PENDING_SWEEP_BATCH,
      );
      for (const item of pending) {
        try {
          await this.learnFromPassage(item.organizationId, item.passageId);
          processed += 1;
        } catch (error) {
          this.logger.warn(
            `El barrido no pudo aprender de una confirmación (${error instanceof Error ? error.name : 'error'})`,
          );
          // El manager o R2 siguen caídos: no se insiste con el resto del lote.
          if (isRetryable(error)) {
            break;
          }
        }
      }
    } catch (error) {
      this.logger.warn(
        `El barrido de aprendizaje falló (${error instanceof Error ? error.name : 'error'})`,
      );
    } finally {
      this.sweeping = false;
    }
    return processed;
  }

  /** Lee los recortes de R2; los que ya no existen se omiten. */
  private async readCrops(
    shots: readonly StoredShot[],
  ): Promise<Array<{ bytes: Buffer; quality: number }>> {
    const crops: Array<{ bytes: Buffer; quality: number }> = [];
    for (const shot of shots) {
      let image: MediaImage | null;
      try {
        image = await this.media.readImage(shot.key);
      } catch {
        throw new StorageLearningError();
      }
      if (!image) {
        continue;
      }
      const bytes = await readAll(image.stream, MAX_SHOT_BYTES);
      if (bytes && bytes.length > 0) {
        crops.push({ bytes, quality: shot.quality });
      }
    }
    return crops;
  }

  /** Vectores de los recortes, con un cupo global (si no hay, se reintenta luego). */
  private async embed(crops: Buffer[]): Promise<EmbeddedCrop[]> {
    const release = this.limiter.acquireGlobal();
    try {
      return await this.workers.embedAligned(crops, false);
    } catch (error) {
      if (
        error instanceof FaceAnalysisImageError ||
        error instanceof FaceAnalysisInvalidResponseError
      ) {
        // Respuesta o recortes inválidos: reintentar no ayuda. Sin sentido de aprender.
        this.logger.warn(
          `El manager rechazó los recortes de una confirmación (${error.name})`,
        );
        return [];
      }
      throw error;
    } finally {
      release();
    }
  }

  private async discard(keys: readonly string[]): Promise<void> {
    if (keys.length === 0) {
      return;
    }
    const { failed } = await this.media.deleteImages(keys);
    if (failed.length > 0) {
      this.logger.warn(
        'No se pudieron borrar recortes de aprendizaje sin fila; la próxima purga de la persona los barre',
      );
    }
  }

  private async releasePhotos(photos: readonly PendingPhoto[]): Promise<void> {
    if (photos.length === 0) {
      return;
    }
    await releasePurgedPhotos(this.media, this.repository.execute, photos, []);
  }

  private async auditLearn(
    organizationId: string,
    passageId: string,
    reviewerId: string | null,
    counts: {
      outcome: 'learned' | 'rejected';
      reason?: 'identity_gate';
      vectorsAdded: number;
      vectorsEvicted: number;
      accepted: number;
      discarded: number;
      discardedByReason: Record<string, number>;
    },
  ): Promise<void> {
    try {
      await this.audit.log({
        module: AuditModule.BIOMETRICS,
        action: AuditAction.FACE_CAMERA_LEARN,
        ...(reviewerId ? { userId: reviewerId } : {}),
        organizationId,
        entityType: 'FaceIdentification',
        entityId: passageId,
        // Solo conteos y motivos fijos: ni la persona, ni vectores, ni imágenes.
        newValue: { passageId, ...counts },
        description:
          counts.outcome === 'learned'
            ? 'Una confirmación del revisor agregó vectores de cámara a la galería de una persona'
            : 'Una confirmación del revisor no pasó la compuerta de identidad: no se aprendió nada',
      });
    } catch {
      this.logger.warn(
        'No se pudo auditar el aprendizaje de vectores de cámara',
      );
    }
  }
}
