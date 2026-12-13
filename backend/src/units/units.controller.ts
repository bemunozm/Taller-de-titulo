import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ParseUuidLowercasePipe } from '../common/validation/parse-uuid-lowercase.pipe';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiQuery,
  ApiHeader,
} from '@nestjs/swagger';
import { UnitsService } from './units.service';
import { CreateUnitDto } from './dto/create-unit.dto';
import { UpdateUnitDto } from './dto/update-unit.dto';
import { CreateBulkUnitsDto } from './dto/create-bulk-units.dto';
import { ListUnitsQueryDto } from './dto/list-units-query.dto';
import { AuthGuard } from '../auth/auth.guard';
import { AuthorizationGuard } from '../auth/guards/authorization.guard';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import { Public } from '../auth/decorators/public.decorator';
import { Auditable } from '../audit/decorators/auditable.decorator';
import { AuditAction, AuditModule } from '../audit/entities/audit-log.entity';
import { HubAuthGuard } from '../hub/guards/hub-auth.guard';
import type { AuthenticatedHub } from '../hub/guards/hub-auth.guard';
import {
  CurrentActor,
  canViewWholeCondominium,
  familyScopeOf,
  hasActorPermission,
  type TenantActor,
} from '../common/tenant/tenant-actor';
import { embeddedUserFor } from '../users/user-summary';
import type { Unit } from './entities/unit.entity';

/** Permiso que habilita ver, abrir y restaurar unidades eliminadas. */
const UNITS_DELETE_PERMISSION = 'units.delete';

/** La request tal como la lee la auditoría: `oldValue` es el estado previo de `@Auditable({ captureOldValue })`. */
interface AuditedRequest {
  oldValue?: unknown;
}

/**
 * Estado previo de una unidad para la auditoría: solo los campos de la ficha
 * (la unidad no lleva datos personales; no se copian familias ni miembros).
 */
function unitAuditSnapshot(unit: Unit): Record<string, unknown> {
  return {
    id: unit.id,
    organizationId: unit.organizationId,
    block: unit.block,
    number: unit.number,
    identifier: unit.identifier,
    floor: unit.floor,
    type: unit.type,
    active: unit.active,
    deactivatedAt: unit.deactivatedAt,
    deactivatedById: unit.deactivatedById,
  };
}

/** Request de `GET /units/ai-enabled` tras `HubAuthGuard`. */
interface HubRequest {
  hub?: AuthenticatedHub;
}

/**
 * Corrección P5 (cyber M2 / B3): los miembros de las familias de la unidad
 * solo se cargan con `condominium.view-all` y, para quien no ve el detalle
 * de usuarios (sin `users.update`), van como `{ id, name }`.
 */
function presentUnit<T extends Unit>(unit: T, actor: TenantActor): T {
  for (const family of unit.families ?? []) {
    if (family.members) {
      family.members = family.members.map((member) =>
        embeddedUserFor(member, actor),
      );
    }
  }
  return unit;
}

/**
 * Unidades. Todas las lecturas se acotan al condominio del actor y, sin
 * `condominium.view-all` (el Residente), a SU propia unidad. Las escrituras
 * son auditadas (`AuditModule.UNITS`).
 */
@ApiTags('Units')
@ApiBearerAuth()
@UseGuards(AuthGuard, AuthorizationGuard)
@Controller('units')
export class UnitsController {
  constructor(private readonly unitsService: UnitsService) {}

  @Post()
  @RequirePermissions('units.create')
  @Auditable({
    module: AuditModule.UNITS,
    action: AuditAction.CREATE,
    entityType: 'Unit',
    description: 'Unidad creada',
    captureResponse: true,
  })
  @ApiOperation({ summary: 'Crear nueva unidad' })
  @ApiResponse({ status: 201, description: 'Unidad creada exitosamente' })
  @ApiResponse({
    status: 409,
    description: 'Identificador de unidad duplicado',
  })
  create(
    @Body() createUnitDto: CreateUnitDto,
    @CurrentActor() actor: TenantActor,
  ) {
    return this.unitsService.create(createUnitDto, actor.userId);
  }

  @Post('bulk')
  @RequirePermissions('units.create')
  @Auditable({
    module: AuditModule.UNITS,
    action: AuditAction.CREATE,
    entityType: 'Unit',
    description: 'Unidades creadas en rango',
    captureResponse: false,
  })
  @ApiOperation({ summary: 'Crear múltiples unidades en rango' })
  @ApiResponse({
    status: 201,
    description: 'Unidades creadas exitosamente',
    schema: {
      example: {
        created: [
          { id: 'uuid', identifier: 'A-101', block: 'A', number: '101' },
        ],
        skipped: ['A-105'],
        total: 10,
      },
    },
  })
  @ApiResponse({ status: 400, description: 'Rango inválido' })
  createBulk(
    @Body() createBulkUnitsDto: CreateBulkUnitsDto,
    @CurrentActor() actor: TenantActor,
  ) {
    return this.unitsService.createBulk(createBulkUnitsDto, actor.userId);
  }

  @Get()
  @RequirePermissions('units.read')
  @ApiOperation({
    summary: 'Listar unidades (paginado, con búsqueda y filtro de estado)',
  })
  @ApiResponse({
    status: 200,
    description: '{ items, total, counts, page, limit }',
  })
  findAll(
    @Query() query: ListUnitsQueryDto,
    @CurrentActor() actor: TenantActor,
  ) {
    return this.unitsService.listForActor(query, familyScopeOf(actor), {
      includeActorNames: canViewWholeCondominium(actor),
      includeDeleted: hasActorPermission(actor, UNITS_DELETE_PERMISSION),
    });
  }

  @Get('available')
  @RequirePermissions('units.view-available')
  @ApiOperation({
    summary: 'Obtener unidades disponibles (sin familia asignada)',
  })
  @ApiResponse({ status: 200, description: 'Lista de unidades disponibles' })
  findAvailable() {
    return this.unitsService.findAvailable();
  }

  @Get('stats')
  @RequirePermissions('units.view-stats')
  @ApiOperation({ summary: 'Obtener estadísticas de unidades' })
  @ApiResponse({ status: 200, description: 'Estadísticas de ocupación' })
  getStats() {
    return this.unitsService.getStats();
  }

  /**
   * Endpoint para sincronización de cache del Hub (Raspberry Pi), con
   * `HubAuthGuard` (credenciales por-hub, igual que `/concierge/*`).
   * `@Public()` evita que el `AuthGuard` de clase (sesión humana) lo bloquee.
   */
  @Public()
  @UseGuards(HubAuthGuard)
  @Get('ai-enabled')
  @ApiOperation({
    summary: 'Obtener unidades con Conserje Digital habilitado (para Hub)',
  })
  @ApiHeader({
    name: 'X-Hub-Secret',
    description: 'Secret propio del Hub (provisionado vía POST /hubs)',
    required: true,
  })
  @ApiHeader({
    name: 'X-Hub-Id',
    description: 'Identificador del Hub físico',
    required: true,
  })
  @ApiResponse({
    status: 200,
    description: 'Lista de unidades con IA habilitada',
    schema: {
      example: [{ houseNumber: 'A-504', hasAI: true, familyId: 'uuid-123' }],
    },
  })
  @ApiResponse({
    status: 401,
    description: 'Hub secret/hubId inválido o faltante',
  })
  async getAIEnabledUnits(@Req() req: HubRequest) {
    // P5.B: solo las unidades del condominio del hub autenticado (sin
    // condominio asignado → lista vacía).
    return this.unitsService.findWithAIEnabled(req.hub?.organizationId ?? null);
  }

  @Get('search')
  @RequirePermissions('units.search')
  @ApiOperation({ summary: 'Buscar unidades por término' })
  @ApiQuery({ name: 'term', required: true, type: String })
  @ApiResponse({ status: 200, description: 'Resultados de búsqueda' })
  async search(
    @Query('term') term: string,
    @CurrentActor() actor: TenantActor,
  ) {
    const units = await this.unitsService.search(term, familyScopeOf(actor));
    return units.map((unit) => presentUnit(unit, actor));
  }

  @Get('block/:block')
  @RequirePermissions('units.read')
  @ApiOperation({ summary: 'Obtener unidades por bloque' })
  @ApiResponse({ status: 200, description: 'Unidades del bloque especificado' })
  findByBlock(
    @Param('block') block: string,
    @CurrentActor() actor: TenantActor,
  ) {
    return this.unitsService.findByBlock(block, familyScopeOf(actor));
  }

  @Get('floor/:floor')
  @RequirePermissions('units.read')
  @ApiOperation({ summary: 'Obtener unidades por piso' })
  @ApiResponse({ status: 200, description: 'Unidades del piso especificado' })
  findByFloor(
    @Param('floor') floor: string,
    @CurrentActor() actor: TenantActor,
  ) {
    return this.unitsService.findByFloor(
      parseInt(floor, 10),
      familyScopeOf(actor),
    );
  }

  @Get('identifier/:identifier')
  @RequirePermissions('units.read')
  @ApiOperation({ summary: 'Buscar unidad por identificador (ej: A-303)' })
  @ApiResponse({ status: 200, description: 'Unidad encontrada' })
  @ApiResponse({ status: 404, description: 'Unidad no encontrada' })
  async findByIdentifier(
    @Param('identifier') identifier: string,
    @CurrentActor() actor: TenantActor,
  ) {
    const unit = await this.unitsService.findByIdentifier(
      identifier,
      { includeMembers: canViewWholeCondominium(actor) },
      familyScopeOf(actor),
    );
    return unit ? presentUnit(unit, actor) : unit;
  }

  @Get(':id')
  @RequirePermissions('units.read')
  @ApiOperation({
    summary: 'Obtener unidad por ID (con su historial de ocupación)',
  })
  @ApiResponse({ status: 200, description: 'Unidad encontrada' })
  @ApiResponse({ status: 404, description: 'Unidad no encontrada' })
  async findOne(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @CurrentActor() actor: TenantActor,
  ) {
    const wholeCondominium = canViewWholeCondominium(actor);
    return presentUnit(
      await this.unitsService.findOneDetailed(
        id,
        {
          includeMembers: wholeCondominium,
          includeActorNames: wholeCondominium,
          includeDeleted: hasActorPermission(actor, UNITS_DELETE_PERMISSION),
        },
        familyScopeOf(actor),
      ),
      actor,
    );
  }

  @Patch(':id')
  @RequirePermissions('units.update')
  @Auditable({
    module: AuditModule.UNITS,
    action: AuditAction.UPDATE,
    entityType: 'Unit',
    description: 'Unidad actualizada (incluye desactivar y activar)',
    captureOldValue: true,
    captureResponse: true,
  })
  @ApiOperation({ summary: 'Actualizar unidad (incluye desactivar y activar)' })
  @ApiResponse({ status: 200, description: 'Unidad actualizada' })
  @ApiResponse({ status: 404, description: 'Unidad no encontrada' })
  @ApiResponse({
    status: 409,
    description:
      'Identificador duplicado, o desactivar una unidad donde vive una familia',
  })
  async update(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @Body() updateUnitDto: UpdateUnitDto,
    @CurrentActor() actor: TenantActor,
    @Req() request: AuditedRequest,
  ) {
    request.oldValue = unitAuditSnapshot(
      await this.unitsService.findOne(id, { includeMembers: false }),
    );
    return this.unitsService.update(id, updateUnitDto, actor.userId);
  }

  @Delete(':id')
  @RequirePermissions('units.delete')
  @Auditable({
    module: AuditModule.UNITS,
    action: AuditAction.DELETE,
    entityType: 'Unit',
    description: 'Unidad eliminada (borrado lógico)',
    captureOldValue: true,
  })
  @ApiOperation({ summary: 'Eliminar unidad (borrado lógico, restaurable)' })
  @ApiResponse({ status: 200, description: 'Unidad eliminada' })
  @ApiResponse({ status: 404, description: 'Unidad no encontrada' })
  @ApiResponse({
    status: 409,
    description: 'No se puede eliminar una unidad donde vive una familia',
  })
  async remove(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @CurrentActor() actor: TenantActor,
    @Req() request: AuditedRequest,
  ) {
    request.oldValue = unitAuditSnapshot(
      await this.unitsService.findOne(id, { includeMembers: false }),
    );
    await this.unitsService.remove(id, actor.userId);
    return { message: 'Unidad eliminada exitosamente' };
  }

  @Post(':id/restore')
  @RequirePermissions('units.delete')
  @Auditable({
    module: AuditModule.UNITS,
    action: AuditAction.UPDATE,
    entityType: 'Unit',
    description: 'Unidad restaurada',
    captureResponse: true,
  })
  @ApiOperation({ summary: 'Restaurar una unidad eliminada' })
  @ApiResponse({ status: 201, description: 'Unidad restaurada' })
  @ApiResponse({ status: 400, description: 'La unidad no está eliminada' })
  @ApiResponse({
    status: 409,
    description: 'El identificador ya lo tomó otra unidad',
  })
  restore(@Param('id', ParseUuidLowercasePipe) id: string) {
    return this.unitsService.restore(id);
  }
}
