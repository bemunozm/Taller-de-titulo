import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { AuditService } from '../audit/audit.service';
import { AuditAction, AuditModule } from '../audit/entities/audit-log.entity';
import { errorMessage } from '../common/utils/error-message.util';
import { MailService } from '../mail/mail.service';
import { DisabledUserAnonymizer } from './disabled-user-anonymizer.service';
import { MediaService } from '../storage/media.service';
import { releasePurgedPhotos } from '../biometrics/biometric-purge';
import { loadRetentionConfig, type RetentionConfig } from './retention.config';
import {
  type ClearedDetectionKeys,
  type DetectionMediaRow,
  type MediaRow,
  RetentionRepository,
} from './retention.repository';
import {
  type RetentionAction,
  type RetentionKind,
  SET_BASED_SWEEPS,
  type SetBasedCategory,
  type SetBasedSweep,
} from './retention-sql';

/** Filas por lote en las categorías de la BD. */
export const RETENTION_BATCH_SIZE = 500;
/** Tope de lotes por categoría y corrida (50.000 filas): lo que sobre sigue mañana. */
export const RETENTION_MAX_BATCHES = 100;
/** Usuarios por lote (cada uno es una transacción y un cierre de sesiones). */
export const RETENTION_USER_BATCH_SIZE = 50;
/** Tope de lotes de usuarios por corrida (1.000 cuentas). */
export const RETENTION_MAX_USER_BATCHES = 20;

/** Todas las categorías del barrido, en el orden en que corren. */
export type RetentionCategory =
  | SetBasedCategory
  | 'detectionImages'
  | 'detections'
  | 'biometricsInactive'
  | 'disabledUsers';

/** Resultado de una categoría (solo conteos: nunca datos personales). */
export interface RetentionCategoryResult {
  action: RetentionAction;
  /** Plazo aplicado en días; `null` = vencimiento propio (better-auth). */
  days: number | null;
  /** Filas procesadas (o que se procesarían, en dry-run). */
  rows: number;
  /** Se llegó al tope de lotes: puede quedar trabajo para la próxima corrida. */
  capped: boolean;
  /** Intentos de acceso anonimizados junto con sus detecciones. */
  accessAttempts?: number;
  /** Objetos borrados en Cloudflare R2. */
  imagesDeleted?: number;
  /**
   * Imágenes cuya referencia se conservó porque R2 falló al borrar el objeto
   * (se reintenta en la próxima corrida; la fila de una categoría `delete`
   * tampoco se borra hasta entonces).
   */
  imagesPending?: number;
  /** Filas que fallaron una a una (usuarios). */
  failed?: number;
  /** La categoría completa falló (ver el log); el resto siguió. */
  error?: true;
}

export type RetentionRunStatus = 'completed' | 'already-running' | 'failed';

/** Resumen de una corrida: lo que se loguea y queda en la auditoría. */
export interface RetentionRunSummary {
  status: RetentionRunStatus;
  dryRun: boolean;
  /**
   * `RETENTION_ENABLED`: con `false` solo corre la limpieza técnica
   * (`system_logs` y las tablas de better-auth), no las categorías de datos
   * personales.
   */
  personalDataEnabled: boolean;
  startedAt: string;
  durationMs: number;
  categories: Partial<Record<RetentionCategory, RetentionCategoryResult>>;
}

/** Opciones de una corrida (el script manual fuerza el dry-run o la escritura). */
export interface RetentionRunOptions {
  /** Pisa `RETENTION_DRY_RUN` en esta corrida. */
  dryRun?: boolean;
}

/** Contexto de una corrida. */
interface RunContext {
  dryRun: boolean;
  personalDataEnabled: boolean;
}

interface RetentionStep {
  category: RetentionCategory;
  kind: RetentionKind;
  run: (context: RunContext) => Promise<RetentionCategoryResult>;
}

/**
 * Fase 4 · P7.R (Ley 21.719, docs/modulos/privacidad-ley-21719.md §3):
 * barrido diario de retención. Runbook: privacy/README.md.
 *
 *  - Corre a las 3:30 (hora de Chile), por lotes de 500 filas con un tope
 *    por categoría y corrida (lo que sobre sigue la noche siguiente).
 *  - Idempotente: cada categoría excluye lo ya procesado (`anonymizedAt`,
 *    imagen ya vacía o fila ya borrada), así que repetirla no cambia nada.
 *  - Nunca toca registros vigentes: visitas no terminales, sesiones ACTIVE ni
 *    detecciones con un intento esperando al conserje. (Las visitas ACTIVE y
 *    las sesiones abandonadas las cierran `ExpirationService` y
 *    `DigitalConciergeService`; recién entonces entran acá.)
 *  - `RETENTION_DRY_RUN=true` (o `run({ dryRun: true })`) solo cuenta y
 *    registra lo que haría, en TODAS las categorías.
 *  - `RETENTION_ENABLED=false` apaga solo las categorías de datos personales:
 *    la limpieza técnica corre siempre (decisión de Nova, QA M4).
 *  - Una sola corrida a la vez (bandera en memoria + advisory lock de
 *    Postgres). Una categoría que falla no detiene a las demás.
 *  - Es el ÚNICO barrido de `system_logs` y `audit_logs` (antes había un cron
 *    de 30 días fijo en `LogsService` y un `AuditService.cleanup` sin caller).
 *  - El resumen (solo conteos) va al log y a la auditoría (módulo PRIVACY,
 *    acción RETENTION_SWEEP), que lee el super-admin.
 */
@Injectable()
export class RetentionService {
  private readonly logger = new Logger(RetentionService.name);
  private readonly config: RetentionConfig;
  private running = false;

  constructor(
    private readonly repository: RetentionRepository,
    private readonly media: MediaService,
    private readonly userAnonymizer: DisabledUserAnonymizer,
    private readonly auditService: AuditService,
    private readonly mail: MailService,
    configService: ConfigService,
  ) {
    this.config = loadRetentionConfig({
      get: (name) => configService.get<string>(name),
    });
  }

  /** Cron diario (madrugada, hora de Chile). */
  @Cron('0 30 3 * * *', {
    name: 'privacy-retention',
    timeZone: 'America/Santiago',
  })
  async handleCron(): Promise<void> {
    await this.run();
  }

  /** Una corrida completa. Nunca lanza: los errores quedan en el resumen. */
  async run(options: RetentionRunOptions = {}): Promise<RetentionRunSummary> {
    const startedAt = new Date();
    const context: RunContext = {
      dryRun: options.dryRun ?? this.config.dryRun,
      personalDataEnabled: this.config.enabled,
    };
    if (this.running) {
      this.logger.warn('Retención: ya hay una corrida en curso; se omite');
      return this.summary('already-running', startedAt, context, {});
    }
    this.running = true;
    try {
      if (!context.personalDataEnabled) {
        this.logger.log(
          'Retención de datos personales deshabilitada (RETENTION_ENABLED=false): solo corre la limpieza técnica',
        );
      }
      const categories = await this.repository.withRunLock(() =>
        this.sweepAll(context),
      );
      if (categories === null) {
        this.logger.warn(
          'Retención: otra instancia tiene el lock de la corrida; se omite',
        );
        return this.summary('already-running', startedAt, context, {});
      }
      const summary = this.summary('completed', startedAt, context, categories);
      this.logSummary(summary);
      await this.recordAudit(summary);
      return summary;
    } catch (error) {
      this.logger.error(
        `Retención: la corrida falló (${context.dryRun ? 'dry-run' : 'real'}): ${errorMessage(error)}`,
      );
      return this.summary('failed', startedAt, context, {});
    } finally {
      this.running = false;
    }
  }

  private async sweepAll(
    context: RunContext,
  ): Promise<Partial<Record<RetentionCategory, RetentionCategoryResult>>> {
    const results: Partial<Record<RetentionCategory, RetentionCategoryResult>> =
      {};
    for (const step of this.steps()) {
      if (step.kind === 'personal' && !context.personalDataEnabled) {
        continue;
      }
      try {
        results[step.category] = await step.run(context);
      } catch (error) {
        this.logger.error(
          `Retención: falló la categoría ${step.category}: ${errorMessage(error)}`,
        );
        results[step.category] = {
          action: actionOf(step.category),
          days: this.daysOf(step.category),
          rows: 0,
          capped: false,
          error: true,
        };
      }
    }
    return results;
  }

  /**
   * Orden: imágenes, anonimizaciones (las visitas antes que sus vehículos
   * huérfanos), borrados, usuarios y al final la limpieza técnica.
   */
  private steps(): RetentionStep[] {
    const setBased = (category: SetBasedCategory): RetentionStep => {
      const sweep = sweepOf(category);
      return {
        category,
        kind: sweep.kind,
        run: (context) => this.sweepSetBased(sweep, context),
      };
    };
    return [
      {
        category: 'detectionImages',
        kind: 'personal',
        run: (context) => this.sweepDetectionImages(context),
      },
      setBased('anomalyImages'),
      setBased('vehicleCrossingImages'),
      setBased('pedestrianPassageImages'),
      setBased('faceIdentifications'),
      setBased('visits'),
      setBased('conciergeSessions'),
      setBased('visitorVehicles'),
      {
        category: 'detections',
        kind: 'personal',
        run: (context) => this.sweepDetections(context),
      },
      setBased('vehicleCrossingsAnonymize'),
      setBased('anomalies'),
      setBased('pedestrianPassages'),
      setBased('householdInvitationsClosed'),
      setBased('householdInvitationsApproved'),
      setBased('notifications'),
      setBased('pushDevices'),
      {
        category: 'biometricsInactive',
        kind: 'personal',
        run: (context) => this.sweepInactiveBiometrics(context),
      },
      setBased('faceEnrollmentsPurge'),
      setBased('biometricConsentEvidence'),
      setBased('pendingActions'),
      setBased('auditLogs'),
      {
        category: 'disabledUsers',
        kind: 'personal',
        run: (context) => this.sweepDisabledUsers(context),
      },
      setBased('systemLogs'),
      setBased('authSessions'),
      setBased('authVerifications'),
      setBased('pendingEmailChanges'),
      setBased('authRateLimits'),
    ];
  }

  private async sweepSetBased(
    sweep: SetBasedSweep,
    context: RunContext,
  ): Promise<RetentionCategoryResult> {
    const days = sweep.period ? this.config.periods[sweep.period] : null;
    const base = { action: sweep.action, days };
    if (context.dryRun) {
      return {
        ...base,
        rows: await this.repository.countSetBased(sweep, days ?? 0),
        capped: false,
      };
    }
    if (sweep.mediaKeyColumn) {
      return this.sweepWithMedia(sweep, days ?? 0, base);
    }
    let rows = 0;
    for (let batch = 0; batch < RETENTION_MAX_BATCHES; batch++) {
      const affected = await this.repository.runSetBasedBatch(
        sweep,
        days ?? 0,
        RETENTION_BATCH_SIZE,
      );
      rows += affected;
      if (affected < RETENTION_BATCH_SIZE) {
        return { ...base, rows, capped: false };
      }
    }
    return { ...base, rows, capped: true };
  }

  /**
   * Categorías con imagen en R2 (anomalías y pasos peatonales; imágenes y
   * filas): por lote, (1) lee las filas vencidas con su clave, (2) borra los
   * objetos en R2 y (3) vacía la clave (`purge-images`) o borra la fila
   * (`delete`) SOLO de las filas cuyo objeto se borró. Si R2 falla, la
   * fila conserva la clave y se reintenta en la próxima corrida (borrar la
   * fila dejaría el objeto huérfano y sin forma de encontrarlo; el lifecycle
   * de 120 días del bucket es solo una red de seguridad).
   */
  private async sweepWithMedia(
    sweep: SetBasedSweep,
    days: number,
    base: { action: RetentionAction; days: number | null },
  ): Promise<RetentionCategoryResult> {
    const kept: string[] = [];
    let rows = 0;
    let imagesDeleted = 0;
    const result = (capped: boolean): RetentionCategoryResult => ({
      ...base,
      rows,
      capped,
      imagesDeleted,
      imagesPending: kept.length,
    });
    for (let batch = 0; batch < RETENTION_MAX_BATCHES; batch++) {
      const candidates = await this.repository.findMediaBatch(
        sweep,
        days,
        RETENTION_BATCH_SIZE,
        kept,
      );
      const keysOf = (row: MediaRow): string[] =>
        [row.mediaKey, ...(row.extraKeys ?? [])].filter(
          (key): key is string => key !== null,
        );
      const keys = candidates.flatMap(keysOf);
      const failed = await this.deleteObjects(keys);
      const clearable: MediaRow[] = [];
      for (const row of candidates) {
        if (keysOf(row).some((key) => failed.has(key))) {
          kept.push(row.id);
        } else {
          clearable.push(row);
        }
      }
      imagesDeleted += keys.length - failed.size;
      rows += await this.repository.applyMediaBatch(sweep, clearable);
      if (candidates.length < RETENTION_BATCH_SIZE) {
        return result(false);
      }
      // Sin avance (todas fallaron): se corta para no repetir el mismo lote.
      if (clearable.length === 0) {
        return result(false);
      }
    }
    return result(true);
  }

  /** Borra objetos en R2 y devuelve las claves que NO se pudieron borrar. */
  private async deleteObjects(keys: readonly string[]): Promise<Set<string>> {
    if (keys.length === 0) {
      return new Set();
    }
    const { failed } = await this.media.deleteImages(keys);
    return new Set(failed);
  }

  /** Borra las claves de R2 de las detecciones; separa lo que se pudo vaciar. */
  private async purgeDetectionObjects(
    rows: readonly DetectionMediaRow[],
  ): Promise<{
    cleared: ClearedDetectionKeys;
    keptIds: string[];
    deleted: number;
  }> {
    const keys = rows.flatMap((row) =>
      [row.plateCropKey, row.fullFrameKey].filter(
        (key): key is string => key !== null,
      ),
    );
    const failed = await this.deleteObjects(keys);
    const isOk = (key: string | null): boolean =>
      key === null || !failed.has(key);
    return {
      cleared: {
        read: rows,
        cropIds: rows.filter((row) => isOk(row.plateCropKey)).map((r) => r.id),
        frameIds: rows.filter((row) => isOk(row.fullFrameKey)).map((r) => r.id),
      },
      keptIds: rows
        .filter((row) => !isOk(row.plateCropKey) || !isOk(row.fullFrameKey))
        .map((row) => row.id),
      deleted: keys.length - failed.size,
    };
  }

  /**
   * Recorte y cuadro de las detecciones vencidas o ya anonimizadas (objetos
   * en R2 y columnas legacy).
   */
  private async sweepDetectionImages(
    context: RunContext,
  ): Promise<RetentionCategoryResult> {
    const days = this.config.periods.RETENTION_IMAGES_DAYS;
    const base = { action: 'purge-images' as const, days };
    if (context.dryRun) {
      return {
        ...base,
        rows: await this.repository.countDetectionImages(days),
        capped: false,
      };
    }
    // Ids cuya clave se conservó (R2 falló al borrar): no se vuelven a pedir
    // en esta corrida.
    const kept: string[] = [];
    let rows = 0;
    let imagesDeleted = 0;
    const result = (capped: boolean): RetentionCategoryResult => ({
      ...base,
      rows,
      capped,
      imagesDeleted,
      imagesPending: kept.length,
    });
    for (let batch = 0; batch < RETENTION_MAX_BATCHES; batch++) {
      const candidates = await this.repository.findDetectionImageBatch(
        days,
        RETENTION_BATCH_SIZE,
        kept,
      );
      const purge = await this.purgeDetectionObjects(candidates);
      rows += await this.repository.clearDetectionImages(
        candidates.map((row) => row.id),
        purge.cleared,
      );
      imagesDeleted += purge.deleted;
      kept.push(...purge.keptIds);
      if (candidates.length < RETENTION_BATCH_SIZE) {
        return result(false);
      }
    }
    return result(true);
  }

  /**
   * Detecciones e intentos: patente, residente, motivo e imágenes. Al final
   * barre las pasadas (`vehicle_passages`) fuera de ventana con todas sus
   * detecciones ya anonimizadas.
   */
  private async sweepDetections(
    context: RunContext,
  ): Promise<RetentionCategoryResult> {
    const result = await this.sweepDetectionBatches(context);
    if (!context.dryRun) {
      await this.repository.anonymizeStalePassages();
    }
    return result;
  }

  private async sweepDetectionBatches(
    context: RunContext,
  ): Promise<RetentionCategoryResult> {
    const days = this.config.periods.RETENTION_ACCESS_LOG_DAYS;
    const base = { action: 'anonymize' as const, days };
    if (context.dryRun) {
      return {
        ...base,
        rows: await this.repository.countDetectionsToAnonymize(days),
        capped: false,
      };
    }
    let rows = 0;
    let accessAttempts = 0;
    let imagesDeleted = 0;
    let imagesPending = 0;
    const result = (capped: boolean): RetentionCategoryResult => ({
      ...base,
      rows,
      capped,
      accessAttempts,
      imagesDeleted,
      imagesPending,
    });
    for (let batch = 0; batch < RETENTION_MAX_BATCHES; batch++) {
      const candidates = await this.repository.findDetectionsToAnonymize(
        days,
        RETENTION_BATCH_SIZE,
      );
      if (candidates.length === 0) {
        return result(false);
      }
      const purge = await this.purgeDetectionObjects(candidates);
      const anonymized = await this.repository.anonymizeDetections(
        candidates.map((row) => row.id),
        purge.cleared,
      );
      rows += anonymized.detections;
      accessAttempts += anonymized.accessAttempts;
      imagesDeleted += purge.deleted;
      imagesPending += purge.keptIds.length;
      // Sin avance (otra transacción las tomó o les apareció un intento
      // pendiente): se corta para no repetir el mismo lote.
      if (
        candidates.length < RETENTION_BATCH_SIZE ||
        anonymized.detections === 0
      ) {
        return result(false);
      }
    }
    return result(true);
  }

  /**
   * Biometría inactiva: revoca el consentimiento (`inactive`) y purga las
   * poses de quien no registra actividad hace más del plazo (ver
   * `RetentionRepository.findInactiveBiometricConsents`). Los recortes en R2 se
   * borran en el acto; si fallan, `faceEnrollmentsPurge` los reintenta.
   */
  private async sweepInactiveBiometrics(
    context: RunContext,
  ): Promise<RetentionCategoryResult> {
    const days = this.config.periods.RETENTION_BIOMETRICS_INACTIVE_DAYS;
    const base = { action: 'purge-images' as const, days };
    if (context.dryRun) {
      return {
        ...base,
        rows: await this.repository.countInactiveBiometricConsents(days),
        capped: false,
      };
    }
    const skip: string[] = [];
    let rows = 0;
    let failed = 0;
    let imagesPending = 0;
    const result = (capped: boolean): RetentionCategoryResult => ({
      ...base,
      rows,
      capped,
      failed,
      imagesPending,
    });
    for (let batch = 0; batch < RETENTION_MAX_USER_BATCHES; batch++) {
      const candidates = await this.repository.findInactiveBiometricConsents(
        days,
        RETENTION_USER_BATCH_SIZE,
        skip,
      );
      for (const consent of candidates) {
        try {
          const outcome = await this.repository.revokeInactiveBiometrics(
            consent.userId,
            consent.organizationId,
          );
          rows += outcome.consentIds.length;
          // La transacción ya se confirmó: se avisa a quien realmente perdió
          // su consentimiento, antes de tocar R2 (un fallo del almacenamiento
          // no debe callar el aviso). En secuencia y sin detener el barrido.
          if (outcome.consentIds.length > 0) {
            await this.notifyFaceExpired(consent.userId);
          }
          imagesPending += await releasePurgedPhotos(
            this.media,
            this.repository.execute,
            outcome.photos,
            outcome.userIds,
          );
        } catch (error) {
          failed += 1;
          skip.push(consent.id);
          this.logger.warn(
            `Retención: no se pudo purgar la biometría inactiva de un consentimiento: ${errorMessage(error)}`,
          );
        }
      }
      if (candidates.length < RETENTION_USER_BATCH_SIZE) {
        return result(false);
      }
    }
    return result(true);
  }

  /**
   * Avisa que el registro de rostro caducó por inactividad. `MailService` no
   * rechaza; el `catch` es un cinturón para que nada detenga el barrido ni lo
   * cuente como fallo (el log no lleva datos personales).
   */
  private async notifyFaceExpired(userId: string): Promise<void> {
    try {
      await this.mail.faceConsentRevoked(userId, 'expired');
    } catch {
      this.logger.warn(
        'Retención: no se pudo avisar por correo la caducidad del registro de rostro',
      );
    }
  }

  /** Cuentas deshabilitadas hace más del plazo (y reintento de sus fotos). */
  private async sweepDisabledUsers(
    context: RunContext,
  ): Promise<RetentionCategoryResult> {
    const days = this.config.periods.RETENTION_DISABLED_USERS_DAYS;
    const base = { action: 'anonymize' as const, days };
    if (context.dryRun) {
      return {
        ...base,
        rows: await this.repository.countDisabledUsersToAnonymize(days),
        capped: false,
      };
    }
    // Cuentas que fallaron o cuya foto sigue en R2: no se repiten en esta
    // corrida.
    const skip: string[] = [];
    let rows = 0;
    let failed = 0;
    let imagesDeleted = 0;
    let imagesPending = 0;
    const result = (capped: boolean): RetentionCategoryResult => ({
      ...base,
      rows,
      capped,
      failed,
      imagesDeleted,
      imagesPending,
    });
    for (let batch = 0; batch < RETENTION_MAX_USER_BATCHES; batch++) {
      const candidates = await this.repository.findDisabledUsersToAnonymize(
        days,
        RETENTION_USER_BATCH_SIZE,
        skip,
      );
      for (const { id } of candidates) {
        try {
          // Los avisos "datos eliminados" salen en secuencia (uno por cuenta,
          // esperando cada uno), no N a la vez.
          const outcome = await this.userAnonymizer.anonymize(id, {
            awaitNotice: true,
          });
          if (!outcome.alreadyAnonymized) {
            rows += 1;
          }
          imagesDeleted += outcome.picturesDeleted;
          if (outcome.picturePending) {
            imagesPending += 1;
            skip.push(id);
          }
        } catch (error) {
          failed += 1;
          skip.push(id);
          this.logger.warn(
            `Retención: no se pudo anonimizar la cuenta ${id}: ${errorMessage(error)}`,
          );
        }
      }
      if (candidates.length < RETENTION_USER_BATCH_SIZE) {
        return result(false);
      }
    }
    return result(true);
  }

  private daysOf(category: RetentionCategory): number | null {
    switch (category) {
      case 'detectionImages':
        return this.config.periods.RETENTION_IMAGES_DAYS;
      case 'detections':
        return this.config.periods.RETENTION_ACCESS_LOG_DAYS;
      case 'disabledUsers':
        return this.config.periods.RETENTION_DISABLED_USERS_DAYS;
      case 'biometricsInactive':
        return this.config.periods.RETENTION_BIOMETRICS_INACTIVE_DAYS;
      default: {
        const period = sweepOf(category).period;
        return period ? this.config.periods[period] : null;
      }
    }
  }

  private summary(
    status: RetentionRunStatus,
    startedAt: Date,
    context: RunContext,
    categories: Partial<Record<RetentionCategory, RetentionCategoryResult>>,
  ): RetentionRunSummary {
    return {
      status,
      dryRun: context.dryRun,
      personalDataEnabled: context.personalDataEnabled,
      startedAt: startedAt.toISOString(),
      durationMs: Date.now() - startedAt.getTime(),
      categories,
    };
  }

  /** Una línea con los conteos (sin datos personales) y avisos aparte. */
  private logSummary(summary: RetentionRunSummary): void {
    const entries = Object.entries(summary.categories) as Array<
      [RetentionCategory, RetentionCategoryResult]
    >;
    const counts = entries
      .map(([category, result]) => `${category}=${result.rows}`)
      .join(' ');
    this.logger.log(
      `Retención${summary.dryRun ? ' (dry-run: no se escribió nada)' : ''}${summary.personalDataEnabled ? '' : ' (solo limpieza técnica)'} en ${summary.durationMs} ms: ${counts}`,
    );
    for (const [category, result] of entries) {
      if (result.capped) {
        this.logger.warn(
          `Retención: ${category} llegó al tope de lotes; sigue en la próxima corrida`,
        );
      }
      if (result.imagesPending) {
        this.logger.warn(
          `Retención: ${category} conservó ${result.imagesPending} referencia(s) de imagen (R2 falló al borrar el objeto; se reintenta en la próxima corrida)`,
        );
      }
    }
  }

  private async recordAudit(summary: RetentionRunSummary): Promise<void> {
    try {
      await this.auditService.log({
        module: AuditModule.PRIVACY,
        action: AuditAction.RETENTION_SWEEP,
        entityType: 'RetentionRun',
        organizationId: null,
        newValue: summary,
        description: summary.dryRun
          ? 'Barrido de retención (dry-run: sin cambios)'
          : 'Barrido de retención de datos personales',
      });
    } catch (error) {
      this.logger.error(
        `Retención: no se pudo registrar la corrida en la auditoría: ${errorMessage(error)}`,
      );
    }
  }
}

function sweepOf(category: SetBasedCategory): SetBasedSweep {
  const sweep = SET_BASED_SWEEPS.find((entry) => entry.category === category);
  if (!sweep) {
    throw new Error(`Categoría de retención desconocida: ${category}`);
  }
  return sweep;
}

function actionOf(category: RetentionCategory): RetentionAction {
  switch (category) {
    case 'detectionImages':
    case 'biometricsInactive':
      return 'purge-images';
    case 'detections':
    case 'disabledUsers':
      return 'anonymize';
    default:
      return sweepOf(category).action;
  }
}
