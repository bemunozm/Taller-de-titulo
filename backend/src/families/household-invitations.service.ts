import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { userAuditSnapshot } from '../audit/audit-snapshots';
import { AuditAction, AuditModule } from '../audit/entities/audit-log.entity';
import type { TenantActor } from '../common/tenant/tenant-actor';
import { formatRut, isValidRut } from '../common/utils/chilean-format.util';
import { uniqueViolationConstraint } from '../common/utils/unique-violation.util';
import { resolvePaging } from '../common/validation/paged-query.dto';
import { MailService } from '../mail/mail.service';
import { NotificationsService } from '../notifications/notifications.service';
import { rowsOf, type SqlRow } from '../privacy/sql-rows';
import { FAMILY_FULL_MESSAGE, UsersService } from '../users/users.service';
import {
  type CreateHouseholdInvitationDto,
  type ListHouseholdInvitationsQueryDto,
} from './dto/household.dto';
import {
  HouseholdInvitationStatus,
  PENDING_EMAIL_UNIQUE_INDEX,
  PENDING_RUT_UNIQUE_INDEX,
} from './entities/household-invitation.entity';
import {
  countHouseholdOccupancies,
  countHouseholdOccupancy,
  isLockNotAvailable,
  type LockedHousehold,
  lockHouseholdFamily,
  occupiedSlots,
} from './household-capacity';
import {
  HouseholdService,
  NOT_HOUSEHOLD_HEAD_MESSAGE,
} from './household.service';

/** Una solicitud `pending` con más de estos días sin decidir pasa a `expired`. */
export const INVITATION_EXPIRATION_DAYS = 30;

/** Mensajes 409 (solo duplicados dentro del PROPIO hogar: no hay oráculo de existencia global). */
export const DUPLICATE_IN_HOUSEHOLD_MESSAGES = {
  rut: 'Ya hay una solicitud pendiente o un miembro de tu hogar con ese RUT',
  email:
    'Ya hay una solicitud pendiente o un miembro de tu hogar con ese correo',
} as const;

export const INVITATION_NOT_PENDING_MESSAGE =
  'La solicitud ya no está pendiente';

/** 409 de `approve` cuando quien pidió la solicitud ya no tiene la autoridad para pedirla. */
export const REQUESTER_NOT_HEAD_MESSAGE =
  'Quien pidió esta solicitud ya no es titular de ese hogar';

export const HOUSEHOLD_UNAVAILABLE_MESSAGE =
  'El hogar de la solicitud ya no existe o está inactivo';

/** 409 de `approve` cuando el hogar está siendo modificado por otra operación (no se espera: ver `approve`). */
export const HOUSEHOLD_BUSY_MESSAGE =
  'Hay otra operación en curso sobre este hogar. Inténtalo de nuevo en unos segundos';

/** Solicitud tal como se guarda. */
export interface InvitationRecord {
  id: string;
  organizationId: string;
  familyId: string;
  requestedById: string | null;
  rut: string | null;
  name: string | null;
  email: string | null;
  phone: string | null;
  age: number | null;
  status: HouseholdInvitationStatus;
  decidedById: string | null;
  decidedAt: Date | null;
  rejectionReason: string | null;
  createdUserId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** `POST /families/mine/invitations`. */
export interface CreatedInvitationView {
  id: string;
  status: HouseholdInvitationStatus.PENDING;
  name: string;
  email: string;
  createdAt: Date;
}

/** Fila de `GET /families/invitations` y de las respuestas de aprobar/rechazar. */
export interface InvitationAdminView {
  id: string;
  family: {
    id: string;
    name: string;
    unit: { id: string; identifier: string } | null;
  };
  requestedBy: { id: string; name: string } | null;
  rut: string | null;
  name: string | null;
  email: string | null;
  phone: string | null;
  age: number | null;
  status: HouseholdInvitationStatus;
  createdAt: Date;
  decidedAt: Date | null;
  decidedBy: { id: string; name: string } | null;
  rejectionReason: string | null;
  createdUserId: string | null;
}

/** Ocupación del hogar de la solicitud frente a su tope (el mismo cálculo que `GET /families/mine`). */
export interface InvitationHouseholdOccupancy {
  /** Miembros vigentes (activos + pendientes de activación) + solicitudes pendientes. */
  currentMembers: number;
  maxMembers: number;
  /** Solicitudes `pending` del hogar. */
  pendingInvitations: number;
}

/** Fila de `GET /families/invitations`: la vista de administración más la ocupación del hogar. */
export interface InvitationAdminListItem extends InvitationAdminView {
  /** `null` si la familia ya no existe (eliminada). */
  household: InvitationHouseholdOccupancy | null;
}

export interface InvitationListResult {
  items: InvitationAdminListItem[];
  total: number;
  page: number;
  limit: number;
}

/** `POST /families/invitations/:id/approve`. */
export interface ApprovedInvitationResult {
  invitation: InvitationAdminView;
  user: {
    id: string;
    name: string;
    email: string;
    status: 'pending';
  };
  activationEmailSent: boolean;
  /**
   * Condominio de la solicitud. Lo usa el controlador para estampar la
   * auditoría (un super-administrador no tiene condominio propio) y NO forma
   * parte de la respuesta HTTP.
   */
  organizationId: string;
}

/** Solicitud vencida por el barrido, con lo justo para avisar y auditar. */
export interface ExpiredInvitation {
  id: string;
  organizationId: string;
  familyId: string;
  requestedById: string | null;
  name: string | null;
}

type Manager = Pick<DataSource['manager'], 'query'>;

/**
 * Solicitudes de invitación del hogar. El titular pide sumar a un familiar; un
 * administrador la aprueba (recién ahí se crea la cuenta, por el camino normal
 * del administrador: `UsersService.createAccountByAdminWithStatus`, con
 * `RoleAssignmentPolicy` aplicada al administrador que aprueba) o la rechaza.
 * Nunca se crea un `User` antes de la aprobación: una solicitud no ocupa el RUT
 * ni el correo de nadie.
 *
 * Todo se acota a la familia y al condominio de la SESIÓN (titular) o del actor
 * (administración). Los cambios de estado son UPDATE condicionados a que siga
 * `pending` (o una fila bloqueada): dos decisiones simultáneas dejan una sola.
 */
@Injectable()
export class HouseholdInvitationsService {
  private readonly logger = new Logger(HouseholdInvitationsService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly householdService: HouseholdService,
    private readonly usersService: UsersService,
    private readonly notificationsService: NotificationsService,
    private readonly auditService: AuditService,
    // Aviso por correo a quien no fue aprobado (después de confirmar el rechazo).
    private readonly mailService: MailService,
  ) {}

  // ---------------------------------------------------------------------
  // Titular
  // ---------------------------------------------------------------------

  /**
   * `POST /families/mine/invitations`. Valida el dígito verificador del RUT,
   * el tope del hogar (miembros vigentes + solicitudes pendientes; 400) y
   * duplicados SOLO dentro del propio hogar (409 con `field`): no consulta si
   * el RUT, correo o teléfono existen en el sistema (sin oráculo).
   */
  async request(
    actor: TenantActor,
    dto: CreateHouseholdInvitationDto,
  ): Promise<InvitationRecord> {
    const { family, head } = await this.householdService.requireHead(actor);
    const organizationId = family.organizationId;
    if (!organizationId) {
      throw new ForbiddenException(
        'La familia no pertenece a ningún condominio',
      );
    }
    const input = normalizeInvitationInput(dto);
    const maxMembers = this.householdService.maxMembers();

    const record = await this.dataSource.transaction(async (manager) => {
      // Serializa solicitudes y aprobaciones del mismo hogar.
      const locked = await lockHouseholdFamily(
        manager,
        family.id,
        organizationId,
      );
      // Bajo el lock: la familia sigue vigente y quien pide sigue siendo su titular.
      if (!locked || locked.headUserId !== head.id) {
        throw new ForbiddenException(NOT_HOUSEHOLD_HEAD_MESSAGE);
      }
      const occupancy = await countHouseholdOccupancy(manager, family.id);
      if (occupiedSlots(occupancy) >= maxMembers) {
        throw new BadRequestException(FAMILY_FULL_MESSAGE);
      }
      await this.assertNoDuplicateInHousehold(manager, family.id, input);
      try {
        const [row] = rowsOf(
          await manager.query(
            `INSERT INTO "household_invitations"
               ("organizationId", "familyId", "requestedById", "rut", "name", "email", "phone", "age")
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             RETURNING *`,
            [
              organizationId,
              family.id,
              head.id,
              input.rut,
              input.name,
              input.email,
              input.phone,
              input.age,
            ],
          ),
        );
        return toRecord(row);
      } catch (error) {
        throw duplicateFromUniqueIndex(error) ?? error;
      }
    });

    this.logger.log(
      `Titular ${head.id} solicitó la invitación ${record.id} para la familia ${family.id}`,
    );
    await this.notifyAdministrators(record, head.name, family.name);
    return record;
  }

  /**
   * `DELETE /families/mine/invitations/:id`: el titular cancela una solicitud
   * `pending` de SU hogar. 404 si no es de su hogar; 409 si ya no está pendiente.
   */
  async cancel(actor: TenantActor, id: string): Promise<InvitationRecord> {
    const { family } = await this.householdService.requireHead(actor);
    const cancelled = await this.claim(
      `UPDATE "household_invitations"
          SET "status" = 'cancelled', "decidedAt" = now(), "updatedAt" = now()
        WHERE "id" = $1 AND "familyId" = $2 AND "status" = 'pending'
        RETURNING *`,
      [id, family.id],
    );
    if (cancelled) {
      return cancelled;
    }
    await this.assertExists(
      `SELECT 1 AS "ok" FROM "household_invitations" WHERE "id" = $1 AND "familyId" = $2`,
      [id, family.id],
    );
    throw new ConflictException(INVITATION_NOT_PENDING_MESSAGE);
  }

  // ---------------------------------------------------------------------
  // Administración
  // ---------------------------------------------------------------------

  /** `GET /families/invitations`: paginado, acotado al condominio del actor. */
  async list(
    actor: TenantActor,
    query: ListHouseholdInvitationsQueryDto,
  ): Promise<InvitationListResult> {
    const scope = scopeOf(actor);
    const { page, limit, offset } = resolvePaging(query);
    const params: unknown[] = [];
    const conditions: string[] = [];
    if (scope.organizationId !== null) {
      params.push(scope.organizationId);
      conditions.push(`i."organizationId" = $${params.length}`);
    }
    if (query.status) {
      params.push(query.status);
      conditions.push(`i."status" = $${params.length}`);
    }
    if (query.familyId) {
      params.push(query.familyId);
      conditions.push(`i."familyId" = $${params.length}`);
    }
    const where =
      conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    // Pendientes: la más antigua primero (es la que más espera); el resto, la más nueva.
    const order =
      query.status === HouseholdInvitationStatus.PENDING ? 'ASC' : 'DESC';

    const [countRow] = rowsOf(
      await this.dataSource.query(
        `SELECT count(*)::int AS "total" FROM "household_invitations" i ${where}`,
        params,
      ),
    );
    const rows = rowsOf(
      await this.dataSource.query(
        `${ADMIN_SELECT} ${where}
          ORDER BY i."createdAt" ${order}, i."id" ${order}
          LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset],
      ),
    );
    const liveFamilyIds = rows
      .map(liveFamilyIdOf)
      .filter((id): id is string => id !== null);
    const occupancies = await countHouseholdOccupancies(
      this.dataSource,
      liveFamilyIds,
    );
    const maxMembers = this.householdService.maxMembers();
    return {
      items: rows.map((row) => {
        const familyId = liveFamilyIdOf(row);
        const occupancy = familyId ? occupancies.get(familyId) : undefined;
        return {
          ...toAdminView(row),
          household: occupancy
            ? {
                currentMembers: occupiedSlots(occupancy),
                maxMembers,
                pendingInvitations: occupancy.pendingInvitations,
              }
            : null,
        };
      }),
      total: Number(countRow?.total ?? 0),
      page,
      limit,
    };
  }

  /**
   * `POST /families/invitations/:id/approve`.
   *
   * Orden de los pasos y por qué:
   *  1. Transacción con el lock de la FAMILIA (`FOR NO KEY UPDATE NOWAIT`):
   *     serializa solicitudes, aprobaciones y cambios de titular del mismo
   *     hogar. NO espera: una segunda aprobación simultánea (o una que choca
   *     con otra operación del hogar) responde 409 al instante en vez de
   *     quedarse con una conexión del pool esperando mientras la primera
   *     necesita otra para crear la cuenta (con pocas así se agotaría el pool).
   *     No es `FOR UPDATE`: ver `lockHouseholdFamily`.
   *  2. Bajo ese lock se revalida TODO: la solicitud sigue pendiente, quien la
   *     pidió sigue siendo el titular activo de ese hogar (si no, 409: la
   *     autoridad de la solicitud caducó), el hogar existe y está activo, y
   *     hay cupo.
   *  3. La cuenta se crea por `createAccountByAdminWithStatus` (rol Residente,
   *     familia de la solicitud, `invitedByUserId` = solicitante, política de
   *     asignación de roles aplicada al administrador) SIN enviar el correo.
   *     La crea otra conexión y se confirma sola (la membresía de better-auth
   *     también va por otro pool): no cabe en esta transacción.
   *  4. UPDATE de la solicitud a `approved`, condicionado a `status =
   *     'pending'` (si un rechazo o cancelación ganó entre medio, no actualiza
   *     y se aborta).
   *  5. Si CUALQUIER paso posterior a crear la cuenta falla (el UPDATE, el
   *     commit), la cuenta recién creada se descarta (`discardProvisionedAccount`)
   *     y la solicitud sigue `pending`: no queda cuenta huérfana ni correo
   *     enviado.
   *  6. SOLO tras el commit se envía el correo de activación (si falla, la
   *     respuesta lleva `activationEmailSent: false` y el administrador lo
   *     reenvía) y se avisa al titular.
   * El administrador sí ve el campo en conflicto (`field`): no es el titular.
   */
  async approve(
    actor: TenantActor,
    id: string,
  ): Promise<ApprovedInvitationResult> {
    const scope = scopeOf(actor);
    const residentRole = await this.usersService.findResidentRole();
    const known = await this.readInvitation(
      this.dataSource,
      id,
      scope.organizationId,
    );

    let createdUserId: string | null = null;
    let outcome: Awaited<ReturnType<typeof this.approveInTransaction>>;
    try {
      outcome = await this.approveInTransaction(
        actor,
        known,
        residentRole.id,
        (userId) => {
          createdUserId = userId;
        },
      );
    } catch (error) {
      if (createdUserId !== null) {
        // La cuenta existe pero la aprobación no se confirmó: se descarta.
        await this.usersService.discardProvisionedAccount(createdUserId);
      }
      if (isLockNotAvailable(error)) {
        throw new ConflictException(HOUSEHOLD_BUSY_MESSAGE);
      }
      throw error;
    }

    this.logger.log(
      `Administrador ${actor.userId} aprobó la invitación ${id} y se creó la cuenta ${outcome.created.user.id}`,
    );
    const activationEmailSent = await this.sendActivationAfterCommit(
      outcome.created.user,
      outcome.inviter,
    );
    await this.recordAccountCreated(
      actor,
      outcome.record,
      outcome.created.user,
    );
    await this.notifyHead(outcome.record, 'approved');
    return {
      invitation: await this.presentForAdmin(outcome.record.id),
      user: {
        id: outcome.created.user.id,
        name: outcome.created.user.name,
        email: outcome.created.user.email,
        status: 'pending',
      },
      activationEmailSent,
      organizationId: outcome.record.organizationId,
    };
  }

  /** Cuerpo transaccional de `approve` (pasos 1 a 4). */
  private async approveInTransaction(
    actor: TenantActor,
    known: InvitationRecord,
    residentRoleId: string,
    onAccountCreated: (userId: string) => void,
  ) {
    return this.dataSource.transaction(async (manager) => {
      const household = await lockHouseholdFamily(
        manager,
        known.familyId,
        known.organizationId,
        { wait: false },
      );
      if (!household || !household.active) {
        throw new ConflictException(HOUSEHOLD_UNAVAILABLE_MESSAGE);
      }
      // Estado actual BAJO el lock (lo leído antes pudo cambiar).
      const locked = await this.readInvitation(
        manager,
        known.id,
        known.organizationId,
      );
      if (locked.status !== HouseholdInvitationStatus.PENDING) {
        throw new ConflictException(INVITATION_NOT_PENDING_MESSAGE);
      }
      await this.assertRequesterStillHead(manager, locked, household);

      const occupancy = await countHouseholdOccupancy(manager, locked.familyId);
      // `pendingInvitations` ya cuenta ESTA solicitud: el hogar solo se "llenó
      // entre tanto" si, contándola, supera el tope (alguien más ocupó el cupo).
      if (occupiedSlots(occupancy) > this.householdService.maxMembers()) {
        throw new BadRequestException(FAMILY_FULL_MESSAGE);
      }
      if (
        locked.rut === null ||
        locked.name === null ||
        locked.email === null
      ) {
        throw new ConflictException(
          'Los datos de la solicitud fueron eliminados: no se puede aprobar',
        );
      }

      const inviter = await this.findInviter(locked);
      const created = await this.usersService.createAccountByAdminWithStatus(
        {
          rut: locked.rut,
          name: locked.name,
          email: locked.email,
          phone: locked.phone ?? undefined,
          age: locked.age ?? undefined,
          roleIds: [residentRoleId],
          familyId: locked.familyId,
          // Solo la plataforma indica el condominio (el resto lo toma de su sesión).
          ...(actor.isSuperAdmin
            ? { organizationId: locked.organizationId }
            : {}),
        },
        actor,
        inviter,
        // El correo sale DESPUÉS del commit (paso 6).
        { sendActivationEmail: false },
      );
      onAccountCreated(created.user.id);

      const [approved] = rowsOf(
        await manager.query(
          `WITH moved AS (
             UPDATE "household_invitations"
                SET "status" = 'approved', "decidedById" = $2, "decidedAt" = now(),
                    "createdUserId" = $3, "updatedAt" = now()
              WHERE "id" = $1 AND "status" = 'pending'
              RETURNING *
           ) SELECT * FROM moved`,
          [known.id, actor.userId, created.user.id],
        ),
      );
      if (!approved) {
        // Un rechazo o cancelación ganó entre la lectura y este UPDATE: la
        // cuenta recién creada se descarta (catch de `approve`).
        throw new ConflictException(INVITATION_NOT_PENDING_MESSAGE);
      }
      return { record: toRecord(approved), created, inviter };
    });
  }

  /**
   * Quien pidió la solicitud debe seguir siendo el titular ACTIVO de ese hogar
   * (`families.headUserId`, leído bajo el lock) y miembro de él: la solicitud
   * es una autoridad delegada en esa persona y caduca si la pierde.
   */
  private async assertRequesterStillHead(
    manager: Manager,
    invitation: InvitationRecord,
    household: LockedHousehold,
  ): Promise<void> {
    if (
      invitation.requestedById === null ||
      household.headUserId !== invitation.requestedById
    ) {
      throw new ConflictException(REQUESTER_NOT_HEAD_MESSAGE);
    }
    const rows = rowsOf(
      await manager.query(
        `SELECT 1 AS "ok" FROM "user"
          WHERE "id" = $1 AND "familyId" = $2
            AND "deletedAt" IS NULL AND "anonymizedAt" IS NULL`,
        [invitation.requestedById, invitation.familyId],
      ),
    );
    if (rows.length === 0) {
      throw new ConflictException(REQUESTER_NOT_HEAD_MESSAGE);
    }
  }

  /** Correo de activación tras el commit; nunca lanza (`false`: el administrador lo reenvía). */
  private async sendActivationAfterCommit(
    user: { id: string; email: string },
    inviter: {
      name: string;
      condominiumName: string | null;
    } | null,
  ): Promise<boolean> {
    try {
      return await this.usersService.sendActivationEmail(user, inviter);
    } catch (error) {
      this.logger.error(
        `No se pudo enviar el correo de activación de la cuenta ${user.id}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  }

  /**
   * Constancia de la cuenta creada en la bitácora del condominio (`USERS` /
   * `CREATE`, igual que el alta por un administrador) para que aparezca al
   * filtrar por usuarios; `INVITATION_APPROVE` queda como el registro de la
   * solicitud. De mejor esfuerzo: la aprobación ya está confirmada.
   */
  private async recordAccountCreated(
    actor: TenantActor,
    record: InvitationRecord,
    user: { id: string; email: string },
  ): Promise<void> {
    try {
      await this.auditService.log({
        module: AuditModule.USERS,
        action: AuditAction.CREATE,
        userId: actor.userId,
        organizationId: record.organizationId,
        entityId: user.id,
        entityType: 'User',
        newValue: {
          ...userAuditSnapshot({
            id: user.id,
            email: user.email,
            status: 'pending',
            family: { id: record.familyId },
          }),
          invitationId: record.id,
        },
        description:
          'Cuenta de usuario creada al aprobar una solicitud de invitación',
      });
    } catch (error) {
      this.logger.error(
        `No se pudo registrar en la auditoría la cuenta ${user.id} creada por la solicitud ${record.id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** `POST /families/invitations/:id/reject`. */
  async reject(
    actor: TenantActor,
    id: string,
    reason: string | undefined,
  ): Promise<InvitationRecord> {
    const scope = scopeOf(actor);
    const trimmed = reason?.trim();
    const params: unknown[] = [id, actor.userId, trimmed ? trimmed : null];
    let orgCondition = '';
    if (scope.organizationId !== null) {
      params.push(scope.organizationId);
      orgCondition = `AND "organizationId" = $${params.length}`;
    }
    const rejected = await this.claim(
      `UPDATE "household_invitations"
          SET "status" = 'rejected', "decidedById" = $2, "decidedAt" = now(),
              "rejectionReason" = $3, "updatedAt" = now()
        WHERE "id" = $1 AND "status" = 'pending' ${orgCondition}
        RETURNING *`,
      params,
    );
    if (!rejected) {
      await this.assertExistsInScope(id, scope.organizationId);
      throw new ConflictException(INVITATION_NOT_PENDING_MESSAGE);
    }
    this.logger.log(
      `Administrador ${actor.userId} rechazó la invitación ${id}`,
    );
    await this.notifyHead(rejected, 'rejected');
    this.notifyInviteeNotApproved(rejected);
    return rejected;
  }

  /**
   * Correo a la persona invitada cuando la administración rechaza la solicitud
   * (ya confirmado en la BD). Texto FIJO: no lleva el nombre de la persona ni
   * el de quien la invitó ni datos del hogar (la dirección la escribió otra
   * persona y puede no ser de quien se cree), ni el motivo. De mejor esfuerzo:
   * no lanza ni demora el rechazo (el envío va en segundo plano).
   */
  private notifyInviteeNotApproved(record: InvitationRecord): void {
    if (!record.email) {
      return;
    }
    void this.mailService.householdRequestNotApproved({ email: record.email });
  }

  // ---------------------------------------------------------------------
  // Vencimiento (lo llama el barrido programado)
  // ---------------------------------------------------------------------

  /**
   * Pasa a `expired` las solicitudes `pending` con más de
   * `INVITATION_EXPIRATION_DAYS` días. Un solo UPDATE (idempotente: lo que ya
   * no está `pending` no se toca); avisa al titular. Devuelve lo vencido para
   * que el llamador lo audite.
   */
  async expireStale(limit = 200): Promise<ExpiredInvitation[]> {
    const rows = rowsOf(
      await this.dataSource.query(
        `WITH stale AS (
           SELECT "id" FROM "household_invitations"
            WHERE "status" = 'pending'
              AND "createdAt" < now() - make_interval(days => $1)
            ORDER BY "createdAt" ASC
            LIMIT $2
            FOR UPDATE SKIP LOCKED
         ), moved AS (
           UPDATE "household_invitations" i
              SET "status" = 'expired', "decidedAt" = now(), "updatedAt" = now()
             FROM stale
            WHERE i."id" = stale."id" AND i."status" = 'pending'
            RETURNING i.*
         ) SELECT * FROM moved`,
        [INVITATION_EXPIRATION_DAYS, limit],
      ),
    );
    const expired = rows.map(toRecord);
    for (const record of expired) {
      await this.notifyHead(record, 'expired');
    }
    return expired.map((record) => ({
      id: record.id,
      organizationId: record.organizationId,
      familyId: record.familyId,
      requestedById: record.requestedById,
      name: record.name,
    }));
  }

  // ---------------------------------------------------------------------
  // Presentación
  // ---------------------------------------------------------------------

  /** Vista de administración de una solicitud (con familia, solicitante y quien decidió). */
  async presentForAdmin(id: string): Promise<InvitationAdminView> {
    const [row] = rowsOf(
      await this.dataSource.query(`${ADMIN_SELECT} WHERE i."id" = $1`, [id]),
    );
    if (!row) {
      throw new NotFoundException('Solicitud no encontrada');
    }
    return toAdminView(row);
  }

  // ---------------------------------------------------------------------
  // Internos
  // ---------------------------------------------------------------------

  /** Duplicados de RUT o correo dentro de las solicitudes pendientes o los miembros del PROPIO hogar. */
  private async assertNoDuplicateInHousehold(
    manager: Manager,
    familyId: string,
    input: NormalizedInvitationInput,
  ): Promise<void> {
    const rows = rowsOf(
      await manager.query(
        `SELECT "field" FROM (
           SELECT 'rut' AS "field" FROM "household_invitations"
            WHERE "familyId" = $1 AND "status" = 'pending'
              AND upper(replace(replace("rut", '.', ''), '-', '')) = $2
           UNION ALL
           SELECT 'rut' FROM "user"
            WHERE "familyId" = $1 AND "deletedAt" IS NULL AND "anonymizedAt" IS NULL
              AND upper(replace(replace("rut", '.', ''), '-', '')) = $2
           UNION ALL
           SELECT 'email' FROM "household_invitations"
            WHERE "familyId" = $1 AND "status" = 'pending' AND lower("email") = $3
           UNION ALL
           SELECT 'email' FROM "user"
            WHERE "familyId" = $1 AND "deletedAt" IS NULL AND "anonymizedAt" IS NULL
              AND lower("email") = $3
         ) duplicates`,
        [familyId, input.rutKey, input.email],
      ),
    );
    const fields = new Set(rows.map((row) => row.field));
    if (fields.has('rut')) {
      throw duplicateInHousehold('rut');
    }
    if (fields.has('email')) {
      throw duplicateInHousehold('email');
    }
  }

  /** UPDATE ... RETURNING dentro de un CTE (devuelve filas planas, no la tupla de TypeORM). */
  private async claim(
    updateSql: string,
    params: unknown[],
  ): Promise<InvitationRecord | null> {
    const [row] = rowsOf(
      await this.dataSource.query(
        `WITH moved AS (${updateSql}) SELECT * FROM moved`,
        params,
      ),
    );
    return row ? toRecord(row) : null;
  }

  private async assertExists(sql: string, params: unknown[]): Promise<void> {
    const rows = rowsOf(await this.dataSource.query(sql, params));
    if (rows.length === 0) {
      throw new NotFoundException('Solicitud no encontrada');
    }
  }

  private async assertExistsInScope(
    id: string,
    organizationId: string | null,
  ): Promise<void> {
    if (organizationId === null) {
      await this.assertExists(
        `SELECT 1 AS "ok" FROM "household_invitations" WHERE "id" = $1`,
        [id],
      );
      return;
    }
    await this.assertExists(
      `SELECT 1 AS "ok" FROM "household_invitations" WHERE "id" = $1 AND "organizationId" = $2`,
      [id, organizationId],
    );
  }

  /** ¿La cuenta existe y no está deshabilitada ni anonimizada? */
  private async isActiveUser(userId: string): Promise<boolean> {
    const rows = rowsOf(
      await this.dataSource.query(
        `SELECT 1 AS "ok" FROM "user"
          WHERE "id" = $1 AND "deletedAt" IS NULL AND "anonymizedAt" IS NULL`,
        [userId],
      ),
    );
    return rows.length > 0;
  }

  /** Lee la solicitud (acotada al condominio del actor); 404 si no existe. Sin lock. */
  private async readInvitation(
    manager: Manager,
    id: string,
    organizationId: string | null,
  ): Promise<InvitationRecord> {
    const params: unknown[] = [id];
    let orgCondition = '';
    if (organizationId !== null) {
      params.push(organizationId);
      orgCondition = `AND "organizationId" = $2`;
    }
    const [row] = rowsOf(
      await manager.query(
        `SELECT * FROM "household_invitations" WHERE "id" = $1 ${orgCondition}`,
        params,
      ),
    );
    if (!row) {
      throw new NotFoundException('Solicitud no encontrada');
    }
    return toRecord(row);
  }

  /** Titular que pidió la invitación + nombre del condominio, para el correo de activación. */
  private async findInviter(record: InvitationRecord): Promise<{
    userId: string;
    name: string;
    condominiumName: string | null;
  } | null> {
    if (!record.requestedById) {
      return null;
    }
    const [row] = rowsOf(
      await this.dataSource.query(
        `SELECT "name" FROM "user" WHERE "id" = $1 AND "anonymizedAt" IS NULL`,
        [record.requestedById],
      ),
    );
    if (typeof row?.name !== 'string') {
      return null;
    }
    return {
      userId: record.requestedById,
      name: row.name,
      condominiumName: await this.usersService.findOrganizationName(
        record.organizationId,
      ),
    };
  }

  /**
   * Aviso a quienes pueden aprobar (`users.create`; mejor esfuerzo: la
   * solicitud ya está guardada). El texto NO lleva datos del invitado (la
   * notificación vive 90 días y no se depura con la solicitud): nombra al
   * titular y al hogar; el detalle está en la solicitud.
   */
  private async notifyAdministrators(
    record: InvitationRecord,
    headName: string,
    familyName: string,
  ): Promise<void> {
    try {
      await this.notificationsService.notify({
        eventKey: 'household-invitation.requested',
        recipients: { organizationId: record.organizationId },
        message: `${headName} pidió sumar a una persona al hogar "${familyName}". Revisa la solicitud para aprobarla o rechazarla.`,
        data: { invitationId: record.id, familyId: record.familyId },
        routeParams: { invitationId: record.id },
      });
    } catch (error) {
      this.logger.warn(
        `No se pudo avisar a la administración de la solicitud ${record.id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * Aviso al titular de que su solicitud se aprobó, rechazó o venció (mejor
   * esfuerzo). No avisa a una cuenta deshabilitada o anonimizada. El texto no
   * lleva el nombre del invitado ni el motivo del rechazo (datos de un
   * tercero y texto libre que la solicitud depura y la notificación no): el
   * titular los ve en la solicitud.
   */
  private async notifyHead(
    record: InvitationRecord,
    outcome: 'approved' | 'rejected' | 'expired',
  ): Promise<void> {
    if (!record.requestedById) {
      return;
    }
    const messages = {
      approved:
        'Aprobaron tu solicitud: la persona recibirá un correo para activar su cuenta.',
      rejected: record.rejectionReason
        ? 'Rechazaron tu solicitud para sumar a una persona a tu hogar. El motivo está en la solicitud.'
        : 'Rechazaron tu solicitud para sumar a una persona a tu hogar.',
      expired:
        'Tu solicitud para sumar a una persona venció sin respuesta. Puedes hacerla de nuevo.',
    } as const;
    try {
      if (!(await this.isActiveUser(record.requestedById))) {
        return;
      }
      await this.notificationsService.notify({
        eventKey: 'household-invitation.decided',
        recipients: {
          organizationId: record.organizationId,
          userIds: [record.requestedById],
        },
        message: messages[outcome],
        data: {
          invitationId: record.id,
          familyId: record.familyId,
          status: outcome,
        },
      });
    } catch (error) {
      this.logger.warn(
        `No se pudo avisar al titular de la solicitud ${record.id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Funciones puras
// ---------------------------------------------------------------------------

interface NormalizedInvitationInput {
  rut: string;
  /**
   * RUT formateado sin puntos ni guion, en mayúsculas: la misma clave que el
   * índice único (`upper(replace(replace("rut", '.', ''), '-', ''))`).
   */
  rutKey: string;
  name: string;
  email: string;
  phone: string | null;
  age: number | null;
}

/** Normaliza lo que escribió el titular; 400 si el RUT no es válido o falta el nombre. */
export function normalizeInvitationInput(
  dto: CreateHouseholdInvitationDto,
): NormalizedInvitationInput {
  const rut = dto.rut.trim();
  if (!isValidRut(rut)) {
    throw new BadRequestException('El RUT no es válido');
  }
  const name = dto.name.trim().replace(/\s+/g, ' ');
  if (name.length === 0) {
    throw new BadRequestException('El nombre es obligatorio');
  }
  const phone = dto.phone?.trim();
  const formattedRut = formatRut(rut);
  return {
    rut: formattedRut,
    // Del RUT ya FORMATEADO (el que se guarda), no del que escribió el
    // titular: así un cero a la izquierda no distingue lo que el índice único
    // trata como igual.
    rutKey: formattedRut.replace(/[.-]/g, '').toUpperCase(),
    name,
    email: dto.email.trim().toLowerCase(),
    phone: phone ? phone : null,
    age: dto.age ?? null,
  };
}

function duplicateInHousehold(field: 'rut' | 'email'): ConflictException {
  return new ConflictException({
    statusCode: 409,
    error: 'Conflict',
    message: DUPLICATE_IN_HOUSEHOLD_MESSAGES[field],
    field,
  });
}

/** 409 con `field` si la violación de unicidad es de uno de los índices de pendientes. */
function duplicateFromUniqueIndex(error: unknown): ConflictException | null {
  const constraint = uniqueViolationConstraint(error);
  if (constraint === PENDING_EMAIL_UNIQUE_INDEX) {
    return duplicateInHousehold('email');
  }
  if (constraint === PENDING_RUT_UNIQUE_INDEX) {
    return duplicateInHousehold('rut');
  }
  return null;
}

/** Alcance de administración: el condominio del actor; el super-admin, todos. */
function scopeOf(actor: TenantActor): { organizationId: string | null } {
  if (actor.isSuperAdmin) {
    return { organizationId: null };
  }
  if (!actor.organizationId) {
    throw new ForbiddenException('Tu cuenta no pertenece a ningún condominio');
  }
  return { organizationId: actor.organizationId };
}

const ADMIN_SELECT = `
  SELECT i.*,
         f."name" AS "familyName",
         f."deletedAt" AS "familyDeletedAt",
         un."id" AS "unitId", un."identifier" AS "unitIdentifier",
         ru."name" AS "requestedByName",
         du."name" AS "decidedByName"
    FROM "household_invitations" i
    LEFT JOIN "families" f ON f."id" = i."familyId"
    LEFT JOIN "units" un ON un."id" = f."unit_id"
    LEFT JOIN "user" ru ON ru."id" = i."requestedById"
    LEFT JOIN "user" du ON du."id" = i."decidedById"`;

/** Id de la familia de la solicitud, o `null` si la familia ya no existe (sin fila o eliminada). */
function liveFamilyIdOf(row: SqlRow): string | null {
  return typeof row.familyId === 'string' &&
    typeof row.familyName === 'string' &&
    !row.familyDeletedAt
    ? row.familyId
    : null;
}

function str(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function date(value: unknown): Date | null {
  if (value === null || value === undefined) {
    return null;
  }
  return value instanceof Date ? value : new Date(value as string | number);
}

function requiredString(value: unknown, column: string): string {
  if (typeof value !== 'string') {
    throw new Error(`Resultado SQL inesperado: falta "${column}"`);
  }
  return value;
}

function toRecord(row: SqlRow | undefined): InvitationRecord {
  if (!row) {
    throw new Error(
      'Resultado SQL inesperado: la consulta no devolvió la solicitud',
    );
  }
  return {
    id: requiredString(row.id, 'id'),
    organizationId: requiredString(row.organizationId, 'organizationId'),
    familyId: requiredString(row.familyId, 'familyId'),
    requestedById: str(row.requestedById),
    rut: str(row.rut),
    name: str(row.name),
    email: str(row.email),
    phone: str(row.phone),
    age: typeof row.age === 'number' ? row.age : null,
    status: requiredString(row.status, 'status') as HouseholdInvitationStatus,
    decidedById: str(row.decidedById),
    decidedAt: date(row.decidedAt),
    rejectionReason: str(row.rejectionReason),
    createdUserId: str(row.createdUserId),
    createdAt: date(row.createdAt) ?? new Date(0),
    updatedAt: date(row.updatedAt) ?? new Date(0),
  };
}

function toAdminView(row: SqlRow): InvitationAdminView {
  const record = toRecord(row);
  const unitId = str(row.unitId);
  return {
    id: record.id,
    family: {
      id: record.familyId,
      name: str(row.familyName) ?? '',
      unit: unitId
        ? { id: unitId, identifier: str(row.unitIdentifier) ?? '' }
        : null,
    },
    requestedBy: record.requestedById
      ? { id: record.requestedById, name: str(row.requestedByName) ?? '' }
      : null,
    rut: record.rut,
    name: record.name,
    email: record.email,
    phone: record.phone,
    age: record.age,
    status: record.status,
    createdAt: record.createdAt,
    decidedAt: record.decidedAt,
    decidedBy: record.decidedById
      ? { id: record.decidedById, name: str(row.decidedByName) ?? '' }
      : null,
    rejectionReason: record.rejectionReason,
    createdUserId: record.createdUserId,
  };
}
