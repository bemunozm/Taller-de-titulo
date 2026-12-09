export type RoleTagKind = 'system' | 'custom' | 'deleted'

/** Qué etiqueta lleva un rol: eliminado manda sobre el tipo. */
export function roleTagKind(role: { isSystem: boolean; deletedAt: string | null }): RoleTagKind {
  if (role.deletedAt) return 'deleted'
  return role.isSystem ? 'system' : 'custom'
}

/** "1 persona", "3 personas", "Sin personas". */
export function describePeopleCount(count: number): string {
  if (count <= 0) return 'Sin personas'
  return count === 1 ? '1 persona' : `${count} personas`
}

/** Pie del dato grande del panel: "personas con este rol". */
export function describePeopleWithRole(count: number): string {
  return count === 1 ? 'persona con este rol' : 'personas con este rol'
}

/**
 * Por qué un rol no se puede eliminar todavía, con las mismas frases que usa el servidor en su 409. Vacío si
 * nadie lo tiene ni lo usa.
 */
export function describeRoleInUse(userCount: number, cameraCount: number): string {
  const people = userCount > 0
  const cameras = cameraCount > 0
  if (people && cameras) {
    const who = userCount === 1 ? 'Lo tiene 1 persona' : `Lo tienen ${userCount} personas`
    const what = cameraCount === 1 ? 'lo usa 1 cámara' : `lo usan ${cameraCount} cámaras`
    const fix =
      userCount === 1 ? 'Cámbiale el rol y quítalo de esas cámaras' : 'Cámbiales el rol y quítalo de esas cámaras'
    return `${who} y ${what}. ${fix} antes de eliminarlo.`
  }
  if (people) {
    return userCount === 1
      ? 'Lo tiene 1 persona. Cámbiale el rol antes de eliminarlo.'
      : `Lo tienen ${userCount} personas. Cámbiales el rol antes de eliminarlo.`
  }
  if (cameras) {
    return cameraCount === 1
      ? 'Lo usa 1 cámara. Quítalo de esa cámara antes de eliminarlo.'
      : `Lo usan ${cameraCount} cámaras. Quítalo de esas cámaras antes de eliminarlo.`
  }
  return ''
}

/** Valor y pie del dato de cámaras del panel. */
export function describeCameraReach(cameraCount: number, cameraTotal: number): { value: string; caption: string } {
  if (cameraTotal <= 0) return { value: 'Ninguna', caption: 'cámaras registradas' }
  return { value: `${cameraCount} de ${cameraTotal}`, caption: 'cámaras que puede ver' }
}

/** Totales de la lista, visibles para quien entra: "7 roles · 6 de sistema · 1 personalizado". */
export function describeRoleTotals(counts: { all: number; system: number; custom: number }): string {
  if (counts.all === 0) return 'Aún no hay roles'
  const total = counts.all === 1 ? '1 rol' : `${counts.all} roles`
  const custom = counts.custom === 1 ? '1 personalizado' : `${counts.custom} personalizados`
  return `${total} · ${counts.system} de sistema · ${custom}`
}

/** Cuántos roles dejó la búsqueda o el filtro: "3 roles encontrados". Vacío si no encontró ninguno (ya hay un aviso aparte). */
export function describeRoleResults(count: number): string {
  if (count <= 0) return ''
  return count === 1 ? '1 rol encontrado' : `${count} roles encontrados`
}
