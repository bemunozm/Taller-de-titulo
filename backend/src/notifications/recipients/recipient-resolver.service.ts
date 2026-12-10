import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { resolveOrganizationIdForUser } from '../../common/tenant/tenant-context.util';
import {
  RULE_PERMISSIONS,
  type RecipientRule,
} from '../catalog/notification-catalog';

/**
 * Puntos de anclaje con los que el emisor concreta las reglas de
 * destinatarios del catálogo. Todo lo que no se indica simplemente no aporta
 * destinatarios (una regla sin su anclaje no resuelve a nadie).
 */
export interface RecipientContext {
  /**
   * Condominio del hecho. Si falta, se deriva del anclaje (`hostId` o el
   * primero de `userIds`); sin condominio no se resuelve a nadie, salvo la
   * regla `super-admin` (la plataforma no tiene condominio).
   */
  organizationId?: string | null;
  /** Quien registró la visita (reglas `host` y `host-family`). */
  hostId?: string | null;
  /** Familia (regla `family`). */
  familyId?: string | null;
  /** Personas indicadas por el emisor (regla `explicit`). */
  userIds?: readonly string[];
  /** Personas que NO deben recibirlo (p. ej. quien hizo el cambio). */
  excludeUserIds?: readonly string[];
}

interface IdRow {
  id: string;
}

/** Solo usuarios ACTIVOS (`deletedAt` nulo) que son miembros del condominio. */
const ACTIVE_MEMBER_JOIN = `
  FROM "user" u
  INNER JOIN member m ON m."userId" = u.id AND m."organizationId" = $1
  WHERE u."deletedAt" IS NULL`;

/**
 * Resuelve las reglas declarativas de destinatarios del catálogo
 * (`RecipientRule`) a usuarios concretos.
 *
 * Reglas de oro:
 *  - Por PERMISO, nunca por nombre de rol.
 *  - Nunca cruza condominios: toda consulta exige membresía (`member`) en el
 *    condominio del hecho y cuenta activa. Sin condominio no se envía (salvo
 *    el super administrador, que no tiene condominio).
 *  - Fail-closed: un error de BD se propaga al llamador (la tubería lo
 *    registra y no avisa a nadie) en vez de ampliar el alcance.
 */
@Injectable()
export class RecipientResolver {
  private readonly logger = new Logger(RecipientResolver.name);

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /** Ids de los destinatarios (sin repetir) de las reglas, ya sin los excluidos. */
  async resolve(
    rules: readonly RecipientRule[],
    context: RecipientContext,
  ): Promise<{ organizationId: string | null; userIds: string[] }> {
    const organizationId = await this.organizationOf(context);
    const found = new Set<string>();

    for (const rule of rules) {
      const ids = await this.resolveRule(rule, context, organizationId);
      for (const id of ids) {
        found.add(id);
      }
    }
    for (const excluded of context.excludeUserIds ?? []) {
      found.delete(excluded);
    }
    return { organizationId, userIds: [...found] };
  }

  /** Condominio del hecho: el indicado, o el del anclaje (membresía más antigua). */
  private async organizationOf(
    context: RecipientContext,
  ): Promise<string | null> {
    if (context.organizationId) {
      return context.organizationId;
    }
    const anchor = context.hostId ?? context.userIds?.[0] ?? null;
    return anchor
      ? resolveOrganizationIdForUser(anchor, this.dataSource)
      : null;
  }

  private async resolveRule(
    rule: RecipientRule,
    context: RecipientContext,
    organizationId: string | null,
  ): Promise<string[]> {
    if (rule === 'super-admin') {
      return this.usersWithPermission(RULE_PERMISSIONS['super-admin'], null);
    }
    if (!organizationId) {
      this.logger.warn(
        `Regla de destinatarios "${rule}" sin condominio: no se avisa a nadie (fail-closed)`,
      );
      return [];
    }
    switch (rule) {
      case 'gate-staff':
      case 'administration':
      case 'user-managers':
        return this.usersWithPermission(RULE_PERMISSIONS[rule], organizationId);
      case 'host':
        return context.hostId
          ? this.activeMembers([context.hostId], organizationId)
          : [];
      case 'host-family':
        return context.hostId
          ? this.familyOfUser(context.hostId, organizationId)
          : [];
      case 'family':
        return context.familyId
          ? this.familyMembers(context.familyId, organizationId)
          : [];
      case 'explicit':
        return this.activeMembers(context.userIds ?? [], organizationId);
    }
  }

  /**
   * Usuarios activos con el permiso. Con `organizationId`, solo los de ese
   * condominio; con `null` (super administrador), sin condominio.
   */
  private async usersWithPermission(
    permission: string | undefined,
    organizationId: string | null,
  ): Promise<string[]> {
    if (!permission) {
      return [];
    }
    const rows = organizationId
      ? await this.dataSource.query<IdRow[]>(
          `SELECT DISTINCT u.id
             ${ACTIVE_MEMBER_JOIN}
              AND EXISTS (
                SELECT 1
                  FROM user_roles_role ur
                  INNER JOIN role r ON r.id = ur."roleId" AND r."deletedAt" IS NULL
                  INNER JOIN role_permissions_permission rp ON rp."roleId" = r.id
                  INNER JOIN permission p ON p.id = rp."permissionId"
                 WHERE ur."userId" = u.id AND p.name = $2
              )`,
          [organizationId, permission],
        )
      : await this.dataSource.query<IdRow[]>(
          `SELECT DISTINCT u.id
             FROM "user" u
            WHERE u."deletedAt" IS NULL
              AND EXISTS (
                SELECT 1
                  FROM user_roles_role ur
                  INNER JOIN role r ON r.id = ur."roleId" AND r."deletedAt" IS NULL
                  INNER JOIN role_permissions_permission rp ON rp."roleId" = r.id
                  INNER JOIN permission p ON p.id = rp."permissionId"
                 WHERE ur."userId" = u.id AND p.name = $1
              )`,
          [permission],
        );
    return rows.map((row) => row.id);
  }

  /** De `userIds`, los activos y miembros del condominio. */
  private async activeMembers(
    userIds: readonly string[],
    organizationId: string,
  ): Promise<string[]> {
    if (userIds.length === 0) {
      return [];
    }
    const rows = await this.dataSource.query<IdRow[]>(
      `SELECT u.id ${ACTIVE_MEMBER_JOIN} AND u.id = ANY($2::uuid[])`,
      [organizationId, [...new Set(userIds)]],
    );
    return rows.map((row) => row.id);
  }

  /** El usuario y los miembros activos de su familia (mismo condominio). */
  private async familyOfUser(
    userId: string,
    organizationId: string,
  ): Promise<string[]> {
    const rows = await this.dataSource.query<IdRow[]>(
      `SELECT u.id ${ACTIVE_MEMBER_JOIN}
          AND (
            u.id = $2
            OR (
              u."familyId" IS NOT NULL
              AND u."familyId" = (SELECT "familyId" FROM "user" WHERE id = $2)
            )
          )`,
      [organizationId, userId],
    );
    return rows.map((row) => row.id);
  }

  private async familyMembers(
    familyId: string,
    organizationId: string,
  ): Promise<string[]> {
    const rows = await this.dataSource.query<IdRow[]>(
      `SELECT u.id ${ACTIVE_MEMBER_JOIN} AND u."familyId" = $2`,
      [organizationId, familyId],
    );
    return rows.map((row) => row.id);
  }
}
