import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { isUUID } from 'class-validator';
import { In, Repository } from 'typeorm';
import { AuditAction, AuditLog } from '../audit/entities/audit-log.entity';
import type { TenantActor } from '../common/tenant/tenant-actor';
import { Visit } from './entities/visit.entity';

/** Máximo de registros que devuelve `GET /visits/my-recent-checks`. */
export const RECENT_CHECKS_LIMIT = 20;

/** Ventana de "recientes": las últimas 12 horas. */
export const RECENT_CHECKS_WINDOW_MS = 12 * 60 * 60 * 1000;

export interface RecentCheck {
  /** Id del registro de auditoría (estable, sirve de `key` en listas). */
  id: string;
  visitId: string;
  visitorName: string;
  kind: 'check-in' | 'check-out';
  /** ISO 8601. */
  at: string;
}

export interface RecentChecksResponse {
  items: RecentCheck[];
}

const KIND_BY_ACTION: Readonly<
  Partial<Record<AuditAction, RecentCheck['kind']>>
> = {
  [AuditAction.VISIT_CHECK_IN]: 'check-in',
  [AuditAction.VISIT_CHECK_OUT]: 'check-out',
};

/**
 * Últimos registros de entrada y salida del usuario autenticado (el "deshacer
 * mental" del escáner del conserje).
 *
 * La visita no guarda quién registró la entrada o la salida: la única fuente
 * es `audit_logs`. `AuditInterceptor` guarda el fallo y el éxito con la MISMA
 * acción y los distingue por `metadata.statusCode` (2xx = éxito), así que se
 * filtra por ese campo. Del registro solo se usan el id, la acción, la fecha
 * y la visita (`entityId`): nada más del log sale de aquí (ni IP, ni agente
 * de usuario, ni `newValue`). El nombre del visitante se lee de la visita,
 * acotada al condominio del actor.
 */
@Injectable()
export class VisitRecentChecksService {
  constructor(
    @InjectRepository(AuditLog)
    private readonly auditLogs: Repository<AuditLog>,
    @InjectRepository(Visit)
    private readonly visits: Repository<Visit>,
  ) {}

  async listForActor(
    actor: TenantActor,
    now: Date = new Date(),
  ): Promise<RecentChecksResponse> {
    // Sin condominio (p. ej. un super-admin de plataforma) no hay portería
    // que mostrar: fail-closed.
    if (!actor.organizationId) {
      return { items: [] };
    }

    const since = new Date(now.getTime() - RECENT_CHECKS_WINDOW_MS);
    const logs = await this.auditLogs
      .createQueryBuilder('log')
      .select(['log.id', 'log.action', 'log.entityId', 'log.createdAt'])
      .where('log.userId = :userId', { userId: actor.userId })
      .andWhere('log.organizationId = :organizationId', {
        organizationId: actor.organizationId,
      })
      .andWhere('log.action IN (:...actions)', {
        actions: Object.keys(KIND_BY_ACTION),
      })
      .andWhere('log.createdAt >= :since', { since })
      .andWhere(
        "(log.metadata ->> 'statusCode') ~ '^[0-9]+$' AND (log.metadata ->> 'statusCode')::int BETWEEN 200 AND 299",
      )
      .orderBy('log.createdAt', 'DESC')
      .addOrderBy('log.id', 'DESC')
      .limit(RECENT_CHECKS_LIMIT)
      .getMany();

    const visitIds = [
      ...new Set(
        logs
          .map((log) => log.entityId)
          .filter((id): id is string => typeof id === 'string' && isUUID(id)),
      ),
    ];
    if (visitIds.length === 0) {
      return { items: [] };
    }

    const visits = await this.visits.find({
      select: { id: true, visitorName: true },
      where: { id: In(visitIds), organizationId: actor.organizationId },
      withDeleted: true,
    });
    const nameById = new Map(
      visits.map((visit) => [visit.id, visit.visitorName]),
    );

    const items: RecentCheck[] = [];
    for (const log of logs) {
      const kind = KIND_BY_ACTION[log.action];
      const visitorName = nameById.get(log.entityId);
      if (!kind || visitorName === undefined) {
        continue;
      }
      items.push({
        id: log.id,
        visitId: log.entityId,
        visitorName,
        kind,
        at: log.createdAt.toISOString(),
      });
    }
    return { items };
  }
}
