import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { resolvePaging } from '../common/validation/paged-query.dto';
import type { TenantActor } from '../common/tenant/tenant-actor';
import {
  ListReviewPassagesQueryDto,
  ReviewDuplicatesQueryDto,
  ReviewMetricsQueryDto,
  ReviewPassageDto,
} from './dto/face-review.dto';
import { findDuplicatePairs, type DuplicatesResult } from './face-duplicates';
import {
  DEFAULT_DUPLICATE_MIN_SIMILARITY,
  type ReviewOutcome,
  type StoredIdentificationReason,
} from './face-identification.constants';
import {
  computeReviewMetrics,
  type ReviewMetrics,
} from './face-review-metrics';
import {
  FaceReviewRepository,
  type PersonRef,
  type ReviewRow,
} from './face-review.repository';

/** Un paso de la revisión (contrato: `contracts/biometrics.json` -> `shadow.review`). */
export interface ReviewItem {
  passageId: string;
  cameraId: string;
  cameraName: string | null;
  direction: string;
  crossedAt: string;
  hasFace: boolean;
  hasSnapshot: boolean;
  identification: {
    matched: PersonRef | null;
    score: number | null;
    margin: number | null;
    votes: number;
    frames: number;
    reason: StoredIdentificationReason;
    model: string;
    threshold: number;
    minMargin: number;
    createdAt: string;
  };
  review: {
    outcome: ReviewOutcome;
    confirmed: PersonRef | null;
    reviewedBy: PersonRef | null;
    reviewedAt: string | null;
  } | null;
}

export interface ReviewPage {
  items: ReviewItem[];
  total: number;
  page: number;
  limit: number;
}

export interface ReviewMetricsResponse {
  from: string | null;
  to: string | null;
  totals: { identifications: number; reviewed: number; pending: number };
  /**
   * Límite del barrido (ver `sweepNote`): solo se puede reevaluar lo que el
   * worker identificó; de los no identificados solo se informa la distribución
   * de `score`.
   */
  sweepNote: string;
  /** Hubo más revisados que `MAX_METRICS_ROWS`: las cifras cubren solo los más recientes. */
  truncated: boolean;
  results: Omit<ReviewMetrics, 'thresholdSweep'>;
  thresholdSweep: ReviewMetrics['thresholdSweep'];
}

export interface ReviewSaveResult {
  item: ReviewItem;
  /** Para la auditoría: lo que había antes y lo que quedó (sin la persona confirmada ni datos de imagen). */
  audit: {
    organizationId: string;
    identificationPassageId: string;
    previousOutcome: ReviewOutcome | null;
    outcome: ReviewOutcome;
  };
  changed: boolean;
}

/** Confirmar exige una persona registrada: los demás casos son `unknown` ("no es nadie registrado"). */
export const NOT_REGISTERED_MESSAGE =
  'Esa persona no tiene su rostro registrado; marca el paso como "no es nadie registrado".';

/** Límite del barrido, tal cual lo ve el frontend. */
export const SWEEP_NOTE =
  'El barrido de umbral solo reevalúa los pasos que el worker identificó (revisados): cuántos seguirían aceptados al SUBIR el umbral y si eran correctos. De los pasos no identificados no se guarda a qué residente se parecían, así que no se puede afirmar si un umbral más bajo habría acertado: solo se informa la distribución de score según la verdad confirmada.';

function toItem(row: ReviewRow): ReviewItem {
  return {
    passageId: row.passageId,
    cameraId: row.cameraId,
    cameraName: row.cameraName,
    direction: row.direction,
    crossedAt: row.crossedAt.toISOString(),
    hasFace: row.hasFace,
    hasSnapshot: row.hasSnapshot,
    identification: {
      matched: row.matched,
      score: row.score,
      margin: row.margin,
      votes: row.votes,
      frames: row.frames,
      reason: row.reason,
      model: row.model,
      threshold: row.threshold,
      minMargin: row.minMargin,
      createdAt: row.createdAt.toISOString(),
    },
    review: row.reviewOutcome
      ? {
          outcome: row.reviewOutcome,
          confirmed: row.confirmed,
          reviewedBy: row.reviewedBy,
          reviewedAt: row.reviewedAt ? row.reviewedAt.toISOString() : null,
        }
      : null,
  };
}

/**
 * Revisión humana de la identificación facial en sombra (permiso
 * `biometrics.review`, solo Administrador). Todo va acotado al condominio del
 * actor; el super-administrador debe indicar `organizationId`. Ninguna de
 * estas lecturas devuelve vectores ni imágenes (las fotos del paso se piden a
 * sus propias rutas, con sus propios permisos).
 */
@Injectable()
export class FaceReviewService {
  constructor(private readonly repository: FaceReviewRepository) {}

  async listPassages(
    actor: TenantActor,
    query: ListReviewPassagesQueryDto,
  ): Promise<ReviewPage> {
    const organizationId = this.scopeOf(actor, query.organizationId);
    const { page, limit, offset } = resolvePaging(query);
    const range = this.rangeOf(query.from, query.to);
    const { rows, total } = await this.repository.listReviewRows(
      organizationId,
      {
        reviewed: query.reviewed,
        reason: query.reason,
        from: range.from,
        to: range.to,
      },
      limit,
      offset,
    );
    return { items: rows.map(toItem), total, page, limit };
  }

  async reviewPassage(
    actor: TenantActor,
    passageId: string,
    dto: ReviewPassageDto,
    organizationId?: string,
  ): Promise<ReviewSaveResult> {
    const scope = this.scopeOf(actor, organizationId);
    let confirmedUserId: string | null = null;
    if (dto.outcome === 'confirmed') {
      if (!dto.userId) {
        throw new BadRequestException(
          'userId es obligatorio con outcome "confirmed"',
        );
      }
      const registered = await this.repository.isRegisteredForPassage(
        scope,
        passageId,
        dto.userId,
      );
      if (registered === null) {
        throw new NotFoundException('Identificación no encontrada');
      }
      if (!registered) {
        throw new BadRequestException(NOT_REGISTERED_MESSAGE);
      }
      confirmedUserId = dto.userId;
    } else if (dto.userId !== undefined) {
      throw new BadRequestException(
        'userId solo se permite con outcome "confirmed"',
      );
    }
    const saved = await this.repository.saveReview(
      scope,
      passageId,
      dto.outcome,
      confirmedUserId,
      actor.userId,
    );
    if (!saved) {
      throw new NotFoundException('Identificación no encontrada');
    }
    const { rows } = await this.repository.listReviewRows(
      scope,
      { passageId },
      1,
      0,
    );
    const row = rows[0];
    if (!row) {
      throw new NotFoundException('Identificación no encontrada');
    }
    return {
      item: toItem(row),
      changed: saved.changed,
      audit: {
        organizationId: scope,
        identificationPassageId: passageId,
        previousOutcome: saved.previous.reviewOutcome,
        outcome: dto.outcome,
      },
    };
  }

  async metrics(
    actor: TenantActor,
    query: ReviewMetricsQueryDto,
  ): Promise<ReviewMetricsResponse> {
    const scope = this.scopeOf(actor, query.organizationId);
    const range = this.rangeOf(query.from, query.to);
    const input = await this.repository.loadMetricsInput(
      scope,
      range.from,
      range.to,
    );
    const { thresholdSweep, ...results } = computeReviewMetrics(input.rows);
    return {
      from: range.from ? range.from.toISOString() : null,
      to: range.to ? range.to.toISOString() : null,
      totals: {
        identifications: input.totals.identifications,
        reviewed: input.totals.reviewed,
        pending: input.totals.identifications - input.totals.reviewed,
      },
      sweepNote: SWEEP_NOTE,
      truncated: input.truncated,
      results,
      thresholdSweep,
    };
  }

  async duplicates(
    actor: TenantActor,
    query: ReviewDuplicatesQueryDto,
  ): Promise<DuplicatesResult & { minSimilarity: number }> {
    const scope = this.scopeOf(actor, query.organizationId);
    const minSimilarity =
      query.minSimilarity ?? DEFAULT_DUPLICATE_MIN_SIMILARITY;
    const vectors = await this.repository.loadFrontVectors(scope);
    return {
      ...(await findDuplicatePairs(vectors, minSimilarity)),
      minSimilarity,
    };
  }

  /**
   * Condominio de la revisión. El administrador usa SIEMPRE el de su sesión (un
   * `organizationId` del cliente se ignora); el super-administrador no tiene
   * condominio en la sesión y debe indicar CUÁL.
   */
  private scopeOf(actor: TenantActor, organizationId?: string): string {
    if (actor.isSuperAdmin) {
      if (!organizationId) {
        throw new BadRequestException(
          'Indica el condominio (organizationId) que se revisa',
        );
      }
      return organizationId;
    }
    if (!actor.organizationId) {
      throw new ForbiddenException(
        'Tu cuenta no pertenece a ningún condominio todavía.',
      );
    }
    return actor.organizationId;
  }

  private rangeOf(
    from: string | undefined,
    to: string | undefined,
  ): { from?: Date; to?: Date } {
    const fromDate = from ? new Date(from) : undefined;
    const toDate = to ? new Date(to) : undefined;
    if (fromDate && toDate && fromDate.getTime() > toDate.getTime()) {
      throw new BadRequestException('from no puede ser posterior a to');
    }
    return { from: fromDate, to: toDate };
  }
}
