import {
  Injectable,
  NotFoundException,
  BadRequestException,
  Logger,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import {
  DataSource,
  EntityManager,
  FindOptionsWhere,
  In,
  Repository,
  SelectQueryBuilder,
} from 'typeorm';
import { Family } from './entities/family.entity';
import { CreateFamilyDto } from './dto/create-family.dto';
import { UpdateFamilyDto } from './dto/update-family.dto';
import {
  AvailableUsersQueryDto,
  ListFamiliesQueryDto,
  type FamilyListStatus,
} from './dto/list-families-query.dto';
import { User } from '../users/entities/user.entity';
import { NotificationsService } from '../notifications/notifications.service';
import type { NotificationData } from '../notifications/entities/notification.entity';
import { UnitsService } from '../units/units.service';
import { UnitOccupancyService } from '../units/unit-occupancy.service';
import type { FamilyUnitRecord } from '../units/unit-occupancy.service';
import { TenantContextService } from '../common/tenant/tenant-context.service';
import {
  applyTenantFilter,
  isActiveMemberOfOrganization,
  scopeWhere,
} from '../common/tenant/tenant-context.util';
import type { FamilyScope } from '../common/tenant/tenant-actor';
import type { TenantContext } from '../common/tenant/tenant-context.types';
import { Unit } from '../units/entities/unit.entity';
import { clearHeadOfUser } from './family-head';
import { cancelPendingInvitations } from './household-invitation-cancellation';
import { containsPattern } from '../common/utils/like-pattern.util';
import { resolvePaging } from '../common/validation/paged-query.dto';
import {
  loadMemberPreviews,
  previewOf,
  type MemberPreviewEntry,
} from './family-member-preview';
import {
  activeFamilyOf,
  matchUnitByIdentifier,
  matchUnitByNumber,
  normalizeHouseTerm,
  type HouseResolution,
} from './house-resolution';

export const FAMILY_WITHOUT_UNIT_CONCIERGE_MESSAGE =
  'La familia no tiene unidad asignada: el conserje digital atiende por unidad. Asígnale una unidad primero.';

export interface FamilyCounts {
  /** Familias no eliminadas (= withUnit + withoutUnit). */
  all: number;
  withUnit: number;
  withoutUnit: number;
  /** Desactivadas (se solapa con withUnit/withoutUnit). */
  inactive: number;
  deleted: number;
}

export interface FamilyListItem extends Family {
  memberCount: number;
  /** Hasta 4 miembros `{ id, name }`. */
  memberPreview: MemberPreviewEntry[];
  deletedBy: { id: string; name: string } | null;
}

export interface FamilyListResult {
  items: FamilyListItem[];
  total: number;
  /** Totales del alcance del actor; NO dependen de `search`. */
  counts: FamilyCounts;
  page: number;
  limit: number;
}

export interface FamilyDetail extends Family {
  /** Unidades donde vivió antes (ocupaciones cerradas), la más reciente primero. */
  previousUnits: FamilyUnitRecord[];
  /** Desde cuándo vive en su unidad actual (`null` sin unidad o inactiva). */
  unitSince: Date | null;
  deletedBy: { id: string; name: string } | null;
}

export interface FamilyOption {
  id: string;
  organizationId: string | null;
  name: string;
  active: boolean;
  unit: { id: string; identifier: string } | null;
}

const NO_FAMILY_ID = '00000000-0000-0000-0000-000000000000';

export const FAMILY_DELETED_FORBIDDEN_MESSAGE =
  'No tienes permiso para ver las familias eliminadas';

export interface FamilyListOptions {
  includeActorNames: boolean;
  /**
   * Ver las familias eliminadas (`status=deleted` y `counts.deleted`): solo con
   * `families.delete`. Sin él, `status=deleted` responde 403 y el conteo es 0.
   */
  includeDeleted: boolean;
}

export interface FamilyDetailOptions {
  includeActorNames: boolean;
  /** Abrir una familia eliminada: solo con `families.delete` (quien puede restaurarla). */
  includeDeleted: boolean;
}

@Injectable()
export class FamiliesService {
  private readonly logger = new Logger(FamiliesService.name);

  constructor(
    @InjectRepository(Family)
    private readonly familyRepository: Repository<Family>,
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    private readonly notificationsService: NotificationsService,
    private readonly unitsService: UnitsService,
    // Tarea #19 (docs/modulos/auth-multitenant.md §7): scoping por tenant.
    private readonly tenantContext: TenantContextService,
    // P5.B: membresía del usuario que entra a una familia; y transacciones.
    @InjectDataSource()
    private readonly dataSource: DataSource,
    private readonly occupancy: UnitOccupancyService,
  ) {}

  /**
   * Valida que `unitId` pueda recibir a la familia y deja la fila de la
   * unidad bloqueada (`FOR UPDATE`, el mismo lock que toman desactivar y
   * eliminar la unidad). Debe ser una unidad del condominio de la familia y no
   * estar eliminada (404); si la familia quedará ACTIVA, además la unidad debe
   * estar activa y sin otra familia viva (409).
   */
  private async assertUnitAssignable(
    manager: EntityManager,
    input: {
      unitId: string;
      organizationId: string | null;
      familyId: string | null;
      familyWillBeActive: boolean;
    },
  ): Promise<void> {
    const unit = await manager.getRepository(Unit).findOne({
      where: { id: input.unitId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!unit) {
      throw new NotFoundException(
        `Unidad con ID ${input.unitId} no encontrada`,
      );
    }
    if (unit.organizationId !== input.organizationId) {
      throw new BadRequestException(
        'La unidad no pertenece al condominio de la familia',
      );
    }
    if (!input.familyWillBeActive) {
      return;
    }
    if (!unit.active) {
      throw new ConflictException(
        `La unidad ${unit.identifier} está desactivada. Actívala antes de asignarle una familia.`,
      );
    }
    const occupant = await manager.getRepository(Family).findOne({
      where: { unit: { id: unit.id }, active: true },
      loadEagerRelations: false,
      select: { id: true, name: true },
    });
    if (occupant && occupant.id !== input.familyId) {
      throw new ConflictException(
        `La unidad ${unit.identifier} ya tiene asignada la familia activa "${occupant.name}". ` +
          `Desactiva la familia actual o quítale la unidad antes de asignarla.`,
      );
    }
  }

  /**
   * Alta de una familia. Fase 4 · P5.C (creación estricta): el condominio es
   * el del actor; el super-admin debe indicar `organizationId` (400 sin él;
   * 403 si lo envía otro actor o si el actor no tiene condominio). Con unidad,
   * la ocupación queda registrada en la misma transacción.
   */
  async create(
    createFamilyDto: CreateFamilyDto,
    actorId: string | null = null,
  ): Promise<Family> {
    const organizationId =
      await this.tenantContext.resolveCreationOrganizationId(
        createFamilyDto.organizationId,
      );

    // Scoped por tenant (404 si es de otro condominio); la validación con
    // lock y disponibilidad corre dentro de la transacción.
    if (createFamilyDto.unitId) {
      await this.unitsService.findOne(createFamilyDto.unitId);
    }
    const active = createFamilyDto.active ?? true;

    const savedId = await this.dataSource.transaction(async (manager) => {
      if (createFamilyDto.unitId) {
        await this.assertUnitAssignable(manager, {
          unitId: createFamilyDto.unitId,
          organizationId,
          familyId: null,
          familyWillBeActive: active,
        });
      }
      const repo = manager.getRepository(Family);
      const family = repo.create({
        name: createFamilyDto.name,
        description: createFamilyDto.description?.trim() || null,
        active,
        unit: createFamilyDto.unitId ? { id: createFamilyDto.unitId } : null,
      });
      family.organizationId = organizationId;
      const saved = await repo.save(family);
      await this.occupancy.sync(manager, {
        familyId: saved.id,
        organizationId,
        desiredUnitId: active ? (createFamilyDto.unitId ?? null) : null,
        actorId,
      });
      return saved.id;
    });

    return this.findOne(savedId);
  }

  // ===========================================================================
  // Listado paginado
  // ===========================================================================

  private applyFamilyScope(
    qb: SelectQueryBuilder<Family>,
    scope: FamilyScope | null,
  ): void {
    if (!scope) {
      return;
    }
    qb.andWhere('f."id" = :scopeFamilyId', {
      scopeFamilyId: scope.familyId ?? NO_FAMILY_ID,
    });
  }

  private applyStatusFilter(
    qb: SelectQueryBuilder<Family>,
    status: FamilyListStatus,
  ): void {
    switch (status) {
      case 'deleted':
        qb.withDeleted().andWhere('f."deletedAt" IS NOT NULL');
        return;
      case 'with-unit':
        qb.andWhere('f."unit_id" IS NOT NULL');
        return;
      case 'without-unit':
        qb.andWhere('f."unit_id" IS NULL');
        return;
      case 'inactive':
        qb.andWhere('f."active" = false');
        return;
      default:
        return;
    }
  }

  /**
   * `GET /families`: familias paginadas con búsqueda (nombre, unidad o nombre
   * de un miembro) y filtro de estado en el servidor, por nombre. Sin
   * `condominium.view-all` (`scope`), solo la propia. Cada fila trae su unidad
   * (si tiene), cuántos miembros vivos tiene y un adelanto de hasta 4.
   */
  async list(
    query: ListFamiliesQueryDto,
    scope: FamilyScope | null,
    options: FamilyListOptions,
  ): Promise<FamilyListResult> {
    const status: FamilyListStatus = query.status ?? 'all';
    if (status === 'deleted' && !options.includeDeleted) {
      throw new ForbiddenException(FAMILY_DELETED_FORBIDDEN_MESSAGE);
    }
    const ctx = await this.tenantContext.getContext();
    const { page, limit, offset } = resolvePaging(query);
    const pattern = containsPattern(query.search);

    const rowsQb = this.familyRepository
      .createQueryBuilder('f')
      .select('f.id', 'id');
    applyTenantFilter(rowsQb, 'f', ctx);
    this.applyFamilyScope(rowsQb, scope);
    this.applyStatusFilter(rowsQb, status);
    if (pattern) {
      rowsQb.andWhere(
        `(f."name" ILIKE :pattern
          OR EXISTS (SELECT 1 FROM "units" su WHERE su."id" = f."unit_id" AND su."deletedAt" IS NULL AND su."identifier" ILIKE :pattern)
          OR EXISTS (SELECT 1 FROM "user" sm WHERE sm."familyId" = f."id" AND sm."deletedAt" IS NULL AND sm."name" ILIKE :pattern))`,
        { pattern },
      );
    }
    const total = await rowsQb.getCount();
    const idRows = await rowsQb
      .orderBy('LOWER(f.name)', 'ASC')
      .addOrderBy('f.id', 'ASC')
      .offset(offset)
      .limit(limit)
      .getRawMany<{ id: string }>();

    const [families, counts] = await Promise.all([
      this.loadFamiliesInOrder(idRows.map((row) => row.id)),
      this.countByStatus(ctx, scope),
    ]);
    const items = await this.toListItems(families, options.includeActorNames);
    return {
      items,
      total,
      counts: options.includeDeleted ? counts : { ...counts, deleted: 0 },
      page,
      limit,
    };
  }

  /** Totales del alcance del actor. Público: lo reutiliza el resumen de Inicio. */
  async countByStatus(
    ctx: TenantContext,
    scope: FamilyScope | null,
  ): Promise<FamilyCounts> {
    const qb = this.familyRepository
      .createQueryBuilder('f')
      .withDeleted()
      .select(`COUNT(*) FILTER (WHERE f."deletedAt" IS NULL)`, 'all')
      .addSelect(
        `COUNT(*) FILTER (WHERE f."deletedAt" IS NULL AND f."unit_id" IS NOT NULL)`,
        'withUnit',
      )
      .addSelect(
        `COUNT(*) FILTER (WHERE f."deletedAt" IS NULL AND f."unit_id" IS NULL)`,
        'withoutUnit',
      )
      .addSelect(
        `COUNT(*) FILTER (WHERE f."deletedAt" IS NULL AND f."active" = false)`,
        'inactive',
      )
      .addSelect(
        `COUNT(*) FILTER (WHERE f."deletedAt" IS NOT NULL)`,
        'deleted',
      );
    applyTenantFilter(qb, 'f', ctx);
    this.applyFamilyScope(qb, scope);
    const row = await qb.getRawOne<Record<keyof FamilyCounts, string>>();
    return {
      all: Number(row?.all ?? 0),
      withUnit: Number(row?.withUnit ?? 0),
      withoutUnit: Number(row?.withoutUnit ?? 0),
      inactive: Number(row?.inactive ?? 0),
      deleted: Number(row?.deleted ?? 0),
    };
  }

  private async loadFamiliesInOrder(ids: string[]): Promise<Family[]> {
    if (ids.length === 0) {
      return [];
    }
    const families = await this.familyRepository.find({
      where: { id: In(ids) },
      withDeleted: true,
    });
    const byId = new Map(families.map((family) => [family.id, family]));
    return ids
      .map((id) => byId.get(id))
      .filter((family): family is Family => family !== undefined);
  }

  private async toListItems(
    families: Family[],
    includeActorNames: boolean,
  ): Promise<FamilyListItem[]> {
    const previews = await loadMemberPreviews(
      this.dataSource,
      families.map((family) => family.id),
    );
    const names = includeActorNames
      ? await this.loadUserNames(
          families
            .map((family) => family.deletedById)
            .filter((id): id is string => id !== null),
        )
      : new Map<string, string>();
    return families.map((family) => {
      const preview = previewOf(previews, family.id);
      const deletedName =
        family.deletedById === null ? undefined : names.get(family.deletedById);
      return Object.assign(family, {
        memberCount: preview.memberCount,
        memberPreview: preview.memberPreview,
        deletedBy:
          family.deletedById !== null && deletedName !== undefined
            ? { id: family.deletedById, name: deletedName }
            : null,
      });
    });
  }

  private async loadUserNames(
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

  /**
   * `GET /families/options`: todas las familias no eliminadas del alcance del
   * actor en su forma mínima, para los selectores (p. ej. "Familia" al crear
   * un usuario). No pagina: es el reemplazo liviano del listado completo que
   * antes devolvía `GET /families`.
   */
  async options(scope: FamilyScope | null): Promise<FamilyOption[]> {
    const ctx = await this.tenantContext.getContext();
    if (scope && !scope.familyId) {
      return [];
    }
    const families = await this.familyRepository.find({
      where: scopeWhere(
        (scope?.familyId
          ? { id: scope.familyId }
          : {}) as FindOptionsWhere<Family>,
        ctx,
      ) as FindOptionsWhere<Family>,
      order: { name: 'ASC' },
    });
    return families.map((family) => ({
      id: family.id,
      organizationId: family.organizationId,
      name: family.name,
      active: family.active,
      unit: family.unit
        ? { id: family.unit.id, identifier: family.unit.identifier }
        : null,
    }));
  }

  /**
   * Familia por id del condominio del actor (no eliminada). Fase 4 · P5.C:
   * con `scope`, solo la suya (otra → 404). Los callers internos
   * (`findByDepartment`) no pasan `scope`.
   */
  async findOne(id: string, scope: FamilyScope | null = null): Promise<Family> {
    const notFound = new NotFoundException(
      `Familia con ID ${id} no encontrada`,
    );
    if (scope && scope.familyId !== id) {
      throw notFound;
    }
    const ctx = await this.tenantContext.getContext();
    const family = await this.familyRepository.findOne({
      where: scopeWhere({ id }, ctx),
      relations: ['members'],
    });

    if (!family) {
      throw notFound;
    }

    return family;
  }

  /**
   * `GET /families/:id`: la familia con sus miembros, las unidades donde vivió
   * antes (`previousUnits`) y desde cuándo vive en la actual. Quien tiene
   * `families.delete` (`includeDeleted`) también puede abrir una familia
   * eliminada.
   *
   * `withDeleted` aplica SOLO a la familia: los miembros se cargan aparte, sin
   * las cuentas deshabilitadas o anonimizadas (con `withDeleted` en el `find`
   * TypeORM las arrastraba por la relación y el detalle no coincidía con
   * `memberCount`).
   */
  async findOneDetailed(
    id: string,
    scope: FamilyScope | null,
    options: FamilyDetailOptions,
  ): Promise<FamilyDetail> {
    const notFound = new NotFoundException(
      `Familia con ID ${id} no encontrada`,
    );
    if (scope && scope.familyId !== id) {
      throw notFound;
    }
    const ctx = await this.tenantContext.getContext();
    const family = await this.familyRepository.findOne({
      where: scopeWhere({ id }, ctx),
      withDeleted: options.includeDeleted,
    });
    if (!family) {
      throw notFound;
    }
    family.members = await this.userRepository.find({
      where: { family: { id } },
    });
    const history = await this.occupancy.historyOfFamily(id);
    const names = options.includeActorNames
      ? await this.loadUserNames(family.deletedById ? [family.deletedById] : [])
      : new Map<string, string>();
    const deletedName = family.deletedById
      ? names.get(family.deletedById)
      : undefined;
    return Object.assign(family, {
      previousUnits: history.filter((entry) => entry.endedAt !== null),
      unitSince:
        history.find((entry) => entry.endedAt === null)?.startedAt ?? null,
      deletedBy:
        family.deletedById && deletedName !== undefined
          ? { id: family.deletedById, name: deletedName }
          : null,
    });
  }

  /**
   * Actualiza la familia. Cambiar o quitar la unidad (`unitId: null`),
   * desactivar y reactivar reconcilian el historial de ocupación en la misma
   * transacción. Asignar una unidad, o reactivar una familia con unidad,
   * exige que la unidad exista, esté activa y libre (409 si no).
   */
  async update(
    id: string,
    updateFamilyDto: UpdateFamilyDto,
    scope: FamilyScope | null = null,
    actorId: string | null = null,
  ): Promise<Family> {
    await this.findOne(id, scope);
    if (updateFamilyDto.unitId) {
      // Scoped por tenant (404 si es de otro condominio).
      await this.unitsService.findOne(updateFamilyDto.unitId);
    }

    let unitChanged = false;
    await this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(Family);
      // Sin relaciones: `FOR UPDATE` no admite el LEFT JOIN de la unidad (eager).
      const family = await repo.findOne({
        where: { id },
        loadEagerRelations: false,
        lock: { mode: 'pessimistic_write' },
      });
      if (!family) {
        throw new NotFoundException(`Familia con ID ${id} no encontrada`);
      }
      const [{ unitId: lockedUnitId }] = await manager.query<
        Array<{ unitId: string | null }>
      >(`SELECT "unit_id" AS "unitId" FROM "families" WHERE "id" = $1`, [id]);

      const currentUnitId = lockedUnitId;
      const nextUnitId =
        updateFamilyDto.unitId !== undefined
          ? updateFamilyDto.unitId
          : currentUnitId;
      const nextActive = updateFamilyDto.active ?? family.active;
      const activeChanged = nextActive !== family.active;
      const reactivated = !family.active && nextActive;
      unitChanged = nextUnitId !== currentUnitId;

      if (nextUnitId && (nextUnitId !== currentUnitId || reactivated)) {
        await this.assertUnitAssignable(manager, {
          unitId: nextUnitId,
          organizationId: family.organizationId,
          familyId: id,
          familyWillBeActive: nextActive,
        });
      }
      if (updateFamilyDto.digitalConciergeEnabled === true && !nextUnitId) {
        throw new ConflictException(FAMILY_WITHOUT_UNIT_CONCIERGE_MESSAGE);
      }

      if (updateFamilyDto.name !== undefined) {
        family.name = updateFamilyDto.name;
      }
      if (updateFamilyDto.description !== undefined) {
        family.description = updateFamilyDto.description?.trim() || null;
      }
      family.active = nextActive;
      if (updateFamilyDto.digitalConciergeEnabled !== undefined) {
        family.digitalConciergeEnabled =
          updateFamilyDto.digitalConciergeEnabled;
      }
      family.unit = nextUnitId ? ({ id: nextUnitId } as Unit) : null;
      await repo.save(family);

      // Solo si cambia la unidad o `active`: renombrar o cambiar el conserje
      // digital no toca la ocupación (una familia legacy que comparte unidad
      // con otra sigue editable).
      if (nextUnitId !== currentUnitId || activeChanged) {
        await this.occupancy.sync(manager, {
          familyId: id,
          organizationId: family.organizationId,
          desiredUnitId: nextActive ? nextUnitId : null,
          actorId,
        });
      }
    });

    const updated = await this.findOne(id, scope);
    if (unitChanged) {
      await this.notifyUnitChanged(updated, actorId);
    }
    return updated;
  }

  /**
   * Avisa a los miembros de una familia que cambió su unidad (`account.changed`),
   * salvo a quien hizo el cambio. Va después del commit y es de mejor esfuerzo.
   */
  private async notifyUnitChanged(
    family: Family,
    actorId: string | null,
  ): Promise<void> {
    const unit = family.unit?.identifier;
    await this.notifyFamilyChange(
      'account.changed',
      family.organizationId,
      (family.members ?? []).map((member) => member.id),
      {
        title: 'Cambió la unidad de tu familia',
        message: unit
          ? `Tu familia "${family.name}" ahora está en la unidad ${unit}.`
          : `Tu familia "${family.name}" ya no tiene una unidad asignada.`,
        data: { familyId: family.id, unitIdentifier: unit ?? null },
      },
      actorId,
    );
  }

  /**
   * Elimina la familia (borrado lógico, restaurable), en una transacción:
   * cierra su ocupación, suelta la unidad, deja a sus miembros sin familia
   * (`familyId = NULL`) y marca quién la eliminó. NO toca visitas ni
   * vehículos. Después avisa a los miembros que quedaron sin familia.
   */
  async remove(
    id: string,
    scope: FamilyScope | null = null,
    actorId: string | null = null,
  ): Promise<void> {
    const family = await this.findOne(id, scope);

    // Mismo bloqueo (`FOR UPDATE` sobre la familia) que toman `addMember` y
    // `addMembers`: o entran antes (y los suelta este borrado) o encuentran la
    // familia eliminada (404); nunca queda un usuario apuntando a una familia
    // eliminada. Los miembros a avisar se leen bajo el lock.
    const memberIds = await this.dataSource.transaction(async (manager) => {
      const locked = await this.lockFamily(manager, id);
      const members = await manager.query<Array<{ id: string }>>(
        `SELECT "id" FROM "user" WHERE "familyId" = $1 AND "deletedAt" IS NULL`,
        [id],
      );
      await this.occupancy.sync(manager, {
        familyId: id,
        organizationId: locked.organizationId,
        desiredUnitId: null,
        actorId,
      });
      // También las cuentas deshabilitadas: la FK no debe seguir apuntando a
      // una familia eliminada.
      await manager.query(
        `UPDATE "user" SET "familyId" = NULL WHERE "familyId" = $1`,
        [id],
      );
      await manager.query(
        `UPDATE "families" SET "unit_id" = NULL, "headUserId" = NULL, "deletedAt" = now(), "deletedById" = $2, "updatedAt" = now() WHERE "id" = $1`,
        [id, actorId],
      );
      // Las solicitudes pendientes del hogar no sobreviven a su eliminación
      // (restaurar la familia no las revive: quedan canceladas).
      await cancelPendingInvitations(
        (sql, params) => manager.query(sql, params),
        { kind: 'family', familyId: id },
        'family-deleted',
      );
      return members.map((member) => member.id);
    });

    this.logger.log(
      `Familia ${id} eliminada (${memberIds.length} miembros liberados)`,
    );
    await this.notifyFamilyChange(
      'account.changed',
      family.organizationId,
      memberIds,
      {
        title: 'Tu familia fue eliminada',
        message: `La familia "${family.name}" fue eliminada y ya no perteneces a ella.`,
        data: { familyId: id },
      },
      actorId,
    );
  }

  /**
   * Familia (no eliminada) bloqueada con `FOR UPDATE` hasta el fin de la
   * transacción, SIN cargar relaciones: `FOR UPDATE` no admite el LEFT JOIN de
   * la unidad (eager) ni el de los miembros. 404 si no existe o está eliminada.
   */
  private async lockFamily(
    manager: EntityManager,
    id: string,
  ): Promise<Family> {
    const locked = await manager.getRepository(Family).findOne({
      where: { id },
      loadEagerRelations: false,
      lock: { mode: 'pessimistic_write' },
    });
    if (!locked) {
      throw new NotFoundException(`Familia con ID ${id} no encontrada`);
    }
    return locked;
  }

  /**
   * Aviso de cambio de familia, de mejor esfuerzo: un fallo se registra y
   * NUNCA revierte ni interrumpe la operación ya confirmada.
   *  - `account.changed`: a la persona afectada;
   *  - `family.member-changed`: al resto de la familia.
   * Una sola llamada por mensaje (los destinatarios comparten el texto).
   */
  private async notifyFamilyChange(
    eventKey: 'account.changed' | 'family.member-changed',
    organizationId: string | null,
    userIds: readonly string[],
    notice: { title: string; message: string; data: NotificationData },
    actorId: string | null = null,
  ): Promise<void> {
    // Un cambio que la persona se hace a sí misma no se le avisa.
    const targets =
      eventKey === 'account.changed' && actorId
        ? userIds.filter((userId) => userId !== actorId)
        : userIds;
    if (targets.length === 0) {
      return;
    }
    try {
      await this.notificationsService.notify({
        eventKey,
        recipients: { organizationId, userIds: targets },
        title: notice.title,
        message: notice.message,
        data: notice.data,
      });
    } catch (error) {
      this.logger.warn(
        `No se pudo enviar el aviso "${notice.title}": ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * Restaura una familia eliminada: vuelve sin unidad y sin miembros, con el
   * estado (activa/inactiva) y el conserje digital que tenía. 400 si no está
   * eliminada.
   */
  async restore(id: string, scope: FamilyScope | null = null): Promise<Family> {
    if (scope) {
      throw new NotFoundException(`Familia con ID ${id} no encontrada`);
    }
    const ctx = await this.tenantContext.getContext();
    await this.dataSource.transaction(async (manager) => {
      const family = await manager.getRepository(Family).findOne({
        where: scopeWhere({ id }, ctx),
        withDeleted: true,
        loadEagerRelations: false,
        lock: { mode: 'pessimistic_write' },
      });
      if (!family) {
        throw new NotFoundException(`Familia con ID ${id} no encontrada`);
      }
      if (!family.deletedAt) {
        throw new BadRequestException('La familia no está eliminada');
      }
      await manager
        .getRepository(Family)
        .update({ id }, { deletedAt: null, deletedById: null });
    });
    return this.findOne(id);
  }

  /**
   * Fase 4 · P5.B: solo un miembro ACTIVO del condominio de la familia (tabla
   * `member` + cuenta no deshabilitada) puede entrar a ella. Si no, 403
   * (también si el usuario no existe: no enumera usuarios de otros
   * condominios). Una familia sin condominio (hasta P5.C) no admite miembros.
   */
  private async assertUserIsMemberOfFamilyOrganization(
    family: Family,
    userId: string,
  ): Promise<void> {
    const isMember =
      family.organizationId !== null &&
      (await isActiveMemberOfOrganization(
        userId,
        family.organizationId,
        this.dataSource,
      ));
    if (!isMember) {
      throw new ForbiddenException(
        'El usuario debe ser un miembro activo del condominio de la familia',
      );
    }
  }

  /**
   * Núcleo atómico de `addMember` y `addMembers`. En UNA transacción: bloquea
   * la familia (`lockFamily`, el mismo lock que `remove`; 404 si ya fue
   * eliminada), valida a TODOS los usuarios (existen y no están en otra
   * familia) y los asigna con un UPDATE condicionado a `familyId IS NULL`: si
   * otra asignación simultánea (a otra familia) ganó una fila, el conteo no
   * coincide y se revierte todo (409). Devuelve solo los usuarios que
   * realmente entraron (los que ya eran miembros no cuentan). Las
   * notificaciones NO van aquí: se envían después del commit.
   */
  private async attachMembers(
    familyId: string,
    userIds: readonly string[],
  ): Promise<User[]> {
    return this.dataSource.transaction(async (manager) => {
      await this.lockFamily(manager, familyId);
      const users = await manager.getRepository(User).find({
        where: { id: In([...userIds]) },
        relations: ['family'],
      });
      const toAttach: User[] = [];
      for (const userId of userIds) {
        const user = users.find((candidate) => candidate.id === userId);
        if (!user) {
          throw new NotFoundException(`Usuario con ID ${userId} no encontrado`);
        }
        if (user.family && user.family.id !== familyId) {
          throw new BadRequestException(
            `El usuario ya pertenece a la familia "${user.family.name}". Debe ser removido primero.`,
          );
        }
        if (!user.family) {
          toAttach.push(user);
        }
      }
      if (toAttach.length === 0) {
        return [];
      }

      const attachIds = toAttach.map((user) => user.id);
      await manager.query(
        `UPDATE "user" SET "familyId" = $1, "updatedAt" = now()
          WHERE "id" = ANY($2::uuid[]) AND "familyId" IS NULL AND "deletedAt" IS NULL`,
        [familyId, attachIds],
      );
      const [{ attached }] = await manager.query<Array<{ attached: string }>>(
        `SELECT COUNT(*)::text AS "attached" FROM "user" WHERE "id" = ANY($1::uuid[]) AND "familyId" = $2`,
        [attachIds, familyId],
      );
      if (Number(attached) !== attachIds.length) {
        throw new ConflictException(
          'Algún usuario cambió de familia o de estado mientras se agregaba. No se agregó a nadie: vuelve a intentarlo.',
        );
      }
      return toAttach;
    });
  }

  /**
   * Avisos de "agregado" (al que entra) y de "nuevo miembro" (a quienes ya
   * eran miembros). Va DESPUÉS del commit y es de mejor esfuerzo: un fallo se
   * registra y no revierte ni interrumpe lo ya confirmado.
   */
  private async notifyMembersAdded(
    family: Family,
    added: readonly User[],
    actorId: string | null = null,
  ): Promise<void> {
    if (added.length === 0) {
      return;
    }
    const addedIds = new Set(added.map((user) => user.id));
    await this.notifyFamilyChange(
      'account.changed',
      family.organizationId,
      [...addedIds],
      {
        title: 'Te agregaron a una familia',
        message: `Te agregaron a la familia "${family.name}".`,
        data: {
          familyId: family.id,
          unitIdentifier: family.unit?.identifier || null,
        },
      },
      actorId,
    );
    let existingMembers: User[] = [];
    try {
      existingMembers = (await this.findOne(family.id)).members.filter(
        (member) => !addedIds.has(member.id),
      );
    } catch (error) {
      this.logger.warn(
        `No se pudo leer a los miembros de la familia ${family.id} para avisarles: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    for (const user of added) {
      await this.notifyFamilyChange(
        'family.member-changed',
        family.organizationId,
        existingMembers.map((member) => member.id),
        {
          title: 'Nuevo miembro en tu familia',
          message: `${user.name} se sumó a tu familia.`,
          data: { familyId: family.id, memberId: user.id },
        },
      );
    }
  }

  // Agregar un miembro a la familia
  async addMember(
    familyId: string,
    userId: string,
    scope: FamilyScope | null = null,
    actorId: string | null = null,
  ): Promise<Family> {
    const family = await this.findOne(familyId, scope);
    await this.assertUserIsMemberOfFamilyOrganization(family, userId);

    const added = await this.attachMembers(familyId, [userId]);
    if (added.length === 0) {
      // Ya pertenecía a esta familia: nada que hacer.
      return family;
    }
    // Fase 4 · P7.L: ids, no nombres (el de la familia suele ser un apellido).
    this.logger.log(`Usuario ${userId} agregado a la familia ${family.id}`);
    await this.notifyMembersAdded(family, added, actorId);
    return this.findOne(familyId);
  }

  // Remover un miembro de la familia
  async removeMember(
    familyId: string,
    userId: string,
    scope: FamilyScope | null = null,
    actorId: string | null = null,
  ): Promise<Family> {
    const family = await this.findOne(familyId, scope);

    const user = await this.userRepository.findOne({
      where: { id: userId },
      relations: ['family'],
    });

    if (!user) {
      throw new NotFoundException(`Usuario con ID ${userId} no encontrado`);
    }

    if (!user.family || user.family.id !== familyId) {
      throw new BadRequestException(`El usuario no pertenece a esta familia`);
    }

    const userName = user.name;
    // Si era el titular del hogar, la familia queda sin titular: el retiro y la
    // limpieza van en la misma transacción.
    await this.dataSource.transaction(async (manager) => {
      user.family = null;
      await manager.getRepository(User).save(user);
      await clearHeadOfUser(manager, userId);
    });

    this.logger.log(`Usuario ${user.id} removido de la familia ${family.id}`);

    // Aviso a la persona removida (de mejor esfuerzo: el cambio ya está hecho).
    await this.notifyFamilyChange(
      'account.changed',
      family.organizationId,
      [userId],
      {
        title: 'Ya no estás en una familia',
        message: `Te quitaron de la familia "${family.name}".`,
        data: { familyId: family.id },
      },
      actorId,
    );

    // Aviso a los miembros que quedan
    const updatedFamily = await this.findOne(familyId);
    await this.notifyFamilyChange(
      'family.member-changed',
      family.organizationId,
      updatedFamily.members.map((member) => member.id),
      {
        title: 'Un miembro dejó tu familia',
        message: `${userName} dejó tu familia.`,
        data: { familyId: family.id, memberId: userId },
      },
    );

    return updatedFamily;
  }

  /**
   * Agregar varios miembros en una llamada (el DTO acota a 1..50 ids únicos).
   * Atómico: se valida a TODOS (condominio, existencia y que no estén en otra
   * familia) y se asignan en una sola transacción: un usuario inválido no
   * deja la familia a medio actualizar. Las notificaciones salen después del
   * commit y su fallo no deshace nada.
   */
  async addMembers(
    familyId: string,
    userIds: string[],
    scope: FamilyScope | null = null,
    actorId: string | null = null,
  ): Promise<Family> {
    const family = await this.findOne(familyId, scope);
    const uniqueIds = [...new Set(userIds)];

    for (const userId of uniqueIds) {
      await this.assertUserIsMemberOfFamilyOrganization(family, userId);
    }
    const added = await this.attachMembers(familyId, uniqueIds);
    this.logger.log(
      `${added.length} usuarios agregados a la familia ${family.id}`,
    );
    await this.notifyMembersAdded(family, added, actorId);
    return this.findOne(familyId);
  }

  /**
   * Candidatos a miembro: personas del condominio del actor sin familia.
   *
   * Fase 4 · P5.B: solo las que tienen membresía (`member`) en el condominio
   * del actor; el super-admin ve todas y un actor sin condominio, ninguna.
   * Fase 4 · P5.C: un actor acotado a su familia (`scope`) no ve a nadie.
   *
   * `search`: por nombre; con `canSearchContact` (ve el detalle de usuarios)
   * también por correo y RUT (sin él sería un oráculo sobre datos que no ve).
   * Excluye cuentas deshabilitadas y anonimizadas. `limit` por defecto 50.
   */
  async getAvailableUsers(
    scope: FamilyScope | null = null,
    query: AvailableUsersQueryDto = {},
    canSearchContact = false,
  ): Promise<User[]> {
    if (scope) {
      return [];
    }
    const ctx = await this.tenantContext.getContext();
    const builder = this.userRepository
      .createQueryBuilder('u')
      .where('u.familyId IS NULL')
      .select(['u.id', 'u.name', 'u.email', 'u.rut'])
      .orderBy('LOWER(u.name)', 'ASC')
      .addOrderBy('u.id', 'ASC')
      .limit(query.limit ?? 50);

    if (!ctx.isSuperAdmin) {
      if (!ctx.organizationId) {
        return [];
      }
      builder.andWhere(
        'EXISTS (SELECT 1 FROM member m WHERE m."userId" = u.id AND m."organizationId" = :memberOrgId)',
        { memberOrgId: ctx.organizationId },
      );
    }

    const pattern = containsPattern(query.search);
    if (pattern) {
      builder.andWhere(
        canSearchContact
          ? '(u.name ILIKE :pattern OR u.email ILIKE :pattern OR u.rut ILIKE :pattern)'
          : 'u.name ILIKE :pattern',
        { pattern },
      );
    }

    return await builder.getMany();
  }

  /**
   * Casa que marcó o dijo el visitante, acotada al condominio del contexto
   * (Fase 4 · P6.R, ver house-resolution.ts): (a) calce exacto de
   * `Unit.identifier`; (b) si no hay, calce exacto del número de la unidad
   * si es ÚNICO en el condominio; (c) si hay varias, `ambiguous` con sus
   * identificadores (sin nombres ni datos de familias).
   *
   * Solo cuentan las unidades ACTIVAS y no eliminadas y las familias activas
   * y no eliminadas.
   */
  async resolveHouse(searchTerm: string): Promise<HouseResolution> {
    const term = normalizeHouseTerm(searchTerm);
    if (!term) {
      return { status: 'not-found' };
    }
    const ctx = await this.tenantContext.getContext();
    let match = matchUnitByIdentifier(
      await this.findUnitsMatching('identifier', term, ctx),
      searchTerm,
    );
    if (match.kind === 'none') {
      match = matchUnitByNumber(
        await this.findUnitsMatching('number', term, ctx),
        searchTerm,
      );
    }
    if (match.kind === 'ambiguous') {
      return { status: 'ambiguous', options: match.options };
    }
    if (match.kind === 'none') {
      return { status: 'not-found' };
    }
    const active = activeFamilyOf(match.unit);
    if (!active) {
      return { status: 'not-found' };
    }
    try {
      return { status: 'found', family: await this.findOne(active.id) };
    } catch (error) {
      if (error instanceof NotFoundException) {
        return { status: 'not-found' };
      }
      throw error;
    }
  }

  /**
   * Familia activa de la casa (`resolveHouse`), o `null` si no existe o es
   * ambigua. La usan el contexto de la casa del citófono, `consultar_visitas`
   * y `abrir_acceso`: ante una casa ambigua no hay familia (fail-closed;
   * `abrir_acceso` escala). `buscar_residente` usa `resolveHouse` para
   * poder preguntar al visitante.
   */
  async findByDepartment(searchTerm: string): Promise<Family | null> {
    const resolution = await this.resolveHouse(searchTerm);
    return resolution.status === 'found' ? resolution.family : null;
  }

  /**
   * Unidades ACTIVAS del condominio del contexto cuyo `identifier` o `number`
   * es EXACTAMENTE `term` (trim, sin distinguir mayúsculas), con sus familias
   * activas y no eliminadas. `column` es una unión cerrada (no viene del
   * usuario). TypeORM excluye las unidades eliminadas del SELECT.
   */
  private async findUnitsMatching(
    column: 'identifier' | 'number',
    term: string,
    ctx: TenantContext,
  ): Promise<Unit[]> {
    const query = this.dataSource
      .getRepository(Unit)
      .createQueryBuilder('unit')
      .leftJoinAndSelect(
        'unit.families',
        'family',
        'family.active = :active AND family."deletedAt" IS NULL',
        { active: true },
      )
      .where(`UPPER(TRIM(unit.${column})) = UPPER(:term)`, { term })
      .andWhere('unit.active = :unitActive', { unitActive: true })
      .orderBy('unit.identifier', 'ASC')
      .addOrderBy('family.createdAt', 'ASC');
    applyTenantFilter(query, 'unit', ctx);
    return await query.getMany();
  }
}
