import {
  Injectable,
  NotFoundException,
  ConflictException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import {
  Brackets,
  DataSource,
  IsNull,
  Repository,
  FindOptionsWhere,
  type SelectQueryBuilder,
} from 'typeorm';
import { Vehicle } from './entities/vehicle.entity';
import {
  CreateVehicleDto,
  VEHICLE_PLATE_MAX_LENGTH,
} from './dto/create-vehicle.dto';
import { UpdateVehicleDto } from './dto/update-vehicle.dto';
import {
  DEFAULT_VEHICLE_SORT,
  DEFAULT_VEHICLES_LIMIT,
  MAX_VEHICLES_LIMIT,
  type ListVehiclesQueryDto,
  type VehicleGroup,
} from './dto/list-vehicles-query.dto';
import { User } from '../users/entities/user.entity';
import { UsersService } from '../users/users.service';
import { NotificationsService } from '../notifications/notifications.service';
import { NotificationType } from '../notifications/entities/notification.entity';
import {
  assertReplayNotExpired,
  assertSameBody,
  hashIdempotentBody,
  IDEMPOTENT_RECORD_DELETED_MESSAGE,
  type IdempotencyContext,
  type IdempotentResult,
} from '../common/idempotency/idempotency';
import { TenantContextService } from '../common/tenant/tenant-context.service';
import {
  applyTenantFilter,
  isActiveMemberOfOrganization,
  scopeWhere,
} from '../common/tenant/tenant-context.util';
import type { FamilyScope } from '../common/tenant/tenant-actor';
import { VehicleAccessLevel, vehicleAccessLevelRank } from './vehicle-access';
import {
  isForeignKeyViolation,
  isUniqueViolation,
} from '../common/utils/unique-violation.util';
import { maskPlate } from '../common/privacy/pii-mask';
import {
  containsPattern,
  MAX_SEARCH_LENGTH,
} from '../common/utils/like-pattern.util';
import { normalizeChileanPlate } from '../common/utils/chilean-format.util';

/** Counters of `GET /vehicles/stats` (see `VehiclesService.stats` for the convention). */
export interface VehicleStats {
  total: number;
  residents: number;
  visits: number;
  service: number;
  inactive: number;
}

/** Datos del vehículo que van en las notificaciones al propietario. */
type VehicleNotificationData = Pick<
  Vehicle,
  'id' | 'plate' | 'brand' | 'model'
> &
  Partial<Pick<Vehicle, 'color' | 'year'>>;

@Injectable()
export class VehiclesService {
  private readonly logger = new Logger(VehiclesService.name);

  constructor(
    @InjectRepository(Vehicle) private readonly repo: Repository<Vehicle>,
    private readonly usersService: UsersService,
    private readonly notificationsService: NotificationsService,
    // Tarea #19 / P5.B (D12): scoping por tenant en create/listAll/update/
    // remove y en `findByPlate` sin condominio explícito (ver su docstring).
    // `findByOwnerIds` sigue sin scopear (uso interno vía ownerIds ya
    // resueltos por tenant en el caller).
    private readonly tenantContext: TenantContextService,
    // P5.B: membresía del propietario (`isActiveMemberOfOrganization`).
    @InjectDataSource()
    private readonly dataSource: DataSource,
  ) {}

  /**
   * Fase 4 · P5.B: el propietario debe ser miembro ACTIVO del condominio del
   * vehículo (tabla `member` + cuenta no deshabilitada). Si no, 403 (también
   * si el usuario no existe: no se distingue, no enumera usuarios). Un
   * vehículo sin condominio (super-admin o cuenta sin membresía, hasta P5.C)
   * no puede tener propietario.
   */
  private async assertOwnerIsMember(
    ownerId: string,
    organizationId: string | null,
  ): Promise<void> {
    const isMember =
      organizationId !== null &&
      (await isActiveMemberOfOrganization(
        ownerId,
        organizationId,
        this.dataSource,
      ));
    if (!isMember) {
      throw new ForbiddenException(
        'El propietario debe ser un miembro activo del condominio del vehículo',
      );
    }
  }

  /**
   * Guarda el vehículo; si la BD rechaza la patente por duplicada en el
   * condominio (índice UNIQUE `(organizationId, plate)`, P5.B) responde 409,
   * no 500.
   */
  private async saveOrConflict(vehicle: Vehicle): Promise<Vehicle> {
    try {
      return await this.repo.save(vehicle);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException(
          `Ya existe un vehículo con patente ${vehicle.plate} en este condominio`,
        );
      }
      throw error;
    }
  }

  /**
   * Ids de los usuarios cuyos vehículos alcanza un actor acotado a su familia
   * (Fase 4 · P5.C): él y los miembros de su familia; sin familia, solo él.
   */
  private async familyOwnerIds(scope: FamilyScope): Promise<string[]> {
    if (!scope.familyId) {
      return [scope.userId];
    }
    const members = await this.usersService.findByFamily(scope.familyId);
    return [...new Set([scope.userId, ...members.map((member) => member.id)])];
  }

  /**
   * Fase 4 · P5.C: un actor acotado a su familia solo asigna como propietario
   * a sí mismo o a un miembro de su familia (si no, 403).
   */
  private async assertOwnerInFamilyScope(
    ownerId: string,
    scope: FamilyScope | null,
  ): Promise<void> {
    if (!scope) {
      return;
    }
    if (!(await this.familyOwnerIds(scope)).includes(ownerId)) {
      throw new ForbiddenException(
        'Solo puedes registrar vehículos tuyos o de tu familia',
      );
    }
  }

  /**
   * Alta de un vehículo (`POST /vehicles`).
   *
   * Fase 4 · P5.C:
   *  - creación estricta: el condominio es el del actor; el super-admin debe
   *    indicar `organizationId` (400 sin él; 403 si lo envía otro actor; 403
   *    para un actor sin condominio);
   *  - un actor acotado a su familia (`scope`, sin `condominium.view-all`)
   *    registra vehículos suyos o de su familia: sin `ownerId`, el
   *    propietario es él mismo (si no, no vería el vehículo que creó).
   */
  async create(dto: CreateVehicleDto, scope: FamilyScope | null) {
    return (await this.createIdempotent(dto, scope, null)).entity;
  }

  /**
   * `create` con `Idempotency-Key` opcional: repetir la creación con la misma
   * clave (mismo autor y condominio) devuelve el vehículo registrado la primera
   * vez (`replayed: true`), sin registrar otro, sin avisar de nuevo y sin dar el
   * 409 de patente repetida que daría el segundo intento.
   */
  async createIdempotent(
    dto: CreateVehicleDto,
    scope: FamilyScope | null,
    idempotency: IdempotencyContext | null,
  ): Promise<IdempotentResult<Vehicle>> {
    const organizationId =
      await this.tenantContext.resolveCreationOrganizationId(
        dto.organizationId,
      );
    // Huella de lo que el cliente envió (el DTO ya validado), para detectar la
    // misma clave con otros datos.
    const bodyHash = idempotency ? hashIdempotentBody(dto) : null;
    if (idempotency) {
      const replay = await this.findIdempotentReplay(
        organizationId,
        idempotency,
        bodyHash,
        scope,
      );
      if (replay) {
        return { entity: replay, replayed: true };
      }
    }
    const ownerId = dto.ownerId ?? scope?.userId ?? null;
    if (ownerId) {
      await this.assertOwnerInFamilyScope(ownerId, scope);
    }

    const ent = this.repo.create({
      plate: dto.plate,
      brand: dto.brand ?? null,
      model: dto.model ?? null,
      color: dto.color ?? null,
      year: dto.year ?? null,
      vehicleType: dto.vehicleType ?? null,
      accessLevel: dto.accessLevel ?? null,
      // La columna es NOT NULL (default true): `null` respondía 500.
      active: dto.active ?? true,
      ownerId,
      // History visible to a family starts now (see `Vehicle.scopeSince`).
      scopeSince: new Date(),
    });
    ent.organizationId = organizationId;
    if (idempotency) {
      ent.idempotencyKey = idempotency.key;
      ent.idempotencyActorId = idempotency.actorId;
      ent.idempotencyBodyHash = bodyHash;
    }

    if (ownerId) {
      await this.assertOwnerIsMember(ownerId, organizationId);
    }

    let savedVehicle: Vehicle;
    try {
      savedVehicle = await this.saveOrConflict(ent);
    } catch (error) {
      // Dos peticiones con la misma clave a la vez: la BD deja pasar una y
      // rechaza la otra (según el índice que se revise primero, como patente
      // repetida o como clave repetida); esa devuelve el vehículo de la ganadora.
      const replay =
        idempotency && error instanceof ConflictException
          ? await this.findIdempotentReplay(
              organizationId,
              idempotency,
              bodyHash,
              scope,
            )
          : null;
      if (replay) {
        return { entity: replay, replayed: true };
      }
      throw error;
    }
    // La clave es un dato interno: no viaja en la respuesta.
    savedVehicle.idempotencyKey = undefined;
    savedVehicle.idempotencyActorId = undefined;
    savedVehicle.idempotencyBodyHash = undefined;

    this.logger.log(
      `Vehículo ${savedVehicle.id} (${maskPlate(savedVehicle.plate)}) registrado`,
    );

    // Notificar al propietario y familia
    if (savedVehicle.owner) {
      const ownerWithFamily = await this.usersService.findOneWithFamily(
        savedVehicle.owner.id,
      );
      await this.notifyVehicleAction(
        ownerWithFamily,
        savedVehicle,
        NotificationType.VEHICLE_REGISTERED,
        'Vehículo registrado',
        'registrado',
        savedVehicle.organizationId,
      );
    }

    return { entity: savedVehicle, replayed: false };
  }

  /**
   * El vehículo que ese autor registró con esa clave en el condominio, o
   * `null` si no hay. Responder una repetición es una lectura, así que aplica
   * las mismas reglas que `GET /vehicles/:id` (`findOneForActorOrFail`):
   *  - si ya no está en el condominio o alcance por familia de quien repite
   *    (p. ej. lo reasignaron a otra familia): 409 con el mismo mensaje que un
   *    registro eliminado, sin revelar nada más;
   *  - registrado hace más de 24 h: 409, no se devuelve ni se registra otro;
   *  - con otros datos que el primer intento: 422.
   */
  private async findIdempotentReplay(
    organizationId: string | null,
    idempotency: IdempotencyContext,
    bodyHash: string | null,
    scope: FamilyScope | null,
  ): Promise<Vehicle | null> {
    const stored = await this.repo.findOne({
      where: {
        organizationId: organizationId ?? IsNull(),
        idempotencyActorId: idempotency.actorId,
        idempotencyKey: idempotency.key,
      },
      // La huella es `select: false`: solo se lee aquí, nunca viaja en respuestas.
      select: { id: true, createdAt: true, idempotencyBodyHash: true },
    });
    if (!stored) {
      return null;
    }
    let vehicle: Vehicle;
    try {
      vehicle = await this.findOneForActorOrFail(stored.id, scope);
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw new ConflictException(IDEMPOTENT_RECORD_DELETED_MESSAGE);
      }
      throw error;
    }
    assertReplayNotExpired(stored.createdAt);
    if (bodyHash !== null) {
      assertSameBody(stored.idempotencyBodyHash, bodyHash);
    }
    return vehicle;
  }

  /**
   * 404 si el vehículo está fuera del alcance por familia del actor (Fase 4 ·
   * P5.C): solo los de él o de su familia. Un vehículo sin propietario
   * (temporal de visitante) no es de ninguna familia.
   */
  private async assertVehicleInFamilyScope(
    vehicle: Vehicle,
    scope: FamilyScope | null,
    notFoundMessage: string,
  ): Promise<void> {
    if (!scope) {
      return;
    }
    const ownerId = vehicle.ownerId ?? vehicle.owner?.id ?? null;
    if (!ownerId || !(await this.familyOwnerIds(scope)).includes(ownerId)) {
      throw new NotFoundException(notFoundMessage);
    }
  }

  /**
   * Vehículo por id del condominio del actor (super-admin: cualquiera) y, si
   * el actor está acotado a su familia, de él o de su familia. 404 si no
   * existe o está fuera de alcance (P5.B: antes `update`/`remove` lo buscaban
   * en toda la plataforma; P5.C: alcance por familia). Lo usa también
   * `GET /vehicles/:id`.
   */
  async findOneForActorOrFail(
    id: string,
    scope: FamilyScope | null,
  ): Promise<Vehicle> {
    const ctx = await this.tenantContext.getContext();
    const vehicle = await this.repo.findOne({
      where: scopeWhere({ id }, ctx),
      relations: ['owner'],
    });
    const notFoundMessage = `Vehículo con ID ${id} no encontrado`;
    if (!vehicle) {
      throw new NotFoundException(notFoundMessage);
    }
    await this.assertVehicleInFamilyScope(vehicle, scope, notFoundMessage);
    return vehicle;
  }

  /**
   * Corrección P5 (cyber M1, revocación del Administrador): un actor acotado
   * a su familia (`scope`) no reactiva un vehículo desactivado, no le sube el
   * nivel de acceso (`vehicleAccessLevelRank`; solo puede bajarlo) y no le
   * cambia la patente (QA R2). 403 si no. Al CREAR sí puede usar `residente` (decisión de Benjamin,
   * 2026-10-09: el vehículo que registra un residente abre de inmediato).
   */
  private assertNoPrivilegeEscalation(
    vehicle: Vehicle,
    dto: UpdateVehicleDto,
    scope: FamilyScope | null,
  ): void {
    if (!scope) {
      return;
    }
    // Corrección P5 (QA R2): la patente es la identidad del vehículo ante el
    // portón; desde la familia no se cambia (se borra y se registra de nuevo,
    // sujeto a que el vehículo esté activo, ver `remove`).
    if (
      dto.plate !== undefined &&
      normalizeChileanPlate(dto.plate) !== normalizeChileanPlate(vehicle.plate)
    ) {
      throw new ForbiddenException(
        'No puedes cambiar la patente de un vehículo: elimínalo y regístralo de nuevo',
      );
    }
    if (dto.active === true && vehicle.active === false) {
      throw new ForbiddenException(
        'Solo la administración del condominio puede reactivar un vehículo',
      );
    }
    if (
      dto.accessLevel !== undefined &&
      vehicleAccessLevelRank(dto.accessLevel) >
        vehicleAccessLevelRank(vehicle.accessLevel)
    ) {
      throw new ForbiddenException(
        'Solo la administración del condominio puede subir el nivel de acceso de un vehículo',
      );
    }
  }

  /**
   * `PUT /vehicles/:id`. Fase 4 · P5.C: un actor acotado a su familia solo
   * edita vehículos suyos o de su familia (404 si no) y solo les asigna como
   * propietario a sí mismo o a un miembro de su familia (403 si no).
   */
  async update(id: string, dto: UpdateVehicleDto, scope: FamilyScope | null) {
    const vehicle = await this.findOneForActorOrFail(id, scope);
    this.assertNoPrivilegeEscalation(vehicle, dto, scope);

    // Update fields. A family-scoped actor NEVER rewrites the stored plate:
    // `assertNoPrivilegeEscalation` already rejected a different plate, so a
    // resend of the same plate in another spelling is ignored (a legacy
    // "KJ-TR42" stays as is). Only the administration may rewrite it.
    let historyAnchorMoves = false;
    if (dto.plate !== undefined && !scope) {
      historyAnchorMoves =
        normalizeChileanPlate(dto.plate) !==
        normalizeChileanPlate(vehicle.plate);
      vehicle.plate = dto.plate;
    }
    if (dto.brand !== undefined) vehicle.brand = dto.brand ?? null;
    if (dto.model !== undefined) vehicle.model = dto.model ?? null;
    if (dto.color !== undefined) vehicle.color = dto.color ?? null;
    if (dto.year !== undefined) vehicle.year = dto.year ?? null;
    if (dto.vehicleType !== undefined)
      vehicle.vehicleType = dto.vehicleType ?? null;
    if (dto.accessLevel !== undefined)
      vehicle.accessLevel = dto.accessLevel ?? null;
    // `active` es NOT NULL: un `null` explícito no cambia el estado (antes 500).
    if (typeof dto.active === 'boolean') vehicle.active = dto.active;

    // Update owner relation if ownerId is provided. La relación `owner` viene
    // cargada y TypeORM la prioriza sobre la columna `ownerId` al guardar:
    // se reemplazan ambas, si no el cambio de propietario se ignoraba.
    if (dto.ownerId !== undefined) {
      if ((dto.ownerId || null) !== vehicle.ownerId) {
        historyAnchorMoves = true;
      }
      if (dto.ownerId) {
        // P5.C: el propietario nuevo, del alcance por familia del actor.
        await this.assertOwnerInFamilyScope(dto.ownerId, scope);
        // P5.B: miembro activo del condominio del vehículo (si no, 403).
        await this.assertOwnerIsMember(dto.ownerId, vehicle.organizationId);
        vehicle.ownerId = dto.ownerId;
        vehicle.owner = { id: dto.ownerId } as User;
      } else {
        // Corrección P5 (QA): `ownerId: null` quita el propietario. Solo con
        // `condominium.view-all`: desde la familia el vehículo dejaría de ser
        // suyo (y de verse).
        if (scope) {
          throw new ForbiddenException(
            'Solo la administración del condominio puede quitar el propietario de un vehículo',
          );
        }
        vehicle.ownerId = null;
        vehicle.owner = null;
      }
    }

    if (historyAnchorMoves) {
      // New owner or new plate: what happened before is not theirs to see.
      vehicle.scopeSince = new Date();
    }

    const savedVehicle = await this.saveOrConflict(vehicle);

    this.logger.log(
      `Vehículo ${savedVehicle.id} (${maskPlate(savedVehicle.plate)}) actualizado`,
    );

    // Notificar si tiene propietario
    if (savedVehicle.owner) {
      const ownerWithFamily = await this.usersService.findOneWithFamily(
        savedVehicle.owner.id,
      );
      await this.notifyVehicleAction(
        ownerWithFamily,
        savedVehicle,
        NotificationType.VEHICLE_UPDATED,
        'Vehículo actualizado',
        'actualizado',
        savedVehicle.organizationId,
      );
    }

    return savedVehicle;
  }

  /** `DELETE /vehicles/:id` (P5.C: con el mismo alcance por familia que `update`). */
  async remove(id: string, scope: FamilyScope | null) {
    const vehicle = await this.findOneForActorOrFail(id, scope);
    // Corrección P5 (QA R1 / cyber M1): un vehículo desactivado por la
    // administración no lo borra la familia (borrarlo y registrarlo de nuevo
    // como `residente` deshacía la revocación).
    if (scope && vehicle.active === false) {
      throw new ForbiddenException(
        'Solo la administración del condominio puede eliminar un vehículo desactivado',
      );
    }

    const vehicleData: VehicleNotificationData = {
      id: vehicle.id,
      plate: vehicle.plate,
      brand: vehicle.brand,
      model: vehicle.model,
    };

    const owner = vehicle.owner;

    try {
      await this.repo.remove(vehicle);
    } catch (error) {
      // Manejar error de restricción de clave foránea
      if (isForeignKeyViolation(error)) {
        const vehicleDesc =
          vehicle.brand && vehicle.model
            ? `${vehicle.brand} ${vehicle.model} (${vehicle.plate})`
            : `con patente ${vehicle.plate}`;

        throw new ConflictException(
          `No se puede eliminar el vehículo ${vehicleDesc} porque está asociado a una o más visitas. ` +
            `Primero debes eliminar o modificar las visitas que usan este vehículo.`,
        );
      }
      throw error; // Re-lanzar otros errores
    }

    this.logger.log(
      `Vehículo ${id} (${maskPlate(vehicleData.plate)}) eliminado`,
    );

    // Notificar si tenía propietario
    if (owner) {
      const ownerWithFamily = await this.usersService.findOneWithFamily(
        owner.id,
      );
      await this.notifyVehicleAction(
        ownerWithFamily,
        vehicleData,
        NotificationType.VEHICLE_REMOVED,
        'Vehículo eliminado',
        'eliminado',
        vehicle.organizationId,
      );
    }

    return { message: 'Vehículo eliminado exitosamente' };
  }

  /**
   * Avisa (`vehicle.changed`) al propietario y a su familia de una acción sobre
   * un vehículo: dos textos (al propietario "tu vehículo...", a la familia
   * "X ... el vehículo"). Mejor esfuerzo: la tubería no lanza. La patente va
   * enmascarada (el aviso se guarda 90 días); el detalle se ve en Vehículos.
   */
  private async notifyVehicleAction(
    owner: User,
    vehicle: VehicleNotificationData,
    type: NotificationType,
    title: string,
    action: string,
    organizationId: string | null,
  ) {
    const maskedPlate = maskPlate(vehicle.plate);
    const vehicleDesc =
      vehicle.brand && vehicle.model
        ? `${vehicle.brand} ${vehicle.model} (${maskedPlate})`
        : `patente ${maskedPlate}`;

    // Al propietario
    await this.notificationsService.notify({
      eventKey: 'vehicle.changed',
      legacyType: type,
      recipients: { organizationId, userIds: [owner.id] },
      title,
      message: `Tu vehículo ${vehicleDesc} fue ${action}.`,
      data: { vehicleId: vehicle.id, plate: maskedPlate },
    });

    // A la familia, si existe
    if (owner.family?.members) {
      const familyMemberIds = owner.family.members
        .filter((member) => member.id !== owner.id)
        .map((member) => member.id);
      if (familyMemberIds.length > 0) {
        await this.notificationsService.notify({
          eventKey: 'vehicle.changed',
          legacyType: type,
          recipients: { organizationId, userIds: familyMemberIds },
          title: `${title} en tu familia`,
          message: `${owner.name} ${action === 'eliminado' ? 'eliminó' : action === 'registrado' ? 'registró' : 'actualizó'} el vehículo ${vehicleDesc}.`,
          data: {
            vehicleId: vehicle.id,
            plate: maskedPlate,
            ownerId: owner.id,
          },
        });
      }
    }
  }

  /**
   * Buscar vehículo por patente.
   *
   * `options.organizationId`: fix cross-tenant (feature/cierre-fases-1-2) —
   * cuando se provee, acota la búsqueda a ESE condominio (usado por
   * DetectionsService en el camino de apertura autónoma del portón, con el
   * organizationId de la CÁMARA, sin actor humano).
   *
   * Fase 4 · P5.B: sin ese parámetro ya NO busca en toda la plataforma: se
   * acota al condominio del actor de la request (`TenantContextService`,
   * super-admin: todos). Lo usan `GET /vehicles/plate/:plate` y la tool
   * `consultar_vehiculo`. Con la patente única POR condominio, una búsqueda
   * global podía devolver el vehículo de otro condominio aunque el propio
   * existiera.
   */
  async findByPlate(plate: string, options?: { organizationId?: string }) {
    const where: FindOptionsWhere<Vehicle> = options?.organizationId
      ? { plate, organizationId: options.organizationId }
      : (scopeWhere(
          { plate },
          await this.tenantContext.getContext(),
        ) as FindOptionsWhere<Vehicle>);
    return this.repo.findOne({ where, relations: ['owner'] });
  }

  /**
   * `findByPlate` acotado al actor, con 404 si no existe en su condominio o
   * (P5.C) si está fuera de su alcance por familia.
   */
  async findByPlateForActorOrFail(
    plate: string,
    scope: FamilyScope | null,
  ): Promise<Vehicle> {
    // The gate stores and compares plates normalised: "kj-tr 42" finds KJTR42.
    // An empty or over-long result cannot match any vehicle (no query needed).
    const normalized = normalizeChileanPlate(plate.slice(0, MAX_SEARCH_LENGTH));
    const notFoundMessage = `No se encontró un vehículo con patente ${normalized}`;
    const vehicle =
      normalized.length > 0 && normalized.length <= VEHICLE_PLATE_MAX_LENGTH
        ? await this.findByPlate(normalized)
        : null;
    if (!vehicle) {
      throw new NotFoundException(notFoundMessage);
    }
    await this.assertVehicleInFamilyScope(vehicle, scope, notFoundMessage);
    return vehicle;
  }

  /**
   * Base query of the list and the stats: vehicles of the actor's condominium
   * (super-admin: all) and, Fase 4 · P5.C, with `scope` (actor without
   * `condominium.view-all`) only their own and their family's; without a
   * family, only their own. The family filter is ADDED to the tenant one
   * (`andWhere`). It replaced the `UserFilterInterceptor`, which decided
   * "admin" by role name and left a non-admin without family unfiltered.
   */
  private async scopedQuery(
    scope: FamilyScope | null,
  ): Promise<SelectQueryBuilder<Vehicle>> {
    const ctx = await this.tenantContext.getContext();
    const query = this.repo.createQueryBuilder('vehicle');
    applyTenantFilter(query, 'vehicle', ctx);
    if (scope) {
      query.andWhere('vehicle."ownerId" IN (:...familyOwnerIds)', {
        familyOwnerIds: await this.familyOwnerIds(scope),
      });
    }
    return query;
  }

  /**
   * SQL condition of each list group, by access level. `service` is the
   * complement: `servicio`, no level and any unrecognised value, since the
   * gate treats all of them alike (the concierge decides).
   */
  private static groupCondition(group: VehicleGroup): string {
    switch (group) {
      case 'residents':
        return 'vehicle."accessLevel" = :residentLevel';
      case 'visits':
        return 'vehicle."accessLevel" = :visitorLevel';
      case 'service':
        return '(vehicle."accessLevel" IS NULL OR vehicle."accessLevel" NOT IN (:residentLevel, :visitorLevel))';
    }
  }

  private static readonly GROUP_PARAMETERS = {
    residentLevel: VehicleAccessLevel.RESIDENT,
    visitorLevel: VehicleAccessLevel.VISITOR,
  };

  /**
   * Latest gate activity of the vehicle, as a correlated subquery over
   * `vehicle_passages` (index `(organizationId, plate, lastSeenAt)`). With a
   * family scope only passages since `vehicle.scopeSince` count, as in
   * `VehicleActivityService`; a scope without family sees none (same policy
   * as `DetectionsService.familyPlates`).
   *
   * Known limits (documented, accepted):
   *  - it compares the plate AS STORED so the index is used: a legacy plate
   *    the normalisation migration skipped (collision) sorts as "no passages"
   *    even if it has some;
   *  - it counts any passage, while `GET /vehicles/:id/passages` lists only
   *    passages that produced an access attempt;
   *  - offset pagination over this order can repeat or skip a row if passages
   *    arrive between two page requests.
   */
  private static lastPassageSql(scope: FamilyScope | null): string {
    if (scope && !scope.familyId) {
      return 'NULL::timestamptz';
    }
    const since = scope ? ' AND p."lastSeenAt" >= vehicle."scopeSince"' : '';
    return `(SELECT MAX(p."lastSeenAt") FROM "vehicle_passages" p WHERE p."organizationId" = vehicle."organizationId" AND p."plate" = vehicle."plate" AND p."anonymizedAt" IS NULL${since})`;
  }

  /**
   * `GET /vehicles`: one page of vehicles `{ items, total }` with the filters
   * of `ListVehiclesQueryDto`. The owner is joined (ManyToOne: no row
   * multiplication, so `limit/offset` is safe, unlike `take/skip`, which
   * breaks ordering by a computed column).
   *
   * Search is a literal "contains" (`containsPattern` escapes `%`, `_` and
   * `\`) over the normalised plate, brand, model and owner name; the pattern
   * is always a bound parameter.
   *
   * Groups count active AND inactive vehicles unless `active` is given, the
   * same rule `stats` uses, so a tab's counter equals its list length.
   */
  async listPage(
    query: ListVehiclesQueryDto,
    scope: FamilyScope | null,
  ): Promise<{ items: Vehicle[]; total: number }> {
    const qb = (await this.scopedQuery(scope)).leftJoinAndSelect(
      'vehicle.owner',
      'owner',
    );

    if (query.group) {
      qb.andWhere(
        VehiclesService.groupCondition(query.group),
        VehiclesService.GROUP_PARAMETERS,
      );
    }
    if (query.active !== undefined) {
      qb.andWhere('COALESCE(vehicle."active", true) = :activeFilter', {
        activeFilter: query.active,
      });
    }

    const text = containsPattern(query.search);
    if (text) {
      const plate = containsPattern(
        normalizeChileanPlate((query.search ?? '').slice(0, MAX_SEARCH_LENGTH)),
      );
      qb.andWhere(
        new Brackets((search) => {
          search
            .where('vehicle.brand ILIKE :searchText', { searchText: text })
            .orWhere('vehicle.model ILIKE :searchText', { searchText: text })
            .orWhere('owner.name ILIKE :searchText', { searchText: text });
          if (plate) {
            search.orWhere('vehicle.plate ILIKE :searchPlate', {
              searchPlate: plate,
            });
          }
        }),
      );
    }

    const total = await qb.getCount();

    switch (query.sort ?? DEFAULT_VEHICLE_SORT) {
      case 'plate':
        qb.orderBy('vehicle.plate', 'ASC');
        break;
      case 'recent':
        qb.orderBy('vehicle.createdAt', 'DESC');
        break;
      case 'activity':
        qb.addSelect(VehiclesService.lastPassageSql(scope), 'lastPassageAt');
        qb.orderBy('"lastPassageAt"', 'DESC', 'NULLS LAST');
        qb.addOrderBy('vehicle.createdAt', 'DESC');
        break;
    }
    qb.addOrderBy('vehicle.id', 'DESC');

    const items = await qb
      .limit(
        Math.min(query.limit ?? DEFAULT_VEHICLES_LIMIT, MAX_VEHICLES_LIMIT),
      )
      .offset(query.offset ?? 0)
      .getMany();
    return { items, total };
  }

  /**
   * `GET /vehicles/stats`: counters for the list tabs, with the same scope as
   * the list. Convention (kept in sync with `listPage`): the three groups count
   * ALL vehicles of that level, active or not; `inactive` is a separate
   * transversal counter (not a group), and `total` is every vehicle. So
   * `residents + visits + service === total`, and `inactive` overlaps them.
   */
  async stats(scope: FamilyScope | null): Promise<VehicleStats> {
    const row = await (
      await this.scopedQuery(scope)
    )
      .select('COUNT(*)', 'total')
      .addSelect(
        `COUNT(*) FILTER (WHERE ${VehiclesService.groupCondition('residents')})`,
        'residents',
      )
      .addSelect(
        `COUNT(*) FILTER (WHERE ${VehiclesService.groupCondition('visits')})`,
        'visits',
      )
      .addSelect(
        `COUNT(*) FILTER (WHERE ${VehiclesService.groupCondition('service')})`,
        'service',
      )
      .addSelect(
        'COUNT(*) FILTER (WHERE COALESCE(vehicle."active", true) = false)',
        'inactive',
      )
      .setParameters(VehiclesService.GROUP_PARAMETERS)
      .getRawOne<Record<keyof VehicleStats, string>>();
    return {
      total: Number(row?.total ?? 0),
      residents: Number(row?.residents ?? 0),
      visits: Number(row?.visits ?? 0),
      service: Number(row?.service ?? 0),
      inactive: Number(row?.inactive ?? 0),
    };
  }

  /**
   * Busca vehículos por múltiples IDs de propietarios
   * Útil para obtener todos los vehículos de una familia
   */
  async findByOwnerIds(ownerIds: string[]) {
    if (!ownerIds || ownerIds.length === 0) {
      return [];
    }

    return this.repo
      .createQueryBuilder('vehicle')
      .leftJoinAndSelect('vehicle.owner', 'owner')
      .where('vehicle.ownerId IN (:...ownerIds)', { ownerIds })
      .getMany();
  }
}
