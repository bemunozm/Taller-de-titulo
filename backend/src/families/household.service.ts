import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import type { TenantActor } from '../common/tenant/tenant-actor';
import { isActiveMemberOfOrganization } from '../common/tenant/tenant-context.util';
import { parseFamilyMaxMembers } from '../config/env.validation';
import { rowsOf } from '../privacy/sql-rows';
import { UsersService } from '../users/users.service';
import { Family } from './entities/family.entity';
import {
  HouseholdInvitationStatus,
  PURGED_INVITATION_LABEL,
} from './entities/household-invitation.entity';
import { countHouseholdOccupancy, occupiedSlots } from './household-capacity';
import { setFamilyHead } from './family-head';

/** Permiso que, junto con ser titular, habilita pedir sumar a la propia familia. */
export const INVITE_OWN_MEMBER_PERMISSION = 'families.invite-own-member';

/** Cuántas solicitudes (las más recientes) ve el titular en `GET /families/mine`. */
const MAX_INVITATIONS_LISTED = 50;

export type HouseholdMemberStatus = 'active' | 'pending' | 'disabled';

export interface HouseholdMemberView {
  id: string;
  name: string;
  /**
   * El titular ve el correo de las cuentas pendientes de activación y cada
   * persona ve el suyo; el resto, `null`.
   */
  email: string | null;
  status: HouseholdMemberStatus;
  isHead: boolean;
}

/** Solicitud tal como la ve el titular. */
export interface HouseholdInvitationOwnView {
  id: string;
  name: string;
  email: string;
  status: HouseholdInvitationStatus;
  createdAt: Date;
  decidedAt: Date | null;
  rejectionReason: string | null;
}

/** `GET /families/mine`. */
export interface MyFamilyView {
  id: string;
  name: string;
  unit: {
    id: string;
    identifier: string;
    type: string | null;
    number: string | null;
  } | null;
  headUserId: string | null;
  canInvite: boolean;
  maxMembers: number;
  /** Miembros vigentes + solicitudes pendientes: lo que cuenta contra `maxMembers`. */
  currentMembers: number;
  /** Solicitudes `pending` del hogar. */
  pendingInvitations: number;
  /** Solo el titular las ve; el resto recibe `[]`. */
  invitations: HouseholdInvitationOwnView[];
  /** Los deshabilitados solo los ve el titular. */
  members: HouseholdMemberView[];
}

export const NOT_HOUSEHOLD_HEAD_MESSAGE =
  'Solo el titular del hogar puede hacer esto';

/** Familia y titular de la sesión, ya verificados. */
export interface HouseholdHead {
  family: Family;
  head: { id: string; name: string };
}

/**
 * Hogar del residente: leer su propia familia y, si es el titular, reenviar la
 * activación a sus familiares. También el cambio de titular que hace la
 * administración. Las solicitudes de invitación viven en
 * `HouseholdInvitationsService`. Todo se acota a la familia y al condominio de
 * la SESIÓN: ningún método recibe un id de familia u organización del cliente
 * (salvo `setHead`, de administración, que pasa por el alcance del actor).
 */
@Injectable()
export class HouseholdService {
  constructor(
    @InjectRepository(Family)
    private readonly familyRepository: Repository<Family>,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly usersService: UsersService,
    private readonly configService: ConfigService,
  ) {}

  /** Tope de miembros por familia (`FAMILY_MAX_MEMBERS`, default 10). */
  maxMembers(): number {
    return parseFamilyMaxMembers(
      this.configService.get<string>('FAMILY_MAX_MEMBERS'),
    );
  }

  /** `GET /families/mine`. 404 si el usuario no tiene familia (o no es de su condominio). */
  async getMine(actor: TenantActor): Promise<MyFamilyView> {
    const family = await this.findActorFamily(actor);
    if (!family) {
      throw new NotFoundException('No perteneces a ninguna familia');
    }
    const isHead = family.headUserId === actor.userId;
    const canInvite =
      isHead && actor.permissionNames.has(INVITE_OWN_MEMBER_PERMISSION);
    const rows = rowsOf(
      await this.dataSource.query(
        `SELECT "id", "name", "email", "emailVerified", "deletedAt"
           FROM "user"
          WHERE "familyId" = $1 AND "anonymizedAt" IS NULL
          ORDER BY LOWER("name") ASC, "id" ASC`,
        [family.id],
      ),
    );
    const members = rows.flatMap((row): HouseholdMemberView[] => {
      if (typeof row.id !== 'string' || typeof row.name !== 'string') {
        return [];
      }
      const status = memberStatusOf(row);
      // Los deshabilitados solo los ve el titular.
      if (status === 'disabled' && !isHead) {
        return [];
      }
      // El correo: el de cada persona sobre sí misma y, al titular, el de las
      // cuentas aún pendientes de activación (para reenviarles el enlace).
      const showEmail =
        row.id === actor.userId || (isHead && status === 'pending');
      return [
        {
          id: row.id,
          name: row.name,
          email: showEmail && typeof row.email === 'string' ? row.email : null,
          status,
          isHead: row.id === family.headUserId,
        },
      ];
    });
    const occupancy = await countHouseholdOccupancy(this.dataSource, family.id);
    return {
      id: family.id,
      name: family.name,
      unit: family.unit
        ? {
            id: family.unit.id,
            identifier: family.unit.identifier,
            type: family.unit.type ?? null,
            number: family.unit.number ?? null,
          }
        : null,
      headUserId: family.headUserId ?? null,
      canInvite,
      maxMembers: this.maxMembers(),
      currentMembers: occupiedSlots(occupancy),
      pendingInvitations: occupancy.pendingInvitations,
      invitations: isHead
        ? await this.listOwnInvitations(family.id, actor.userId)
        : [],
      members,
    };
  }

  /** `POST /families/mine/members/:id/resend-activation`: solo miembros pendientes de la propia familia. */
  async resendActivation(actor: TenantActor, userId: string) {
    const { family, head } = await this.requireHead(actor);
    return this.usersService.resendHouseholdActivation({
      familyId: family.id,
      organizationId: family.organizationId,
      userId,
      head,
    });
  }

  /**
   * `PATCH /families/:id/head`: deja a `userId` como titular (o a nadie, con
   * `null`). El usuario debe ser un miembro ACTIVO de esa familia (no
   * deshabilitado ni anonimizado) y del mismo condominio. `family` ya viene
   * resuelta dentro del alcance del actor. Devuelve el titular anterior para
   * la auditoría.
   */
  async setHead(
    family: Pick<Family, 'id' | 'organizationId'>,
    userId: string | null,
  ): Promise<{ previousHeadUserId: string | null }> {
    if (userId !== null) {
      await this.assertActiveFamilyMember(family, userId);
    }
    return this.dataSource.transaction(async (manager) => {
      if (userId !== null) {
        // Bloquea la fila del usuario (`FOR NO KEY UPDATE`: no choca con el
        // `FOR KEY SHARE` de las FK que apuntan al usuario): si a la vez lo
        // sacan de la familia, el retiro espera a este cambio y después limpia
        // la titularidad.
        const locked = rowsOf(
          await manager.query(
            `SELECT 1 AS "ok" FROM "user"
              WHERE "id" = $1 AND "familyId" = $2
                AND "deletedAt" IS NULL AND "anonymizedAt" IS NULL
              FOR NO KEY UPDATE`,
            [userId, family.id],
          ),
        );
        if (locked.length === 0) {
          throw new BadRequestException(NOT_ACTIVE_MEMBER_MESSAGE);
        }
      }
      return setFamilyHead(manager, family.id, userId);
    });
  }

  private async assertActiveFamilyMember(
    family: Pick<Family, 'id' | 'organizationId'>,
    userId: string,
  ): Promise<void> {
    const rows = rowsOf(
      await this.dataSource.query(
        `SELECT 1 AS "ok" FROM "user"
          WHERE "id" = $1 AND "familyId" = $2
            AND "deletedAt" IS NULL AND "anonymizedAt" IS NULL`,
        [userId, family.id],
      ),
    );
    const sameCondominium =
      family.organizationId !== null &&
      (await isActiveMemberOfOrganization(
        userId,
        family.organizationId,
        this.dataSource,
      ));
    if (rows.length === 0 || !sameCondominium) {
      throw new BadRequestException(NOT_ACTIVE_MEMBER_MESSAGE);
    }
  }

  /**
   * Familia y titular de la SESIÓN, o 403: sin familia, sin el permiso o sin
   * ser el titular responde lo mismo (no se distingue el motivo). Revalida
   * contra la BD (no confía en `actor.familyId` por sí solo para la titularidad).
   */
  async requireHead(actor: TenantActor): Promise<HouseholdHead> {
    if (!actor.permissionNames.has(INVITE_OWN_MEMBER_PERMISSION)) {
      throw new ForbiddenException(NOT_HOUSEHOLD_HEAD_MESSAGE);
    }
    const family = await this.findActorFamily(actor);
    if (!family || family.headUserId !== actor.userId) {
      throw new ForbiddenException(NOT_HOUSEHOLD_HEAD_MESSAGE);
    }
    const rows = rowsOf(
      await this.dataSource.query(
        `SELECT "name" FROM "user"
          WHERE "id" = $1 AND "deletedAt" IS NULL AND "anonymizedAt" IS NULL`,
        [actor.userId],
      ),
    );
    const name = rows[0]?.name;
    if (typeof name !== 'string') {
      throw new ForbiddenException(NOT_HOUSEHOLD_HEAD_MESSAGE);
    }
    return { family, head: { id: actor.userId, name } };
  }

  /**
   * Solicitudes recientes que pidió el titular de la sesión, la más nueva
   * primero (las depuradas muestran un rótulo). Solo las suyas: las de un
   * titular anterior no se muestran (además se cancelan al cambiar el titular).
   */
  private async listOwnInvitations(
    familyId: string,
    headUserId: string,
  ): Promise<HouseholdInvitationOwnView[]> {
    const rows = rowsOf(
      await this.dataSource.query(
        `SELECT "id", "name", "email", "status", "createdAt", "decidedAt", "rejectionReason"
           FROM "household_invitations"
          WHERE "familyId" = $1 AND "requestedById" = $2
          ORDER BY "createdAt" DESC, "id" DESC
          LIMIT $3`,
        [familyId, headUserId, MAX_INVITATIONS_LISTED],
      ),
    );
    return rows.flatMap((row): HouseholdInvitationOwnView[] => {
      if (typeof row.id !== 'string' || !isInvitationStatus(row.status)) {
        return [];
      }
      return [
        {
          id: row.id,
          name:
            typeof row.name === 'string' ? row.name : PURGED_INVITATION_LABEL,
          email:
            typeof row.email === 'string' ? row.email : PURGED_INVITATION_LABEL,
          status: row.status,
          createdAt: asDate(row.createdAt),
          decidedAt: row.decidedAt ? asDate(row.decidedAt) : null,
          rejectionReason:
            typeof row.rejectionReason === 'string'
              ? row.rejectionReason
              : null,
        },
      ];
    });
  }

  /**
   * Familia de la sesión (`actor.familyId`, que sale del usuario autenticado):
   * no eliminada y del condominio del actor. `null` si no aplica.
   */
  private async findActorFamily(actor: TenantActor): Promise<Family | null> {
    if (!actor.familyId || !actor.organizationId) {
      return null;
    }
    const family = await this.familyRepository.findOne({
      where: { id: actor.familyId, organizationId: actor.organizationId },
    });
    return family ?? null;
  }
}

const NOT_ACTIVE_MEMBER_MESSAGE =
  'El usuario debe ser un miembro activo de esta familia y de su condominio';

function memberStatusOf(row: Record<string, unknown>): HouseholdMemberStatus {
  if (row.deletedAt !== null && row.deletedAt !== undefined) {
    return 'disabled';
  }
  return row.emailVerified === true ? 'active' : 'pending';
}

function isInvitationStatus(
  value: unknown,
): value is HouseholdInvitationStatus {
  return Object.values(HouseholdInvitationStatus).includes(
    value as HouseholdInvitationStatus,
  );
}

function asDate(value: unknown): Date {
  return value instanceof Date ? value : new Date(String(value));
}
