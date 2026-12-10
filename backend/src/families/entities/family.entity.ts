import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  OneToMany,
  ManyToOne,
  JoinColumn,
  CreateDateColumn,
  UpdateDateColumn,
  DeleteDateColumn,
  Index,
} from 'typeorm';
import { User } from '../../users/entities/user.entity';
import { Unit } from '../../units/entities/unit.entity';

/** Largos de columna = largos de los DTO (corrección del rediseño de Familias). */
export const FAMILY_NAME_MAX_LENGTH = 128;
export const FAMILY_DESCRIPTION_MAX_LENGTH = 256;

@Entity({ name: 'families' })
export class Family {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  // Tarea #19 (docs/modulos/auth-multitenant.md §7). Ver docstring en
  // src/cameras/entities/camera.entity.ts sobre el diseño de esta columna.
  @Index()
  @Column({ type: 'uuid', nullable: true })
  organizationId: string | null;

  @Column({ type: 'varchar', length: FAMILY_NAME_MAX_LENGTH })
  name: string;

  @Column({
    type: 'varchar',
    length: FAMILY_DESCRIPTION_MAX_LENGTH,
    nullable: true,
  })
  description: string | null;

  /**
   * Unidad donde vive. Una familia ELIMINADA nunca apunta a una unidad (se
   * suelta al eliminarla). Una familia INACTIVA puede conservarla, pero no la
   * ocupa: `unit_occupancies` solo tiene fila vigente para familias activas.
   */
  @ManyToOne(() => Unit, (unit) => unit.families, {
    nullable: true,
    eager: true,
  })
  @JoinColumn({ name: 'unit_id' })
  unit: Unit | null;

  @Column({ type: 'boolean', default: true })
  active: boolean;

  // Conserje Digital habilitado para esta familia
  @Column({ type: 'boolean', default: false })
  digitalConciergeEnabled: boolean;

  /**
   * Titular del hogar: el miembro que puede invitar a su propia familia
   * (`families.invite-own-member`). `null` = sin titular. FK a `user` con
   * `ON DELETE SET NULL`; además se limpia al salir de la familia, al
   * deshabilitarse o al anonimizarse (ver `FamilyHeadService`). La relación
   * no se carga nunca: solo existe para declarar la FK.
   */
  @Column({ type: 'uuid', nullable: true })
  headUserId: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'headUserId',
    foreignKeyConstraintName: 'FK_families_headUserId_user',
  })
  headUser?: User | null;

  /**
   * Borrado lógico (restaurable con `POST /families/:id/restore`). TypeORM
   * excluye las eliminadas de todo `find`/QueryBuilder SELECT; el SQL crudo y
   * los `update`/`delete` masivos deben filtrar `"deletedAt" IS NULL` a mano.
   */
  @DeleteDateColumn({ type: 'timestamptz', nullable: true })
  deletedAt: Date | null;

  /** Quién la eliminó. Sin FK: dato de trazabilidad que no debe impedir borrar al usuario. */
  @Column({ type: 'uuid', nullable: true })
  deletedById: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;

  @OneToMany(() => User, (user) => user.family)
  members: User[];
}
