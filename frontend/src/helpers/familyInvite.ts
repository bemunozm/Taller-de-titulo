import { z } from 'zod'
import type { InviteMemberPayload } from '@/types/household'
import { checkPhoneAndAge, normalizePhone, userEmailField, userNameField, userRutField } from '@/helpers/userForm'

/**
 * Formulario "Invitar a un familiar" (`POST /families/mine/invitations`). Los límites de RUT (con su dígito
 * verificador), nombre, correo, teléfono y edad son los mismos del alta de usuarios (`userForm.ts`).
 */
export const inviteMemberSchema = z
  .object({
    name: userNameField,
    rut: userRutField,
    email: userEmailField,
    phone: z.string().trim(),
    age: z.string().trim(),
  })
  .superRefine(checkPhoneAndAge)

export type InviteMemberFormValues = z.infer<typeof inviteMemberSchema>

export const EMPTY_INVITE_FORM: InviteMemberFormValues = { name: '', rut: '', email: '', phone: '', age: '' }

export function toInvitePayload(values: InviteMemberFormValues): InviteMemberPayload {
  const payload: InviteMemberPayload = {
    rut: values.rut.trim(),
    name: values.name.trim(),
    email: values.email.trim(),
  }
  const phone = normalizePhone(values.phone)
  if (phone) payload.phone = phone
  if (values.age !== '') payload.age = Number(values.age)
  return payload
}

/**
 * ¿Llegó el hogar a su tope? `currentMembers` es el número que entrega el servidor (miembros vigentes más
 * solicitudes pendientes): no se cuenta por cuenta propia. Sin tope conocido nunca se bloquea.
 */
export function isHouseholdFull(currentMembers: number, maxMembers: number | null): boolean {
  return maxMembers !== null && currentMembers >= maxMembers
}

/** "3 de 6 personas" / "3 personas". */
export function describeHouseholdSize(currentMembers: number, maxMembers: number | null): string {
  const people = (count: number) => (count === 1 ? '1 persona' : `${count} personas`)
  return maxMembers === null ? people(currentMembers) : `${currentMembers} de ${maxMembers} personas`
}

interface HouseholdShape {
  members: ReadonlyArray<{ id: string; status: 'active' | 'pending' | 'disabled' }>
  headUserId: string | null
  pendingInvitations: number
}

/**
 * ¿Hay alguien más en el hogar o ya se pidió sumar a alguien? Sirve para dejar de recordarle al titular que
 * invite: los miembros vigentes (activos o por activar, no los deshabilitados) además de él, o solicitudes
 * pendientes.
 */
export function hasInvitedSomeone(household: HouseholdShape, viewerId: string | null): boolean {
  if (household.pendingInvitations > 0) return true
  const selfId = viewerId ?? household.headUserId
  return household.members.some((member) => member.status !== 'disabled' && member.id !== selfId)
}
