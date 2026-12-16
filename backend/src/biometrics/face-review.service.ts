import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { resolvePaging } from '../common/validation/paged-query.dto';
import type { MediaImage } from '../storage/media.service';
import { MediaService } from '../storage/media.service';
import { CONDOMINIUM_VIEW_ALL_PERMISSION } from '../common/constants/default-permissions.constant';
import {
  hasActorPermission,
  type TenantActor,
} from '../common/tenant/tenant-actor';
import {
  ListReviewPassagesQueryDto,
  ReviewDuplicatesQueryDto,
  ReviewMetricsQueryDto,
  ReviewPassageDto,
  ReviewPeopleQueryDto,
} from './dto/face-review.dto';
import { FaceCameraLearningService } from './face-camera-learning.service';
import type { CameraVectorSummary } from './face-camera-learning.repository';
import { findDuplicatePairs, type DuplicatesResult } from './face-duplicates';
import {
  DEFAULT_DUPLICATE_MIN_SIMILARITY,
  REVIEW_PEOPLE_DEFAULT_LIMIT,
  REVIEW_PEOPLE_SEARCH_MIN,
  type FaceAggregation,
  type ReviewOutcome,
  type StoredIdentificationReason,
} from './face-identification.constants';
import {
  computeReviewMetrics,
  type ReviewMetrics,
} from './face-review-metrics';
import {
  FaceReviewRepository,
  type ConfirmedPersonRef,
  type PersonRef,
  type ProposalCrop,
  type ReviewPerson,
  type ReviewRow,
  type ReviewShotMeta,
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
  /**
   * Recortes alineados que el worker adjuntó para auditar el paso (hasta 5),
   * por posición. La imagen se pide a `GET .../passages/:passageId/shots/:position`;
   * los puntajes de cada recorte contra la galería van en la propuesta
   * (`proposal.crops`), no acá, para no romper la revisión a ciegas.
   */
  faceShots: ReviewShotMeta[];
  /**
   * Con `proposalHidden: true` (paso PENDIENTE cuya propuesta no se ha visto)
   * `matched`, `score`, `margin`, `votes`, `frames` y `reason` van en null.
   */
  identification: {
    matched: PersonRef | null;
    score: number | null;
    margin: number | null;
    votes: number | null;
    frames: number | null;
    reason: StoredIdentificationReason | null;
    proposalHidden: boolean;
    model: string;
    threshold: number;
    minMargin: number;
    createdAt: string;
  };
  review: {
    outcome: ReviewOutcome;
    confirmed: ConfirmedPersonRef | null;
    reviewedBy: PersonRef | null;
    reviewedAt: string | null;
    /** false = revisado a ciegas (sin haber visto la propuesta); las revisadas antes de la migración cuentan como true. */
    proposalSeen: boolean;
  } | null;
}

export interface ReviewPage {
  items: ReviewItem[];
  total: number;
  page: number;
  limit: number;
  /** Pasos con identificación y sin revisar del condominio (independiente de filtros y página). */
  pendingCount: number;
}

/** Propuesta del sistema para un paso (`GET .../passages/:passageId/proposal`). */
export interface ReviewProposal {
  passageId: string;
  /** Cómo el worker juntó los cuadros (`vote` | `mean` | `topk`); null si no lo informó. */
  aggregation: FaceAggregation | null;
  /** Resultado por recorte (alineado con `faceShots`); null si el worker no lo mandó. */
  crops: ProposalCrop[] | null;
  matched: PersonRef | null;
  score: number | null;
  margin: number | null;
  votes: number;
  frames: number;
  reason: StoredIdentificationReason;
  proposalSeenAt: string | null;
}

export interface ReviewProposalResult {
  proposal: ReviewProposal;
  /** Para la auditoría. */
  organizationId: string;
}

export interface ReviewPeopleResponse {
  items: ReviewPerson[];
}

export interface ReviewMetricsResponse {
  from: string | null;
  to: string | null;
  /** `true`: `results` y `thresholdSweep` cuentan solo las revisiones a ciegas. */
  blind: boolean;
  totals: {
    identifications: number;
    reviewed: number;
    pending: number;
    /** Revisiones a ciegas (proposalSeen = false) del rango, con o sin `blind`. */
    blindReviewed: number;
  };
  /**
   * Límite del barrido (ver `sweepNote`): solo se puede reevaluar lo que el
   * worker identificó; de los no identificados solo se informa la distribución
   * de `score`.
   */
  sweepNote: string;
  /**
   * Umbral/margen/modelo de la identificación MÁS RECIENTE del condominio
   * (independiente de `from`/`to` y de `blind`). Es el último valor USADO,
   * no el configurado en el worker. `null` si no hay identificaciones.
   */
  latestConfig: {
    threshold: number;
    minMargin: number;
    model: string;
    usedAt: string;
  } | null;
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

const DETECTIONS_READ_PERMISSION = 'detections.read';

/** Revisar sin ver las fotos del paso gastaría la muestra a ciegas sin poder decidir. */
export const REVIEW_NEEDS_IMAGES_MESSAGE =
  'Para revisar necesitas poder ver las fotos de los pasos';

/** El filtro `reason` revelaría la propuesta de los pasos pendientes. */
export const REASON_NEEDS_REVIEWED_MESSAGE =
  'El filtro reason solo se admite junto con reviewed=true (con pasos pendientes revelaría la propuesta del sistema)';

/** Límite del barrido, tal cual lo ve el frontend. */
export const SWEEP_NOTE =
  'El barrido de umbral solo reevalúa los pasos que el worker identificó (revisados): cuántos seguirían aceptados al SUBIR el umbral y si eran correctos. De los pasos no identificados no se guarda a qué residente se parecían, así que no se puede afirmar si un umbral más bajo habría acertado: solo se informa la distribución de score según la verdad confirmada.';

function toItem(row: ReviewRow): ReviewItem {
  // Revisión a ciegas: un paso PENDIENTE cuya propuesta no se ha visto no la revela.
  const hidden = row.reviewOutcome === null && row.proposalSeenAt === null;
  return {
    passageId: row.passageId,
    cameraId: row.cameraId,
    cameraName: row.cameraName,
    direction: row.direction,
    crossedAt: row.crossedAt.toISOString(),
    hasFace: row.hasFace,
    hasSnapshot: row.hasSnapshot,
    faceShots: row.shots,
    identification: {
      matched: hidden ? null : row.matched,
      score: hidden ? null : row.score,
      margin: hidden ? null : row.margin,
      votes: hidden ? null : row.votes,
      frames: hidden ? null : row.frames,
      reason: hidden ? null : row.reason,
      proposalHidden: hidden,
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
          proposalSeen: row.proposalSeen ?? true,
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
  constructor(
    private readonly repository: FaceReviewRepository,
    private readonly media: MediaService,
    private readonly learning: FaceCameraLearningService,
  ) {}

  async listPassages(
    actor: TenantActor,
    query: ListReviewPassagesQueryDto,
  ): Promise<ReviewPage> {
    const organizationId = this.scopeOf(actor, query.organizationId);
    const { page, limit, offset } = resolvePaging(query);
    const range = this.rangeOf(query.from, query.to);
    if (query.reason !== undefined && query.reviewed !== true) {
      throw new BadRequestException(REASON_NEEDS_REVIEWED_MESSAGE);
    }
    const [{ rows, total }, pendingCount] = await Promise.all([
      this.repository.listReviewRows(
        organizationId,
        {
          reviewed: query.reviewed,
          reason: query.reason,
          from: range.from,
          to: range.to,
          cameraId: query.cameraId,
        },
        limit,
        offset,
      ),
      this.repository.countPending(organizationId),
    ]);
    return { items: rows.map(toItem), total, page, limit, pendingCount };
  }

  /**
   * Revela la propuesta del sistema para un paso. La primera lectura de un
   * paso PENDIENTE fija `proposalSeenAt`; las demás (y las de un paso ya
   * revisado) devuelven lo mismo sin tocar nada.
   */
  async proposal(
    actor: TenantActor,
    passageId: string,
    organizationId?: string,
  ): Promise<ReviewProposalResult> {
    this.requireImageAccess(actor);
    const scope = this.scopeOf(actor, organizationId);
    const row = await this.repository.readProposal(scope, passageId);
    if (!row) {
      throw new NotFoundException('Identificación no encontrada');
    }
    return {
      organizationId: scope,
      proposal: {
        ...row,
        proposalSeenAt: row.proposalSeenAt
          ? row.proposalSeenAt.toISOString()
          : null,
      },
    };
  }

  /**
   * Bytes del recorte de auditoría `position` de un paso (mismos permisos que
   * revelar la propuesta: `biometrics.review` + poder ver las fotos del paso).
   * `null` (404 en el controlador) si el paso no tiene identificación en el
   * condominio, el recorte no existe, venció o está marcado para borrar; no se
   * distingue cuál. Devuelve también el condominio para la auditoría.
   */
  async shotImage(
    actor: TenantActor,
    passageId: string,
    position: number,
    organizationId?: string,
  ): Promise<{ image: MediaImage | null; organizationId: string }> {
    this.requireImageAccess(actor);
    const scope = this.scopeOf(actor, organizationId);
    const key = await this.repository.findShotKey(scope, passageId, position);
    return {
      organizationId: scope,
      image: key ? await this.media.readImage(key) : null,
    };
  }

  /**
   * Personas que se pueden confirmar, por nombre o unidad. Con menos de
   * `REVIEW_PEOPLE_SEARCH_MIN` caracteres no se consulta nada (no se lista a
   * todos). La validación final de "registrada" es la del PUT (con el modelo
   * de cada identificación).
   */
  async people(
    actor: TenantActor,
    query: ReviewPeopleQueryDto,
  ): Promise<ReviewPeopleResponse> {
    const scope = this.scopeOf(actor, query.organizationId);
    const term = (query.search ?? '').trim();
    if (term.length < REVIEW_PEOPLE_SEARCH_MIN) {
      return { items: [] };
    }
    return {
      items: await this.repository.searchConfirmablePeople(
        scope,
        term,
        query.limit ?? REVIEW_PEOPLE_DEFAULT_LIMIT,
      ),
    };
  }

  async reviewPassage(
    actor: TenantActor,
    passageId: string,
    dto: ReviewPassageDto,
    organizationId?: string,
  ): Promise<ReviewSaveResult> {
    this.requireImageAccess(actor);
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
    // Aprendizaje desde confirmaciones: DESPUÉS de guardar la decisión, en
    // segundo plano y sin lanzar nunca (no bloquea ni falla la revisión). Con
    // la misma confirmación repetida sirve para reintentar un aprendizaje
    // pendiente (es idempotente).
    if (saved.changed || dto.outcome === 'confirmed') {
      this.learning.onReviewSaved({
        organizationId: scope,
        passageId,
        reviewerId: actor.userId,
        previous: {
          outcome: saved.previous.reviewOutcome,
          confirmedUserId: saved.previous.confirmedUserId,
        },
        outcome: dto.outcome,
        confirmedUserId,
      });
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
    const blind = query.blind === true;
    const [input, latest] = await Promise.all([
      this.repository.loadMetricsInput(scope, range.from, range.to, blind),
      this.repository.findLatestConfig(scope),
    ]);
    const { thresholdSweep, ...results } = computeReviewMetrics(input.rows);
    return {
      from: range.from ? range.from.toISOString() : null,
      to: range.to ? range.to.toISOString() : null,
      blind,
      totals: {
        identifications: input.totals.identifications,
        reviewed: input.totals.reviewed,
        pending: input.totals.identifications - input.totals.reviewed,
        blindReviewed: input.totals.blindReviewed,
      },
      sweepNote: SWEEP_NOTE,
      latestConfig: latest
        ? {
            threshold: latest.threshold,
            minMargin: latest.minMargin,
            model: latest.model,
            usedAt: latest.usedAt.toISOString(),
          }
        : null,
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
   * Revelar la propuesta y decidir exigen poder ver las fotos del paso: los
   * MISMOS permisos que `GET /pedestrian-passages/:id/face` y `/snapshot`
   * (`detections.read` y `condominium.view-all`). `RequirePermissions` es un
   * "alguno de", por eso el "y" se comprueba aquí. El super-administrador los
   * tiene todos.
   */
  private requireImageAccess(actor: TenantActor): void {
    if (
      !hasActorPermission(actor, DETECTIONS_READ_PERMISSION) ||
      !hasActorPermission(actor, CONDOMINIUM_VIEW_ALL_PERMISSION)
    ) {
      throw new ForbiddenException(REVIEW_NEEDS_IMAGES_MESSAGE);
    }
  }

  /**
   * Vectores de cámara ACTIVOS de una persona del condominio (sin vector ni
   * imagen: id, fecha, calidad y paso de origen) para elegir cuál retirar.
   */
  async listCameraVectors(
    actor: TenantActor,
    userId: string,
    organizationId?: string,
  ): Promise<{ organizationId: string; items: CameraVectorSummary[] }> {
    const scope = this.scopeOf(actor, organizationId);
    return {
      organizationId: scope,
      items: await this.learning.listCameraVectors(scope, userId),
    };
  }

  /**
   * Retiro administrativo de los vectores de cámara de una persona (todos o
   * uno) en el condominio del actor. No depende de `face_identifications`: sirve
   * aunque el paso ya venciera. 404 si se pide uno y no existe/ya está de baja.
   */
  async retractCameraVectors(
    actor: TenantActor,
    userId: string,
    enrollmentId: string | null,
    organizationId?: string,
  ): Promise<{ organizationId: string; removed: number }> {
    const scope = this.scopeOf(actor, organizationId);
    const removed = await this.learning.retractCameraVectors(
      scope,
      userId,
      enrollmentId,
    );
    if (enrollmentId !== null && removed === 0) {
      throw new NotFoundException('Vector no encontrado');
    }
    return { organizationId: scope, removed };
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
