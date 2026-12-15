import {
  Injectable,
  NotFoundException,
  ConflictException,
  ForbiddenException,
  Logger,
  BadRequestException,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import {
  DataSource,
  EntityManager,
  FindOptionsWhere,
  ILike,
  In,
  Not,
  Repository,
  SelectQueryBuilder,
} from 'typeorm';
import { Unit } from './entities/unit.entity';
import { Family } from '../families/entities/family.entity';
import { CreateUnitDto } from './dto/create-unit.dto';
import { UpdateUnitDto } from './dto/update-unit.dto';
import {
  BULK_UNITS_MAX_RANGE,
  CreateBulkUnitsDto,
} from './dto/create-bulk-units.dto';
import { ListUnitsQueryDto, UnitListStatus } from './dto/list-units-query.dto';
import { TenantContextService } from '../common/tenant/tenant-context.service';
import {
  applyTenantFilter,
  scopeWhere,
  tenantWhereCondition,
} from '../common/tenant/tenant-context.util';
import type { FamilyScope } from '../common/tenant/tenant-actor';
import { isUniqueViolation } from '../common/utils/unique-violation.util';
import { containsPattern } from '../common/utils/like-pattern.util';
import { resolvePaging } from '../common/validation/paged-query.dto';
import {
  loadMemberPreviews,
  previewOf,
  type MemberPreviewEntry,
} from '../families/family-member-preview';
import {
  UnitOccupancyService,
  type UnitOccupancyRecord,
} from './unit-occupancy.service';

/** Qué cargar de una unidad (corrección P5, cyber M2). */
export interface UnitLoadOptions {
  /** Cargar `families.members` (usuarios): solo con `condominium.view-all` en HTTP. */
  includeMembers: boolean;
}

function unitRelations(options: UnitLoadOptions): string[] {
  return options.includeMembers
    ? ['families', 'families.members']
    : ['families'];
}

/** Familia que vive hoy en una unidad, resumida para las filas del listado. */
export interface UnitCurrentFamily {
  id: string;
  name: string;
  memberCount: number;
  /** Hasta 4 miembros `{ id, name }` (el front deriva las iniciales). */
  memberPreview: MemberPreviewEntry[];
  digitalConciergeEnabled: boolean;
}

export interface UnitListItem extends Unit {
  currentFamily: UnitCurrentFamily | null;
  /** Quién desactivó / eliminó la unidad (solo con alcance sobre todo el condominio). */
  deactivatedBy: { id: string; name: string } | null;
  deletedBy: { id: string; name: string } | null;
}

export interface UnitCounts {
  /** Unidades no eliminadas (= occupied + available + inactive). */
  all: number;
  occupied: number;
  available: number;
  inactive: number;
  deleted: number;
}

export interface UnitListResult {
  items: UnitListItem[];
  /** Filas que cumplen `status` + `search` (para paginar). */
  total: number;
  /** Totales por estado del alcance del actor; NO dependen de `search`. */
  counts: UnitCounts;
  page: number;
  limit: number;
}

export interface UnitDetail extends UnitListItem {
  occupancyHistory: UnitOccupancyRecord[];
}

export interface UnitDetailOptions extends UnitLoadOptions {
  /** Ver nombres de quienes operaron (solo con alcance sobre todo el condominio). */
  includeActorNames: boolean;
  /** Abrir una unidad eliminada: solo con `units.delete` (quien puede restaurarla). */
  includeDeleted: boolean;
}

export interface UnitListOptions {
  includeActorNames: boolean;
  /**
   * Ver las unidades eliminadas (`status=deleted` y `counts.deleted`): solo
   * con `units.delete`. Sin él, `status=deleted` responde 403 y el conteo es 0.
   */
  includeDeleted: boolean;
}

export const UNIT_DELETED_FORBIDDEN_MESSAGE =
  'No tienes permiso para ver las unidades eliminadas';

/** Familia viva en una unidad: activa y no eliminada. */
const LIVE_FAMILY_ON_UNIT_SQL = `EXISTS (SELECT 1 FROM "families" lf WHERE lf."unit_id" = u."id" AND lf."active" = true AND lf."deletedAt" IS NULL)`;

/**
 * Orden natural: bloque (texto, luego su parte numérica) y número numérico, de
 * modo que "2" vaya antes que "10" y "A-2" antes que "A-10". Las unidades sin
 * bloque (casas) van primero; los números sin dígitos, al final del bloque.
 */
const NATURAL_ORDER: ReadonlyArray<
  readonly [string, 'ASC', 'NULLS FIRST' | 'NULLS LAST']
> = [
  [
    `LOWER(regexp_replace(COALESCE(u.block, ''), '[0-9]+', '', 'g'))`,
    'ASC',
    'NULLS FIRST',
  ],
  [
    `NULLIF(regexp_replace(COALESCE(u.block, ''), '[^0-9]', '', 'g'), '')::numeric`,
    'ASC',
    'NULLS FIRST',
  ],
  [
    `NULLIF(regexp_replace(u.number, '[^0-9]', '', 'g'), '')::numeric`,
    'ASC',
    'NULLS LAST',
  ],
  ['u.number', 'ASC', 'NULLS LAST'],
  ['u.identifier', 'ASC', 'NULLS LAST'],
  ['u.id', 'ASC', 'NULLS LAST'],
];

/** `""` y solo espacios -> `null` (un bloque o tipo vacío es "sin dato"). */
function emptyToNull(value: string | null | undefined): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function unitOccupiedMessage(
  identifier: string,
  familyName: string,
): string {
  return (
    `No se puede desactivar ni eliminar la unidad ${identifier} porque vive la familia "${familyName}". ` +
    `Quítale la unidad a la familia o desactívala primero.`
  );
}

function duplicateIdentifier(identifier: string): ConflictException {
  return new ConflictException(
    `Ya existe una unidad con el identificador "${identifier}"`,
  );
}

const NO_FAMILY_ID = '00000000-0000-0000-0000-000000000000';

@Injectable()
export class UnitsService {
  private readonly logger = new Logger(UnitsService.name);

  constructor(
    @InjectRepository(Unit)
    private readonly unitRepo: Repository<Unit>,
    // Tarea #19 (docs/modulos/auth-multitenant.md §7): scoping por tenant.
    private readonly tenantContext: TenantContextService,
    @InjectDataSource()
    private readonly dataSource: DataSource,
    private readonly occupancy: UnitOccupancyService,
  ) {}

  /**
   * Crear una nueva unidad. `actorId`: quién la crea (queda como quien la
   * desactivó si nace desactivada).
   */
  async create(
    dto: CreateUnitDto,
    actorId: string | null = null,
  ): Promise<Unit> {
    // Fase 4 · P5.C (creación estricta): el condominio es el del actor; el
    // super-admin debe indicar `organizationId` (400 sin él; 403 si lo envía
    // otro actor o si el actor no tiene condominio).
    const { organizationId: requestedOrganizationId, ...unitData } = dto;
    const organizationId =
      await this.tenantContext.resolveCreationOrganizationId(
        requestedOrganizationId,
      );

    // Crear la entidad. P5.B: el identificador se calcula YA (el hook
    // @BeforeInsert recién corre al guardar): sin esto el chequeo de abajo
    // buscaba `identifier: undefined`, que TypeORM descarta del `where`, y
    // cualquier unidad del condominio contaba como duplicado.
    const unit = this.unitRepo.create({
      ...unitData,
      block: emptyToNull(unitData.block),
      type: emptyToNull(unitData.type),
    });
    unit.generateIdentifier();
    unit.organizationId = organizationId;
    if (unit.active === false) {
      unit.deactivatedAt = new Date();
      unit.deactivatedById = actorId;
    }

    // Una unidad eliminada no cuenta (el find excluye las eliminadas); una
    // desactivada sí. Dos condominios distintos pueden repetir "A-101".
    const existing = await this.unitRepo.findOne({
      where: { identifier: unit.identifier, organizationId },
    });
    if (existing) {
      throw duplicateIdentifier(unit.identifier);
    }

    const saved = await this.saveOrConflict(this.unitRepo, unit);
    this.logger.log(`Unidad creada: ${saved.identifier}`);

    return saved;
  }

  /**
   * Guarda la unidad; si la BD rechaza el identificador por duplicado (índice
   * UNIQUE parcial `(organizationId, identifier)`) responde 409, no 500.
   * Cubre la carrera entre el chequeo previo y el INSERT/UPDATE.
   */
  private async saveOrConflict(
    repo: Repository<Unit>,
    unit: Unit,
  ): Promise<Unit> {
    try {
      return await repo.save(unit);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw duplicateIdentifier(unit.identifier);
      }
      throw error;
    }
  }

  /**
   * Crear múltiples unidades en rango. Devuelve las creadas y los
   * identificadores omitidos por existir (`skipped`).
   */
  async createBulk(
    dto: CreateBulkUnitsDto,
    actorId: string | null = null,
  ): Promise<{
    created: Unit[];
    skipped: string[];
    total: number;
  }> {
    const { numberFrom, numberTo, floor, active = true } = dto;
    const block = emptyToNull(dto.block);
    const type = emptyToNull(dto.type);
    // Fase 4 · P5.C (creación estricta), igual que `create`.
    const organizationId =
      await this.tenantContext.resolveCreationOrganizationId(
        dto.organizationId,
      );

    // Validar que el rango sea válido
    if (numberFrom > numberTo) {
      throw new BadRequestException(
        'El número inicial debe ser menor o igual al número final',
      );
    }

    // Validar que el rango no sea demasiado grande
    const rangeSize = numberTo - numberFrom + 1;
    if (rangeSize > BULK_UNITS_MAX_RANGE) {
      throw new BadRequestException(
        `El rango no puede exceder ${BULK_UNITS_MAX_RANGE} unidades`,
      );
    }

    const identifierOf = (num: number): string =>
      block ? `${block.toUpperCase()}-${num}` : `${num}`;

    // Los identificadores que ya existen en el condominio, en una consulta
    // (las eliminadas no cuentan; las desactivadas sí).
    const wanted: string[] = [];
    for (let num = numberFrom; num <= numberTo; num++) {
      wanted.push(identifierOf(num));
    }
    const existingRows = await this.unitRepo.find({
      where: { identifier: In(wanted), organizationId },
      select: { id: true, identifier: true },
    });
    const existing = new Set(existingRows.map((row) => row.identifier));

    const created: Unit[] = [];
    const skipped: string[] = [];

    for (let num = numberFrom; num <= numberTo; num++) {
      const identifier = identifierOf(num);
      if (existing.has(identifier)) {
        skipped.push(identifier);
        continue;
      }

      try {
        const unit = this.unitRepo.create({
          block,
          number: num.toString(),
          floor: floor ?? null,
          type,
          active,
        });
        unit.organizationId = organizationId;
        if (!active) {
          unit.deactivatedAt = new Date();
          unit.deactivatedById = actorId;
        }
        const saved = await this.unitRepo.save(unit);
        created.push(saved);
      } catch (error) {
        // Un duplicado que llegó entre el chequeo y el INSERT (índice UNIQUE
        // por condominio) se omite igual que uno detectado antes: la masiva
        // reporta `skipped`, nunca un 500.
        if (isUniqueViolation(error)) {
          this.logger.warn(`Unidad ${identifier} ya existe, omitida`);
        } else {
          this.logger.error(
            `Error al crear unidad ${identifier}`,
            error instanceof Error ? error.stack : String(error),
          );
        }
        skipped.push(identifier);
      }
    }

    this.logger.log(
      `Creación masiva completada: ${created.length} creadas, ${skipped.length} omitidas de ${rangeSize} total`,
    );

    return {
      created,
      skipped,
      total: rangeSize,
    };
  }

  // ===========================================================================
  // Alcance de lectura. Un actor sin `condominium.view-all` (el Residente) solo
  // lee SU unidad: la de su familia. El acotamiento por condominio es aparte
  // (`TenantContext`) y siempre aplica.
  // ===========================================================================

  /** Condición de `where` objeto que acota las lecturas al alcance por familia. */
  private scopeCondition(scope: FamilyScope | null): FindOptionsWhere<Unit> {
    if (!scope) {
      return {};
    }
    return scope.familyId
      ? { families: { id: scope.familyId } }
      : { id: In([] as string[]) };
  }

  private withScope(
    where: FindOptionsWhere<Unit> | FindOptionsWhere<Unit>[],
    scope: FamilyScope | null,
  ): FindOptionsWhere<Unit> | FindOptionsWhere<Unit>[] {
    const condition = this.scopeCondition(scope);
    return Array.isArray(where)
      ? where.map((clause) => ({ ...clause, ...condition }))
      : { ...where, ...condition };
  }

  /** Acota un QueryBuilder (alias `u`) al alcance por familia del actor. */
  private applyFamilyScope<T extends SelectQueryBuilder<Unit>>(
    qb: T,
    scope: FamilyScope | null,
  ): T {
    if (!scope) {
      return qb;
    }
    if (!scope.familyId) {
      return qb.andWhere('1 = 0');
    }
    return qb.andWhere(
      `EXISTS (SELECT 1 FROM "families" sf WHERE sf."unit_id" = u."id" AND sf."id" = :scopeFamilyId AND sf."deletedAt" IS NULL)`,
      { scopeFamilyId: scope.familyId },
    );
  }

  /**
   * `GET /units`: unidades paginadas con búsqueda y filtro de estado en el
   * servidor, en orden natural (bloque y número numérico), cada una con la
   * familia que vive hoy y los totales por estado.
   */
  async listForActor(
    query: ListUnitsQueryDto,
    scope: FamilyScope | null,
    options: UnitListOptions,
  ): Promise<UnitListResult> {
    const status: UnitListStatus = query.status ?? 'all';
    if (status === 'deleted' && !options.includeDeleted) {
      throw new ForbiddenException(UNIT_DELETED_FORBIDDEN_MESSAGE);
    }
    const ctx = await this.tenantContext.getContext();
    const { page, limit, offset } = resolvePaging(query);
    const pattern = containsPattern(query.search);

    const rowsQb = this.unitRepo.createQueryBuilder('u').select('u.id', 'id');
    applyTenantFilter(rowsQb, 'u', ctx);
    this.applyFamilyScope(rowsQb, scope);
    this.applyStatusFilter(rowsQb, status);
    if (pattern) {
      rowsQb.andWhere(
        `(u.identifier ILIKE :pattern OR u.number ILIKE :pattern OR u.block ILIKE :pattern OR u.type ILIKE :pattern OR EXISTS (SELECT 1 FROM "families" nf WHERE nf."unit_id" = u."id" AND nf."deletedAt" IS NULL AND nf."name" ILIKE :pattern))`,
        { pattern },
      );
    }

    const total = await rowsQb.getCount();
    NATURAL_ORDER.forEach(([expression, direction, nulls], index) => {
      if (index === 0) {
        rowsQb.orderBy(expression, direction, nulls);
      } else {
        rowsQb.addOrderBy(expression, direction, nulls);
      }
    });
    const idRows = await rowsQb
      .offset(offset)
      .limit(limit)
      .getRawMany<{ id: string }>();
    const ids = idRows.map((row) => row.id);

    const [units, counts] = await Promise.all([
      this.loadUnitsInOrder(ids),
      this.countByStatus(ctx, scope),
    ]);
    const items = await this.toListItems(units, options.includeActorNames);
    return {
      items,
      total,
      counts: options.includeDeleted ? counts : { ...counts, deleted: 0 },
      page,
      limit,
    };
  }

  private applyStatusFilter(
    qb: SelectQueryBuilder<Unit>,
    status: UnitListStatus,
  ): void {
    switch (status) {
      case 'deleted':
        qb.withDeleted().andWhere('u."deletedAt" IS NOT NULL');
        return;
      case 'occupied':
        qb.andWhere(`u."active" = true AND ${LIVE_FAMILY_ON_UNIT_SQL}`);
        return;
      case 'available':
        qb.andWhere(`u."active" = true AND NOT ${LIVE_FAMILY_ON_UNIT_SQL}`);
        return;
      case 'inactive':
        qb.andWhere('u."active" = false');
        return;
      default:
        return;
    }
  }

  /**
   * Totales por estado del alcance del actor (sin búsqueda). Público: lo
   * reutiliza el resumen de Inicio (`scope = null`: todo el condominio).
   */
  async countByStatus(
    ctx: Awaited<ReturnType<TenantContextService['getContext']>>,
    scope: FamilyScope | null,
  ): Promise<UnitCounts> {
    const qb = this.unitRepo
      .createQueryBuilder('u')
      .withDeleted()
      .select(`COUNT(*) FILTER (WHERE u."deletedAt" IS NULL)`, 'all')
      .addSelect(
        `COUNT(*) FILTER (WHERE u."deletedAt" IS NULL AND u."active" = true AND ${LIVE_FAMILY_ON_UNIT_SQL})`,
        'occupied',
      )
      .addSelect(
        `COUNT(*) FILTER (WHERE u."deletedAt" IS NULL AND u."active" = true AND NOT ${LIVE_FAMILY_ON_UNIT_SQL})`,
        'available',
      )
      .addSelect(
        `COUNT(*) FILTER (WHERE u."deletedAt" IS NULL AND u."active" = false)`,
        'inactive',
      )
      .addSelect(
        `COUNT(*) FILTER (WHERE u."deletedAt" IS NOT NULL)`,
        'deleted',
      );
    applyTenantFilter(qb, 'u', ctx);
    this.applyFamilyScope(qb, scope);
    const row = await qb.getRawOne<Record<keyof UnitCounts, string>>();
    return {
      all: Number(row?.all ?? 0),
      occupied: Number(row?.occupied ?? 0),
      available: Number(row?.available ?? 0),
      inactive: Number(row?.inactive ?? 0),
      deleted: Number(row?.deleted ?? 0),
    };
  }

  private async loadUnitsInOrder(ids: string[]): Promise<Unit[]> {
    if (ids.length === 0) {
      return [];
    }
    const units = await this.unitRepo.find({
      where: { id: In(ids) },
      withDeleted: true,
    });
    const byId = new Map(units.map((unit) => [unit.id, unit]));
    return ids
      .map((id) => byId.get(id))
      .filter((unit): unit is Unit => unit !== undefined);
  }

  /** Agrega a cada unidad su familia vigente y, si se pide, los nombres de quienes la operaron. */
  private async toListItems(
    units: Unit[],
    includeActorNames: boolean,
  ): Promise<UnitListItem[]> {
    const unitIds = units.map((unit) => unit.id);
    const familiesByUnit = await this.loadCurrentFamilies(unitIds);
    const previews = await loadMemberPreviews(
      this.dataSource,
      [...familiesByUnit.values()].map((family) => family.id),
    );
    const actorNames = includeActorNames
      ? await this.loadUserNames(
          units.flatMap((unit) =>
            [unit.deactivatedById, unit.deletedById].filter(
              (id): id is string => id !== null,
            ),
          ),
        )
      : new Map<string, string>();
    const actorRef = (
      id: string | null,
    ): { id: string; name: string } | null => {
      const name = id === null ? undefined : actorNames.get(id);
      return id !== null && name !== undefined ? { id, name } : null;
    };

    return units.map((unit) => {
      const family = familiesByUnit.get(unit.id);
      const preview = family ? previewOf(previews, family.id) : null;
      return Object.assign(unit, {
        currentFamily:
          family && preview
            ? {
                id: family.id,
                name: family.name,
                memberCount: preview.memberCount,
                memberPreview: preview.memberPreview,
                digitalConciergeEnabled: family.digitalConciergeEnabled,
              }
            : null,
        deactivatedBy: actorRef(unit.deactivatedById),
        deletedBy: actorRef(unit.deletedById),
      });
    });
  }

  /** Familia viva (activa y no eliminada) de cada unidad; la más antigua si hubiera dos. */
  private async loadCurrentFamilies(
    unitIds: readonly string[],
  ): Promise<
    Map<string, { id: string; name: string; digitalConciergeEnabled: boolean }>
  > {
    const result = new Map<
      string,
      { id: string; name: string; digitalConciergeEnabled: boolean }
    >();
    if (unitIds.length === 0) {
      return result;
    }
    const rows = await this.dataSource.query<
      Array<{
        id: string;
        name: string;
        digitalConciergeEnabled: boolean;
        unitId: string;
      }>
    >(
      `SELECT f."id", f."name", f."digitalConciergeEnabled", f."unit_id" AS "unitId"
         FROM "families" f
        WHERE f."unit_id" = ANY($1::uuid[])
          AND f."active" = true
          AND f."deletedAt" IS NULL
        ORDER BY f."createdAt" ASC, f."id" ASC`,
      [unitIds],
    );
    for (const row of rows) {
      if (!result.has(row.unitId)) {
        result.set(row.unitId, row);
      }
    }
    return result;
  }

  /** Nombres de usuarios por id, aunque estén deshabilitados o anonimizados. */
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
   * Buscar unidad por ID.
   *
   * Corrección P5 (cyber M2 / QA A2): `includeMembers` decide si se cargan
   * los miembros de las familias de la unidad. Las rutas HTTP lo pasan en
   * `false` para quien no tiene `condominium.view-all` (un residente leía
   * así los datos de sus vecinos). Los callers internos (familias, agente)
   * lo dejan en `true`.
   *
   * `scope`: un actor sin `condominium.view-all` solo lee su propia unidad
   * (otra -> 404). Las eliminadas no se devuelven (404).
   */
  async findOne(
    id: string,
    options: UnitLoadOptions = { includeMembers: true },
    scope: FamilyScope | null = null,
  ): Promise<Unit> {
    const ctx = await this.tenantContext.getContext();
    const unit = await this.unitRepo.findOne({
      where: this.withScope(scopeWhere({ id }, ctx), scope),
      relations: unitRelations(options),
    });

    if (!unit) {
      throw new NotFoundException(`Unidad con ID ${id} no encontrada`);
    }

    return unit;
  }

  /**
   * `GET /units/:id`: la unidad con su historial de ocupación (familias que
   * vivieron en ella, con nombre aunque estén eliminadas) y quién la
   * desactivó o eliminó. Quien tiene `units.delete` (`includeDeleted`) también
   * puede abrir una unidad eliminada, para ver su historial antes de
   * restaurarla.
   *
   * `withDeleted` aplica SOLO a la unidad: sus familias y miembros se cargan
   * aparte, sin las eliminadas ni las cuentas deshabilitadas (con
   * `withDeleted` en el `find` TypeORM las arrastraba por las relaciones).
   * Con `scope` (residente) el historial trae solo los tramos de SU familia y
   * sin quién los operó.
   */
  async findOneDetailed(
    id: string,
    options: UnitDetailOptions,
    scope: FamilyScope | null,
  ): Promise<UnitDetail> {
    const ctx = await this.tenantContext.getContext();
    const unit = await this.unitRepo.findOne({
      where: this.withScope(scopeWhere({ id }, ctx), scope),
      withDeleted: options.includeDeleted,
    });
    if (!unit) {
      throw new NotFoundException(`Unidad con ID ${id} no encontrada`);
    }
    unit.families = await this.dataSource.getRepository(Family).find({
      where: {
        unit: { id: unit.id },
        ...(scope ? { id: scope.familyId ?? NO_FAMILY_ID } : {}),
      },
      relations: options.includeMembers ? { members: true } : {},
    });
    const [item] = await this.toListItems([unit], options.includeActorNames);
    const occupancyHistory =
      scope && !scope.familyId
        ? []
        : await this.occupancy.historyOfUnit(
            id,
            scope
              ? {
                  includeActorNames: false,
                  onlyFamilyId: scope.familyId ?? undefined,
                }
              : { includeActorNames: options.includeActorNames },
          );
    return Object.assign(item, { occupancyHistory });
  }

  /**
   * Buscar unidad por identificador (ej: "A-303", "Casa-5"). Ver
   * `includeMembers` en `findOne`.
   */
  async findByIdentifier(
    identifier: string,
    options: UnitLoadOptions = { includeMembers: true },
    scope: FamilyScope | null = null,
  ): Promise<Unit | null> {
    const ctx = await this.tenantContext.getContext();
    return this.unitRepo.findOne({
      where: this.withScope(
        scopeWhere({ identifier: identifier.toUpperCase() }, ctx),
        scope,
      ),
      relations: unitRelations(options),
    });
  }

  /**
   * Buscar unidades por bloque
   */
  async findByBlock(
    block: string,
    scope: FamilyScope | null = null,
  ): Promise<Unit[]> {
    const ctx = await this.tenantContext.getContext();
    return this.unitRepo.find({
      where: this.withScope(
        scopeWhere(
          {
            block: block.toUpperCase(),
            active: true,
          },
          ctx,
        ),
        scope,
      ),
      relations: ['families'],
      order: { number: 'ASC' },
    });
  }

  /**
   * Buscar unidades por piso
   */
  async findByFloor(
    floor: number,
    scope: FamilyScope | null = null,
  ): Promise<Unit[]> {
    const ctx = await this.tenantContext.getContext();
    return this.unitRepo.find({
      where: this.withScope(scopeWhere({ floor, active: true }, ctx), scope),
      relations: ['families'],
      order: { block: 'ASC', number: 'ASC' },
    });
  }

  /**
   * Buscar unidades por término de búsqueda (identifier, number)
   */
  async search(
    searchTerm: string,
    scope: FamilyScope | null = null,
  ): Promise<Unit[]> {
    // Comodines escapados y largo acotado (`containsPattern`): el texto es
    // literal. Sin término (o no string) devuelve todas, como antes.
    const pattern = containsPattern(searchTerm) ?? '%';
    const ctx = await this.tenantContext.getContext();

    return this.unitRepo.find({
      where: this.withScope(
        scopeWhere(
          [
            { identifier: ILike(pattern) },
            { number: ILike(pattern) },
          ] as FindOptionsWhere<Unit>[],
          ctx,
        ),
        scope,
      ),
      relations: ['families'],
      order: { identifier: 'ASC' },
    });
  }

  // ===========================================================================
  // Escrituras. Cada una corre en una transacción que bloquea la fila de la
  // unidad (`FOR UPDATE`): la asignación de una familia (FamiliesService) toma
  // el mismo lock, así que desactivar/eliminar y asignar no se cruzan.
  // ===========================================================================

  /** Unidad del condominio del actor (no eliminada) bloqueada hasta el fin de la transacción. */
  private async lockUnit(
    manager: EntityManager,
    id: string,
    options: { includeDeleted?: boolean } = {},
  ): Promise<Unit> {
    const ctx = await this.tenantContext.getContext();
    const unit = await manager.getRepository(Unit).findOne({
      where: scopeWhere({ id }, ctx),
      lock: { mode: 'pessimistic_write' },
      withDeleted: options.includeDeleted === true,
    });
    if (!unit) {
      throw new NotFoundException(`Unidad con ID ${id} no encontrada`);
    }
    return unit;
  }

  /** 409 si vive una familia (activa y no eliminada) en la unidad. */
  private async assertNoLiveFamily(
    manager: EntityManager,
    unit: Unit,
  ): Promise<void> {
    const live = await manager.getRepository(Family).findOne({
      where: { unit: { id: unit.id }, active: true },
      loadEagerRelations: false,
      select: { id: true, name: true },
    });
    if (live) {
      throw new ConflictException(
        unitOccupiedMessage(unit.identifier, live.name),
      );
    }
  }

  /**
   * Actualizar unidad. Desactivarla (`active: false`) aplica la MISMA regla
   * que eliminarla: 409 si vive una familia. Reactivarla limpia quién y cuándo
   * la desactivó. Una unidad eliminada responde 404.
   */
  async update(
    id: string,
    dto: UpdateUnitDto,
    actorId: string | null = null,
  ): Promise<Unit> {
    const saved = await this.dataSource.transaction(async (manager) => {
      const unit = await this.lockUnit(manager, id);
      const before = unit.identifier;

      if (dto.block !== undefined) {
        unit.block = emptyToNull(dto.block);
      }
      if (dto.number !== undefined) {
        unit.number = dto.number;
      }
      if (dto.floor !== undefined) {
        unit.floor = dto.floor;
      }
      if (dto.type !== undefined) {
        unit.type = emptyToNull(dto.type);
      }

      if (dto.active !== undefined && dto.active !== unit.active) {
        if (dto.active) {
          unit.active = true;
          unit.deactivatedAt = null;
          unit.deactivatedById = null;
        } else {
          await this.assertNoLiveFamily(manager, unit);
          unit.active = false;
          unit.deactivatedAt = new Date();
          unit.deactivatedById = actorId;
        }
      }

      unit.generateIdentifier();
      if (unit.identifier !== before) {
        // Verificar que no exista otra unidad con ese identifier en el
        // condominio DE LA UNIDAD (P5.C: con el contexto del super-admin, sin
        // filtro, chocaba con unidades de otros condominios).
        const clash = await manager.getRepository(Unit).findOne({
          where: {
            identifier: unit.identifier,
            id: Not(id),
            ...tenantWhereCondition(unit.organizationId),
          },
          select: { id: true },
        });
        if (clash) {
          throw duplicateIdentifier(unit.identifier);
        }
      }

      return this.saveOrConflict(manager.getRepository(Unit), unit);
    });

    this.logger.log(`Unidad actualizada: ${saved.identifier}`);
    return saved;
  }

  /**
   * Eliminar (borrado lógico) una unidad: 409 si vive una familia (mismo
   * mensaje que al desactivarla). Libera su identificador y suelta a las
   * familias inactivas que aún la conservaban. Restaurable.
   */
  async remove(id: string, actorId: string | null = null): Promise<void> {
    const identifier = await this.dataSource.transaction(async (manager) => {
      const unit = await this.lockUnit(manager, id);
      await this.assertNoLiveFamily(manager, unit);

      // Familias inactivas que conservaban la unidad (no la ocupaban: su
      // ocupación ya estaba cerrada). Reactivarlas exige volver a asignarles
      // una unidad disponible.
      await manager.query(
        `UPDATE "families" SET "unit_id" = NULL WHERE "unit_id" = $1 AND "deletedAt" IS NULL`,
        [id],
      );
      await manager
        .getRepository(Unit)
        .update({ id }, { deletedAt: new Date(), deletedById: actorId });
      return unit.identifier;
    });

    this.logger.log(`Unidad eliminada: ${identifier}`);
  }

  /**
   * Restaurar una unidad eliminada: vuelve con el estado (activa/desactivada)
   * que tenía y sin familia. 400 si no está eliminada; 409 si su identificador
   * ya lo tomó otra unidad.
   */
  async restore(id: string): Promise<Unit> {
    const restored = await this.dataSource.transaction(async (manager) => {
      const unit = await this.lockUnit(manager, id, { includeDeleted: true });
      if (!unit.deletedAt) {
        throw new BadRequestException('La unidad no está eliminada');
      }
      const clash = await manager.getRepository(Unit).findOne({
        where: {
          identifier: unit.identifier,
          ...tenantWhereCondition(unit.organizationId),
        },
        select: { id: true },
      });
      if (clash) {
        throw new ConflictException(
          `No se puede restaurar: ya existe otra unidad con el identificador "${unit.identifier}"`,
        );
      }
      try {
        await manager
          .getRepository(Unit)
          .update({ id }, { deletedAt: null, deletedById: null });
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw duplicateIdentifier(unit.identifier);
        }
        throw error;
      }
      return unit;
    });

    this.logger.log(`Unidad restaurada: ${restored.identifier}`);
    return this.findOne(id, { includeMembers: false });
  }

  /**
   * Obtener unidades disponibles (activas y sin familia viva asignada).
   */
  async findAvailable(): Promise<Unit[]> {
    const ctx = await this.tenantContext.getContext();
    const allUnits = await this.unitRepo.find({
      where: scopeWhere({ active: true }, ctx),
      relations: ['families'],
      order: { identifier: 'ASC' },
    });

    // Filtrar solo las que no tienen familias activas
    return allUnits.filter(
      (unit) => !unit.families || unit.families.every((f) => !f.active),
    );
  }

  /**
   * Obtener estadísticas de unidades del condominio del actor (P5.B; antes
   * contaba las de toda la plataforma). Super-admin: todas. Las eliminadas no
   * cuentan. (El listado paginado trae los mismos totales en `counts`.)
   */
  async getStats(): Promise<{
    total: number;
    occupied: number;
    available: number;
    inactive: number;
  }> {
    const ctx = await this.tenantContext.getContext();
    const [total, inactive] = await Promise.all([
      this.unitRepo.count({ where: scopeWhere({}, ctx) }),
      this.unitRepo.count({ where: scopeWhere({ active: false }, ctx) }),
    ]);

    const allActiveUnits = await this.unitRepo.find({
      where: scopeWhere({ active: true }, ctx),
      relations: ['families'],
    });

    // Contar unidades con al menos una familia activa
    const occupied = allActiveUnits.filter(
      (unit) => unit.families && unit.families.some((f) => f.active),
    ).length;

    const active = total - inactive;
    const available = active - occupied;

    return {
      total,
      occupied,
      available,
      inactive,
    };
  }

  /**
   * Obtener unidades con Conserje Digital habilitado
   * Usado por el Hub (Raspberry Pi) para cache local
   *
   * Fase 4 · P5.B: acotado al condominio del hub autenticado
   * (`request.hub.organizationId`, lo pasa el controller). Antes devolvía las
   * unidades de toda la plataforma. Un hub sin condominio asignado recibe una
   * lista vacía (no el "cajón nulo"). Una unidad eliminada o desactivada y una
   * familia eliminada o inactiva no figuran (TypeORM excluye las eliminadas de
   * la consulta y de la relación `families`).
   */
  async findWithAIEnabled(organizationId: string | null): Promise<
    Array<{
      houseNumber: string;
      hasAI: boolean;
      familyId: string;
    }>
  > {
    if (!organizationId) {
      return [];
    }
    const units = await this.unitRepo.find({
      where: { active: true, organizationId },
      relations: ['families'],
    });

    const aiEnabledUnits = units.filter(
      (unit) =>
        unit.families &&
        unit.families.some((f) => f.active && f.digitalConciergeEnabled),
    );

    return aiEnabledUnits.map((unit) => {
      const activeAIFamily = unit.families.find(
        (f) => f.active && f.digitalConciergeEnabled,
      );

      return {
        houseNumber: unit.identifier,
        hasAI: true,
        familyId: activeAIFamily?.id || '',
      };
    });
  }
}
