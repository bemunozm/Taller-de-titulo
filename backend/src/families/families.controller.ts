import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  UseGuards,
  Query,
  Req,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ParseUuidLowercasePipe } from '../common/validation/parse-uuid-lowercase.pipe';
import { FamiliesService } from './families.service';
import {
  HouseholdService,
  INVITE_OWN_MEMBER_PERMISSION,
} from './household.service';
import { HouseholdInvitationsService } from './household-invitations.service';
import {
  CreateHouseholdInvitationDto,
  ListHouseholdInvitationsQueryDto,
  RejectHouseholdInvitationDto,
  UpdateFamilyHeadDto,
} from './dto/household.dto';
import { RateLimit } from '../common/rate-limit/rate-limit.decorator';
import { CreateFamilyDto } from './dto/create-family.dto';
import { UpdateFamilyDto } from './dto/update-family.dto';
import {
  AvailableUsersQueryDto,
  ListFamiliesQueryDto,
} from './dto/list-families-query.dto';
import type { Family } from './entities/family.entity';
import { embeddedUserFor } from '../users/user-summary';
import { AddMemberDto, AddMembersDto } from './dto/manage-members.dto';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiParam,
  ApiBody,
  ApiUnauthorizedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiBadRequestResponse,
} from '@nestjs/swagger';
import { AuthGuard } from '../auth/auth.guard';
import { AuthorizationGuard } from '../auth/guards/authorization.guard';
import { RequirePermissions } from '../auth/decorators/permissions.decorator';
import { Auditable } from '../audit/decorators/auditable.decorator';
import {
  captureOldValue,
  type AuditCaptureRequest,
} from '../audit/audit-capture';
import {
  familyAuditSnapshot,
  householdInvitationAuditSnapshot,
} from '../audit/audit-snapshots';
import { AuditModule, AuditAction } from '../audit/entities/audit-log.entity';
import { canSeeUserDetail } from '../users/user-summary';
import {
  CurrentActor,
  canViewWholeCondominium,
  familyScopeOf,
  hasActorPermission,
  type TenantActor,
} from '../common/tenant/tenant-actor';

/** Permiso que habilita ver, abrir y restaurar familias eliminadas. */
const FAMILIES_DELETE_PERMISSION = 'families.delete';

/**
 * Corrección P5 (cyber B3): los miembros van como `{ id, name }` para quien no
 * ve el detalle de usuarios (sin `users.update`).
 */
function presentFamily(family: Family, actor: TenantActor): Family {
  if (family.members) {
    family.members = family.members.map((member) =>
      Object.assign(embeddedUserFor(member, actor), {
        isHead: member.id === family.headUserId,
      }),
    );
  }
  return family;
}

/**
 * Familias. Fase 4 · P5.C (D12): cada ruta pasa el alcance por familia del
 * actor (`familyScopeOf`). Sin `condominium.view-all` (el Residente) solo ve
 * su propia familia (otra → 404) y `available-users` responde vacío.
 */
@ApiTags('Gestión de Familias')
@UseGuards(AuthGuard, AuthorizationGuard)
@ApiBearerAuth('JWT-auth')
@ApiUnauthorizedResponse({ description: 'Token JWT inválido o expirado' })
@ApiForbiddenResponse({
  description: 'No tiene permisos suficientes para esta operación',
})
@Controller('families')
export class FamiliesController {
  constructor(
    private readonly familiesService: FamiliesService,
    private readonly householdService: HouseholdService,
    private readonly invitationsService: HouseholdInvitationsService,
  ) {}

  @Post()
  @RequirePermissions('families.create')
  @Auditable({
    module: AuditModule.FAMILIES,
    action: AuditAction.CREATE,
    entityType: 'Family',
    description: 'Familia creada',
    captureResponse: true,
  })
  @ApiOperation({
    summary: 'Crear una nueva familia',
    description:
      'Crea un nuevo grupo familiar en el sistema. Requiere permiso "families.create".',
  })
  @ApiBody({ type: CreateFamilyDto })
  @ApiResponse({
    status: 201,
    description: 'Familia creada exitosamente',
    schema: {
      type: 'object',
      properties: {
        id: { type: 'string', format: 'uuid' },
        name: { type: 'string' },
        members: { type: 'array', items: { type: 'object' } },
      },
    },
  })
  @ApiBadRequestResponse({ description: 'Datos inválidos' })
  async create(
    @Body() createFamilyDto: CreateFamilyDto,
    @CurrentActor() actor: TenantActor,
  ) {
    return presentFamily(
      await this.familiesService.create(createFamilyDto, actor.userId),
      actor,
    );
  }

  @Get()
  @RequirePermissions('families.read')
  @ApiOperation({
    summary: 'Obtener todas las familias',
    description:
      'Retorna la lista completa de familias registradas en el sistema con sus miembros. Requiere permiso "families.read".',
  })
  @ApiResponse({
    status: 200,
    description: 'Lista de familias obtenida exitosamente',
    schema: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          name: { type: 'string' },
          members: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                name: { type: 'string' },
                email: { type: 'string' },
              },
            },
          },
        },
      },
    },
  })
  async findAll(
    @Query() query: ListFamiliesQueryDto,
    @CurrentActor() actor: TenantActor,
  ) {
    return this.familiesService.list(query, familyScopeOf(actor), {
      includeActorNames: canViewWholeCondominium(actor),
      includeDeleted: hasActorPermission(actor, FAMILIES_DELETE_PERMISSION),
    });
  }

  @Get('options')
  @RequirePermissions('families.read')
  @ApiOperation({
    summary: 'Familias en forma mínima para selectores (sin paginar)',
    description:
      'Todas las familias no eliminadas del alcance del actor: { id, organizationId, name, active, unit }. Requiere permiso "families.read".',
  })
  options(@CurrentActor() actor: TenantActor) {
    return this.familiesService.options(familyScopeOf(actor));
  }

  @Get('available-users')
  @RequirePermissions('families.read')
  @ApiOperation({
    summary: 'Obtener usuarios disponibles',
    description:
      'Retorna la lista de usuarios que no tienen familia asignada y pueden ser agregados a una familia. Requiere permiso "families.read".',
  })
  @ApiResponse({
    status: 200,
    description: 'Lista de usuarios disponibles obtenida exitosamente',
    schema: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          email: { type: 'string' },
          rut: { type: 'string' },
        },
      },
    },
  })
  async getAvailableUsers(
    @Query() query: AvailableUsersQueryDto,
    @CurrentActor() actor: TenantActor,
  ) {
    const users = await this.familiesService.getAvailableUsers(
      familyScopeOf(actor),
      query,
      canSeeUserDetail(actor),
    );
    // Corrección P5 (QA R3): `{ id, name }` (sin email ni RUT) para quien no
    // ve el detalle de usuarios (sin `users.update`, p. ej. Conserje).
    return users.map((user) => embeddedUserFor(user, actor));
  }

  // ---------------------------------------------------------------------
  // "Mi hogar" (residente) y solicitudes de invitación. Van ANTES de
  // `:id`/`:id/members`: `mine` e `invitations` no son UUID y Nest resuelve las
  // rutas en orden de declaración. Las del titular no reciben el id de la
  // familia ni del condominio: salen de la sesión.
  // ---------------------------------------------------------------------

  @Get('mine')
  @RequirePermissions('families.read')
  @ApiOperation({
    summary: 'Mi familia (hogar del usuario de la sesión)',
    description:
      'Devuelve { id, name, unit, headUserId, canInvite, maxMembers, currentMembers, pendingInvitations, invitations, members: [{ id, name, email, status, isHead }] }. currentMembers = miembros vigentes (activos y pendientes de activación, no los deshabilitados) + solicitudes pendientes: lo que cuenta contra maxMembers. canInvite es true solo si es el titular del hogar y tiene "families.invite-own-member". Solo el titular ve invitations (sus solicitudes con estado), los miembros deshabilitados y el correo de las cuentas pendientes de activación; cada persona ve su propio correo. 404 si no tiene familia. Requiere permiso "families.read".',
  })
  @ApiNotFoundResponse({ description: 'El usuario no pertenece a una familia' })
  getMine(@CurrentActor() actor: TenantActor) {
    return this.householdService.getMine(actor);
  }

  @Post('mine/invitations')
  @RateLimit('household-invite')
  @RequirePermissions(INVITE_OWN_MEMBER_PERMISSION)
  @Auditable({
    module: AuditModule.FAMILIES,
    action: AuditAction.INVITATION_REQUEST,
    entityType: 'HouseholdInvitation',
    description: 'Titular del hogar solicitó sumar a un familiar',
  })
  @ApiOperation({
    summary: 'El titular del hogar solicita sumar a un familiar',
    description:
      'Crea una SOLICITUD pendiente (no se crea ninguna cuenta hasta que un administrador la aprueba). Respuesta { id, status: "pending", name, email, createdAt }. Valida el dígito verificador del RUT. 403 si no es el titular; 400 si el hogar está lleno (miembros vigentes + solicitudes pendientes >= FAMILY_MAX_MEMBERS); 409 { field: "rut" | "email" } SOLO si ya hay una solicitud pendiente o un miembro de su propio hogar con ese dato (no se revela si el dato existe en otro hogar); 429 por límite (10 por hora). Requiere permiso "families.invite-own-member".',
  })
  @ApiBody({ type: CreateHouseholdInvitationDto })
  async requestInvitation(
    @Body() dto: CreateHouseholdInvitationDto,
    @CurrentActor() actor: TenantActor,
    @Req() request: AuditCaptureRequest,
  ) {
    const invitation = await this.invitationsService.request(actor, dto);
    request.auditNewValue = householdInvitationAuditSnapshot(invitation);
    return {
      id: invitation.id,
      status: invitation.status,
      name: invitation.name,
      email: invitation.email,
      createdAt: invitation.createdAt,
    };
  }

  @Delete('mine/invitations/:id')
  @RequirePermissions(INVITE_OWN_MEMBER_PERMISSION)
  @Auditable({
    module: AuditModule.FAMILIES,
    action: AuditAction.INVITATION_CANCEL,
    entityType: 'HouseholdInvitation',
    description: 'Titular del hogar canceló una solicitud de invitación',
  })
  @ApiOperation({
    summary: 'El titular cancela una solicitud pendiente de su hogar',
    description:
      'La solicitud pasa a "cancelled". Respuesta { id, status: "cancelled", decidedAt }. 403 si no es el titular; 404 si la solicitud no es de su hogar; 409 si ya no está pendiente. Requiere permiso "families.invite-own-member".',
  })
  @ApiParam({ name: 'id', description: 'ID de la solicitud', type: String })
  async cancelInvitation(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @CurrentActor() actor: TenantActor,
    @Req() request: AuditCaptureRequest,
  ) {
    const invitation = await this.invitationsService.cancel(actor, id);
    request.auditNewValue = householdInvitationAuditSnapshot(invitation);
    return {
      id: invitation.id,
      status: invitation.status,
      decidedAt: invitation.decidedAt,
    };
  }

  @Post('mine/members/:id/resend-activation')
  @HttpCode(HttpStatus.OK)
  @RateLimit('household-resend-activation')
  @RequirePermissions(INVITE_OWN_MEMBER_PERMISSION)
  @Auditable({
    module: AuditModule.FAMILIES,
    action: AuditAction.ACTIVATION_RESEND,
    entityType: 'User',
    description: 'Titular del hogar reenvió la activación de un familiar',
    captureResponse: true,
  })
  @ApiOperation({
    summary: 'El titular reenvía la activación a un familiar pendiente',
    description:
      'Solo cuentas ya aprobadas y pendientes de activación del propio hogar (otro usuario responde 404). 403 si no es el titular, 409 si la cuenta ya está activa o deshabilitada, 429 si el último envío fue hace menos de 60 s, ya hubo 3 reenvíos en 24 h o 5 en total para esa cuenta (o por límite de la ruta), 503 si no se pudo enviar. Cada enlace nuevo invalida los anteriores. Requiere permiso "families.invite-own-member".',
  })
  @ApiParam({ name: 'id', description: 'ID del familiar', type: String })
  resendMemberActivation(
    @Param('id', ParseUuidLowercasePipe) userId: string,
    @CurrentActor() actor: TenantActor,
  ) {
    return this.householdService.resendActivation(actor, userId);
  }

  @Get('invitations')
  @RequirePermissions('users.create')
  @ApiOperation({
    summary: 'Solicitudes de invitación de los hogares (administración)',
    description:
      'Paginado ({ items, total, page, limit }), acotado al condominio del actor. Filtros: status (pending | approved | rejected | cancelled | expired) y familyId. Cada ítem trae { id, family: { id, name, unit }, requestedBy, rut, name, email, phone, age, status, createdAt, decidedAt, decidedBy, rejectionReason, createdUserId, household }, con household = { currentMembers, maxMembers, pendingInvitations } | null (ocupación del hogar frente a su tope, calculada igual que en GET /families/mine; null si la familia ya no existe). Requiere permiso "users.create".',
  })
  listInvitations(
    @Query() query: ListHouseholdInvitationsQueryDto,
    @CurrentActor() actor: TenantActor,
  ) {
    return this.invitationsService.list(actor, query);
  }

  @Post('invitations/:id/approve')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('users.create')
  @Auditable({
    module: AuditModule.FAMILIES,
    action: AuditAction.INVITATION_APPROVE,
    entityType: 'HouseholdInvitation',
    description: 'Administrador aprobó una solicitud de invitación',
  })
  @ApiOperation({
    summary: 'Aprobar una solicitud de invitación',
    description:
      'Crea la cuenta (rol Residente, familia de la solicitud, invitedByUserId = solicitante), marca la solicitud "approved" y, DESPUÉS de confirmarla, envía el correo de activación. Respuesta { invitation, user: { id, name, email, status }, activationEmailSent } (activationEmailSent:false si el correo no salió: la cuenta existe y se reenvía con POST /users/:id/resend-activation). 409 { field } si el RUT, correo o teléfono ya existen (la solicitud sigue pendiente); 409 si ya no está pendiente; 409 si quien la pidió ya no es el titular activo de ese hogar o el hogar ya no existe o está inactivo; 409 si otra operación está modificando ese hogar en este momento (reintentar); 400 si el hogar se llenó entre tanto; 404 si no es de su condominio. Si la solicitud no llega a quedar aprobada, la cuenta recién creada se descarta (no queda cuenta huérfana ni correo enviado). Requiere permiso "users.create".',
  })
  @ApiParam({ name: 'id', description: 'ID de la solicitud', type: String })
  async approveInvitation(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @CurrentActor() actor: TenantActor,
    @Req() request: AuditCaptureRequest,
  ) {
    const { organizationId, ...result } = await this.invitationsService.approve(
      actor,
      id,
    );
    // Un super-administrador no tiene condominio propio: la bitácora queda en
    // el de la solicitud.
    request.auditOrganizationId = organizationId;
    request.auditNewValue = householdInvitationAuditSnapshot({
      id: result.invitation.id,
      familyId: result.invitation.family.id,
      requestedById: result.invitation.requestedBy?.id ?? null,
      email: result.invitation.email,
      status: result.invitation.status,
      decidedById: actor.userId,
      decidedAt: result.invitation.decidedAt,
      createdUserId: result.user.id,
    });
    return result;
  }

  @Post('invitations/:id/reject')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('users.create')
  @Auditable({
    module: AuditModule.FAMILIES,
    action: AuditAction.INVITATION_REJECT,
    entityType: 'HouseholdInvitation',
    description: 'Administrador rechazó una solicitud de invitación',
  })
  @ApiOperation({
    summary: 'Rechazar una solicitud de invitación',
    description:
      'Body { reason?: string (máx. 300) }. La solicitud pasa a "rejected" y el titular recibe un aviso con el motivo. 409 si ya no está pendiente; 404 si no es de su condominio. Requiere permiso "users.create".',
  })
  @ApiParam({ name: 'id', description: 'ID de la solicitud', type: String })
  @ApiBody({ type: RejectHouseholdInvitationDto })
  async rejectInvitation(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @Body() dto: RejectHouseholdInvitationDto,
    @CurrentActor() actor: TenantActor,
    @Req() request: AuditCaptureRequest,
  ) {
    const rejected = await this.invitationsService.reject(
      actor,
      id,
      dto.reason,
    );
    request.auditOrganizationId = rejected.organizationId;
    request.auditNewValue = {
      ...householdInvitationAuditSnapshot(rejected),
      // El motivo es texto libre (la redacción lo omite): queda en la solicitud.
      rejectionReasonProvided: rejected.rejectionReason !== null,
    };
    return this.invitationsService.presentForAdmin(rejected.id);
  }

  @Get(':id')
  @RequirePermissions('families.read')
  @ApiOperation({
    summary: 'Obtener familia por ID',
    description:
      'Retorna la información detallada de una familia específica con todos sus miembros. Requiere permiso "families.read".',
  })
  @ApiParam({ name: 'id', description: 'ID único de la familia', type: String })
  @ApiResponse({
    status: 200,
    description: 'Familia encontrada exitosamente',
    schema: {
      type: 'object',
      properties: {
        id: { type: 'string', format: 'uuid' },
        name: { type: 'string' },
        members: { type: 'array', items: { type: 'object' } },
      },
    },
  })
  @ApiNotFoundResponse({ description: 'Familia no encontrada' })
  async findOne(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @CurrentActor() actor: TenantActor,
  ) {
    return presentFamily(
      await this.familiesService.findOneDetailed(id, familyScopeOf(actor), {
        includeActorNames: canViewWholeCondominium(actor),
        includeDeleted: hasActorPermission(actor, FAMILIES_DELETE_PERMISSION),
      }),
      actor,
    );
  }

  @Patch(':id')
  @RequirePermissions('families.update')
  @Auditable({
    module: AuditModule.FAMILIES,
    action: AuditAction.UPDATE,
    entityType: 'Family',
    description: 'Familia actualizada',
    captureOldValue: true,
    captureResponse: true,
    snapshot: familyAuditSnapshot,
  })
  @ApiOperation({
    summary: 'Actualizar familia',
    description:
      'Actualiza la información de una familia existente (nombre u otros datos básicos). Para gestionar miembros usar los endpoints específicos. Requiere permiso "families.update".',
  })
  @ApiParam({ name: 'id', description: 'ID único de la familia', type: String })
  @ApiBody({ type: UpdateFamilyDto })
  @ApiResponse({
    status: 200,
    description: 'Familia actualizada exitosamente',
    schema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
      },
    },
  })
  @ApiNotFoundResponse({ description: 'Familia no encontrada' })
  @ApiBadRequestResponse({ description: 'Datos inválidos' })
  async update(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @Body() updateFamilyDto: UpdateFamilyDto,
    @CurrentActor() actor: TenantActor,
    @Req() request: AuditCaptureRequest,
  ) {
    await captureOldValue(
      request,
      () => this.familiesService.findOne(id, familyScopeOf(actor)),
      familyAuditSnapshot,
    );
    return presentFamily(
      await this.familiesService.update(
        id,
        updateFamilyDto,
        familyScopeOf(actor),
        actor.userId,
      ),
      actor,
    );
  }

  @Patch(':id/head')
  @RequirePermissions('families.update')
  @Auditable({
    module: AuditModule.FAMILIES,
    action: AuditAction.UPDATE,
    entityType: 'Family',
    description: 'Titular del hogar actualizado',
    captureOldValue: true,
    captureResponse: true,
    snapshot: familyAuditSnapshot,
  })
  @ApiOperation({
    summary: 'Definir el titular del hogar',
    description:
      'Deja a un miembro activo de la familia (del mismo condominio) como titular del hogar, o a nadie con userId null. Reemplaza al titular anterior; el valor anterior queda en la auditoría. Requiere permiso "families.update".',
  })
  @ApiParam({ name: 'id', description: 'ID único de la familia', type: String })
  @ApiBody({ type: UpdateFamilyHeadDto })
  @ApiNotFoundResponse({ description: 'Familia no encontrada' })
  @ApiBadRequestResponse({
    description: 'El usuario no es un miembro activo de la familia',
  })
  async updateHead(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @Body() dto: UpdateFamilyHeadDto,
    @CurrentActor() actor: TenantActor,
    @Req() request: AuditCaptureRequest,
  ) {
    const family = await this.familiesService.findOne(id, familyScopeOf(actor));
    await captureOldValue(
      request,
      () => Promise.resolve(family),
      familyAuditSnapshot,
    );
    await this.householdService.setHead(family, dto.userId);
    return presentFamily(
      await this.familiesService.findOne(id, familyScopeOf(actor)),
      actor,
    );
  }

  @Delete(':id')
  @RequirePermissions('families.delete')
  @Auditable({
    module: AuditModule.FAMILIES,
    action: AuditAction.DELETE,
    entityType: 'Family',
    description: 'Familia eliminada',
    captureOldValue: true,
  })
  @ApiOperation({
    summary: 'Eliminar familia',
    description:
      'Elimina (borrado lógico, restaurable) una familia: cierra su ocupación, libera la unidad y deja a sus miembros sin familia. No toca visitas ni vehículos. Requiere permiso "families.delete".',
  })
  @ApiParam({ name: 'id', description: 'ID único de la familia', type: String })
  @ApiResponse({
    status: 200,
    description: 'Familia eliminada exitosamente',
    schema: {
      type: 'object',
      properties: {
        message: { type: 'string', example: 'Familia eliminada exitosamente' },
      },
    },
  })
  @ApiNotFoundResponse({ description: 'Familia no encontrada' })
  async remove(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @CurrentActor() actor: TenantActor,
    @Req() request: AuditCaptureRequest,
  ) {
    await captureOldValue(
      request,
      () => this.familiesService.findOne(id, familyScopeOf(actor)),
      familyAuditSnapshot,
    );
    await this.familiesService.remove(id, familyScopeOf(actor), actor.userId);
    return { message: 'Familia eliminada exitosamente' };
  }

  @Post(':id/restore')
  @RequirePermissions('families.delete')
  @Auditable({
    module: AuditModule.FAMILIES,
    action: AuditAction.UPDATE,
    entityType: 'Family',
    description: 'Familia restaurada',
    captureResponse: true,
    snapshot: familyAuditSnapshot,
  })
  @ApiOperation({
    summary: 'Restaurar una familia eliminada',
    description:
      'Vuelve sin unidad y sin miembros. Requiere permiso "families.delete".',
  })
  @ApiParam({ name: 'id', description: 'ID único de la familia', type: String })
  @ApiNotFoundResponse({ description: 'Familia no encontrada' })
  @ApiBadRequestResponse({ description: 'La familia no está eliminada' })
  async restore(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @CurrentActor() actor: TenantActor,
  ) {
    return presentFamily(
      await this.familiesService.restore(id, familyScopeOf(actor)),
      actor,
    );
  }

  @Post(':id/members')
  @RequirePermissions('families.add-member')
  @Auditable({
    module: AuditModule.FAMILIES,
    action: AuditAction.UPDATE,
    entityType: 'Family',
    description: 'Miembro agregado a familia',
    captureOldValue: true,
    captureResponse: true,
    snapshot: familyAuditSnapshot,
  })
  @ApiOperation({
    summary: 'Agregar miembro a familia',
    description:
      'Agrega un usuario como miembro de una familia existente. El usuario no debe pertenecer a otra familia. Requiere permiso "families.add-member".',
  })
  @ApiParam({ name: 'id', description: 'ID único de la familia', type: String })
  @ApiBody({ type: AddMemberDto })
  @ApiResponse({
    status: 200,
    description: 'Miembro agregado exitosamente',
    schema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        members: { type: 'array' },
      },
    },
  })
  @ApiNotFoundResponse({ description: 'Familia o usuario no encontrado' })
  @ApiBadRequestResponse({
    description: 'El usuario ya pertenece a otra familia',
  })
  async addMember(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @Body() addMemberDto: AddMemberDto,
    @CurrentActor() actor: TenantActor,
    @Req() request: AuditCaptureRequest,
  ) {
    await captureOldValue(
      request,
      () => this.familiesService.findOne(id, familyScopeOf(actor)),
      familyAuditSnapshot,
    );
    return presentFamily(
      await this.familiesService.addMember(
        id,
        addMemberDto.userId,
        familyScopeOf(actor),
        actor.userId,
      ),
      actor,
    );
  }

  @Delete(':id/members/:userId')
  @RequirePermissions('families.remove-member')
  @Auditable({
    module: AuditModule.FAMILIES,
    action: AuditAction.UPDATE,
    entityType: 'Family',
    description: 'Miembro removido de familia',
    captureOldValue: true,
    captureResponse: true,
    snapshot: familyAuditSnapshot,
  })
  @ApiOperation({
    summary: 'Remover miembro de familia',
    description:
      'Remueve un usuario de una familia. El usuario quedará sin familia asignada. Requiere permiso "families.remove-member".',
  })
  @ApiParam({ name: 'id', description: 'ID único de la familia', type: String })
  @ApiParam({
    name: 'userId',
    description: 'ID del usuario a remover',
    type: String,
  })
  @ApiResponse({
    status: 200,
    description: 'Miembro removido exitosamente',
    schema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        members: { type: 'array' },
      },
    },
  })
  @ApiNotFoundResponse({ description: 'Familia o usuario no encontrado' })
  @ApiBadRequestResponse({
    description: 'El usuario no pertenece a esta familia',
  })
  async removeMember(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @Param('userId', ParseUuidLowercasePipe) userId: string,
    @CurrentActor() actor: TenantActor,
    @Req() request: AuditCaptureRequest,
  ) {
    await captureOldValue(
      request,
      () => this.familiesService.findOne(id, familyScopeOf(actor)),
      familyAuditSnapshot,
    );
    return presentFamily(
      await this.familiesService.removeMember(
        id,
        userId,
        familyScopeOf(actor),
        actor.userId,
      ),
      actor,
    );
  }

  @Post(':id/members/bulk')
  @RequirePermissions('families.add-member')
  @Auditable({
    module: AuditModule.FAMILIES,
    action: AuditAction.UPDATE,
    entityType: 'Family',
    description: 'Múltiples miembros agregados a familia',
    captureOldValue: true,
    captureResponse: true,
    snapshot: familyAuditSnapshot,
  })
  @ApiOperation({
    summary: 'Agregar múltiples miembros a familia',
    description:
      'Agrega varios usuarios como miembros de una familia en una sola operación. Requiere permiso "families.add-member".',
  })
  @ApiParam({ name: 'id', description: 'ID único de la familia', type: String })
  @ApiBody({ type: AddMembersDto })
  @ApiResponse({
    status: 200,
    description: 'Miembros agregados exitosamente',
    schema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        members: { type: 'array' },
      },
    },
  })
  @ApiNotFoundResponse({ description: 'Familia o algún usuario no encontrado' })
  @ApiBadRequestResponse({
    description: 'Algunos usuarios ya pertenecen a otra familia',
  })
  async addMembers(
    @Param('id', ParseUuidLowercasePipe) id: string,
    @Body() addMembersDto: AddMembersDto,
    @CurrentActor() actor: TenantActor,
    @Req() request: AuditCaptureRequest,
  ) {
    await captureOldValue(
      request,
      () => this.familiesService.findOne(id, familyScopeOf(actor)),
      familyAuditSnapshot,
    );
    return presentFamily(
      await this.familiesService.addMembers(
        id,
        addMembersDto.userIds,
        familyScopeOf(actor),
        actor.userId,
      ),
      actor,
    );
  }
}
