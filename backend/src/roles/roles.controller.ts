import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  Put,
  UseGuards,
  Query,
  Req,
} from '@nestjs/common';
import { ParseUuidLowercasePipe } from '../common/validation/parse-uuid-lowercase.pipe';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBody,
  ApiBearerAuth,
  ApiParam,
  ApiUnauthorizedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiBadRequestResponse,
  ApiConflictResponse,
} from '@nestjs/swagger';
import { RolesService } from './roles.service';
import { CreateRoleDto } from './dto/create-role.dto';
import { UpdateRoleDto } from './dto/update-role.dto';
import { UpdateRolePermissionsDto } from './dto/update-role-permissions.dto';
import { ListRolesQueryDto } from './dto/list-roles-query.dto';
import { CurrentActor, type TenantActor } from '../common/tenant/tenant-actor';
import { AuthGuard } from '../auth/auth.guard';
import { AuthorizationGuard } from '../auth/guards/authorization.guard';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import { Auditable } from '../audit/decorators/auditable.decorator';
import { AuditModule, AuditAction } from '../audit/entities/audit-log.entity';
import {
  captureOldValue,
  type AuditCaptureRequest,
} from '../audit/audit-capture';
import { roleAuditSnapshot } from '../audit/audit-snapshots';

/**
 * Deja el estado previo del rol en la request (`oldValue`, misma forma que el
 * `newValue`: ver `roleAuditSnapshot`). Solo lo hace para el super-admin: quien
 * no lo es recibe el 403 del servicio ANTES que un 404 (y sin leer nada). Es
 * best-effort: un rol inexistente deja el valor sin fijar y responde el servicio.
 */
async function captureRoleBefore(
  request: AuditCaptureRequest,
  actor: Pick<TenantActor, 'isSuperAdmin'>,
  load: () => Promise<unknown>,
): Promise<void> {
  if (!actor.isSuperAdmin) {
    return;
  }
  await captureOldValue(request, load, roleAuditSnapshot);
}

/**
 * Roles (Fase 4 · P5, D10): crear, editar, borrar y cambiar permisos es solo
 * del super-admin (chequeo explícito en RolesService, 403) y los roles de
 * sistema son inmutables (403). La lectura sigue con `roles.read`.
 */
@ApiTags('Gestión de Roles')
@Controller('roles')
@UseGuards(AuthGuard, AuthorizationGuard)
@ApiBearerAuth('JWT-auth')
@ApiUnauthorizedResponse({ description: 'Token JWT inválido o expirado' })
@ApiForbiddenResponse({
  description: 'No tiene permisos suficientes para esta operación',
})
export class RolesController {
  constructor(private readonly rolesService: RolesService) {}

  @Post()
  @RequirePermissions('roles.create')
  @Auditable({
    module: AuditModule.ROLES,
    action: AuditAction.CREATE,
    entityType: 'Role',
    description: 'Rol creado en el sistema',
    captureResponse: true,
    snapshot: roleAuditSnapshot,
  })
  @ApiOperation({
    summary: 'Crear nuevo rol',
    description:
      'Crea un rol personalizado. Solo super-admin (403 para el resto, aun con "roles.create"). Un nombre de rol de sistema responde 403.',
  })
  @ApiResponse({
    status: 201,
    description: 'Rol creado exitosamente',
    schema: {
      type: 'object',
      properties: {
        id: { type: 'string', format: 'uuid', example: 'role-uuid-123' },
        name: { type: 'string', example: 'Administrador' },
        description: { type: 'string', example: 'Administrador del sistema' },
        permissions: { type: 'array', items: { type: 'object' } },
      },
    },
  })
  @ApiBadRequestResponse({
    description: 'Datos inválidos o rol ya existe',
    schema: {
      type: 'object',
      properties: {
        message: { type: 'string', example: 'El rol ya existe' },
        error: { type: 'string', example: 'Bad Request' },
        statusCode: { type: 'number', example: 400 },
      },
    },
  })
  @ApiBody({ type: CreateRoleDto })
  create(
    @Body() createRoleDto: CreateRoleDto,
    @CurrentActor() actor: TenantActor,
  ) {
    return this.rolesService.create(createRoleDto, actor);
  }

  @Get()
  @RequirePermissions('roles.read')
  @ApiOperation({
    summary: 'Obtener todos los roles',
    description:
      'Retorna los roles activos con sus permisos, isSystem y los conteos userCount/cameraCount/cameraTotal acotados al condominio de quien consulta (super-admin: todos). Con ?deleted=only (solo super-admin) lista los eliminados. Requiere permiso "roles.read".',
  })
  @ApiResponse({
    status: 200,
    description: 'Lista de roles obtenida exitosamente',
    schema: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          name: { type: 'string', example: 'Administrador' },
          description: { type: 'string', example: 'Administrador del sistema' },
          permissions: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', format: 'uuid' },
                name: { type: 'string', example: 'users.create' },
                description: { type: 'string', example: 'Crear usuarios' },
                module: { type: 'string', example: 'users' },
                action: { type: 'string', example: 'create' },
              },
            },
          },
        },
      },
    },
  })
  findAll(
    @Query() query: ListRolesQueryDto,
    @CurrentActor() actor: TenantActor,
  ) {
    return this.rolesService.findAll(actor, { deleted: query.deleted });
  }

  @Get('permissions/available')
  @RequirePermissions('roles.read')
  @ApiOperation({
    summary: 'Obtener permisos disponibles',
    description:
      'Retorna todos los permisos disponibles en el sistema para asignar a roles. Requiere permiso "roles.read".',
  })
  @ApiResponse({
    status: 200,
    description: 'Lista de permisos disponibles',
    schema: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          name: { type: 'string', example: 'users.create' },
          description: { type: 'string', example: 'Crear usuarios' },
          module: { type: 'string', example: 'users' },
          action: { type: 'string', example: 'create' },
        },
      },
    },
  })
  getAvailablePermissions() {
    return this.rolesService.getAllPermissions();
  }

  @Get('permissions/by-module')
  @RequirePermissions('roles.read')
  @ApiOperation({
    summary: 'Obtener permisos agrupados por módulo',
    description:
      'Retorna los permisos organizados por módulos del sistema para facilitar la asignación. Requiere permiso "roles.read".',
  })
  @ApiResponse({
    status: 200,
    description: 'Permisos agrupados por módulo',
    schema: {
      type: 'object',
      additionalProperties: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            name: { type: 'string', example: 'users.create' },
            description: { type: 'string', example: 'Crear usuarios' },
            action: { type: 'string', example: 'create' },
          },
        },
      },
      example: {
        users: [
          {
            id: 'perm-1',
            name: 'users.create',
            description: 'Crear usuarios',
            action: 'create',
          },
          {
            id: 'perm-2',
            name: 'users.read',
            description: 'Ver usuarios',
            action: 'read',
          },
        ],
        roles: [
          {
            id: 'perm-3',
            name: 'roles.create',
            description: 'Crear roles',
            action: 'create',
          },
        ],
      },
    },
  })
  getPermissionsByModule() {
    return this.rolesService.getPermissionsByModule();
  }

  @Get(':id')
  @RequirePermissions('roles.read')
  @ApiOperation({
    summary: 'Obtener rol por ID',
    description:
      'Retorna un rol con sus permisos (sin sus usuarios). Requiere permiso "roles.read".',
  })
  @ApiParam({
    name: 'id',
    type: 'string',
    description: 'ID único del rol',
    example: 'role-uuid-123',
  })
  @ApiResponse({
    status: 200,
    description: 'Rol encontrado exitosamente',
    schema: {
      type: 'object',
      properties: {
        id: { type: 'string', format: 'uuid' },
        name: { type: 'string', example: 'Administrador' },
        description: { type: 'string', example: 'Administrador del sistema' },
        permissions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', format: 'uuid' },
              name: { type: 'string', example: 'users.create' },
              description: { type: 'string', example: 'Crear usuarios' },
              module: { type: 'string', example: 'users' },
              action: { type: 'string', example: 'create' },
            },
          },
        },
      },
    },
  })
  @ApiNotFoundResponse({
    description: 'Rol no encontrado',
    schema: {
      type: 'object',
      properties: {
        message: { type: 'string', example: 'Rol no encontrado' },
        error: { type: 'string', example: 'Not Found' },
        statusCode: { type: 'number', example: 404 },
      },
    },
  })
  findOne(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @CurrentActor() actor: TenantActor,
  ) {
    return this.rolesService.getRole(id, actor);
  }

  @Get(':id/permissions')
  @RequirePermissions('roles.read')
  @ApiOperation({
    summary: 'Obtener permisos de un rol',
    description:
      'Retorna únicamente los permisos asignados a un rol específico. Requiere permiso "roles.read".',
  })
  @ApiParam({
    name: 'id',
    type: 'string',
    description: 'ID único del rol',
    example: 'role-uuid-123',
  })
  @ApiResponse({
    status: 200,
    description: 'Permisos del rol obtenidos exitosamente',
    schema: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          name: { type: 'string', example: 'users.create' },
          description: { type: 'string', example: 'Crear usuarios' },
          module: { type: 'string', example: 'users' },
          action: { type: 'string', example: 'create' },
        },
      },
    },
  })
  @ApiNotFoundResponse({ description: 'Rol no encontrado' })
  getRolePermissions(@Param('id', ParseUuidLowercasePipe) id: string) {
    return this.rolesService.getRolePermissions(id);
  }

  @Patch(':id')
  @RequirePermissions('roles.update')
  @Auditable({
    module: AuditModule.ROLES,
    action: AuditAction.UPDATE,
    entityType: 'Role',
    description: 'Información de rol actualizada',
    captureOldValue: true,
    captureResponse: true,
    snapshot: roleAuditSnapshot,
  })
  @ApiOperation({
    summary: 'Actualizar rol',
    description:
      'Actualiza nombre, descripción y permisos (permissionIds, opcional) de un rol personalizado en una sola transacción y lo devuelve. Solo super-admin; un rol de sistema responde 403.',
  })
  @ApiParam({
    name: 'id',
    type: 'string',
    description: 'ID único del rol a actualizar',
    example: 'role-uuid-123',
  })
  @ApiResponse({
    status: 200,
    description: 'Rol actualizado exitosamente',
    schema: {
      type: 'object',
      properties: {
        id: { type: 'string', format: 'uuid' },
        name: { type: 'string', example: 'Administrador Actualizado' },
        description: { type: 'string', example: 'Nueva descripción del rol' },
        permissions: { type: 'array', items: { type: 'object' } },
      },
    },
  })
  @ApiNotFoundResponse({ description: 'Rol no encontrado' })
  @ApiBadRequestResponse({ description: 'Datos inválidos' })
  @ApiBody({ type: UpdateRoleDto })
  async update(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @Body() updateRoleDto: UpdateRoleDto,
    @CurrentActor() actor: TenantActor,
    @Req() request: AuditCaptureRequest,
  ) {
    await captureRoleBefore(request, actor, () =>
      this.rolesService.findOne(id),
    );
    return this.rolesService.update(id, updateRoleDto, actor);
  }

  @Put(':id/permissions')
  @RequirePermissions('roles.assign-permissions')
  @Auditable({
    module: AuditModule.ROLES,
    action: AuditAction.PERMISSION_GRANT,
    entityType: 'Role',
    description: 'Permisos de rol actualizados',
    captureOldValue: true,
    captureResponse: true,
    snapshot: roleAuditSnapshot,
  })
  @ApiOperation({
    summary: 'Actualizar permisos de un rol',
    description:
      'Reemplaza los permisos de un rol personalizado. Solo super-admin; un rol de sistema responde 403 (sus permisos se definen en el código).',
  })
  @ApiParam({
    name: 'id',
    type: 'string',
    description: 'ID único del rol',
    example: 'role-uuid-123',
  })
  @ApiBody({ type: UpdateRolePermissionsDto })
  @ApiResponse({
    status: 200,
    description: 'Permisos del rol actualizados exitosamente',
    schema: {
      type: 'object',
      properties: {
        id: { type: 'string', format: 'uuid' },
        name: { type: 'string', example: 'Administrador' },
        description: { type: 'string', example: 'Administrador del sistema' },
        permissions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', format: 'uuid' },
              name: { type: 'string', example: 'users.create' },
              description: { type: 'string', example: 'Crear usuarios' },
            },
          },
        },
      },
    },
  })
  @ApiNotFoundResponse({ description: 'Rol no encontrado' })
  @ApiBadRequestResponse({ description: 'IDs de permisos inválidos' })
  async updateRolePermissions(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @Body() dto: UpdateRolePermissionsDto,
    @CurrentActor() actor: TenantActor,
    @Req() request: AuditCaptureRequest,
  ) {
    await captureRoleBefore(request, actor, () =>
      this.rolesService.findOne(id),
    );
    return this.rolesService.updateRolePermissions(
      id,
      dto.permissionIds,
      actor,
    );
  }

  @Delete(':id')
  @RequirePermissions('roles.delete')
  @Auditable({
    module: AuditModule.ROLES,
    action: AuditAction.DELETE,
    entityType: 'Role',
    description: 'Rol eliminado (borrado lógico)',
    captureOldValue: true,
  })
  @ApiOperation({
    summary: 'Eliminar rol',
    description:
      'Elimina (borrado lógico, restaurable) un rol personalizado. Solo super-admin; un rol de sistema responde 403 y un rol con personas o cámaras, 409 con los conteos.',
  })
  @ApiParam({
    name: 'id',
    type: 'string',
    description: 'ID único del rol a eliminar',
    example: 'role-uuid-123',
  })
  @ApiResponse({
    status: 200,
    description: 'Rol eliminado exitosamente',
    schema: {
      type: 'object',
      properties: {
        message: { type: 'string', example: 'Rol eliminado exitosamente' },
        deleted: { type: 'boolean', example: true },
      },
    },
  })
  @ApiNotFoundResponse({ description: 'Rol no encontrado' })
  @ApiConflictResponse({
    description:
      'El rol lo tienen personas o lo usan cámaras. Cuerpo: { statusCode, error, message, userCount, cameraCount }',
  })
  async remove(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @CurrentActor() actor: TenantActor,
    @Req() request: AuditCaptureRequest,
  ) {
    await captureRoleBefore(request, actor, () =>
      this.rolesService.findOne(id),
    );
    return this.rolesService.remove(id, actor);
  }

  @Post(':id/restore')
  @RequirePermissions('roles.delete')
  @Auditable({
    module: AuditModule.ROLES,
    action: AuditAction.UPDATE,
    entityType: 'Role',
    description: 'Rol restaurado',
    captureOldValue: true,
    captureResponse: true,
    snapshot: roleAuditSnapshot,
  })
  @ApiOperation({
    summary: 'Restaurar un rol eliminado',
    description:
      'Restaura un rol eliminado (borrado lógico). Solo super-admin, con el mismo permiso que eliminar. 409 si otro rol activo ya tomó su nombre.',
  })
  @ApiParam({ name: 'id', type: 'string', description: 'ID del rol eliminado' })
  @ApiResponse({ status: 201, description: 'Rol restaurado' })
  @ApiNotFoundResponse({ description: 'Rol no encontrado' })
  @ApiBadRequestResponse({ description: 'El rol no está eliminado' })
  @ApiConflictResponse({ description: 'Otro rol activo ya usa ese nombre' })
  async restore(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @CurrentActor() actor: TenantActor,
    @Req() request: AuditCaptureRequest,
  ) {
    await captureRoleBefore(request, actor, () =>
      this.rolesService.findWithDeleted(id),
    );
    return this.rolesService.restore(id, actor);
  }
}
