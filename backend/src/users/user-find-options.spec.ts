import { join } from 'path';
import { DataSource } from 'typeorm';
import { User } from './entities/user.entity';
import {
  USER_SESSION_LOAD,
  USER_WITH_ROLE_PERMISSIONS,
} from './user-find-options';

/**
 * Regresión (e2e: todo 403 "platform.manage-organizations"): `Role` tiene
 * `@DeleteDateColumn`, así que `relations: ['roles', 'roles.permissions']`
 * sobre `User` (cuyo `roles` es eager) unía `role` DOS veces y la segunda,
 * sin permisos, pisaba a la primera. Se arma el SQL REAL de TypeORM (sin BD).
 */
describe('carga del User con roles y permisos (SQL real, sin BD)', () => {
  let dataSource: DataSource;

  beforeAll(async () => {
    dataSource = new DataSource({
      type: 'postgres',
      entities: [join(__dirname, '..', '**', '*.entity.ts')],
    });
    await (
      dataSource as unknown as { buildMetadatas(): Promise<void> }
    ).buildMetadatas();
  });

  function sqlOf(options: object): string {
    const qb = dataSource
      .getRepository(User)
      .createQueryBuilder('User')
      .setFindOptions({ where: { id: 'x' }, ...options });
    return qb.getQuery();
  }

  const roleJoins = (sql: string): number =>
    (sql.match(/LEFT JOIN "role" /g) ?? []).length;

  it('el problema: con las relaciones solas y la carga eager, `role` se une dos veces', () => {
    const sql = sqlOf({ relations: ['roles', 'roles.permissions'] });

    expect(roleJoins(sql)).toBe(2);
  });

  it.each([
    ['USER_WITH_ROLE_PERMISSIONS', USER_WITH_ROLE_PERMISSIONS],
    ['USER_SESSION_LOAD', USER_SESSION_LOAD],
  ])('%s une `role` UNA vez y trae sus permisos', (_name, options) => {
    const sql = sqlOf(options);

    expect(roleJoins(sql)).toBe(1);
    expect(sql).toContain('LEFT JOIN "permission"');
    expect(sql).toContain('"deletedAt" IS NULL');
  });

  it('la sesión sigue trayendo la familia y su unidad (antes entraba por eager)', () => {
    const sql = sqlOf(USER_SESSION_LOAD);

    expect(sql).toContain('LEFT JOIN "families"');
    expect(sql).toContain('LEFT JOIN "units"');
  });
});
