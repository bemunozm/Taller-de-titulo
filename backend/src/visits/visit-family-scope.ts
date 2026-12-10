import type { WhereExpressionBuilder } from 'typeorm';
import type { FamilyScope } from '../common/tenant/tenant-actor';

/**
 * Alcance por familia de las visitas de un actor sin `condominium.view-all`
 * (Fase 4 · P5.C): las de SU familia actual (`familyId`) o en las que él es el
 * anfitrión; sin familia, solo en las que él es el anfitrión. NO usa "anfitrión
 * es cualquier miembro de la familia": una visita que un miembro creó en la
 * casa anterior sigue siendo de aquella familia.
 *
 * Única definición: la usan `VisitsService` y el resumen de Inicio.
 *
 * @param alias alias de `visits` en la consulta.
 */
export function applyVisitFamilyScope<T extends WhereExpressionBuilder>(
  query: T,
  alias: string,
  familyScope: FamilyScope | null,
): T {
  if (!familyScope) {
    return query;
  }
  if (familyScope.familyId) {
    return query.andWhere(
      `(${alias}.familyId = :scopeFamilyId OR ${alias}.hostId = :scopeUserId)`,
      {
        scopeFamilyId: familyScope.familyId,
        scopeUserId: familyScope.userId,
      },
    );
  }
  return query.andWhere(`${alias}.hostId = :scopeUserId`, {
    scopeUserId: familyScope.userId,
  });
}
