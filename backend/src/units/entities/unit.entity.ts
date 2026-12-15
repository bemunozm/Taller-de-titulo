import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  OneToMany,
  CreateDateColumn,
  UpdateDateColumn,
  DeleteDateColumn,
  BeforeInsert,
  BeforeUpdate,
  Index,
} from 'typeorm';
import { Family } from '../../families/entities/family.entity';

/** Nombre del índice UNIQUE parcial `(organizationId, identifier)` (migración UnitsFamiliesSoftDelete). */
export const UNITS_ORGANIZATION_IDENTIFIER_UNIQUE =
  'UQ_units_organization_identifier';

/** Largos de las columnas de identidad de la unidad (columna = DTO = lo que genera el masivo). */
export const UNIT_BLOCK_MAX_LENGTH = 16;
export const UNIT_NUMBER_MAX_LENGTH = 16;
/** `BLOQUE-NÚMERO`: 16 + 1 + 16 = 33 caracteres como máximo. */
export const UNIT_IDENTIFIER_MAX_LENGTH = 40;
export const UNIT_TYPE_MAX_LENGTH = 50;
/** Rango admitido para el piso (negativos = subterráneos). */
export const UNIT_FLOOR_MIN = -20;
export const UNIT_FLOOR_MAX = 200;

/**
 * Fase 4 · P5.B: el identificador es único POR CONDOMINIO (antes era único en
 * toda la plataforma: el "A-101" de un condominio impedía crearlo en otro).
 * En la BD el índice es `UNIQUE NULLS NOT DISTINCT` (Postgres 15) y desde el
 * rediseño de Unidades es PARCIAL (`WHERE "deletedAt" IS NULL`): una unidad
 * eliminada libera su identificador; una desactivada (`active = false`) no.
 * TypeORM 0.3 no expresa ni `NULLS NOT DISTINCT` ni el índice parcial en el
 * decorador, así que se declara con `synchronize: false` (mismo patrón que
 * `Visit`): la migración es la fuente de verdad y `migration:check` no
 * reporta drift.
 */
@Entity({ name: 'units' })
@Index(UNITS_ORGANIZATION_IDENTIFIER_UNIQUE, { synchronize: false })
export class Unit {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  // Tarea #19 (docs/modulos/auth-multitenant.md §7). Ver docstring en
  // src/cameras/entities/camera.entity.ts sobre el diseño de esta columna.
  @Index()
  @Column({ type: 'uuid', nullable: true })
  organizationId: string | null;

  @Column({ type: 'varchar', length: UNIT_BLOCK_MAX_LENGTH, nullable: true })
  block: string | null; // "A", "B", null para casas/sin bloques

  @Column({ type: 'varchar', length: UNIT_NUMBER_MAX_LENGTH })
  number: string; // "303", "101", "Casa 5"

  // Único por condominio entre las no eliminadas (ver docstring de la clase).
  @Column({ type: 'varchar', length: UNIT_IDENTIFIER_MAX_LENGTH })
  identifier: string; // "A-303", "B-303", "Casa-5" (generado automáticamente)

  @Column({ type: 'int', nullable: true })
  floor: number | null; // Piso (opcional; negativo = subterráneo)

  @Column({ type: 'varchar', length: UNIT_TYPE_MAX_LENGTH, nullable: true })
  type: string | null; // "Departamento", "Casa", "Local Comercial" (texto libre)

  /** `false` = desactivada (reversible; sigue ocupando su identificador). */
  @Column({ type: 'boolean', default: true })
  active: boolean;

  /** Cuándo y quién la desactivó (`null` mientras está activa). Sin FK: dato de trazabilidad. */
  @Column({ type: 'timestamptz', nullable: true })
  deactivatedAt: Date | null;

  @Column({ type: 'uuid', nullable: true })
  deactivatedById: string | null;

  /**
   * Borrado lógico (restaurable con `POST /units/:id/restore`). TypeORM
   * excluye las eliminadas de todo `find`/QueryBuilder SELECT; el SQL crudo y
   * los `update`/`delete` masivos deben filtrar `"deletedAt" IS NULL` a mano.
   */
  @DeleteDateColumn({ type: 'timestamptz', nullable: true })
  deletedAt: Date | null;

  @Column({ type: 'uuid', nullable: true })
  deletedById: string | null;

  @OneToMany(() => Family, (family) => family.unit)
  families: Family[]; // Familias que HOY apuntan a la unidad (el historial está en `unit_occupancies`)

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;

  /**
   * Hook para generar el identificador único antes de insertar/actualizar
   * Formato: "BLOCK-NUMBER" o solo "NUMBER" si no hay bloque
   */
  @BeforeInsert()
  @BeforeUpdate()
  generateIdentifier() {
    if (this.block && this.block.trim()) {
      this.identifier = `${this.block.trim().toUpperCase()}-${this.number.trim()}`;
    } else {
      this.identifier = this.number.trim();
    }
  }
}
