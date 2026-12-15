import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  InternalServerErrorException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  DataSource,
  In,
  IsNull,
  Not,
  Repository,
  type EntityManager,
} from 'typeorm';
import { CreateRoleDto } from './dto/create-role.dto';
import { UpdateRoleDto } from './dto/update-role.dto';
import { ROLES_DELETED_ONLY } from './dto/list-roles-query.dto';
import { Role } from './entities/role.entity';
import { Permission } from '../permissions/entities/permission.entity';
import { isSystemRoleName } from '../common/constants/default-roles.constant';
import { isPlatformPermission } from '../common/constants/default-permissions.constant';
import { assertPlatformSuperAdmin } from '../common/tenant/tenant-context.util';
import type { TenantActor } from '../common/tenant/tenant-actor';
import type { TenantContext } from '../common/tenant/tenant-context.types';
import { isUniqueViolation } from '../common/utils/unique-violation.util';

/** Alcance de lectura: define qué personas y cámaras entran en los conteos. */
export type RoleScope = Pick<TenantContext, 'isSuperAdmin' | 'organizationId'>;

/** Quién muta roles: super-admin (chequeo explícito, P5 · D10) y su id (para `deletedById`). */
export type RoleEditor = Pick<
  TenantActor,
  'isSuperAdmin' | 'organizationId' | 'userId' | 'permissionNames'
>;

/** Permiso que además hace falta para cambiar los permisos de un rol. */
export const ROLES_ASSIGN_PERMISSIONS_PERMISSION = 'roles.assign-permissions';

export const ROLE_NAME_TAKEN_MESSAGE = 'Ya existe un rol con ese nombre.';

/** Conteos por rol (acotados al alcance de quien consulta). */
export interface RoleCounts {
  /** Personas con el rol (incluye cuentas deshabilitadas: la FK igual las cuenta). */
  userCount: number;
  /** Cámaras que ese rol puede ver. */
  cameraCount: number;
  /** Total de cámaras del alcance (el mismo en todos los roles de una respuesta). */
  cameraTotal: number;
}

export type RoleView = Role & { isSystem: boolean } & RoleCounts;

export interface DeletedRoleView extends RoleView {
  deletedBy: { id: string; name: string } | null;
}

interface CountRow {
  roleId: string;
  count: number;
}

/** Cuerpo del 409 de `DELETE /roles/:id`. */
export interface RoleInUseBody {
  statusCode: 409;
  error: 'Conflict';
  message: string;
  userCount: number;
  cameraCount: number;
}

/** Cuerpo del 409 de `POST /roles/:id/restore` cuando el rol quedó con asignaciones. */
export type RoleRestoreBlockedBody = RoleInUseBody;

/**
 * Roles (Fase 4 · P5, D10; rediseño de Roles):
 *  - Los roles de sistema (`DEFAULT_ROLES`, por nombre) son inmutables por la
 *    API: no se renombran, no se borran y no cambian sus permisos (403). Su
 *    definición vive en el código (DataInitializationService los sincroniza).
 *  - Crear, editar, borrar y restaurar roles personalizados y cambiar sus
 *    permisos es solo del super-admin, con chequeo EXPLÍCITO (no basta el
 *    permiso `roles.*` de la ruta).
 *  - El borrado es lógico y restaurable. Un rol con personas o cámaras no se
 *    elimina (409 con los conteos). Un rol eliminado no aparece en las
 *    lecturas por defecto ni se puede asignar (`@DeleteDateColumn`).
 *  - El nombre es único sin distinguir mayúsculas entre roles no eliminados.
 *  - Un rol personalizado no recibe permisos del módulo `platform`.
 *  - La lectura (`roles.read`) no expone los usuarios de un rol.
 */
@Injectable()
export class RolesService {
  constructor(
    @InjectRepository(Role)
    private readonly roleRepository: Repository<Role>,
    @InjectRepository(Permission)
    private readonly permissionRepository: Repository<Permission>,
    private readonly dataSource: DataSource,
  ) {}

  async create(
    createRoleDto: CreateRoleDto,
    editor: RoleEditor,
  ): Promise<RoleView> {
    assertPlatformSuperAdmin(
      editor,
      'Solo la plataforma (super-admin) puede crear roles',
    );
    const name = createRoleDto.name.trim();
    this.assertNameNotReserved(name);

    const saved = await this.inTransaction(
      'Error al crear el rol',
      async (manager) => {
        await this.assertNameAvailable(manager, name);
        const permissions = await this.resolvePermissions(
          manager,
          createRoleDto.permissionIds ?? [],
        );
        const role = manager.create(Role, {
          name,
          description:
            createRoleDto.description === undefined
              ? undefined
              : normalizeDescription(createRoleDto.description),
          permissions,
        });
        return manager.save(role);
      },
    );
    return this.getRole(saved.id, editor);
  }

  /**
   * `GET /roles`. Cada rol incluye `isSystem` (rol de sistema: inmutable por la
   * API) y los conteos `userCount`/`cameraCount`/`cameraTotal` acotados al
   * alcance de quien consulta. `deleted: 'only'` (solo super-admin) lista los
   * eliminados, con `deletedAt` y `deletedBy`.
   */
  async findAll(
    scope: RoleScope,
    options: { deleted?: typeof ROLES_DELETED_ONLY } = {},
  ): Promise<RoleView[]> {
    if (options.deleted === ROLES_DELETED_ONLY) {
      return this.findDeleted(scope);
    }
    try {
      const roles = await this.roleRepository.find({
        relations: ['permissions'],
        order: { name: 'ASC' },
      });
      return await this.withCounts(roles, scope);
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }
      throw new InternalServerErrorException(
        'Error al obtener todos los roles',
      );
    }
  }

  /** `GET /roles/:id`: rol activo con permisos, `isSystem` y conteos. Sin `users`. */
  async getRole(id: string, scope: RoleScope): Promise<RoleView> {
    const role = await this.findOne(id);
    const [view] = await this.withCounts([role], scope);
    return view;
  }

  /** Rol ACTIVO con sus permisos (404 si no existe o está eliminado). Sin `users` (PII de otros condominios, P5). */
  async findOne(id: string): Promise<Role> {
    try {
      const role = await this.roleRepository.findOne({
        where: { id },
        relations: ['permissions'],
      });
      if (!role) {
        throw new NotFoundException(`Rol con ID ${id} no encontrado`);
      }
      return role;
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      throw new InternalServerErrorException('Error al buscar el rol');
    }
  }

  /** Rol con sus permisos aunque esté eliminado (estado previo de la auditoría de restaurar). */
  async findWithDeleted(id: string): Promise<Role | null> {
    return this.roleRepository.findOne({
      where: { id },
      relations: ['permissions'],
      withDeleted: true,
    });
  }

  /**
   * Edita nombre, descripción y permisos de un rol personalizado en UNA
   * transacción. Si `permissionIds` no viene, no toca los permisos.
   */
  async update(
    id: string,
    updateRoleDto: UpdateRoleDto,
    editor: RoleEditor,
  ): Promise<RoleView> {
    assertPlatformSuperAdmin(
      editor,
      'Solo la plataforma (super-admin) puede editar roles',
    );
    if (updateRoleDto.permissionIds !== undefined) {
      this.assertCanAssignPermissions(editor);
    }
    await this.inTransaction('Error al actualizar el rol', async (manager) => {
      const role = await manager.findOne(Role, {
        where: { id },
        relations: ['permissions'],
      });
      if (!role) {
        throw new NotFoundException(`Rol con ID ${id} no encontrado`);
      }
      this.assertCustomRole(role, 'editar');

      if (updateRoleDto.name !== undefined) {
        const name = updateRoleDto.name.trim();
        if (name !== role.name) {
          this.assertNameNotReserved(name);
          await this.assertNameAvailable(manager, name, id);
          role.name = name;
        }
      }
      if (updateRoleDto.description !== undefined) {
        role.description = normalizeDescription(updateRoleDto.description);
      }
      if (updateRoleDto.permissionIds !== undefined) {
        role.permissions = await this.resolvePermissions(
          manager,
          updateRoleDto.permissionIds,
        );
      }
      await manager.save(role);
    });
    return this.getRole(id, editor);
  }

  /**
   * Borrado lógico. Se bloquea (409 con `userCount`/`cameraCount`) si hay
   * personas con el rol o cámaras que lo usan.
   *
   * Una asignación concurrente (INSERT en `user_roles_role`/`camera_roles`)
   * toma `FOR KEY SHARE` sobre la fila del rol, pero el UPDATE de `deletedAt`
   * solo toma `FOR NO KEY UPDATE`: no chocan y el NOT EXISTS no ve la fila sin
   * confirmar. Por eso, dentro de una transacción, primero se bloquea la fila
   * con `SELECT ... FOR UPDATE` (que SÍ choca con `FOR KEY SHARE`): si la
   * asignación ya insertó, el borrado espera su confirmación y el NOT EXISTS la
   * ve (409). Queda un caso residual: una asignación que validó el rol ANTES y
   * inserta DESPUÉS de que el borrado confirmó (la FK no mira `deletedAt`); esa
   * fila colgante no da permisos (la sesión filtra roles eliminados) y
   * `restore` la detecta y se niega (409).
   */
  async remove(
    id: string,
    editor: RoleEditor,
  ): Promise<{ message: string; deleted: true }> {
    assertPlatformSuperAdmin(
      editor,
      'Solo la plataforma (super-admin) puede eliminar roles',
    );
    const role = await this.findOne(id);
    this.assertCustomRole(role, 'eliminar');

    await this.inTransaction('Error al eliminar el rol', async (manager) => {
      const locked = await manager.query<Array<{ id: string }>>(
        'SELECT "id" FROM "role" WHERE "id" = $1 AND "deletedAt" IS NULL FOR UPDATE',
        [id],
      );
      if (locked.length === 0) {
        // Otro request lo eliminó entre la lectura y el bloqueo.
        throw new NotFoundException(`Rol con ID ${id} no encontrado`);
      }
      const result = await manager
        .createQueryBuilder()
        .update(Role)
        .set({ deletedAt: () => 'now()', deletedById: editor.userId })
        .where('"id" = :id AND "deletedAt" IS NULL', { id })
        .andWhere(
          'NOT EXISTS (SELECT 1 FROM user_roles_role urr WHERE urr."roleId" = :id)',
        )
        .andWhere(
          'NOT EXISTS (SELECT 1 FROM camera_roles cr WHERE cr."roleId" = :id)',
        )
        .execute();
      if (result.affected === 1) {
        return;
      }
      const { userCount, cameraCount } = await this.countUsage(id, manager);
      if (userCount === 0 && cameraCount === 0) {
        throw new NotFoundException(`Rol con ID ${id} no encontrado`);
      }
      throw new ConflictException(buildRoleInUseBody(userCount, cameraCount));
    });
    return { message: 'Rol eliminado exitosamente', deleted: true };
  }

  /**
   * Restaura un rol eliminado. 409 si otro rol activo ya tomó su nombre o si el
   * rol tiene personas o cámaras ligadas (quedaron por una carrera con el
   * borrado): reactivarlo les devolvería permisos en silencio.
   */
  async restore(id: string, editor: RoleEditor): Promise<RoleView> {
    assertPlatformSuperAdmin(
      editor,
      'Solo la plataforma (super-admin) puede restaurar roles',
    );
    const role = await this.roleRepository.findOne({
      where: { id },
      withDeleted: true,
    });
    if (!role) {
      throw new NotFoundException(`Rol con ID ${id} no encontrado`);
    }
    if (!role.deletedAt) {
      throw new BadRequestException('El rol no está eliminado');
    }
    this.assertCustomRole(role, 'restaurar');

    await this.inTransaction(
      'Error al restaurar el rol',
      async (manager) => {
        await this.assertNameAvailable(
          manager,
          role.name,
          id,
          () => new ConflictException(restoreNameTakenMessage()),
        );
        const { userCount, cameraCount } = await this.countUsage(id, manager);
        if (userCount > 0 || cameraCount > 0) {
          throw new ConflictException(
            buildRoleRestoreBlockedBody(userCount, cameraCount),
          );
        }
        await manager
          .createQueryBuilder()
          .update(Role)
          .set({ deletedAt: null, deletedById: null })
          .where('"id" = :id AND "deletedAt" IS NOT NULL', { id })
          .execute();
      },
      () => new ConflictException(restoreNameTakenMessage()),
    );
    return this.getRole(id, editor);
  }

  // Métodos específicos para gestión de permisos
  async getAllPermissions() {
    try {
      return await this.permissionRepository.find({
        order: { module: 'ASC', action: 'ASC' },
      });
    } catch {
      throw new InternalServerErrorException('Error al obtener los permisos');
    }
  }

  async getPermissionsByModule() {
    try {
      const permissions = await this.getAllPermissions();

      return permissions.reduce<Record<string, Permission[]>>(
        (acc, permission) => {
          if (!acc[permission.module]) {
            acc[permission.module] = [];
          }
          acc[permission.module].push(permission);
          return acc;
        },
        {},
      );
    } catch {
      throw new InternalServerErrorException(
        'Error al agrupar permisos por módulo',
      );
    }
  }

  /** Reemplaza los permisos de un rol personalizado (solo super-admin). */
  async updateRolePermissions(
    roleId: string,
    permissionIds: string[],
    editor: RoleEditor,
  ) {
    assertPlatformSuperAdmin(
      editor,
      'Solo la plataforma (super-admin) puede cambiar los permisos de un rol',
    );
    const roleName = await this.inTransaction(
      'Error al actualizar permisos del rol',
      async (manager) => {
        const role = await manager.findOne(Role, {
          where: { id: roleId },
          relations: ['permissions'],
        });
        if (!role) {
          throw new NotFoundException(`Rol con ID ${roleId} no encontrado`);
        }
        this.assertCustomRole(role, 'cambiar los permisos de');
        role.permissions = await this.resolvePermissions(
          manager,
          permissionIds,
        );
        await manager.save(role);
        return role.name;
      },
    );
    return {
      message: `Permisos actualizados para el rol ${roleName}`,
      role: await this.getRole(roleId, editor),
    };
  }

  async getRolePermissions(roleId: string) {
    return this.findOne(roleId);
  }

  // ---------------------------------------------------------------------
  // Lecturas internas
  // ---------------------------------------------------------------------

  private async findDeleted(scope: RoleScope): Promise<DeletedRoleView[]> {
    assertPlatformSuperAdmin(
      scope,
      'Solo la plataforma (super-admin) puede ver los roles eliminados',
    );
    try {
      const roles = await this.roleRepository.find({
        where: { deletedAt: Not(IsNull()) },
        withDeleted: true,
        relations: ['permissions'],
        order: { name: 'ASC' },
      });
      const views = await this.withCounts(roles, scope);
      const authors = await this.findAuthors(roles);
      return views.map((view) =>
        Object.assign(view, {
          deletedBy: view.deletedById
            ? (authors.get(view.deletedById) ?? null)
            : null,
        }),
      );
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }
      throw new InternalServerErrorException(
        'Error al obtener los roles eliminados',
      );
    }
  }

  /** `{id, name}` de quienes eliminaron roles (también cuentas deshabilitadas). */
  private async findAuthors(
    roles: readonly Role[],
  ): Promise<Map<string, { id: string; name: string }>> {
    const ids = [
      ...new Set(
        roles.flatMap((role) => (role.deletedById ? [role.deletedById] : [])),
      ),
    ];
    if (ids.length === 0) {
      return new Map();
    }
    const rows = await this.dataSource.query<
      Array<{ id: string; name: string }>
    >(`SELECT "id", "name" FROM "user" WHERE "id" = ANY($1::uuid[])`, [ids]);
    return new Map(rows.map((row) => [row.id, { id: row.id, name: row.name }]));
  }

  /**
   * Agrega `isSystem` y los conteos con TRES consultas agregadas (sin N+1):
   * personas por rol, cámaras por rol y total de cámaras del alcance.
   * Super-admin: todo. Otro actor: solo las personas miembros de SU condominio
   * y las cámaras de SU condominio (sin condominio: todo en cero).
   */
  private async withCounts(
    roles: Role[],
    scope: RoleScope,
  ): Promise<RoleView[]> {
    const roleIds = roles.map((role) => role.id);
    const empty = !scope.isSuperAdmin && scope.organizationId === null;
    const [users, cameras, cameraTotal] =
      roleIds.length === 0 || empty
        ? [new Map<string, number>(), new Map<string, number>(), 0]
        : await Promise.all([
            this.countUsersByRole(roleIds, scope),
            this.countCamerasByRole(roleIds, scope),
            this.countCameras(scope),
          ]);
    return roles.map((role) =>
      Object.assign(role, {
        isSystem: isSystemRoleName(role.name),
        userCount: users.get(role.id) ?? 0,
        cameraCount: cameras.get(role.id) ?? 0,
        cameraTotal,
      }),
    );
  }

  private async countUsersByRole(
    roleIds: string[],
    scope: RoleScope,
  ): Promise<Map<string, number>> {
    const scoped = !scope.isSuperAdmin;
    const params: unknown[] = scoped
      ? [roleIds, scope.organizationId]
      : [roleIds];
    const rows = await this.dataSource.query<CountRow[]>(
      `SELECT urr."roleId" AS "roleId", COUNT(DISTINCT urr."userId")::int AS "count"
         FROM user_roles_role urr
         ${scoped ? 'INNER JOIN member m ON m."userId" = urr."userId" AND m."organizationId" = $2' : ''}
        WHERE urr."roleId" = ANY($1::uuid[])
        GROUP BY urr."roleId"`,
      params,
    );
    return toCountMap(rows);
  }

  private async countCamerasByRole(
    roleIds: string[],
    scope: RoleScope,
  ): Promise<Map<string, number>> {
    const scoped = !scope.isSuperAdmin;
    const params: unknown[] = scoped
      ? [roleIds, scope.organizationId]
      : [roleIds];
    const rows = await this.dataSource.query<CountRow[]>(
      `SELECT cr."roleId" AS "roleId", COUNT(DISTINCT cr."cameraId")::int AS "count"
         FROM camera_roles cr
         ${scoped ? 'INNER JOIN camera c ON c."id" = cr."cameraId" AND c."organizationId" = $2' : ''}
        WHERE cr."roleId" = ANY($1::uuid[])
        GROUP BY cr."roleId"`,
      params,
    );
    return toCountMap(rows);
  }

  private async countCameras(scope: RoleScope): Promise<number> {
    const rows = scope.isSuperAdmin
      ? await this.dataSource.query<Array<{ count: number }>>(
          `SELECT COUNT(*)::int AS "count" FROM camera`,
        )
      : await this.dataSource.query<Array<{ count: number }>>(
          `SELECT COUNT(*)::int AS "count" FROM camera WHERE "organizationId" = $1`,
          [scope.organizationId],
        );
    return Number(rows[0]?.count ?? 0);
  }

  /** Uso global del rol (todas las filas de las pivotes), para el 409 del borrado. */
  private async countUsage(
    roleId: string,
    manager?: EntityManager,
  ): Promise<{ userCount: number; cameraCount: number }> {
    const runner: Pick<DataSource, 'query'> = manager ?? this.dataSource;
    const rows = await runner.query<
      Array<{ userCount: number; cameraCount: number }>
    >(
      `SELECT
         (SELECT COUNT(DISTINCT "userId") FROM user_roles_role WHERE "roleId" = $1)::int AS "userCount",
         (SELECT COUNT(DISTINCT "cameraId") FROM camera_roles WHERE "roleId" = $1)::int AS "cameraCount"`,
      [roleId],
    );
    return {
      userCount: Number(rows[0]?.userCount ?? 0),
      cameraCount: Number(rows[0]?.cameraCount ?? 0),
    };
  }

  // ---------------------------------------------------------------------
  // Reglas de escritura
  // ---------------------------------------------------------------------

  /**
   * Corre `work` en una transacción y traduce los errores: las `HttpException`
   * pasan tal cual; una violación del índice único de nombres es el 400
   * "Ya existe un rol con ese nombre." (carrera entre dos escrituras que pasaron
   * el chequeo previo); el resto, 500 con `failureMessage`.
   */
  private async inTransaction<T>(
    failureMessage: string,
    work: (manager: EntityManager) => Promise<T>,
    onNameTaken: () => HttpException = () =>
      new BadRequestException(ROLE_NAME_TAKEN_MESSAGE),
  ): Promise<T> {
    try {
      return await this.dataSource.transaction(work);
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }
      if (isUniqueViolation(error)) {
        throw onNameTaken();
      }
      throw new InternalServerErrorException(failureMessage);
    }
  }

  /** 400 (409 al restaurar) si otro rol ACTIVO ya usa el nombre, sin distinguir mayúsculas. */
  private async assertNameAvailable(
    manager: EntityManager,
    name: string,
    excludeId?: string,
    onTaken: () => HttpException = () =>
      new BadRequestException(ROLE_NAME_TAKEN_MESSAGE),
  ): Promise<void> {
    const query = manager
      .createQueryBuilder(Role, 'role')
      .where('lower(role.name) = lower(:name)', { name });
    if (excludeId) {
      query.andWhere('role.id <> :excludeId', { excludeId });
    }
    if ((await query.getCount()) > 0) {
      throw onTaken();
    }
  }

  /**
   * Permisos por id: 404 si alguno no existe y 400 si alguno es de plataforma
   * (módulo `platform` o nombre `platform.*`, ver `isPlatformPermission`: un
   * rol personalizado no puede recibirlos).
   */
  private async resolvePermissions(
    manager: EntityManager,
    permissionIds: readonly string[],
  ): Promise<Permission[]> {
    const uniqueIds = [...new Set(permissionIds)];
    if (uniqueIds.length === 0) {
      return [];
    }
    const permissions = await manager.findBy(Permission, {
      id: In(uniqueIds),
    });
    if (permissions.length !== uniqueIds.length) {
      throw new NotFoundException('Algunos permisos no existen');
    }
    const platform = permissions
      .filter((permission) => isPlatformPermission(permission))
      .map((permission) => permission.name);
    if (platform.length > 0) {
      throw new BadRequestException(
        `Un rol personalizado no puede tener permisos de plataforma (${platform.join(', ')}).`,
      );
    }
    return permissions;
  }

  /**
   * 403 si el actor no tiene el permiso `roles.assign-permissions`: cambiar los
   * permisos de un rol exige ese permiso además de ser super-admin, también al
   * hacerlo por `PATCH /roles/:id` (no solo por `PUT /roles/:id/permissions`).
   */
  private assertCanAssignPermissions(editor: RoleEditor): void {
    if (!editor.permissionNames.has(ROLES_ASSIGN_PERMISSIONS_PERMISSION)) {
      throw new ForbiddenException(
        `Para cambiar los permisos de un rol necesitas el permiso "${ROLES_ASSIGN_PERMISSIONS_PERMISSION}"`,
      );
    }
  }

  /** 403 si es un rol de sistema (`DEFAULT_ROLES`). */
  private assertCustomRole(role: Pick<Role, 'name'>, verb: string): void {
    if (isSystemRoleName(role.name)) {
      throw new ForbiddenException(
        `No se puede ${verb} el rol de sistema "${role.name}": su definición vive en el código`,
      );
    }
  }

  /** 403 si el nombre es el de un rol de sistema (no se puede suplantar). */
  private assertNameNotReserved(name: string): void {
    if (isSystemRoleName(name)) {
      throw new ForbiddenException(
        `"${name}" es el nombre de un rol de sistema`,
      );
    }
  }
}

function toCountMap(rows: readonly CountRow[]): Map<string, number> {
  return new Map(rows.map((row) => [row.roleId, Number(row.count)]));
}

/** Descripción recortada (`null`, que `@IsOptional` deja pasar, equivale a vacía). */
function normalizeDescription(description: string | null): string {
  return (description ?? '').trim();
}

function restoreNameTakenMessage(): string {
  return `${ROLE_NAME_TAKEN_MESSAGE} Cámbiale el nombre al otro rol antes de restaurar este.`;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** Cuerpo del 409 de borrado: motivo en español y los conteos. */
export function buildRoleInUseBody(
  userCount: number,
  cameraCount: number,
): RoleInUseBody {
  let message: string;
  if (userCount > 0 && cameraCount > 0) {
    message =
      `Lo ${userCount === 1 ? 'tiene' : 'tienen'} ${plural(userCount, 'persona', 'personas')} ` +
      `y lo ${cameraCount === 1 ? 'usa' : 'usan'} ${plural(cameraCount, 'cámara', 'cámaras')}. ` +
      'Cámbiales el rol y quítalo de esas cámaras antes de eliminarlo.';
  } else if (userCount > 0) {
    message =
      `Lo ${userCount === 1 ? 'tiene' : 'tienen'} ${plural(userCount, 'persona', 'personas')}. ` +
      `${userCount === 1 ? 'Cámbiale' : 'Cámbiales'} el rol antes de eliminarlo.`;
  } else {
    message =
      `Lo ${cameraCount === 1 ? 'usa' : 'usan'} ${plural(cameraCount, 'cámara', 'cámaras')}. ` +
      `Quítalo de ${cameraCount === 1 ? 'esa cámara' : 'esas cámaras'} antes de eliminarlo.`;
  }
  return {
    statusCode: 409,
    error: 'Conflict',
    message,
    userCount,
    cameraCount,
  };
}

/** Cuerpo del 409 al restaurar un rol que quedó con personas o cámaras ligadas. */
export function buildRoleRestoreBlockedBody(
  userCount: number,
  cameraCount: number,
): RoleRestoreBlockedBody {
  const holders: string[] = [];
  if (userCount > 0) {
    holders.push(
      `lo ${userCount === 1 ? 'tiene' : 'tienen'} ${plural(userCount, 'persona', 'personas')}`,
    );
  }
  if (cameraCount > 0) {
    holders.push(
      `lo ${cameraCount === 1 ? 'usa' : 'usan'} ${plural(cameraCount, 'cámara', 'cámaras')}`,
    );
  }
  return {
    statusCode: 409,
    error: 'Conflict',
    message: `No se puede restaurar el rol: aún ${holders.join(' y ')}. Quita esas asignaciones antes de restaurarlo.`,
    userCount,
    cameraCount,
  };
}
