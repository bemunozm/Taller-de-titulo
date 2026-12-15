import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  HttpCode,
  HttpStatus,
  Query,
  UseGuards,
  Res,
  Req,
  StreamableFile,
} from '@nestjs/common';
import { ParseUuidLowercasePipe } from '../common/validation/parse-uuid-lowercase.pipe';
import type { Response } from 'express';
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
} from '@nestjs/swagger';
import { UsersService } from './users.service';
import { UsersQueryService } from './users-query.service';
import { ListUsersQueryDto } from './dto/list-users-query.dto';
import { RateLimit } from '../common/rate-limit/rate-limit.decorator';
import { MediaService } from '../storage/media.service';
import { imageResponse } from '../storage/send-image';
import { CreateAccountByAdminDto } from './dto/create-account-by-admin.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { AuthGuard } from '../auth/auth.guard';
import { AuthorizationGuard } from '../auth/guards/authorization.guard';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import {
  captureNewValue,
  captureOldValue,
  type AuditCaptureRequest,
} from '../audit/audit-capture';
import { userAuditSnapshot } from '../audit/audit-snapshots';
import { Auditable } from '../audit/decorators/auditable.decorator';
import { AuditModule, AuditAction } from '../audit/entities/audit-log.entity';
import { CurrentActor, type TenantActor } from '../common/tenant/tenant-actor';

/**
 * Gestión de usuarios (Fase 4 · P5, D12): cada ruta pasa el actor
 * (`@CurrentActor()`) a las variantes `*ForActor` de UsersService, que acotan
 * por condominio (super-admin: todo; resto: usuarios con membresía en su
 * condominio, o solo él mismo sin `condominium.view-all`). Un usuario fuera
 * de ese alcance responde 404.
 *
 * `POST /users` se retiró (P5): creaba usuarios sin contraseña ni membresía y
 * la UI no lo usaba. El alta es `POST /users/create-by-admin`.
 */
@ApiTags('Gestión de Usuarios')
@Controller('users')
@UseGuards(AuthGuard, AuthorizationGuard)
@ApiBearerAuth('JWT-auth')
@ApiUnauthorizedResponse({ description: 'Token JWT inválido o expirado' })
@ApiForbiddenResponse({
  description: 'No tiene permisos suficientes para esta operación',
})
export class UsersController {
  constructor(
    private readonly usersService: UsersService,
    private readonly usersQuery: UsersQueryService,
    private readonly mediaService: MediaService,
  ) {}

  @Post('create-by-admin')
  @RequirePermissions('users.create')
  @Auditable({
    module: AuditModule.USERS,
    action: AuditAction.CREATE,
    entityType: 'User',
    description: 'Cuenta de usuario creada por administrador',
    captureResponse: true,
    // Solo con `isHouseholdHead`: el titular anterior de la familia.
    captureOldValue: true,
  })
  @ApiOperation({
    summary: 'Crear cuenta de usuario por administrador',
    description:
      'Crea una cuenta de usuario desde el panel de administración y su membresía en el condominio del actor (el super-admin indica `organizationId`). Envía un email para que el usuario defina su contraseña. Los roles pasan por RoleAssignmentPolicy (403) y la familia debe ser del condominio (403). Si la membresía falla, la cuenta no se crea (500). Requiere permiso "users.create".',
  })
  @ApiBody({
    type: CreateAccountByAdminDto,
    description: 'Datos del usuario a crear por admin',
  })
  @ApiResponse({
    status: 201,
    description: 'Cuenta creada exitosamente y email enviado',
    schema: {
      type: 'object',
      properties: {
        message: {
          type: 'string',
          example: 'Account created successfully. Email sent to user.',
        },
        user: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            rut: { type: 'string', example: '12345678-9' },
            name: { type: 'string', example: 'Juan Carlos Pérez González' },
            email: { type: 'string', example: 'juan.perez@universidad.cl' },
            age: { type: 'number', example: 22 },
            emailVerified: { type: 'boolean', example: false },
            createdAt: { type: 'string', format: 'date-time' },
            roles: { type: 'array', items: { type: 'object' } },
            family: { type: 'object', nullable: true },
          },
        },
      },
    },
  })
  @ApiBadRequestResponse({
    description: 'Email ya existe, roles inválidos o familia no encontrada',
    schema: {
      type: 'object',
      properties: {
        message: { type: 'string', example: 'El email ya está en uso' },
      },
    },
  })
  async createAccountByAdmin(
    @Body() createAccountByAdminDto: CreateAccountByAdminDto,
    @CurrentActor() actor: TenantActor,
    @Req() request: AuditCaptureRequest,
  ) {
    const { user, activationEmailSent, householdHead } =
      await this.usersService.createAccountByAdminWithStatus(
        createAccountByAdminDto,
        actor,
      );
    if (householdHead) {
      // Cambió el titular del hogar: se audita el titular anterior y el nuevo.
      request.oldValue = {
        householdHead: {
          familyId: householdHead.familyId,
          headUserId: householdHead.previousHeadUserId,
        },
      };
      request.auditNewValue = {
        user: userAuditSnapshot(user),
        householdHead: {
          familyId: householdHead.familyId,
          headUserId: user.id,
        },
      };
    }
    return {
      message: activationEmailSent
        ? 'Account created successfully. Email sent to user.'
        : 'Account created, but the activation email could not be sent. Use POST /users/:id/resend-activation.',
      activationEmailSent,
      user,
    };
  }

  @Get()
  @RequirePermissions('users.read')
  @ApiOperation({
    summary:
      'Listar usuarios (paginado, con búsqueda y filtros de estado y rol)',
    description:
      'Respuesta { items, total, counts, page, limit, view }. Super-admin: todos los usuarios. Con "condominium.view-all": los usuarios con membresía en su condominio. Sin él: solo el propio. Requiere permiso "users.read". Fase 4 · P5.C: con "users.update" (o super-admin) cada usuario va completo; sin él, cada usuario que no es el propio va como { id, name, family: { id, name } | null }.',
  })
  @ApiResponse({
    status: 200,
    description: 'Lista de usuarios obtenida exitosamente',
    schema: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid', example: 'user-uuid-123' },
          rut: { type: 'string', example: '12345678-9' },
          name: { type: 'string', example: 'Juan Carlos Pérez González' },
          email: { type: 'string', example: 'juan.perez@universidad.cl' },
          phone: { type: 'string', example: '+56912345678' },
          age: { type: 'number', example: 22 },
          emailVerified: { type: 'boolean', example: true },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time' },
          roles: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                name: { type: 'string', example: 'student' },
                description: { type: 'string' },
              },
            },
          },
        },
      },
    },
  })
  findAll(
    @Query() query: ListUsersQueryDto,
    @CurrentActor() actor: TenantActor,
  ) {
    return this.usersQuery.list(query, actor);
  }

  @Get('options')
  @RequirePermissions('users.read')
  @ApiOperation({
    summary: 'Usuarios del alcance del actor, sin paginar (para selectores)',
    description:
      'Es el listado que antes devolvía GET /users: array completo, con el detalle si el actor tiene "users.update" o la proyección { id, name, family } si no. Lo usan los selectores de anfitrión y propietario. Requiere permiso "users.read".',
  })
  options(@CurrentActor() actor: TenantActor) {
    return this.usersService.findAllForActor(actor);
  }

  // Sin `@RequirePermissions`: el propio usuario ve su foto aunque no tenga
  // `users.read`; el alcance sobre otros lo decide `assertVisibleToActor`.
  @Get(':id/profile-picture')
  @ApiOperation({
    summary: 'Foto de perfil de un usuario',
    description:
      'Bytes de la foto (Cloudflare R2) con Cache-Control: private, no-store. Visible para el propio usuario y para quien ya puede ver a ese usuario en su condominio (mismo alcance que GET /users/:id). Ajeno, inexistente o sin foto: 404.',
  })
  @ApiParam({
    name: 'id',
    type: 'string',
    description: 'ID del usuario (UUID)',
  })
  @ApiResponse({
    status: 200,
    description: 'Imagen (image/jpeg, image/png o image/webp)',
  })
  @ApiNotFoundResponse({
    description: 'Usuario no visible, inexistente o sin foto',
  })
  async getProfilePicture(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @CurrentActor() actor: TenantActor,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const key = await this.usersService.findProfilePictureKeyForActor(
      id,
      actor,
    );
    const image = await this.mediaService.readImage(key);
    return imageResponse(res, image, `Usuario con ID ${id} no encontrado`);
  }

  @Get(':id')
  @RequirePermissions('users.read')
  @ApiOperation({
    summary: 'Obtener usuario por ID',
    description:
      'Retorna la información detallada de un usuario específico incluyendo sus roles y relaciones. Fase 4 · P5.C: sin "users.update" (y sin ser super-admin), otro usuario va como { id, name, family: { id, name } | null }; el propio, completo.',
  })
  @ApiParam({
    name: 'id',
    type: 'string',
    description: 'ID único del usuario (UUID)',
    example: 'user-uuid-123',
  })
  @ApiResponse({
    status: 200,
    description: 'Usuario encontrado exitosamente',
    schema: {
      type: 'object',
      properties: {
        id: { type: 'string', format: 'uuid', example: 'user-uuid-123' },
        rut: { type: 'string', example: '12345678-9' },
        name: { type: 'string', example: 'Juan Carlos Pérez González' },
        email: { type: 'string', example: 'juan.perez@universidad.cl' },
        phone: { type: 'string', example: '+56912345678' },
        age: { type: 'number', example: 22 },
        emailVerified: { type: 'boolean', example: true },
        createdAt: { type: 'string', format: 'date-time' },
        updatedAt: { type: 'string', format: 'date-time' },
        roles: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              name: { type: 'string', example: 'student' },
              description: { type: 'string' },
              permissions: { type: 'array', items: { type: 'object' } },
            },
          },
        },
      },
    },
  })
  @ApiNotFoundResponse({ description: 'Usuario no encontrado' })
  findOne(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @CurrentActor() actor: TenantActor,
  ) {
    return this.usersService.findOneForActor(id, actor);
  }

  @Patch(':id')
  @RateLimit('users-update')
  @RequirePermissions('users.update')
  @Auditable({
    module: AuditModule.USERS,
    action: AuditAction.UPDATE,
    entityType: 'User',
    description: 'Información de usuario actualizada',
    captureOldValue: true,
    captureResponse: true,
  })
  @ApiOperation({
    summary: 'Actualizar usuario',
    description:
      'Actualiza la información de un usuario existente. Solo se modificarán los campos proporcionados (actualización parcial). La contraseña será encriptada automáticamente si se proporciona. Requiere permiso "users.update".',
  })
  @ApiParam({
    name: 'id',
    type: 'string',
    description: 'ID único del usuario a actualizar',
    example: 'user-uuid-123',
  })
  @ApiBody({
    type: UpdateUserDto,
    description:
      'Datos del usuario a actualizar (todos los campos son opcionales)',
  })
  @ApiResponse({
    status: 200,
    description: 'Usuario actualizado exitosamente',
    schema: {
      type: 'object',
      properties: {
        affected: {
          type: 'number',
          example: 1,
          description: 'Número de registros afectados',
        },
      },
    },
  })
  @ApiNotFoundResponse({ description: 'Usuario no encontrado' })
  @ApiBadRequestResponse({
    description: 'Datos inválidos o RUT/email ya existe en otro usuario',
  })
  async update(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @Body() updateUserDto: UpdateUserDto,
    @CurrentActor() actor: TenantActor,
    @Req() request: AuditCaptureRequest,
  ) {
    await captureOldValue(
      request,
      () => this.usersService.findOneInActorScope(id, actor),
      userAuditSnapshot,
    );
    const result = await this.usersService.updateForActor(
      id,
      updateUserDto,
      actor,
    );
    // La respuesta es `{ affected }`: el estado nuevo se lee de la cuenta.
    await captureNewValue(
      request,
      () => this.usersService.findOneInActorScope(id, actor),
      userAuditSnapshot,
    );
    return result;
  }

  @Delete(':id')
  @RequirePermissions('users.delete')
  @Auditable({
    module: AuditModule.USERS,
    action: AuditAction.DELETE,
    entityType: 'User',
    description: 'Usuario deshabilitado (baja lógica) por DELETE',
    captureOldValue: true,
  })
  @ApiOperation({
    summary: 'Eliminar usuario (baja lógica)',
    description:
      'Ya no borra la fila: es la misma baja lógica que PATCH /:id/disable (cuenta deshabilitada y sesiones cerradas), restaurable con PATCH /:id/enable hasta que la retención la anonimice. Nadie se elimina a sí mismo; solo el super-admin toca a otro super-admin (403). Requiere permiso "users.delete".',
  })
  @ApiParam({
    name: 'id',
    type: 'string',
    description: 'ID único del usuario a eliminar',
    example: 'user-uuid-123',
  })
  @ApiResponse({
    status: 200,
    description: 'Usuario eliminado exitosamente',
    schema: {
      type: 'object',
      properties: {
        message: { type: 'string' },
        affected: {
          type: 'number',
          example: 1,
          description: 'Cuentas deshabilitadas',
        },
      },
    },
  })
  @ApiNotFoundResponse({ description: 'Usuario no encontrado o ya eliminado' })
  async remove(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @CurrentActor() actor: TenantActor,
    @Req() request: AuditCaptureRequest,
  ) {
    await captureOldValue(
      request,
      () => this.usersService.findOneInActorScope(id, actor),
      userAuditSnapshot,
    );
    return this.usersService.removeForActor(id, actor);
  }

  @Patch(':id/disable')
  @RequirePermissions('users.update')
  @Auditable({
    module: AuditModule.USERS,
    action: AuditAction.UPDATE,
    entityType: 'User',
    description: 'Usuario deshabilitado temporalmente',
    captureOldValue: true,
    captureResponse: true,
  })
  @ApiOperation({
    summary: 'Deshabilitar usuario',
    description:
      'Deshabilita temporalmente una cuenta de usuario mediante soft delete. El usuario no podrá iniciar sesión pero sus datos se conservan. Requiere permiso "users.update".',
  })
  @ApiParam({ name: 'id', description: 'ID único del usuario', type: String })
  @ApiResponse({
    status: 200,
    description: 'Usuario deshabilitado exitosamente',
    schema: {
      type: 'object',
      properties: {
        message: {
          type: 'string',
          example: 'Usuario deshabilitado exitosamente',
        },
        affected: { type: 'number', example: 1 },
      },
    },
  })
  @ApiNotFoundResponse({ description: 'Usuario no encontrado' })
  async disable(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @CurrentActor() actor: TenantActor,
    @Req() request: AuditCaptureRequest,
  ) {
    await this.captureAccountOldValue(request, id, actor);
    const result = await this.usersService.disableForActor(id, actor);
    // La respuesta es `{ message, affected }`: el estado nuevo se lee de la cuenta.
    await this.captureAccountNewValue(request, id, actor);
    return result;
  }

  @Post(':id/resend-activation')
  @HttpCode(HttpStatus.OK)
  @RateLimit('users-resend-activation')
  @RequirePermissions('users.update')
  @Auditable({
    module: AuditModule.USERS,
    action: AuditAction.UPDATE,
    entityType: 'User',
    description: 'Correo de activación reenviado',
    captureResponse: true,
  })
  @ApiOperation({
    summary: 'Reenviar el correo de activación',
    description:
      'Solo para cuentas pendientes (creadas por un administrador y sin activar). Guarda activationEmailSentAt. 409 si ya está activa o deshabilitada, 429 si el último envío fue hace menos de 60 s (o por límite de la ruta), 503 si no se pudo enviar. Requiere permiso "users.update".',
  })
  @ApiParam({ name: 'id', description: 'ID único del usuario', type: String })
  resendActivation(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @CurrentActor() actor: TenantActor,
  ) {
    return this.usersService.resendActivationForActor(id, actor);
  }

  @Patch(':id/enable')
  @RequirePermissions('users.update')
  @Auditable({
    module: AuditModule.USERS,
    action: AuditAction.UPDATE,
    entityType: 'User',
    description: 'Usuario habilitado nuevamente',
    captureOldValue: true,
    captureResponse: true,
  })
  @ApiOperation({
    summary: 'Habilitar usuario',
    description:
      'Reactiva una cuenta de usuario previamente deshabilitada. El usuario podrá volver a iniciar sesión. Requiere permiso "users.update".',
  })
  @ApiParam({ name: 'id', description: 'ID único del usuario', type: String })
  @ApiResponse({
    status: 200,
    description: 'Usuario habilitado exitosamente',
    schema: {
      type: 'object',
      properties: {
        message: { type: 'string', example: 'Usuario habilitado exitosamente' },
        affected: { type: 'number', example: 1 },
      },
    },
  })
  @ApiNotFoundResponse({ description: 'Usuario no encontrado' })
  @ApiBadRequestResponse({ description: 'El usuario ya está habilitado' })
  async enable(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @CurrentActor() actor: TenantActor,
    @Req() request: AuditCaptureRequest,
  ) {
    await this.captureAccountOldValue(request, id, actor);
    const result = await this.usersService.enableForActor(id, actor);
    await this.captureAccountNewValue(request, id, actor);
    return result;
  }

  /**
   * La cuenta tal como está (también deshabilitada: `findOne` la oculta),
   * para el estado anterior/nuevo de deshabilitar y habilitar. Acotada al
   * alcance del actor: una cuenta de otro condominio no se lee.
   */
  private loadAccountIncludingDisabled(id: string, actor: TenantActor) {
    return this.usersService.findOneInActorScope(id, actor, {
      includeDisabled: true,
    });
  }

  private captureAccountOldValue(
    request: AuditCaptureRequest,
    id: string,
    actor: TenantActor,
  ): Promise<void> {
    return captureOldValue(
      request,
      () => this.loadAccountIncludingDisabled(id, actor),
      userAuditSnapshot,
    );
  }

  private captureAccountNewValue(
    request: AuditCaptureRequest,
    id: string,
    actor: TenantActor,
  ): Promise<void> {
    return captureNewValue(
      request,
      () => this.loadAccountIncludingDisabled(id, actor),
      userAuditSnapshot,
    );
  }
}
