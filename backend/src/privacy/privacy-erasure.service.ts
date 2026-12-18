import { Injectable } from '@nestjs/common';
import type { TenantActor } from '../common/tenant/tenant-actor';
import { UsersService } from '../users/users.service';
import {
  releasePurgedPhotos,
  type PendingPhoto,
} from '../biometrics/biometric-purge';
import { MediaService } from '../storage/media.service';
import { DisabledUserAnonymizer } from './disabled-user-anonymizer.service';
import type { PrivacyErasureDto } from './dto/privacy-erasure.dto';
import {
  type ErasureRequest,
  resolveErasureRequest,
  type SubjectErasureRequest,
  type UserErasureRequest,
} from './erasure-request';
import {
  ErasureRepository,
  type ErasureTransaction,
  type MatchedDetection,
  type MatchedSession,
} from './erasure.repository';
import type { AnonymizedDetections } from './retention.repository';

/**
 * Filas por categoría que procesa UN request de supresión (corrección P7,
 * cyber B7). Si alguna categoría tiene más, la respuesta trae
 * `complete: false` y basta repetir el mismo pedido (es idempotente: lo ya
 * anonimizado no vuelve a coincidir).
 */
export const ERASURE_MAX_ROWS_PER_CATEGORY = 500;

/** Rondas para reprocesar detecciones cuya clave cambió entre la lectura y la escritura. */
const DETECTION_ERASURE_ROUNDS = 3;

/**
 * Respuesta de `POST /privacy/erasure` (contrato, Fase 4 · P7.R). Solo
 * conteos: nunca el RUT ni la patente (la auditoría guarda esta respuesta).
 */
export interface PrivacyErasureResult {
  criterion: ErasureRequest['kind'];
  /**
   * Solo con `userId`: el id de la cuenta anonimizada. La auditoría lo toma
   * como `entityId` (corrección P7, cyber B3).
   */
  id?: string;
  /** Condominio donde se suprimió; `null` en una cuenta pedida por el super-admin. */
  organizationId: string | null;
  anonymized: {
    visits: number;
    conciergeSessions: number;
    detections: number;
    accessAttempts: number;
    users: number;
    /** Solicitudes de invitación del hogar con ese RUT (la fila se conserva, sin los datos del invitado). */
    invitations: number;
    /** Consentimientos biométricos revocados de las cuentas con ese RUT (solo por RUT). */
    biometricConsents: number;
  };
  deleted: {
    notifications: number;
    pendingActions: number;
    /** Poses del rostro purgadas (vector anulado y recorte borrado) de esas cuentas. */
    biometricPoses: number;
    /** Vehículos de visita (sin dueño) que ya ninguna visita usaba. */
    visitorVehicles: number;
  };
  /** Registros vigentes que coinciden y NO se tocaron (siguen su curso). */
  skipped: {
    visits: number;
    conciergeSessions: number;
    detections: number;
    /** Vehículos de visita que todavía usa una visita (vigente). */
    visitorVehicles: number;
  };
  /**
   * Imágenes en R2 que NO se pudieron borrar (R2 falló): su clave se conserva
   * y las reintenta la próxima corrida de retención (privacy/README.md), o
   * basta repetir el pedido. 0 = todas borradas.
   */
  imagesPendingDeletion: number;
  /**
   * `false` si alguna categoría superó `ERASURE_MAX_ROWS_PER_CATEGORY`: se
   * procesó un lote y hay que repetir el pedido para completar.
   */
  complete: boolean;
}

function emptyResult(
  criterion: ErasureRequest['kind'],
  organizationId: string | null,
): PrivacyErasureResult {
  return {
    criterion,
    organizationId,
    anonymized: {
      visits: 0,
      conciergeSessions: 0,
      detections: 0,
      accessAttempts: 0,
      users: 0,
      invitations: 0,
      biometricConsents: 0,
    },
    deleted: {
      notifications: 0,
      pendingActions: 0,
      biometricPoses: 0,
      visitorVehicles: 0,
    },
    skipped: {
      visits: 0,
      conciergeSessions: 0,
      detections: 0,
      visitorVehicles: 0,
    },
    imagesPendingDeletion: 0,
    complete: true,
  };
}

function idsOf(records: readonly { id: string }[]): string[] {
  return records.map((record) => record.id);
}

/**
 * Lote acotado: pide `limit + 1` filas para saber si sobran. Devuelve las
 * primeras `limit` y si quedó algo fuera.
 */
async function boundedBatch<T>(
  find: (limit: number) => Promise<T[]>,
): Promise<{ rows: T[]; truncated: boolean }> {
  const rows = await find(ERASURE_MAX_ROWS_PER_CATEGORY + 1);
  return {
    rows: rows.slice(0, ERASURE_MAX_ROWS_PER_CATEGORY),
    truncated: rows.length > ERASURE_MAX_ROWS_PER_CATEGORY,
  };
}

/**
 * Fase 4 · P7.R (Ley 21.719, docs/modulos/privacidad-ley-21719.md §4):
 * supresión u oposición ejercida ante la administración del condominio.
 * Runbook: privacy/README.md.
 *
 *  - Por RUT: también depura las solicitudes de invitación del hogar con ese
 *    RUT (las pendientes se cancelan y quedan auditadas; la fila se conserva).
 *  - Por RUT o patente: en UNA transacción y en el condominio, anonimiza las
 *    visitas y sesiones del conserje terminales (las visitas sueltan su
 *    vehículo), las detecciones sin intento pendiente (con sus intentos),
 *    borra los vehículos de visita que quedan huérfanos y las notificaciones
 *    y acciones del agente que copian esos datos. Lo vigente (visitas no
 *    terminales, sesiones activas, detecciones esperando al conserje y los
 *    vehículos que ellas usan) se informa en `skipped` y no se toca.
 *  - Borra en el acto los objetos de R2 (recorte y cuadro) de las detecciones
 *    suprimidas, por clave, y luego vacía las claves; si R2 falla, la clave de
 *    esa imagen se conserva y se cuenta en `imagesPendingDeletion` (la
 *    retención la reintenta). Las columnas legacy se vacían siempre.
 *  - Procesa a lo más `ERASURE_MAX_ROWS_PER_CATEGORY` filas por categoría
 *    (`complete: false` si sobran).
 *  - Por usuario: lo anonimiza sin esperar el plazo de retención, si está
 *    deshabilitado (409 si no) y el actor puede administrarlo (una cuenta de
 *    personal, solo el super-admin).
 */
@Injectable()
export class PrivacyErasureService {
  constructor(
    private readonly repository: ErasureRepository,
    private readonly usersService: UsersService,
    private readonly userAnonymizer: DisabledUserAnonymizer,
    private readonly media: MediaService,
  ) {}

  async erase(
    dto: PrivacyErasureDto,
    actor: TenantActor,
  ): Promise<PrivacyErasureResult> {
    const request = resolveErasureRequest(dto, actor);
    if (request.kind === 'userId') {
      return this.eraseUser(request, actor);
    }
    // Los recortes del rostro se borran en R2 DESPUÉS de confirmar la transacción.
    const biometricPhotos: PendingPhoto[] = [];
    const biometricUserIds: string[] = [];
    const result = await this.repository.inTransaction((tx) =>
      this.eraseSubject(tx, request, biometricPhotos, biometricUserIds),
    );
    const pending = await releasePurgedPhotos(
      this.media,
      this.repository.execute,
      biometricPhotos,
      biometricUserIds,
    );
    result.imagesPendingDeletion += pending;
    return result;
  }

  private async eraseUser(
    request: UserErasureRequest,
    actor: TenantActor,
  ): Promise<PrivacyErasureResult> {
    await this.usersService.assertCanAnonymizeForActor(request.userId, actor);
    const outcome = await this.userAnonymizer.anonymize(request.userId);
    const result = emptyResult(
      'userId',
      actor.isSuperAdmin ? null : actor.organizationId,
    );
    result.id = request.userId;
    result.anonymized.users = outcome.alreadyAnonymized ? 0 : 1;
    result.imagesPendingDeletion = outcome.picturePending ? 1 : 0;
    return result;
  }

  private async eraseSubject(
    tx: ErasureTransaction,
    request: SubjectErasureRequest,
    biometricPhotos: PendingPhoto[],
    biometricUserIds: string[],
  ): Promise<PrivacyErasureResult> {
    const result = emptyResult(request.kind, request.organizationId);
    const limit = ERASURE_MAX_ROWS_PER_CATEGORY;
    let truncated = false;

    // Visitas: las terminales se anonimizan (y sueltan su vehículo).
    const visits = await boundedBatch((n) =>
      tx.findVisits(request, 'erasable', n),
    );
    const keptVisits = await tx.findVisits(request, 'kept', limit);
    truncated ||= visits.truncated;
    result.anonymized.visits = await tx.anonymizeVisits(idsOf(visits.rows));
    result.skipped.visits = keptVisits.length;

    // Sesiones: por identificador o por la visita que crearon.
    const visitIds = [...idsOf(visits.rows), ...idsOf(keptVisits)];
    const sessions = await boundedBatch((n) =>
      tx.findSessions(request, visitIds, 'erasable', n),
    );
    const keptSessions = await tx.findSessions(
      request,
      visitIds,
      'kept',
      limit,
    );
    truncated ||= sessions.truncated;
    result.anonymized.conciergeSessions = await tx.anonymizeSessions(
      idsOf(sessions.rows),
    );
    result.skipped.conciergeSessions = keptSessions.length;

    // Detecciones (solo por patente): primero los objetos de R2, después la BD.
    // El UPDATE se condiciona a las claves LEÍDAS: si el traspaso fijó una clave
    // entre la lectura y la escritura (recorte que estaba solo en la columna
    // legacy), esa fila no se anonimiza esta ronda y se vuelve a leer con su
    // clave actual (hasta `DETECTION_ERASURE_ROUNDS`), para borrar ese objeto.
    const keptDetections = await tx.findDetections(request, 'kept', limit);
    const detectionRows: MatchedDetection[] = [];
    const failedKeys = new Set<string>();
    let anonymizedDetections: AnonymizedDetections = {
      detections: 0,
      accessAttempts: 0,
    };
    for (let round = 0; round < DETECTION_ERASURE_ROUNDS; round++) {
      const detections = await boundedBatch((n) =>
        tx.findDetections(request, 'erasable', n),
      );
      truncated ||= detections.truncated;
      if (detections.rows.length === 0) break;
      detectionRows.push(...detections.rows);
      const keys = detections.rows.flatMap((d) =>
        [d.plateCropKey, d.fullFrameKey].filter(
          (key): key is string => key !== null,
        ),
      );
      const { failed } = await this.media.deleteImages(keys);
      failed.forEach((key) => failedKeys.add(key));
      const isOk = (key: string | null): boolean =>
        key === null || !failed.includes(key);
      const round_ = await tx.anonymizeDetections(idsOf(detections.rows), {
        read: detections.rows,
        cropIds: detections.rows
          .filter((d) => isOk(d.plateCropKey))
          .map((d) => d.id),
        frameIds: detections.rows
          .filter((d) => isOk(d.fullFrameKey))
          .map((d) => d.id),
      });
      anonymizedDetections = {
        detections: anonymizedDetections.detections + round_.detections,
        accessAttempts:
          anonymizedDetections.accessAttempts + round_.accessAttempts,
      };
      // Todas anonimizadas: nada que reintentar.
      if (round_.detections >= detections.rows.length) break;
    }
    // Cruces de vehículo con esa patente (la emitida o la de la pasada enlazada): su foto
    // muestra el vehículo. ANTES de enmascarar las pasadas, por las que se los encuentra.
    for (let round = 0; round < DETECTION_ERASURE_ROUNDS; round++) {
      const crossings = await boundedBatch((n) => tx.findCrossings(request, n));
      truncated ||= crossings.truncated;
      if (crossings.rows.length === 0) break;
      const crossingKeys = crossings.rows.flatMap((c) =>
        [c.snapshotKey, c.frameKey].filter(
          (key): key is string => key !== null,
        ),
      );
      const { failed: failedCrossingKeys } =
        await this.media.deleteImages(crossingKeys);
      failedCrossingKeys.forEach((key) => failedKeys.add(key));
      const keyOk = (key: string | null): boolean =>
        key === null || !failedCrossingKeys.includes(key);
      const done = await tx.anonymizeCrossings({
        read: crossings.rows,
        snapshotIds: crossings.rows
          .filter((c) => keyOk(c.snapshotKey))
          .map((c) => c.id),
        frameIds: crossings.rows
          .filter((c) => keyOk(c.frameKey))
          .map((c) => c.id),
      });
      if (done >= crossings.rows.length) break;
    }
    // Las pasadas de esa patente (vehicle_passages) también, siempre.
    await tx.anonymizePassages(request);
    result.anonymized.detections = anonymizedDetections.detections;
    result.anonymized.accessAttempts = anonymizedDetections.accessAttempts;
    result.skipped.detections = keptDetections.length;
    result.imagesPendingDeletion = failedKeys.size;

    // Vehículos de visita con esa patente: después de soltar las visitas.
    const vehicles = await boundedBatch((n) =>
      tx.findVisitorVehicles(request, 'erasable', n),
    );
    const keptVehicles = await tx.findVisitorVehicles(request, 'kept', limit);
    truncated ||= vehicles.truncated;
    result.deleted.visitorVehicles = await tx.deleteVisitorVehicles(
      idsOf(vehicles.rows),
    );
    result.skipped.visitorVehicles = keptVehicles.length;

    result.deleted.notifications = await tx.deleteNotifications(
      request,
      {
        visitIds: idsOf(visits.rows),
        sessionKeys: sessionKeysOf(sessions.rows),
        detectionIds: idsOf(detectionRows),
      },
      {
        visitIds: idsOf(keptVisits),
        sessionKeys: sessionKeysOf(keptSessions),
        detectionIds: idsOf(keptDetections),
      },
      limit,
    );
    result.anonymized.invitations = await tx.purgeHouseholdInvitations(request);
    // Biometría de las cuentas con ese RUT: consentimiento revocado y poses purgadas.
    const biometrics = await tx.purgeBiometrics(request);
    result.anonymized.biometricConsents = biometrics.consentsRevoked;
    result.deleted.biometricPoses = biometrics.posesPurged;
    biometricPhotos.push(...biometrics.photos);
    biometricUserIds.push(...biometrics.userIds);
    result.deleted.pendingActions = await tx.deletePendingActions(
      request.organizationId,
      sessionKeysOf(sessions.rows),
      limit,
    );
    truncated ||=
      result.deleted.notifications >= limit ||
      result.deleted.pendingActions >= limit;

    result.complete = !truncated;
    return result;
  }
}

/**
 * Claves con las que otras tablas apuntan a una sesión: las notificaciones
 * usan `sessionId` (texto) y `pending_actions.sessionId` puede ser ese valor o
 * el `id` de la fila; se envían ambos.
 */
function sessionKeysOf(sessions: readonly MatchedSession[]): string[] {
  return [...new Set(sessions.flatMap((s) => [s.id, s.sessionKey]))];
}
