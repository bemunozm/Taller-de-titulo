import type { FindOneOptions } from 'typeorm';
import type { User } from './entities/user.entity';

/**
 * Opciones de carga de un `User` con sus roles Y los permisos de cada rol.
 *
 * Por qué `loadEagerRelations: false`: `User.roles` es `eager` y `Role` tiene
 * `@DeleteDateColumn`, así que la relación `roles` pedida explícitamente se
 * une con la condición `"deletedAt" IS NULL`. TypeORM (`FindOptionsUtils.
 * joinEagerRelations`) solo reconoce como "ya unida" una relación SIN
 * condición, así que agregaba una SEGUNDA unión `roles` (la eager) sin
 * `permissions` que pisaba a la primera: el usuario quedaba con roles pero
 * `role.permissions === undefined` y todo permiso respondía 403. Con la carga
 * eager apagada, las relaciones que se necesitan se listan a mano (`family.unit`
 * es la otra relación eager que antes entraba sola).
 */
export const USER_WITH_ROLE_PERMISSIONS: Pick<
  FindOneOptions<User>,
  'relations' | 'loadEagerRelations'
> = {
  relations: ['roles', 'roles.permissions'],
  loadEagerRelations: false,
};

/** Lo mismo más la familia (con su unidad): el `User` de la sesión. */
export const USER_SESSION_LOAD: Pick<
  FindOneOptions<User>,
  'relations' | 'loadEagerRelations'
> = {
  relations: ['roles', 'roles.permissions', 'family', 'family.unit'],
  loadEagerRelations: false,
};
