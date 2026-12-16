import { HttpException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MediaService } from '../storage/media.service';
import {
  FaceAnalysisBusyError,
  FaceAnalysisImageError,
  FaceAnalysisInvalidResponseError,
  FaceAnalysisUnavailableError,
  type EmbeddedCrop,
} from '../workers/face-analysis';
import { WorkerNotifierService } from '../workers/worker-notifier.service';
import { BIOMETRIC_CONSENT_TEXT_VERSION } from './biometric-consent-version';
import {
  EMBED_ALIGNED_MAX_CROPS,
  MAX_DERIVED_PER_PERSON,
} from './biometrics.constants';
import { FaceAnalysisLimiter } from './face-analysis-limiter';
import {
  FaceDerivedRepository,
  type NewDerivedVector,
  type SelfieSource,
} from './face-derived.repository';
import {
  isFaceEnrollmentEnabled,
  isFaceGalleryDerivedEnabled,
} from './face-enrollment-flag';

/** Tope de bytes de un recorte leído de R2 (el alineado mide <= 64 KB). */
const MAX_CROP_BYTES = 64 * 1024;
/** Personas por llamada del job de administración (cada una cuesta una llamada al manager). */
export const DERIVED_JOB_MAX_PEOPLE = 50;
export const DERIVED_JOB_DEFAULT_PEOPLE = 20;

export type DerivedPersonResult =
  | { kind: 'generated'; vectors: number }
  | {
      kind: 'skipped';
      reason:
        | 'disabled'
        | 'not_registered'
        | 'no_crops'
        | 'consent_gone'
        | 'stale'
        | 'invalid_response';
    };

export interface DerivedJobResult {
  processed: number;
  generated: number;
  vectors: number;
  skipped: number;
  failed: number;
  /** Id desde el que continuar (`afterUserId`); `null` = no quedan más personas. */
  nextAfterUserId: string | null;
}

/**
 * Reparte `max` lugares entre los grupos de a uno por vuelta (el primer
 * derivado de cada recorte, luego el segundo...): conserva variedad de poses
 * aunque haya que recortar.
 */
export function pickRoundRobin<T>(
  groups: readonly (readonly T[])[],
  max: number,
): T[] {
  const picked: T[] = [];
  for (let round = 0; picked.length < max; round += 1) {
    let any = false;
    for (const group of groups) {
      const item = group[round];
      if (item !== undefined) {
        any = true;
        if (picked.length < max) {
          picked.push(item);
        }
      }
    }
    if (!any) {
      break;
    }
  }
  return picked;
}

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
 * SIN job automático: solo se generan por el job manual de administración
 * (`POST /biometrics/derived/regenerate`); un experimento mostró que no mejora
 * en pasos reales y sube los falsos aciertos bajo 0,30.
 *
 * Galería degradada: la brecha de dominio entre una selfie de celular y un
 * cuadro de cámara de baja resolución baja los parecidos reales a 0,00-0,20.
 * Para cada persona REGISTRADA se toman los recortes alineados de sus propias
 * selfies, el manager los degrada (`POST /face/embed-aligned` con
 * `degrade: true`) y los vectores `derived` se guardan como
 * `source = 'selfie_derived'` (sin recorte propio: salen de las selfies).
 *
 * APAGADO por defecto: todo corre solo con `FACE_GALLERY_DERIVED_ENABLED`
 * (y la galería los entrega solo con él). Coherencia: los derivados dependen
 * del juego de selfies; si una selfie cambia o se borra, TODOS se dan de baja
 * en la misma transacción (`invalidateDerived`) y se regeneran; al revocar se
 * purgan como cualquier otra fila. Nunca cuentan para estar "registrada".
 */
@Injectable()
export class FaceDerivedService {
  private readonly logger = new Logger(FaceDerivedService.name);

  constructor(
    private readonly repository: FaceDerivedRepository,
    private readonly config: ConfigService,
    private readonly workers: WorkerNotifierService,
    private readonly media: MediaService,
    private readonly limiter: FaceAnalysisLimiter,
  ) {}

  /** ¿Está encendida la galería degradada (y el reconocimiento en general)? */
  isEnabled(): boolean {
    return (
      isFaceEnrollmentEnabled(this.config) &&
      isFaceGalleryDerivedEnabled(this.config)
    );
  }

  /**
   * Genera los derivados de UNA persona (reemplaza los anteriores). Lanza los
   * errores reintentables del manager (el job los cuenta como `failed`).
   */
  async regenerateForUser(
    userId: string,
    organizationId: string,
  ): Promise<DerivedPersonResult> {
    if (!this.isEnabled()) {
      return { kind: 'skipped', reason: 'disabled' };
    }
    if (
      !(await this.repository.isRegistered(
        userId,
        organizationId,
        BIOMETRIC_CONSENT_TEXT_VERSION,
      ))
    ) {
      return { kind: 'skipped', reason: 'not_registered' };
    }
    // Las selfies con las que SE CALCULA: `replaceDerived` descarta el
    // resultado si cambiaron mientras tanto.
    const allSelfies = await this.repository.listSelfieSources(
      userId,
      organizationId,
    );
    const crops = await this.readCrops(
      allSelfies.slice(0, EMBED_ALIGNED_MAX_CROPS),
    );
    if (crops.length === 0) {
      return { kind: 'skipped', reason: 'no_crops' };
    }
    let embedded: EmbeddedCrop[];
    try {
      embedded = await this.embed(crops.map((crop) => crop.bytes));
    } catch (error) {
      if (
        error instanceof FaceAnalysisImageError ||
        error instanceof FaceAnalysisInvalidResponseError
      ) {
        return { kind: 'skipped', reason: 'invalid_response' };
      }
      throw error;
    }
    const groups: NewDerivedVector[][] = crops.map((crop, index) =>
      (embedded[index]?.derived ?? []).map((derived) => ({
        pose: crop.source.pose,
        embedding: derived.embedding,
        model: embedded[index].model,
        quality: crop.source.quality,
      })),
    );
    const vectors = pickRoundRobin(groups, MAX_DERIVED_PER_PERSON);
    const outcome = await this.repository.replaceDerived({
      organizationId,
      userId,
      currentTextVersion: BIOMETRIC_CONSENT_TEXT_VERSION,
      expectedSelfieIds: allSelfies.map((selfie) => selfie.id),
      vectors,
    });
    if (outcome.kind !== 'replaced') {
      return { kind: 'skipped', reason: outcome.kind };
    }
    return { kind: 'generated', vectors: outcome.inserted };
  }

  /**
   * Job de administración: regenera los derivados de hasta `limit` personas
   * registradas del condominio a partir de `afterUserId`. Secuencial (cada
   * persona = una llamada al manager). Devuelve `nextAfterUserId` para
   * continuar, o `null` si no quedan más.
   */
  async regenerateForOrganization(
    organizationId: string,
    afterUserId: string | null,
    limit: number = DERIVED_JOB_DEFAULT_PEOPLE,
  ): Promise<DerivedJobResult> {
    const size = Math.min(Math.max(1, limit), DERIVED_JOB_MAX_PEOPLE);
    // Una de más para saber si quedan.
    const ids = await this.repository.listRegisteredUserIds(
      organizationId,
      BIOMETRIC_CONSENT_TEXT_VERSION,
      afterUserId,
      size + 1,
    );
    const batch = ids.slice(0, size);
    const result: DerivedJobResult = {
      processed: 0,
      generated: 0,
      vectors: 0,
      skipped: 0,
      failed: 0,
      nextAfterUserId: ids.length > size ? batch[batch.length - 1] : null,
    };
    for (const userId of batch) {
      result.processed += 1;
      try {
        const outcome = await this.regenerateForUser(userId, organizationId);
        if (outcome.kind === 'generated') {
          result.generated += 1;
          result.vectors += outcome.vectors;
        } else {
          result.skipped += 1;
        }
      } catch (error) {
        result.failed += 1;
        this.logger.warn(
          `No se pudieron generar los derivados de una persona (${error instanceof Error ? error.name : 'error'})`,
        );
        if (
          error instanceof FaceAnalysisUnavailableError ||
          error instanceof FaceAnalysisBusyError ||
          (error instanceof HttpException && error.getStatus() === 429)
        ) {
          // El manager no responde: no se insiste con el resto del lote; se
          // devuelve desde dónde seguir.
          result.nextAfterUserId = userId;
          break;
        }
      }
    }
    return result;
  }

  private async readCrops(
    selfies: readonly SelfieSource[],
  ): Promise<Array<{ source: SelfieSource; bytes: Buffer }>> {
    const crops: Array<{ source: SelfieSource; bytes: Buffer }> = [];
    for (const source of selfies) {
      const image = await this.media.readImage(source.photoKey);
      if (!image) {
        continue;
      }
      const bytes = await readAll(image.stream, MAX_CROP_BYTES);
      if (bytes && bytes.length > 0) {
        crops.push({ source, bytes });
      }
    }
    return crops;
  }

  private async embed(crops: Buffer[]): Promise<EmbeddedCrop[]> {
    const release = this.limiter.acquireGlobal();
    try {
      return await this.workers.embedAligned(crops, true);
    } finally {
      release();
    }
  }
}
