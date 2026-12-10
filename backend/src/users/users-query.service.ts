import { Injectable } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository, SelectQueryBuilder } from 'typeorm';
import { User, UserStatus, userStatusOf } from './entities/user.entity';
import {
  ListUsersQueryDto,
  type UserListStatus,
} from './dto/list-users-query.dto';
import { canSeeUserDetail } from './user-summary';
import {
  canViewWholeCondominium,
  type TenantActor,
} from '../common/tenant/tenant-actor';
import type { TenantContext } from '../common/tenant/tenant-context.types';
import { containsPattern } from '../common/utils/like-pattern.util';
import { resolvePaging } from '../common/validation/paged-query.dto';

export interface UserCounts {
  /** Todas las cuentas (= active + pending + disabled + anonymized). */
  all: number;
  active: number;
  pending: number;
  disabled: number;
  anonymized: number;
}

/** Cuentas del condominio para el resumen de Inicio (ver `countAccountsOf`). */
export interface AccountOverview {
  active: number;
  /** Invitadas que aún no activan su cuenta (`emailVerified = false`). */
  pending: number;
  /** De esas, las creadas hace más del umbral pedido. */
  pendingOlderThan: number;
  /** Creación de la pendiente más antigua entre las anteriores. */
  oldestPendingAt: Date | null;
}

/** Fila del listado para quien ve el detalle de usuarios (`users.update` o super-admin). */
export interface UserListItem {
  id: string;
  name: string;
  email: string;
  rut: string | null;
  phone: string | null;
  age: number | null;
  /** Nombre único del campo en todo el API (el de better-auth). */
  emailVerified: boolean;
  status: UserStatus;
  hasProfilePicture: boolean;
  createdAt: Date;
  updatedAt: Date;
  activationEmailSentAt: Date | null;
  activatedAt: Date | null;
  deletedAt: Date | null;
  deletedById: string | null;
  deletedBy: { id: string; name: string } | null;
  /** Titular del hogar que originó la cuenta (invitación aprobada); `null` si no la hubo. */
  invitedBy: { id: string; name: string } | null;
  anonymizedAt: Date | null;
  roles: Array<{ id: string; name: string }>;
  family: {
    id: string;
    name: string;
    unit: { id: string; identifier: string } | null;
  } | null;
  /** Solo para el super-admin: condominio de la cuenta (`null` = cuenta de plataforma). */
  organization?: { id: string; name: string } | null;
}

/** Fila para quien solo ve el directorio (sin `users.update`): nada de contacto ni estado. */
export interface UserDirectoryItem {
  id: string;
  name: string;
  family: { id: string; name: string } | null;
}

export interface UserListResult {
  items: Array<UserListItem | UserDirectoryItem>;
  total: number;
  /** Totales del alcance del actor; NO dependen de `search`, `status` ni `role`. */
  counts: UserCounts;
  page: number;
  limit: number;
  /** `detail`: filas completas; `directory`: solo { id, name, family }. */
  view: 'detail' | 'directory';
}

const STATUS_SQL: Record<Exclude<UserListStatus, 'all'>, string> = {
  active: `u."deletedAt" IS NULL AND u."emailVerified" = true`,
  pending: `u."deletedAt" IS NULL AND u."emailVerified" = false`,
  disabled: `u."deletedAt" IS NOT NULL AND u."anonymizedAt" IS NULL`,
  anonymized: `u."anonymizedAt" IS NOT NULL`,
};

/**
 * Listado paginado de usuarios (`GET /users`) con búsqueda, filtro de estado
 * y de rol en el servidor. Mismo alcance que el resto de la gestión de
 * usuarios: super-admin = toda la plataforma; con `condominium.view-all` = las
 * cuentas con membresía en su condominio; sin él = solo la propia.
 */
@Injectable()
export class UsersQueryService {
  constructor(
    @InjectRepository(User) private readonly userRepository: Repository<User>,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  async list(
    query: ListUsersQueryDto,
    actor: TenantActor,
  ): Promise<UserListResult> {
    const detail = canSeeUserDetail(actor);
    const status: UserListStatus = detail ? (query.status ?? 'all') : 'all';
    const { page, limit, offset } = resolvePaging(query);
    const pattern = containsPattern(query.search);

    const rowsQb = this.baseQuery(actor, detail).select('u.id', 'id');
    if (status !== 'all') {
      rowsQb.andWhere(STATUS_SQL[status]);
    }
    // `role` (como `status`) solo aplica a la vista de detalle: el directorio
    // (solo `users.read`) no expone roles, y filtrar por ellos sería un oráculo.
    if (detail && query.role) {
      rowsQb.andWhere(
        `EXISTS (SELECT 1 FROM "user_roles_role" ur WHERE ur."userId" = u."id" AND ur."roleId" = :roleId)`,
        { roleId: query.role },
      );
    }
    if (pattern) {
      rowsQb.andWhere(
        detail
          ? `(u."name" ILIKE :pattern OR u."email" ILIKE :pattern OR u."rut" ILIKE :pattern OR u."phone" ILIKE :pattern)`
          : `u."name" ILIKE :pattern`,
        { pattern },
      );
    }
    const total = await rowsQb.getCount();
    const idRows = await rowsQb
      .orderBy('LOWER(u.name)', 'ASC')
      .addOrderBy('u.id', 'ASC')
      .offset(offset)
      .limit(limit)
      .getRawMany<{ id: string }>();

    const [users, counts] = await Promise.all([
      this.loadInOrder(idRows.map((row) => row.id)),
      this.countByStatus(actor, detail),
    ]);
    const items = detail
      ? await this.toDetailItems(users, actor)
      : users.map(
          (user): UserDirectoryItem => ({
            id: user.id,
            name: user.name,
            family: user.family
              ? { id: user.family.id, name: user.family.name }
              : null,
          }),
        );
    return {
      items,
      total,
      counts,
      page,
      limit,
      view: detail ? 'detail' : 'directory',
    };
  }

  /** Cuentas del alcance del actor (alias `u`); con `detail` incluye las deshabilitadas. */
  private baseQuery(
    actor: TenantActor,
    detail: boolean,
  ): SelectQueryBuilder<User> {
    const qb = this.userRepository.createQueryBuilder('u');
    if (detail) {
      qb.withDeleted();
    }
    if (actor.isSuperAdmin) {
      return qb;
    }
    if (!canViewWholeCondominium(actor)) {
      return qb.andWhere('u."id" = :selfId', { selfId: actor.userId });
    }
    if (!actor.organizationId) {
      return qb.andWhere('1 = 0');
    }
    return qb.andWhere(
      `u."id" IN (SELECT m."userId" FROM member m WHERE m."organizationId" = :memberOrganizationId)`,
      { memberOrganizationId: actor.organizationId },
    );
  }

  private async countByStatus(
    actor: TenantActor,
    detail: boolean,
  ): Promise<UserCounts> {
    const row = await this.baseQuery(actor, detail)
      .select('COUNT(*)', 'all')
      .addSelect(`COUNT(*) FILTER (WHERE ${STATUS_SQL.active})`, 'active')
      .addSelect(`COUNT(*) FILTER (WHERE ${STATUS_SQL.pending})`, 'pending')
      .addSelect(`COUNT(*) FILTER (WHERE ${STATUS_SQL.disabled})`, 'disabled')
      .addSelect(
        `COUNT(*) FILTER (WHERE ${STATUS_SQL.anonymized})`,
        'anonymized',
      )
      .getRawOne<Record<keyof UserCounts, string>>();
    return {
      all: Number(row?.all ?? 0),
      active: Number(row?.active ?? 0),
      pending: Number(row?.pending ?? 0),
      disabled: Number(row?.disabled ?? 0),
      anonymized: Number(row?.anonymized ?? 0),
    };
  }

  /**
   * Cuentas del condominio (membresía) para el resumen de Inicio: vivas
   * (`active` + `pending`) y las pendientes de activar, con cuántas llevan
   * más de `pendingOlderThan` sin activarse y la fecha de la más antigua.
   * Super-admin sin condominio: toda la plataforma (como el listado).
   */
  async countAccountsOf(
    ctx: TenantContext,
    pendingOlderThan: Date,
  ): Promise<AccountOverview> {
    const qb = this.userRepository.createQueryBuilder('u').withDeleted();
    if (!ctx.isSuperAdmin) {
      if (!ctx.organizationId) {
        qb.andWhere('1 = 0');
      } else {
        qb.andWhere(
          `u."id" IN (SELECT m."userId" FROM member m WHERE m."organizationId" = :overviewOrganizationId)`,
          { overviewOrganizationId: ctx.organizationId },
        );
      }
    }
    const row = await qb
      .select(`COUNT(*) FILTER (WHERE ${STATUS_SQL.active})`, 'active')
      .addSelect(`COUNT(*) FILTER (WHERE ${STATUS_SQL.pending})`, 'pending')
      .addSelect(
        `COUNT(*) FILTER (WHERE ${STATUS_SQL.pending} AND u."createdAt" < :olderThan)`,
        'pendingOld',
      )
      .addSelect(
        `MIN(u."createdAt") FILTER (WHERE ${STATUS_SQL.pending} AND u."createdAt" < :olderThan)`,
        'oldestPending',
      )
      .setParameter('olderThan', pendingOlderThan)
      .getRawOne<{
        active: string;
        pending: string;
        pendingOld: string;
        oldestPending: Date | string | null;
      }>();
    return {
      active: Number(row?.active ?? 0),
      pending: Number(row?.pending ?? 0),
      pendingOlderThan: Number(row?.pendingOld ?? 0),
      oldestPendingAt: row?.oldestPending ? new Date(row.oldestPending) : null,
    };
  }

  private async loadInOrder(ids: string[]): Promise<User[]> {
    if (ids.length === 0) {
      return [];
    }
    const users = await this.userRepository.find({
      where: { id: In(ids) },
      relations: { roles: true, family: { unit: true } },
      withDeleted: true,
    });
    const byId = new Map(users.map((user) => [user.id, user]));
    return ids
      .map((id) => byId.get(id))
      .filter((user): user is User => user !== undefined);
  }

  private async toDetailItems(
    users: User[],
    actor: TenantActor,
  ): Promise<UserListItem[]> {
    const personNames = await this.loadNames(
      users
        .flatMap((user) => [user.deletedById, user.invitedByUserId])
        .filter((id): id is string => id !== null && id !== undefined),
    );
    const organizations = actor.isSuperAdmin
      ? await this.loadOrganizations(users.map((user) => user.id))
      : null;

    return users.map((user) => {
      const deletedByName = user.deletedById
        ? personNames.get(user.deletedById)
        : undefined;
      const item: UserListItem = {
        id: user.id,
        name: user.name,
        email: user.email,
        rut: user.rut ?? null,
        phone: user.phone ?? null,
        age: user.age ?? null,
        emailVerified: user.emailVerified,
        status: userStatusOf(user) ?? 'pending',
        hasProfilePicture: Boolean(user.profilePictureKey),
        createdAt: user.createdAt,
        updatedAt: user.updatedAt,
        activationEmailSentAt: user.activationEmailSentAt ?? null,
        activatedAt: user.activatedAt ?? null,
        deletedAt: user.deletedAt ?? null,
        deletedById: user.deletedById ?? null,
        deletedBy:
          user.deletedById && deletedByName !== undefined
            ? { id: user.deletedById, name: deletedByName }
            : null,
        invitedBy:
          user.invitedByUserId && personNames.has(user.invitedByUserId)
            ? {
                id: user.invitedByUserId,
                name: personNames.get(user.invitedByUserId) ?? '',
              }
            : null,
        anonymizedAt: user.anonymizedAt ?? null,
        roles: (user.roles ?? []).map((role) => ({
          id: role.id,
          name: role.name,
        })),
        family: user.family
          ? {
              id: user.family.id,
              name: user.family.name,
              unit: user.family.unit
                ? {
                    id: user.family.unit.id,
                    identifier: user.family.unit.identifier,
                  }
                : null,
            }
          : null,
      };
      if (organizations) {
        item.organization = organizations.get(user.id) ?? null;
      }
      return item;
    });
  }

  private async loadNames(
    ids: readonly string[],
  ): Promise<Map<string, string>> {
    const unique = [...new Set(ids)];
    const names = new Map<string, string>();
    if (unique.length === 0) {
      return names;
    }
    const rows = await this.dataSource.query<
      Array<{ id: string; name: string }>
    >(`SELECT "id", "name" FROM "user" WHERE "id" = ANY($1::uuid[])`, [unique]);
    for (const row of rows) {
      names.set(row.id, row.name);
    }
    return names;
  }

  /** Condominio (el de la membresía más antigua) de cada cuenta; las de plataforma no tienen. */
  private async loadOrganizations(
    userIds: readonly string[],
  ): Promise<Map<string, { id: string; name: string }>> {
    const result = new Map<string, { id: string; name: string }>();
    if (userIds.length === 0) {
      return result;
    }
    const rows = await this.dataSource.query<
      Array<{ userId: string; id: string; name: string }>
    >(
      `SELECT DISTINCT ON (m."userId") m."userId", o."id", o."name"
         FROM member m
         INNER JOIN organization o ON o."id" = m."organizationId"
        WHERE m."userId" = ANY($1::uuid[])
        ORDER BY m."userId", m."createdAt" ASC`,
      [userIds],
    );
    for (const row of rows) {
      result.set(row.userId, { id: row.id, name: row.name });
    }
    return result;
  }
}
