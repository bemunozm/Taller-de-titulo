import { ConflictException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, IsNull, Repository } from 'typeorm';
import { isUniqueViolation } from '../common/utils/unique-violation.util';
import { UnitOccupancy } from './entities/unit-occupancy.entity';

/** Una ocupación de una unidad (vista del historial de la UNIDAD). */
export interface UnitOccupancyRecord {
  id: string;
  familyId: string;
  /** Nombre de la familia aunque hoy esté eliminada. */
  familyName: string;
  familyDeleted: boolean;
  startedAt: Date;
  /** `null` = vigente. */
  endedAt: Date | null;
  startedById: string | null;
  endedById: string | null;
  /** Solo con `includeActorNames`: quién abrió / cerró la ocupación (id y nombre). */
  startedByName: string | null;
  endedByName: string | null;
}

/** Una unidad donde vivió una familia (vista del historial de la FAMILIA). */
export interface FamilyUnitRecord {
  id: string;
  unitId: string;
  /** Identificador de la unidad aunque hoy esté eliminada. */
  unitIdentifier: string;
  unitType: string | null;
  unitDeleted: boolean;
  startedAt: Date;
  endedAt: Date | null;
}

export interface OccupancyHistoryOptions {
  /**
   * Exponer quién abrió/cerró cada ocupación (`startedById`/`endedById` y los
   * nombres). Sin esto (un residente) los cuatro campos van en `null`: son
   * datos del personal que operó, no de la familia.
   */
  includeActorNames: boolean;
  /** Solo los tramos de esta familia (el residente ve únicamente los suyos). */
  onlyFamilyId?: string;
}

export const UNIT_ALREADY_OCCUPIED_MESSAGE =
  'La unidad ya tiene una familia asignada. Quítale la unidad a la familia actual o desactívala antes de asignarla.';

/**
 * Única vía que escribe `unit_occupancies`. La invariante: hay una fila
 * vigente (`endedAt IS NULL`) para una familia si y solo si la familia está
 * ACTIVA, no eliminada y con unidad asignada, y esa fila apunta a su unidad
 * actual. Cada servicio que cambia `families.unit_id`, `active` o
 * `deletedAt` calcula la unidad que corresponde (`desiredUnitId`) y llama a
 * `sync` con el `EntityManager` de SU transacción, así el cambio de la
 * familia y su historial se confirman o se revierten juntos y ningún camino
 * puede saltarse el registro.
 */
@Injectable()
export class UnitOccupancyService {
  constructor(
    @InjectRepository(UnitOccupancy)
    private readonly occupancies: Repository<UnitOccupancy>,
  ) {}

  /**
   * Reconcilia la ocupación vigente de `familyId` con `desiredUnitId` (`null`
   * = no ocupa ninguna): sin cambios si ya coincide; si no, cierra la vigente
   * y abre la nueva con la misma marca de tiempo. Debe llamarse DENTRO de la
   * transacción de quien cambia la familia.
   *
   * Si otra familia ya tiene la unidad (índice UNIQUE parcial) responde 409:
   * es la red de seguridad de la carrera entre dos asignaciones simultáneas,
   * además del chequeo con nombre que hacen los servicios.
   */
  async sync(
    manager: EntityManager,
    input: {
      familyId: string;
      organizationId: string | null;
      desiredUnitId: string | null;
      actorId: string | null;
    },
  ): Promise<void> {
    const repo = manager.getRepository(UnitOccupancy);
    const open = await repo.findOne({
      where: { familyId: input.familyId, endedAt: IsNull() },
    });
    if ((open?.unitId ?? null) === input.desiredUnitId) {
      return;
    }

    const now = new Date();
    if (open) {
      await repo.update(
        { id: open.id },
        { endedAt: now, endedById: input.actorId },
      );
    }
    if (input.desiredUnitId) {
      try {
        await repo.insert({
          organizationId: input.organizationId,
          unitId: input.desiredUnitId,
          familyId: input.familyId,
          startedAt: now,
          startedById: input.actorId,
        });
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new ConflictException(UNIT_ALREADY_OCCUPIED_MESSAGE);
        }
        throw error;
      }
    }
  }

  /** Historial de la unidad, del más reciente al más antiguo. */
  async historyOfUnit(
    unitId: string,
    options: OccupancyHistoryOptions,
  ): Promise<UnitOccupancyRecord[]> {
    const rows = await this.occupancies.query<
      Array<{
        id: string;
        familyId: string;
        familyName: string;
        familyDeleted: boolean;
        startedAt: Date;
        endedAt: Date | null;
        startedById: string | null;
        endedById: string | null;
        startedByName: string | null;
        endedByName: string | null;
      }>
    >(
      `SELECT o."id", o."familyId", f."name" AS "familyName",
              (f."deletedAt" IS NOT NULL) AS "familyDeleted",
              o."startedAt", o."endedAt", o."startedById", o."endedById",
              su."name" AS "startedByName", eu."name" AS "endedByName"
         FROM "unit_occupancies" o
         INNER JOIN "families" f ON f."id" = o."familyId"
         LEFT JOIN "user" su ON su."id" = o."startedById"
         LEFT JOIN "user" eu ON eu."id" = o."endedById"
        WHERE o."unitId" = $1
          AND ($2::uuid IS NULL OR o."familyId" = $2::uuid)
        ORDER BY o."startedAt" DESC, o."createdAt" DESC`,
      [unitId, options.onlyFamilyId ?? null],
    );
    return rows.map((row) => ({
      ...row,
      startedById: options.includeActorNames ? row.startedById : null,
      endedById: options.includeActorNames ? row.endedById : null,
      startedByName: options.includeActorNames ? row.startedByName : null,
      endedByName: options.includeActorNames ? row.endedByName : null,
    }));
  }

  /** Unidades donde vivió la familia (vigente incluida), de la más reciente a la más antigua. */
  async historyOfFamily(familyId: string): Promise<FamilyUnitRecord[]> {
    return this.occupancies.query<FamilyUnitRecord[]>(
      `SELECT o."id", o."unitId", u."identifier" AS "unitIdentifier", u."type" AS "unitType",
              (u."deletedAt" IS NOT NULL) AS "unitDeleted",
              o."startedAt", o."endedAt"
         FROM "unit_occupancies" o
         INNER JOIN "units" u ON u."id" = o."unitId"
        WHERE o."familyId" = $1
        ORDER BY o."startedAt" DESC, o."createdAt" DESC`,
      [familyId],
    );
  }
}
