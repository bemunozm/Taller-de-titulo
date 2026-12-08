import type { PersonPreview, Unit, UnitListItem } from '@/types/index'

/** Piso -1 se lee "Subterráneo 1"; los demás, "Piso N". Sin piso, `null`. */
export function describeFloor(floor: number | null | undefined): string | null {
  if (floor === null || floor === undefined) return null
  return floor < 0 ? `Subterráneo ${Math.abs(floor)}` : `Piso ${floor}`
}

/** "Departamento · Piso 1", "Bodega · Subterráneo 1", "Casa" o "Sin tipo". */
export function describeUnitKind(unit: Pick<Unit, 'type' | 'floor'>): string {
  const parts = [unit.type?.trim() || null, describeFloor(unit.floor)].filter((part): part is string => part !== null)
  return parts.length > 0 ? parts.join(' · ') : 'Sin tipo'
}

/**
 * Lo que marcan las visitas en el citófono: `BLOQUE-NÚMERO` (bloque en mayúsculas) o solo el número.
 * Es la misma regla que aplica el servidor al generar el identificador.
 */
export function buildUnitIdentifier(block: string | null | undefined, number: string | null | undefined): string {
  const cleanBlock = (block ?? '').trim().toUpperCase()
  const cleanNumber = (number ?? '').trim()
  if (!cleanNumber) return cleanBlock ? `${cleanBlock}-` : ''
  return cleanBlock ? `${cleanBlock}-${cleanNumber}` : cleanNumber
}

/** Nombre corto de la unidad: "Casa 14" para una casa sin bloque, el identificador en los demás casos. */
export function unitTitle(unit: Pick<Unit, 'identifier' | 'type' | 'block'>): string {
  const isHouse = (unit.type ?? '').trim().toLowerCase() === 'casa' && !(unit.block ?? '').trim()
  return isHouse ? `Casa ${unit.identifier}` : unit.identifier
}

export type UnitState = 'deleted' | 'inactive' | 'occupied' | 'available'

/** Estado de una fila: eliminada y desactivada mandan sobre ocupada o disponible. */
export function getUnitState(unit: Pick<UnitListItem, 'active' | 'deletedAt' | 'currentFamily'>): UnitState {
  if (unit.deletedAt) return 'deleted'
  if (!unit.active) return 'inactive'
  return unit.currentFamily ? 'occupied' : 'available'
}

/** "Sin miembros", "1 persona" o "4 personas". */
export function describePeople(count: number): string {
  if (count <= 0) return 'Sin miembros'
  return count === 1 ? '1 persona' : `${count} personas`
}

/** Lo que sale en un nombre de persona que no se pudo leer. */
export function personName(person: PersonPreview | null | undefined): string {
  return person?.name?.trim() || 'Alguien'
}

/** "B-104, B-105 y B-110"; con más de `max` se resume ("B-1, B-2 y 7 más"). */
export function joinList(items: ReadonlyArray<string>, max = 12): string {
  if (items.length <= 1) return items.join('')
  const shown = items.length > max ? items.slice(0, max) : items
  const rest = items.length - shown.length
  if (rest > 0) return `${shown.join(', ')} y ${rest} más`
  return `${shown.slice(0, -1).join(', ')} y ${shown[shown.length - 1]}`
}

/** Resultado de "Crear varias": cuántas se crearon y cuáles se saltaron por existir ya. */
export function describeBulkResult(result: { created: ReadonlyArray<unknown>; skipped: ReadonlyArray<string> }): {
  title: string
  detail: string | null
} {
  const created = result.created.length
  const skipped = result.skipped.length
  const title =
    created === 0 ? 'No se creó ninguna unidad' : created === 1 ? 'Se creó 1 unidad' : `Se crearon ${created} unidades`
  if (skipped === 0) return { title, detail: null }
  const phrase = skipped === 1 ? '1 ya existía y se saltó' : `${skipped} ya existían y se saltaron`
  return { title, detail: `${phrase}: ${joinList(result.skipped)}.` }
}
