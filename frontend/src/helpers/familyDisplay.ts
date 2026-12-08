import { describeFloor } from '@/helpers/unitDisplay'
import type { FamilyDetail, FamilyListItem, FamilyMember, FamilyUnit } from '@/types/index'

/** Nombre de la unidad de una familia: "Casa 14", "A-101"; sin unidad, `null`. */
export function familyUnitLabel(unit: FamilyUnit | null | undefined): string | null {
  if (!unit) return null
  const isHouse = (unit.type ?? '').trim().toLowerCase() === 'casa' && !(unit.block ?? '').trim()
  return isHouse ? `Casa ${unit.identifier}` : unit.identifier
}

/** "A-201 · Departamento · Piso 2": una opción del selector de unidad. */
export function unitOptionLabel(unit: { identifier: string; type?: string | null; floor?: number | null }): string {
  return [unit.identifier, unit.type?.trim() || null, describeFloor(unit.floor)].filter(Boolean).join(' · ')
}

/** Una persona que aún no activa su cuenta: se dice en vez de mostrar un correo que no es suyo todavía. */
export function isPendingMember(member: FamilyMember): boolean {
  return member.status === 'pending' || member.emailVerified === false
}

/** Segunda línea de un miembro: su correo, "Aún no activa su cuenta" o nada. */
export function memberSubtitle(member: FamilyMember): string | null {
  if (isPendingMember(member)) return 'Aún no activa su cuenta'
  return member.email?.trim() || null
}

/** Nombre de una unidad anterior: "Casa 9" para una casa, el identificador en los demás casos. */
export function previousUnitLabel(previous: { unitIdentifier: string; unitType?: string | null }): string {
  const isHouse = (previous.unitType ?? '').trim().toLowerCase() === 'casa' && !previous.unitIdentifier.includes('-')
  return isHouse ? `Casa ${previous.unitIdentifier}` : previous.unitIdentifier
}

/** Frases de lo que pasa al eliminar, según tenga unidad y personas. */
export function describeDeleteEffect(unitLabel: string | null, memberCount: number): string {
  const people = memberCount === 1 ? '1 persona' : `${memberCount} personas`
  const effect =
    unitLabel && memberCount > 0
      ? `Deja la unidad ${unitLabel} y sus ${people} quedan sin familia.`
      : unitLabel
        ? `Deja la unidad ${unitLabel}.`
        : memberCount > 0
          ? `Sus ${people} quedan sin familia.`
          : ''
  return `${effect} Sus visitas y el historial se conservan. Podrás restaurarla desde "Eliminadas".`.trim()
}

/** Cuántas personas tiene: los miembros del detalle si llegaron; si no, el conteo de la lista. */
export function familyMemberCount(family: FamilyListItem | FamilyDetail, detail: FamilyDetail | undefined): number {
  if (detail?.members) return detail.members.length
  return 'memberCount' in family ? family.memberCount : (family.members?.length ?? 0)
}
