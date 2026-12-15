import type { EntityManager } from 'typeorm';
import { Unit } from './entities/unit.entity';

/**
 * Identificador de la unidad (casa o departamento) en la que vive alguno de
 * los usuarios indicados (`"A-303"`, `"Casa-5"`), por su familia vigente.
 * `null` si ninguno tiene familia con unidad. Si hay varias, la primera por
 * orden alfabético (determinista).
 *
 * Es para el TEXTO de los avisos de visitas que llegan a portería o a
 * administración (necesitan saber a qué casa corresponde). Solo lee el
 * identificador: nunca nombres de la familia.
 */
export async function findUnitIdentifierOfUsers(
  manager: EntityManager,
  userIds: readonly string[],
): Promise<string | null> {
  if (userIds.length === 0) {
    return null;
  }
  const row = await manager
    .createQueryBuilder(Unit, 'unit')
    .innerJoin('unit.families', 'family')
    .innerJoin('family.members', 'member')
    .where('member.id IN (:...userIds)', { userIds: [...userIds] })
    .select('unit.identifier', 'identifier')
    .orderBy('unit.identifier', 'ASC')
    .limit(1)
    .getRawOne<{ identifier: string }>();
  return row?.identifier ?? null;
}
