import {
  Controller,
  Post,
  Body,
  Get,
  Param,
  Put,
  Delete,
  UseGuards,
  Logger,
  Query,
  Req,
} from '@nestjs/common';
import { ParseUuidLowercasePipe } from '../common/validation/parse-uuid-lowercase.pipe';
import {
  ApiTags,
  ApiOperation,
  ApiBody,
  ApiHeader,
  ApiResponse,
  ApiBearerAuth,
  ApiUnauthorizedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiParam,
  ApiBadRequestResponse,
  ApiConflictResponse,
} from '@nestjs/swagger';
import { VehiclesService, type VehicleStats } from './vehicles.service';
import {
  VehicleActivityService,
  type ActiveVisitSummary,
  type VehicleActivity,
  type VehiclePassagesPage,
} from './vehicle-activity.service';
import {
  ListVehiclePassagesQueryDto,
  ListVehiclesQueryDto,
} from './dto/list-vehicles-query.dto';
import { CreateVehicleDto } from './dto/create-vehicle.dto';
import { UpdateVehicleDto } from './dto/update-vehicle.dto';
import { AuthGuard } from 'src/auth/auth.guard';
import { AuthorizationGuard } from 'src/auth/guards/authorization.guard';
import { RequirePermissions } from 'src/auth/decorators/permissions.decorator';
import {
  captureOldValue,
  type AuditCaptureRequest,
} from '../audit/audit-capture';
import { vehicleAuditSnapshot } from '../audit/audit-snapshots';
import { RateLimit } from '../common/rate-limit/rate-limit.decorator';
import {
  IdempotencyKey,
  skipAuditOnReplay,
} from '../common/idempotency/idempotency';
import { Auditable } from '../audit/decorators/auditable.decorator';
import { AuditModule, AuditAction } from '../audit/entities/audit-log.entity';
import {
  CurrentActor,
  canViewWholeCondominium,
  familyScopeOf,
  type TenantActor,
} from '../common/tenant/tenant-actor';
import { optionalEmbeddedUserFor } from '../users/user-summary';
import type { Vehicle } from './entities/vehicle.entity';
import { maskPlate } from '../common/privacy/pii-mask';

/**
 * Corrección P5 (cyber B3): el propietario embebido va como `{ id, name }`
 * para quien no ve el detalle de usuarios (sin `users.update`).
 */
function presentVehicle(vehicle: Vehicle, actor: TenantActor): PublicVehicle {
  // `scopeSince` is an internal anchor of the family scope: never serialised.
  const view: Partial<Vehicle> = {
    ...vehicle,
    owner: optionalEmbeddedUserFor(vehicle.owner, actor),
  };
  delete view.scopeSince;
  return view as PublicVehicle;
}

/** A vehicle as the API returns it (without internal columns). */
export type PublicVehicle = Omit<Vehicle, 'scopeSince'>;

/** A vehicle with its gate activity (list item and detail). */
export type VehicleView = PublicVehicle & VehicleActivity;

/** Detail of a vehicle: also names the visit that currently lets it in. */
export type VehicleDetailView = VehicleView & {
  /**
   * Only for actors that see the whole condominium: it names the visitor, so a
   * family-scoped actor always gets `null`.
   */
  activeVisit: ActiveVisitSummary | null;
};

/**
 * Vehículos. Fase 4 · P5.C (D12): cada ruta pasa el alcance por familia del
 * actor (`familyScopeOf`) al servicio. Sin `condominium.view-all` (el
 * Residente) solo ve y opera los vehículos suyos y de su familia; fuera de
 * alcance → 404. Reemplaza a `@FilterByUser`/`UserFilterInterceptor`.
 */
@ApiTags('Gestión de Vehículos')
@ApiBearerAuth('JWT-auth')
@Controller('vehicles')
@UseGuards(AuthGuard, AuthorizationGuard)
@ApiUnauthorizedResponse({ description: 'Token JWT inválido o expirado' })
export class VehiclesController {
  private readonly logger = new Logger(VehiclesController.name);

  constructor(
    private readonly svc: VehiclesService,
    private readonly activity: VehicleActivityService,
  ) {}

  /** Vehicles (owner reduced for the actor) plus their batched gate activity. */
  private async decorate(
    vehicles: Vehicle[],
    actor: TenantActor,
  ): Promise<VehicleView[]> {
    const activity = await this.activity.describe(
      vehicles,
      familyScopeOf(actor),
    );
    return vehicles.map((vehicle) => ({
      ...presentVehicle(vehicle, actor),
      lastPassage: activity.get(vehicle.id)?.lastPassage ?? null,
      household: activity.get(vehicle.id)?.household ?? null,
      hasActiveVisit: activity.get(vehicle.id)?.hasActiveVisit ?? false,
    }));
  }

  private async toDetail(
    vehicle: Vehicle,
    actor: TenantActor,
  ): Promise<VehicleDetailView> {
    // Resolve the visit BEFORE `decorate` reduces the owner: it only needs ids.
    const activeVisit = canViewWholeCondominium(actor)
      ? await this.activity.findActiveVisit(vehicle)
      : null;
    const [view] = await this.decorate([vehicle], actor);
    return { ...view, activeVisit };
  }

  @Post()
  @RequirePermissions('vehicles.create')
  @Auditable({
    module: AuditModule.VEHICLES,
    action: AuditAction.CREATE,
    entityType: 'Vehicle',
    description: 'Vehículo registrado en el sistema',
    captureResponse: true,
    // Una repetición con `Idempotency-Key` no es un registro nuevo.
    allowSkip: true,
  })
  @ApiOperation({
    summary: 'Registrar nuevo vehículo',
    description:
      'Crea un nuevo registro de vehículo en el sistema con su patente, marca, modelo y color. Acepta la cabecera opcional Idempotency-Key (UUID): repetir la petición con la misma clave devuelve el vehículo ya registrado (201) sin registrar otro.',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'UUID que identifica este intento de registro',
  })
  @ApiBody({
    type: CreateVehicleDto,
    description: 'Datos del vehículo a registrar',
    examples: {
      ejemplo1: {
        value: {
          plate: 'ABC123',
          brand: 'Toyota',
          model: 'Corolla',
          color: 'Blanco',
          familyId: '123e4567-e89b-12d3-a456-426614174000',
        },
      },
    },
  })
  @ApiResponse({
    status: 201,
    description: '✅ Vehículo registrado exitosamente',
    schema: {
      example: {
        id: '123e4567-e89b-12d3-a456-426614174000',
        plate: 'ABC123',
        brand: 'Toyota',
        model: 'Corolla',
        color: 'Blanco',
        familyId: '123e4567-e89b-12d3-a456-426614174000',
        createdAt: '2025-11-27T10:00:00.000Z',
      },
    },
  })
  @ApiBadRequestResponse({
    description:
      '❌ Datos inválidos (incluye vehicleType/accessLevel fuera del enum)',
  })
  @ApiConflictResponse({
    description: '❌ Ya existe un vehículo con esa patente en el condominio',
  })
  @ApiForbiddenResponse({
    description:
      '❌ No tiene permiso para registrar vehículos (requiere vehicles.create)',
  })
  async create(
    @Body() dto: CreateVehicleDto,
    @CurrentActor() actor: TenantActor,
    @IdempotencyKey() idempotencyKey: string | null,
    @Req() request: AuditCaptureRequest,
  ) {
    this.logger.log(
      `🚗 Registrando nuevo vehículo con patente: ${maskPlate(dto.plate)}`,
    );
    const result = await this.svc.createIdempotent(
      dto,
      familyScopeOf(actor),
      idempotencyKey ? { key: idempotencyKey, actorId: actor.userId } : null,
    );
    skipAuditOnReplay(request, result);
    return presentVehicle(result.entity, actor);
  }

  @Get()
  // `@RateLimit` ABOVE `@RequirePermissions`: the throttler runs after
  // authentication and counts per user.
  @RateLimit('vehicles-read')
  @RequirePermissions('vehicles.read')
  @ApiOperation({
    summary: 'Listar vehículos',
    description:
      'Página { items, total }. Con "condominium.view-all" (o super-admin): vehículos del condominio. Sin él: solo los suyos y los de su familia. Cada item suma lastPassage, household y hasActiveVisit.',
  })
  @ApiResponse({
    status: 200,
    description: '✅ Página de vehículos obtenida',
    schema: {
      example: {
        items: [
          {
            id: '123e4567-e89b-12d3-a456-426614174000',
            plate: 'ABCD12',
            brand: 'Toyota',
            model: 'Corolla',
            color: 'Blanco',
            accessLevel: 'residente',
            active: true,
            lastPassage: {
              at: '2026-12-05T14:30:00.000Z',
              direction: 'entry',
            },
            household: 'A-303',
            hasActiveVisit: false,
          },
        ],
        total: 1,
      },
    },
  })
  @ApiBadRequestResponse({ description: '❌ Parámetros de consulta inválidos' })
  @ApiForbiddenResponse({
    description:
      '❌ No tiene permiso para ver vehículos (requiere vehicles.read)',
  })
  async list(
    @Query() query: ListVehiclesQueryDto,
    @CurrentActor() actor: TenantActor,
  ): Promise<{ items: VehicleView[]; total: number }> {
    const { items, total } = await this.svc.listPage(
      query,
      familyScopeOf(actor),
    );
    return { items: await this.decorate(items, actor), total };
  }

  // Declared BEFORE `:id`: otherwise "stats" would be parsed as a UUID (400).
  @Get('stats')
  // `@RateLimit` ABOVE `@RequirePermissions`: the throttler runs after
  // authentication and counts per user.
  @RateLimit('vehicles-read')
  @RequirePermissions('vehicles.read')
  @ApiOperation({
    summary: 'Contadores de vehículos',
    description:
      'Totales para las pestañas de la lista, con el mismo alcance que GET /vehicles. residents + visits + service = total (cuentan activos e inactivos); inactive es un contador aparte que se superpone a los grupos.',
  })
  @ApiResponse({
    status: 200,
    description: '✅ Contadores obtenidos',
    schema: {
      example: {
        total: 12,
        residents: 8,
        visits: 3,
        service: 1,
        inactive: 2,
      },
    },
  })
  @ApiForbiddenResponse({
    description:
      '❌ No tiene permiso para ver vehículos (requiere vehicles.read)',
  })
  stats(@CurrentActor() actor: TenantActor): Promise<VehicleStats> {
    return this.svc.stats(familyScopeOf(actor));
  }

  @Get('plate/:plate')
  @RequirePermissions('vehicles.read')
  @ApiOperation({
    summary: 'Buscar vehículo por patente',
    description:
      'Busca un vehículo específico utilizando su número de patente.',
  })
  @ApiParam({
    name: 'plate',
    description: 'Patente del vehículo a buscar',
    example: 'ABC123',
  })
  @ApiResponse({
    status: 200,
    description: '✅ Vehículo encontrado',
    schema: {
      example: {
        id: '123e4567-e89b-12d3-a456-426614174000',
        plate: 'ABC123',
        brand: 'Toyota',
        model: 'Corolla',
        color: 'Blanco',
        familyId: '123e4567-e89b-12d3-a456-426614174000',
      },
    },
  })
  @ApiNotFoundResponse({
    description: '❌ Vehículo no encontrado con esa patente',
  })
  @ApiForbiddenResponse({
    description:
      '❌ No tiene permiso para ver vehículos (requiere vehicles.read)',
  })
  async findByPlate(
    @Param('plate') plate: string,
    @CurrentActor() actor: TenantActor,
  ) {
    this.logger.log(`🔍 Buscando vehículo con patente: ${maskPlate(plate)}`);
    // P5.B: acotado al condominio del actor; P5.C: y a su familia si no tiene
    // "condominium.view-all". Fuera de alcance o inexistente → 404. La patente
    // se normaliza en el servicio. Misma forma que `GET /vehicles/:id`.
    return this.toDetail(
      await this.svc.findByPlateForActorOrFail(plate, familyScopeOf(actor)),
      actor,
    );
  }

  @Get(':id')
  @RequirePermissions('vehicles.read')
  @ApiOperation({
    summary: 'Obtener vehículo por ID',
    description:
      'Vehículo del condominio del usuario. Sin "condominium.view-all": solo si es suyo o de su familia. Fuera de alcance o inexistente → 404.',
  })
  @ApiParam({ name: 'id', description: 'ID del vehículo (UUID)' })
  @ApiResponse({ status: 200, description: '✅ Vehículo encontrado' })
  @ApiBadRequestResponse({ description: '❌ El id no es un UUID' })
  @ApiNotFoundResponse({ description: '❌ Vehículo no encontrado' })
  @ApiForbiddenResponse({
    description:
      '❌ No tiene permiso para ver vehículos (requiere vehicles.read)',
  })
  async findOne(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @CurrentActor() actor: TenantActor,
  ): Promise<VehicleDetailView> {
    return this.toDetail(
      await this.svc.findOneForActorOrFail(id, familyScopeOf(actor)),
      actor,
    );
  }

  @Get(':id/passages')
  // `@RateLimit` ABOVE `@RequirePermissions`: the throttler runs after
  // authentication and counts per user.
  @RateLimit('vehicles-read')
  @RequirePermissions('vehicles.read')
  @ApiOperation({
    summary: 'Últimos pasos de un vehículo',
    description:
      'Últimos pasos por el portón de la patente exacta del vehículo, en su condominio, con el intento de acceso de cada uno y el conteo de los últimos 30 días. Sin "condominium.view-all": solo si el vehículo es suyo o de su familia (404 si no) y solo pasos desde el registro del vehículo.',
  })
  @ApiParam({ name: 'id', description: 'ID del vehículo (UUID)' })
  @ApiResponse({
    status: 200,
    description: '✅ Pasos obtenidos',
    schema: {
      example: {
        items: [
          {
            attemptId: '123e4567-e89b-12d3-a456-426614174000',
            at: '2026-12-05T14:30:00.000Z',
            direction: 'entry',
            cameraName: 'Portón principal',
            decision: 'Permitido',
            reason:
              'Apertura cancelada: persona en la puerta peatonal durante 30 s',
          },
        ],
        last30Days: 14,
      },
    },
  })
  @ApiBadRequestResponse({
    description: '❌ El id no es un UUID o limit inválido',
  })
  @ApiNotFoundResponse({ description: '❌ Vehículo no encontrado' })
  @ApiForbiddenResponse({
    description:
      '❌ No tiene permiso para ver vehículos (requiere vehicles.read)',
  })
  async passages(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @Query() query: ListVehiclePassagesQueryDto,
    @CurrentActor() actor: TenantActor,
  ): Promise<VehiclePassagesPage> {
    const scope = familyScopeOf(actor);
    // 404 outside the actor's tenant/family scope, before reading any passage.
    const vehicle = await this.svc.findOneForActorOrFail(id, scope);
    return this.activity.findPassages(vehicle, scope, query.limit);
  }

  @Put(':id')
  @RequirePermissions('vehicles.update')
  @Auditable({
    module: AuditModule.VEHICLES,
    action: AuditAction.UPDATE,
    entityType: 'Vehicle',
    description: 'Información de vehículo actualizada',
    captureOldValue: true,
    captureResponse: true,
    snapshot: vehicleAuditSnapshot,
  })
  @ApiOperation({
    summary: 'Actualizar datos de vehículo',
    description:
      'Actualiza la información de un vehículo existente (patente, marca, modelo, color).',
  })
  @ApiParam({
    name: 'id',
    description: 'ID del vehículo a actualizar',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  @ApiBody({
    type: UpdateVehicleDto,
    description: 'Datos parciales o completos del vehículo a actualizar',
    examples: {
      ejemplo1: {
        value: {
          color: 'Negro',
          model: 'Corolla 2024',
        },
      },
    },
  })
  @ApiResponse({
    status: 200,
    description: '✅ Vehículo actualizado exitosamente',
    schema: {
      example: {
        id: '123e4567-e89b-12d3-a456-426614174000',
        plate: 'ABC123',
        brand: 'Toyota',
        model: 'Corolla 2024',
        color: 'Negro',
        familyId: '123e4567-e89b-12d3-a456-426614174000',
        updatedAt: '2025-11-27T11:00:00.000Z',
      },
    },
  })
  @ApiNotFoundResponse({ description: '❌ Vehículo no encontrado' })
  @ApiBadRequestResponse({ description: '❌ Datos de actualización inválidos' })
  @ApiConflictResponse({
    description: '❌ Ya existe un vehículo con esa patente en el condominio',
  })
  @ApiForbiddenResponse({
    description:
      '❌ No tiene permiso para actualizar vehículos (requiere vehicles.update)',
  })
  async update(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @Body() dto: UpdateVehicleDto,
    @CurrentActor() actor: TenantActor,
    @Req() request: AuditCaptureRequest,
  ) {
    this.logger.log(`✏️ Actualizando vehículo ID: ${id}`);
    await captureOldValue(
      request,
      () => this.svc.findOneForActorOrFail(id, familyScopeOf(actor)),
      vehicleAuditSnapshot,
    );
    return presentVehicle(
      await this.svc.update(id, dto, familyScopeOf(actor)),
      actor,
    );
  }

  @Delete(':id')
  @RequirePermissions('vehicles.delete')
  @Auditable({
    module: AuditModule.VEHICLES,
    action: AuditAction.DELETE,
    entityType: 'Vehicle',
    description: 'Vehículo eliminado del sistema',
    captureOldValue: true,
  })
  @ApiOperation({
    summary: 'Eliminar vehículo',
    description:
      'Elimina un vehículo del sistema. Puede ser eliminación física o soft delete según configuración.',
  })
  @ApiParam({
    name: 'id',
    description: 'ID del vehículo a eliminar',
    example: '123e4567-e89b-12d3-a456-426614174000',
  })
  @ApiResponse({
    status: 200,
    description: '✅ Vehículo eliminado exitosamente',
    schema: {
      example: {
        message: 'Vehículo eliminado exitosamente',
        id: '123e4567-e89b-12d3-a456-426614174000',
      },
    },
  })
  @ApiNotFoundResponse({ description: '❌ Vehículo no encontrado' })
  @ApiConflictResponse({
    description: '❌ El vehículo está asociado a una o más visitas',
  })
  @ApiForbiddenResponse({
    description:
      '❌ No tiene permiso para eliminar vehículos (requiere vehicles.delete)',
  })
  async remove(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @CurrentActor() actor: TenantActor,
    @Req() request: AuditCaptureRequest,
  ) {
    this.logger.log(`🗑️ Eliminando vehículo ID: ${id}`);
    await captureOldValue(
      request,
      () => this.svc.findOneForActorOrFail(id, familyScopeOf(actor)),
      vehicleAuditSnapshot,
    );
    return this.svc.remove(id, familyScopeOf(actor));
  }
}
