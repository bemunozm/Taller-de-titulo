import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  Brackets,
  type FindOptionsSelect,
  type FindOptionsWhere,
  Repository,
  type SelectQueryBuilder,
} from 'typeorm';
import {
  AuditAction,
  AuditLog,
  AuditModule,
} from './entities/audit-log.entity';
import { CreateAuditLogDto } from './dto/create-audit-log.dto';
import {
  type AuditEntityHistoryQueryDto,
  type AuditFilterDto,
  type AuditPeopleQueryDto,
  type QueryAuditLogsDto,
} from './dto/query-audit-logs.dto';
import {
  GATE_ENTITY_TYPES,
  MANUAL_OPEN_ENTITY_TYPE,
  SESSION_ACTIONS,
} from './audit-catalog';
import { User } from '../users/entities/user.entity';
import { containsPattern } from '../common/utils/like-pattern.util';
import { maskIp } from '../common/privacy/pii-mask';

/**
 * Quién lee la auditoría (Fase 4 · P5): el super-admin lee todo; el resto,
 * solo las filas de SU condominio. Las filas sin condominio
 * (`organizationId` null: `LOGIN_FAILED`, acciones de un super-admin) las lee
 * solo el super-admin. Reemplaza la mitigación interina de la P4 (ocultar
 * LOGIN/LOGOUT a todos los que no fueran super-admin): ahora el Administrador
 * ve los eventos de sesión de su propio condominio.
 */
export interface AuditReader {
  isSuperAdmin: boolean;
  organizationId: string | null;
}

/** Del actor se exponen solo `id`, `name` y `email` (sin RUT, teléfono ni roles completos). */
export interface AuditActorView {
  id: string;
  name: string;
  email: string;
}

/** Fila de la bitácora tal como la devuelve la API. */
export interface AuditLogView {
  id: string;
  organizationId: string | null;
  module: AuditModule;
  action: AuditAction;
  userId: string | null;
  user: AuditActorView | null;
  /** Nombres de los roles del actor (p. ej. "Administrador"); vacío si no hay actor. */
  actorRoles: string[];
  entityId: string | null;
  entityType: string | null;
  entityLabel: string | null;
  oldValue: unknown;
  newValue: unknown;
  metadata: AuditLog['metadata'] | null;
  description: string | null;
  createdAt: Date;
  /** Solo para el super administrador: el condominio de la fila (`null` = sin condominio). */
  organization?: { id: string; name: string } | null;
}

export interface AuditPage<T> {
  data: T[];
  meta: { total: number; page: number; limit: number; totalPages: number };
}

export interface AuditStats {
  /** Filas que cumplen los filtros (por defecto sin lecturas). */
  totalLogs: number;
  /** Actores distintos con actividad en esas filas. */
  people: number;
  /** Aperturas manuales del portón o la puerta registradas con éxito. */
  manualOpenings: number;
  /** Inicios de sesión fallidos; solo el super administrador (esas filas no tienen condominio): `null` para el resto. */
  failedLogins: number | null;
  actionStats: { action: AuditAction; count: number }[];
  moduleStats: { module: AuditModule; count: number }[];
  topUsers: {
    userId: string;
    name: string | null;
    email: string | null;
    count: number;
  }[];
}

/**
 * Condición de alcance del lector. `null` = no puede leer nada (sin
 * condominio). Nunca devuelve `organizationId: null` (TypeORM 0.3 descarta un
 * `null` en un `where` objeto: la consulta quedaría sin filtro).
 */
function readerScope(reader: AuditReader): FindOptionsWhere<AuditLog> | null {
  if (reader.isSuperAdmin) {
    return {};
  }
  if (!reader.organizationId) {
    return null;
  }
  return { organizationId: reader.organizationId };
}

/**
 * Metadatos de la fila: solo el super administrador ve la IP completa; para el
 * resto sale enmascarada (`190.•••.•••.12`), así la API y la pantalla dicen lo
 * mismo (la UI ya la muestra enmascarada).
 */
function metadataFor(
  metadata: AuditLog['metadata'] | null | undefined,
  reader: AuditReader,
): AuditLog['metadata'] | null {
  if (!metadata) {
    return null;
  }
  if (reader.isSuperAdmin || !metadata.ip) {
    return metadata;
  }
  return { ...metadata, ip: maskIp(metadata.ip) ?? undefined };
}

/** Columnas del registro; del actor, solo id, nombre y correo (sin relaciones eager). */
const AUDIT_LOG_SELECT: FindOptionsSelect<AuditLog> = {
  id: true,
  module: true,
  action: true,
  userId: true,
  organizationId: true,
  entityId: true,
  entityType: true,
  entityLabel: true,
  oldValue: true,
  newValue: true,
  metadata: true,
  description: true,
  createdAt: true,
  user: { id: true, name: true, email: true },
};

const AUDIT_LOG_COLUMNS = [
  'audit.id',
  'audit.module',
  'audit.action',
  'audit.userId',
  'audit.organizationId',
  'audit.entityId',
  'audit.entityType',
  'audit.entityLabel',
  'audit.oldValue',
  'audit.newValue',
  'audit.metadata',
  'audit.description',
  'audit.createdAt',
  'actor.id',
  'actor.name',
  'actor.email',
];

/** Tope de la lista de personas del filtro. */
const PEOPLE_LIMIT = 200;
/** Tope de filas en los rankings de las estadísticas. */
const RANKING_LIMIT = 10;

/** `type` (`vehicular`/`pedestrian`) que guarda `newValue` de una apertura manual. */
function manualOpenTypeOf(newValue: unknown): string | null {
  if (typeof newValue !== 'object' || newValue === null) {
    return null;
  }
  const type = (newValue as Record<string, unknown>).type;
  return typeof type === 'string' ? type : null;
}

interface QueryOptions {
  /** Une al actor (necesario para la búsqueda por nombre o correo y para los listados). */
  joinActor: boolean;
}

@Injectable()
export class AuditService {
  constructor(
    @InjectRepository(AuditLog)
    private auditLogRepository: Repository<AuditLog>,
  ) {}

  /**
   * Crea un registro de auditoría
   */
  async log(createAuditLogDto: CreateAuditLogDto): Promise<AuditLog> {
    const auditLog = this.auditLogRepository.create(createAuditLogDto);
    return this.auditLogRepository.save(auditLog);
  }

  /**
   * Consulta base de la bitácora: alcance del lector + todos los filtros.
   * `null` = el lector no puede leer nada. Compartida por la lista y por las
   * estadísticas, para que ambas describan las mismas filas.
   */
  private filteredQuery(
    filters: AuditFilterDto,
    reader: AuditReader,
    options: QueryOptions,
  ): SelectQueryBuilder<AuditLog> | null {
    const scope = readerScope(reader);
    if (!scope) {
      return null;
    }
    const qb = this.auditLogRepository.createQueryBuilder('audit');
    const search = containsPattern(filters.search);
    if (options.joinActor || search) {
      // Con la cuenta deshabilitada o anonimizada el actor sigue visible.
      qb.withDeleted().leftJoin('audit.user', 'actor');
    }

    // El alcance va primero y no se puede pisar: un filtro nunca lo amplía.
    if (!reader.isSuperAdmin && reader.organizationId) {
      qb.where('audit.organizationId = :scopeOrganizationId', {
        scopeOrganizationId: reader.organizationId,
      });
    } else if (filters.organizationId) {
      qb.where('audit.organizationId = :filterOrganizationId', {
        filterOrganizationId: filters.organizationId,
      });
    } else {
      qb.where('1 = 1');
    }

    if (filters.module) {
      qb.andWhere('audit.module = :module', { module: filters.module });
    }
    if (filters.action) {
      qb.andWhere('audit.action = :action', { action: filters.action });
    }
    if (filters.userId) {
      qb.andWhere('audit.userId = :userId', { userId: filters.userId });
    }
    if (filters.entityType) {
      qb.andWhere('audit.entityType = :entityType', {
        entityType: filters.entityType,
      });
    }
    if (filters.entityId) {
      qb.andWhere('audit.entityId = :entityId', { entityId: filters.entityId });
    }
    if (filters.startDate) {
      qb.andWhere('audit.createdAt >= :startDate', {
        startDate: new Date(filters.startDate),
      });
    }
    if (filters.endDate) {
      qb.andWhere('audit.createdAt <= :endDate', {
        endDate: new Date(filters.endDate),
      });
    }

    // Las lecturas se excluyen salvo que se pidan o se filtre por esa acción.
    if (filters.includeReads !== true && filters.action !== AuditAction.READ) {
      qb.andWhere('audit.action <> :readAction', {
        readAction: AuditAction.READ,
      });
    }
    this.applyKind(qb, filters.kind ?? 'all');

    if (search) {
      qb.andWhere(
        new Brackets((brackets) => {
          brackets
            .where("audit.description ILIKE :search ESCAPE '\\'")
            .orWhere("audit.entityLabel ILIKE :search ESCAPE '\\'")
            .orWhere("actor.name ILIKE :search ESCAPE '\\'")
            .orWhere("actor.email ILIKE :search ESCAPE '\\'");
        }),
        { search },
      );
    }
    return qb;
  }

  /** Agrupación `kind` (ver `audit-catalog.ts`). `all` no filtra. */
  private applyKind(qb: SelectQueryBuilder<AuditLog>, kind: string): void {
    const gate = { gateTypes: GATE_ENTITY_TYPES };
    const sessions = { sessionActions: SESSION_ACTIONS };
    switch (kind) {
      case 'gate':
        qb.andWhere('audit.entityType IN (:...gateTypes)', gate);
        break;
      case 'sessions':
        qb.andWhere('audit.action IN (:...sessionActions)', sessions);
        break;
      case 'privacy':
        qb.andWhere('audit.module = :privacyModule', {
          privacyModule: AuditModule.PRIVACY,
        });
        break;
      case 'changes':
        qb.andWhere(
          '(audit.entityType IS NULL OR audit.entityType NOT IN (:...gateTypes))',
          gate,
        )
          .andWhere('audit.action NOT IN (:...sessionActions)', sessions)
          .andWhere('audit.module <> :privacyModule', {
            privacyModule: AuditModule.PRIVACY,
          })
          .andWhere('audit.action <> :changesReadAction', {
            changesReadAction: AuditAction.READ,
          });
        break;
      default:
        break;
    }
  }

  /**
   * Obtiene logs de auditoría con filtros y paginación, dentro del alcance
   * del lector.
   */
  async findAll(
    query: QueryAuditLogsDto,
    reader: AuditReader,
  ): Promise<AuditPage<AuditLogView>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    const qb = this.filteredQuery(query, reader, { joinActor: true });
    if (!qb) {
      return { data: [], meta: { total: 0, page, limit, totalPages: 0 } };
    }

    const [rows, total] = await qb
      .select(AUDIT_LOG_COLUMNS)
      .orderBy('audit.createdAt', 'DESC')
      .addOrderBy('audit.id', 'DESC')
      // offset/limit (no skip/take): el único join es a un actor (muchos a uno),
      // así no duplica filas y se evita la subconsulta DISTINCT de TypeORM.
      .offset((page - 1) * limit)
      .limit(limit)
      .getManyAndCount();

    return {
      data: await this.toViews(rows, reader),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  /**
   * Obtiene un log específico por ID. Fuera del alcance del lector responde
   * como inexistente (`null`).
   */
  async findOne(id: string, reader: AuditReader): Promise<AuditLogView | null> {
    const scope = readerScope(reader);
    if (!scope) {
      return null;
    }
    const row = await this.auditLogRepository.findOne({
      select: AUDIT_LOG_SELECT,
      relations: { user: true },
      loadEagerRelations: false,
      withDeleted: true,
      where: { id, ...scope },
    });
    if (!row) {
      return null;
    }
    const [view] = await this.toViews([row], reader);
    return view;
  }

  /**
   * Historial de una entidad, dentro del alcance del lector: más recientes
   * primero y paginado (tope `AUDIT_ENTITY_HISTORY_MAX_PAGE_SIZE` por página).
   */
  async getEntityHistory(
    entityType: string,
    entityId: string,
    reader: AuditReader,
    query: AuditEntityHistoryQueryDto = {},
  ): Promise<AuditPage<AuditLogView>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const scope = readerScope(reader);
    if (!scope) {
      return { data: [], meta: { total: 0, page, limit, totalPages: 0 } };
    }
    const [rows, total] = await this.auditLogRepository.findAndCount({
      select: AUDIT_LOG_SELECT,
      relations: { user: true },
      loadEagerRelations: false,
      withDeleted: true,
      where: { entityType, entityId, ...scope },
      order: { createdAt: 'DESC', id: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    });
    return {
      data: await this.toViews(rows, reader),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  /**
   * Estadísticas de la bitácora con LOS MISMOS filtros que la lista
   * (`filteredQuery`), dentro del alcance del lector.
   */
  async getStats(
    filters: AuditFilterDto,
    reader: AuditReader,
  ): Promise<AuditStats> {
    const empty: AuditStats = {
      totalLogs: 0,
      people: 0,
      manualOpenings: 0,
      failedLogins: reader.isSuperAdmin ? 0 : null,
      actionStats: [],
      moduleStats: [],
      topUsers: [],
    };
    if (!readerScope(reader)) {
      return empty;
    }
    // Cada consulta parte de una base nueva: un QueryBuilder se muta al usarlo.
    const need = (joinActor = false): SelectQueryBuilder<AuditLog> => {
      const qb = this.filteredQuery(filters, reader, { joinActor });
      if (!qb) {
        throw new Error('El alcance del lector cambió durante la consulta');
      }
      return qb;
    };

    const [
      totalLogs,
      people,
      manualOpenings,
      failedLogins,
      actionStats,
      moduleStats,
      topUsers,
    ] = await Promise.all([
      need().getCount(),

      need()
        .select('COUNT(DISTINCT audit.userId)', 'count')
        .andWhere('audit.userId IS NOT NULL')
        .getRawOne<{ count: string }>(),

      // Aperturas manuales con éxito (un intento fallido guarda statusCode >= 400).
      need()
        .andWhere('audit.entityType = :manualOpen', {
          manualOpen: MANUAL_OPEN_ENTITY_TYPE,
        })
        .andWhere(
          "(audit.metadata->>'statusCode' IS NULL OR (audit.metadata->>'statusCode')::int < 400)",
        )
        .getCount(),

      // Esas filas no tienen condominio: solo el super-admin las puede contar.
      reader.isSuperAdmin
        ? need()
            .andWhere('audit.action = :failedLogin', {
              failedLogin: AuditAction.LOGIN_FAILED,
            })
            .getCount()
        : Promise.resolve(null),

      need()
        .select('audit.action', 'action')
        .addSelect('COUNT(*)', 'count')
        .groupBy('audit.action')
        .orderBy('count', 'DESC')
        .limit(RANKING_LIMIT)
        .getRawMany<{ action: AuditAction; count: string }>(),

      need()
        .select('audit.module', 'module')
        .addSelect('COUNT(*)', 'count')
        .groupBy('audit.module')
        .orderBy('count', 'DESC')
        .getRawMany<{ module: AuditModule; count: string }>(),

      // Del actor, solo id, nombre y correo.
      need(true)
        .select('audit.userId', 'userId')
        .addSelect('actor.name', 'name')
        .addSelect('actor.email', 'email')
        .addSelect('COUNT(*)', 'count')
        .andWhere('audit.userId IS NOT NULL')
        .groupBy('audit.userId')
        .addGroupBy('actor.id')
        .orderBy('count', 'DESC')
        .limit(RANKING_LIMIT)
        .getRawMany<{
          userId: string;
          name: string | null;
          email: string | null;
          count: string;
        }>(),
    ]);

    return {
      totalLogs,
      people: Number(people?.count ?? 0),
      manualOpenings,
      failedLogins,
      actionStats: actionStats.map((row) => ({
        action: row.action,
        count: Number(row.count),
      })),
      moduleStats: moduleStats.map((row) => ({
        module: row.module,
        count: Number(row.count),
      })),
      topUsers: topUsers.map((row) => ({
        userId: row.userId,
        name: row.name,
        email: row.email,
        count: Number(row.count),
      })),
    };
  }

  /**
   * Personas (actores) con actividad en el rango, dentro del alcance del
   * lector, para el filtro "Persona". Excluye las lecturas, como la lista por
   * defecto. Tope `PEOPLE_LIMIT`.
   */
  async getPeople(
    query: AuditPeopleQueryDto,
    reader: AuditReader,
  ): Promise<{ id: string; name: string }[]> {
    const qb = this.filteredQuery(
      {
        startDate: query.startDate,
        endDate: query.endDate,
        organizationId: query.organizationId,
        includeReads: false,
        kind: 'all',
      },
      reader,
      { joinActor: true },
    );
    if (!qb) {
      return [];
    }
    const rows = await qb
      .select('actor.id', 'id')
      .addSelect('actor.name', 'name')
      .andWhere('audit.userId IS NOT NULL')
      .andWhere('actor.id IS NOT NULL')
      .groupBy('actor.id')
      .addGroupBy('actor.name')
      .orderBy('actor.name', 'ASC')
      .addOrderBy('actor.id', 'ASC')
      .limit(PEOPLE_LIMIT)
      .getRawMany<{ id: string; name: string }>();
    return rows.map((row) => ({ id: row.id, name: row.name }));
  }

  /**
   * Últimas `limit` filas del grupo `changes` (lo que alguien modificó: sin
   * lecturas, sesiones, aperturas ni privacidad), dentro del alcance del
   * lector. Sin conteo total ni paginación: la usa el resumen de Inicio, que se
   * consulta cada 30 s. Mismas filas y mismo enmascarado que `findAll`.
   */
  async findRecentChanges(
    limit: number,
    reader: AuditReader,
  ): Promise<AuditLogView[]> {
    const qb = this.filteredQuery({ kind: 'changes' }, reader, {
      joinActor: true,
    });
    if (!qb) {
      return [];
    }
    const rows = await qb
      .select(AUDIT_LOG_COLUMNS)
      .orderBy('audit.createdAt', 'DESC')
      .addOrderBy('audit.id', 'DESC')
      .limit(limit)
      .getMany();
    return this.toViews(rows, reader);
  }

  /** Aperturas manuales con éxito (misma regla que `getStats.manualOpenings`), null sin alcance. */
  private manualOpeningsQuery(
    reader: AuditReader,
    joinActor: boolean,
  ): SelectQueryBuilder<AuditLog> | null {
    const qb = this.filteredQuery({}, reader, { joinActor });
    return (
      qb
        ?.andWhere('audit.entityType = :manualOpenType', {
          manualOpenType: MANUAL_OPEN_ENTITY_TYPE,
        })
        .andWhere(
          "(audit.metadata->>'statusCode' IS NULL OR (audit.metadata->>'statusCode')::int < 400)",
        ) ?? null
    );
  }

  /** Cuántas aperturas manuales hubo desde `since` y cuándo fue la última. */
  async manualOpeningsSince(
    since: Date,
    reader: AuditReader,
  ): Promise<{ count: number; lastAt: Date | null }> {
    const qb = this.manualOpeningsQuery(reader, false);
    if (!qb) {
      return { count: 0, lastAt: null };
    }
    const row = await qb
      .andWhere('audit.createdAt >= :manualOpenSince', {
        manualOpenSince: since,
      })
      .select('COUNT(*)', 'count')
      .addSelect('MAX(audit.createdAt)', 'lastAt')
      .getRawOne<{ count: string; lastAt: Date | string | null }>();
    return {
      count: Number(row?.count ?? 0),
      lastAt: row?.lastAt ? new Date(row.lastAt) : null,
    };
  }

  /** La apertura manual más reciente (desde `since`, si se indica): cuándo, quién (nombre) y qué acceso (`vehicular`/`pedestrian`). */
  async lastManualOpening(
    reader: AuditReader,
    since?: Date,
  ): Promise<{ at: Date; by: string | null; type: string | null } | null> {
    const qb = this.manualOpeningsQuery(reader, true);
    if (!qb) {
      return null;
    }
    if (since) {
      qb.andWhere('audit.createdAt >= :lastOpenSince', {
        lastOpenSince: since,
      });
    }
    const row = await qb
      .select(['audit.id', 'audit.createdAt', 'audit.newValue', 'actor.name'])
      .orderBy('audit.createdAt', 'DESC')
      .addOrderBy('audit.id', 'DESC')
      .limit(1)
      .getOne();
    if (!row) {
      return null;
    }
    return {
      at: row.createdAt,
      by: row.user?.name ?? null,
      type: manualOpenTypeOf(row.newValue),
    };
  }

  /**
   * Aperturas manuales hechas por `userIds` desde `since` (las más nuevas
   * primero). Solo id, quién, cuándo y qué acceso: sin IP ni metadatos.
   */
  async recentManualOpeningsBy(
    userIds: readonly string[],
    since: Date,
    limit: number,
    reader: AuditReader,
  ): Promise<
    Array<{ id: string; userId: string; at: Date; type: string | null }>
  > {
    const qb = this.manualOpeningsQuery(reader, false);
    if (!qb || userIds.length === 0) {
      return [];
    }
    const rows = await qb
      .andWhere('audit.userId IN (:...manualOpenUserIds)', {
        manualOpenUserIds: [...userIds],
      })
      .andWhere('audit.createdAt >= :manualOpenSince', {
        manualOpenSince: since,
      })
      .select(['audit.id', 'audit.userId', 'audit.createdAt', 'audit.newValue'])
      .orderBy('audit.createdAt', 'DESC')
      .addOrderBy('audit.id', 'DESC')
      .limit(limit)
      .getMany();
    return rows.map((row) => ({
      id: row.id,
      userId: row.userId,
      at: row.createdAt,
      type: manualOpenTypeOf(row.newValue),
    }));
  }

  /**
   * Filas de la API: agrega los roles del actor y, para el super
   * administrador, el condominio de cada fila. Dos consultas por página (no
   * una por fila).
   */
  private async toViews(
    rows: AuditLog[],
    reader: AuditReader,
  ): Promise<AuditLogView[]> {
    const rolesByUser = await this.rolesOf(rows.map((row) => row.userId));
    const organizations = reader.isSuperAdmin
      ? await this.organizationsOf(rows.map((row) => row.organizationId))
      : null;

    return rows.map((row) => {
      const view: AuditLogView = {
        id: row.id,
        organizationId: row.organizationId ?? null,
        module: row.module,
        action: row.action,
        userId: row.userId ?? null,
        user: row.user
          ? { id: row.user.id, name: row.user.name, email: row.user.email }
          : null,
        actorRoles: row.userId ? (rolesByUser.get(row.userId) ?? []) : [],
        entityId: row.entityId ?? null,
        entityType: row.entityType ?? null,
        entityLabel: row.entityLabel ?? null,
        oldValue: row.oldValue ?? null,
        newValue: row.newValue ?? null,
        metadata: metadataFor(row.metadata, reader),
        description: row.description ?? null,
        createdAt: row.createdAt,
      };
      if (organizations) {
        view.organization = row.organizationId
          ? (organizations.get(row.organizationId) ?? null)
          : null;
      }
      return view;
    });
  }

  /** Nombres de rol por usuario (cuentas deshabilitadas incluidas). */
  private async rolesOf(
    userIds: readonly (string | null | undefined)[],
  ): Promise<Map<string, string[]>> {
    const ids = [...new Set(userIds.filter((id): id is string => !!id))];
    const result = new Map<string, string[]>();
    if (ids.length === 0) {
      return result;
    }
    const users = await this.auditLogRepository.manager
      .getRepository(User)
      .createQueryBuilder('user')
      .withDeleted()
      .select(['user.id', 'role.name'])
      .leftJoin('user.roles', 'role')
      .where('user.id IN (:...ids)', { ids })
      .getMany();
    for (const user of users) {
      result.set(
        user.id,
        (user.roles ?? []).map((role) => role.name),
      );
    }
    return result;
  }

  /** `{ id, name }` de los condominios de las filas (tabla `organization` de better-auth). */
  private async organizationsOf(
    organizationIds: readonly (string | null | undefined)[],
  ): Promise<Map<string, { id: string; name: string }>> {
    const ids = [
      ...new Set(organizationIds.filter((id): id is string => !!id)),
    ];
    const result = new Map<string, { id: string; name: string }>();
    if (ids.length === 0) {
      return result;
    }
    const rows: { id: string; name: string }[] =
      await this.auditLogRepository.query(
        'SELECT id, name FROM organization WHERE id = ANY($1::uuid[])',
        [ids],
      );
    for (const row of rows) {
      result.set(row.id, { id: row.id, name: row.name });
    }
    return result;
  }

  // Fase 4 · P7.R: la retención de `audit_logs` (antes `cleanup(90)`, sin
  // cron ni caller) la hace `RetentionService` (privacy/), por lotes y con
  // `RETENTION_AUDIT_DAYS` (365 por defecto).
}
