import { User } from 'src/users/entities/user.entity';
import { Permission } from 'src/permissions/entities/permission.entity';
import { Camera } from 'src/cameras/entities/camera.entity';
import {
  Column,
  DeleteDateColumn,
  Entity,
  Index,
  JoinTable,
  ManyToMany,
  PrimaryGeneratedColumn,
} from 'typeorm';

/** Nombre del índice UNIQUE parcial `(lower(name)) WHERE "deletedAt" IS NULL` (migración RolesSoftDelete). */
export const ROLE_NAME_UNIQUE_ACTIVE = 'UQ_role_name_lower_active';

/**
 * El nombre es único sin distinguir mayúsculas entre los roles NO eliminados:
 * un rol eliminado libera su nombre. TypeORM 0.3 no expresa un índice sobre
 * `lower(name)` ni parcial en el decorador, así que se declara con
 * `synchronize: false` (mismo patrón que `Unit`): la migración es la fuente de
 * verdad y `migration:check` no reporta drift.
 */
@Entity()
@Index(ROLE_NAME_UNIQUE_ACTIVE, { synchronize: false })
export class Role {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 100 })
  name: string;

  @Column({ type: 'varchar', nullable: true })
  description: string;

  /**
   * Borrado lógico y restaurable. `@DeleteDateColumn` excluye los roles
   * eliminados de todo `find`/QueryBuilder SELECT (también de las relaciones
   * cargadas, p. ej. `user.roles`); el SQL crudo y los `update`/`delete`
   * masivos deben filtrar `"deletedAt" IS NULL` a mano.
   */
  @DeleteDateColumn({ type: 'timestamptz', nullable: true })
  deletedAt: Date | null;

  /** Quién lo eliminó (sin FK: trazabilidad, como `units.deletedById`). */
  @Column({ type: 'uuid', nullable: true })
  deletedById: string | null;

  @ManyToMany(() => User, (user) => user.roles)
  users: User[];

  @ManyToMany(() => Permission, (permission) => permission.roles)
  @JoinTable()
  permissions: Permission[];

  @ManyToMany(() => Camera, (camera) => camera.roles)
  cameras: Camera[];
}
