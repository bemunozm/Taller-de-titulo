import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Family } from '../../families/entities/family.entity';
import { Unit } from './unit.entity';

/** Índices UNIQUE parciales (como máximo UNA fila vigente por unidad y por familia). */
export const UNIT_OCCUPANCIES_OPEN_UNIT_UNIQUE =
  'UQ_unit_occupancies_open_unit';
export const UNIT_OCCUPANCIES_OPEN_FAMILY_UNIQUE =
  'UQ_unit_occupancies_open_family';

/**
 * Historial de ocupación: qué familia vivió en qué unidad y entre qué fechas.
 * `endedAt = NULL` = ocupación vigente. Una fila vigente existe solo para una
 * familia ACTIVA y no eliminada con unidad asignada; toda vía que cambia
 * `families.unit_id` / `active` / `deletedAt` la reconcilia en la misma
 * transacción (`UnitOccupancyService.sync`).
 *
 * Sin FK en `startedById`/`endedById` (trazabilidad, como `visits.deletedById`).
 * Las FK a `units` y `families` son NO ACTION: ambas se eliminan solo de forma
 * lógica, así que el historial sobrevive y conserva sus nombres.
 *
 * Los índices UNIQUE parciales los crea la migración (TypeORM no expresa el
 * `WHERE`); se declaran con `synchronize: false` (patrón de `Visit`).
 */
@Entity({ name: 'unit_occupancies' })
@Index('IDX_unit_occupancies_unit_started', ['unitId', 'startedAt'])
@Index('IDX_unit_occupancies_family', ['familyId'])
@Index(UNIT_OCCUPANCIES_OPEN_UNIT_UNIQUE, { synchronize: false })
@Index(UNIT_OCCUPANCIES_OPEN_FAMILY_UNIQUE, { synchronize: false })
export class UnitOccupancy {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column({ type: 'uuid', nullable: true })
  organizationId: string | null;

  @Column({ type: 'uuid' })
  unitId: string;

  @ManyToOne(() => Unit, { nullable: false, onDelete: 'NO ACTION' })
  @JoinColumn({ name: 'unitId' })
  unit?: Unit;

  @Column({ type: 'uuid' })
  familyId: string;

  @ManyToOne(() => Family, { nullable: false, onDelete: 'NO ACTION' })
  @JoinColumn({ name: 'familyId' })
  family?: Family;

  @Column({ type: 'timestamptz' })
  startedAt: Date;

  /** `null` = vigente. */
  @Column({ type: 'timestamptz', nullable: true })
  endedAt: Date | null;

  @Column({ type: 'uuid', nullable: true })
  startedById: string | null;

  @Column({ type: 'uuid', nullable: true })
  endedById: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
