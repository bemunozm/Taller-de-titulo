import { z } from 'zod'
import { isValidRUT } from '@/helpers/index'
import type { CreateUserByAdminPayload, UserUpdateData } from '@/types/index'
import type { UserListItem } from '@/types/userAdmin'

/** Límites del contrato de `/users` (el servidor no valida RUT ni teléfono chilenos: eso es de aquí). */
export const USER_NAME_MAX = 100
export const USER_PHONE_MAX = 15
export const USER_AGE_MIN = 16
export const USER_AGE_MAX = 100

/**
 * Teléfono para guardar: `+569XXXXXXXX` (un móvil chileno escrito con o sin 56, con espacios o guiones),
 * `+56NXXXXXXXX` (un fijo chileno: 9 dígitos que empiezan con 2 a 8, como "22 345 6789") o cualquier número
 * internacional con `+` (8 a 14 dígitos). Devuelve `null` si no es un teléfono.
 */
export function normalizePhone(input: string): string | null {
  const trimmed = input.trim()
  if (trimmed === '') return null
  const digits = trimmed.replace(/\D/g, '')
  if (trimmed.startsWith('+')) {
    return digits.length >= 8 && digits.length <= USER_PHONE_MAX - 1 ? `+${digits}` : null
  }
  if (/^9\d{8}$/.test(digits)) return `+56${digits}`
  if (/^569\d{8}$/.test(digits)) return `+${digits}`
  if (/^[2-8]\d{8}$/.test(digits)) return `+56${digits}`
  if (/^56[2-8]\d{8}$/.test(digits)) return `+${digits}`
  return null
}

/** `+56 9 1234 5678` para un móvil, `+56 2 2345 6789` o `+56 41 234 5678` para un fijo; otro número queda como está. */
export function formatPhoneDisplay(phone: string | null | undefined): string {
  if (!phone) return ''
  const compact = phone.replace(/\s/g, '')
  const mobile = /^\+56(9)(\d{4})(\d{4})$/.exec(compact)
  if (mobile) return `+56 ${mobile[1]} ${mobile[2]} ${mobile[3]}`
  const santiago = /^\+56(2)(\d{4})(\d{4})$/.exec(compact)
  if (santiago) return `+56 ${santiago[1]} ${santiago[2]} ${santiago[3]}`
  const regional = /^\+56([3-8]\d)(\d{3})(\d{4})$/.exec(compact)
  return regional ? `+56 ${regional[1]} ${regional[2]} ${regional[3]}` : phone
}

export const PHONE_ERROR = 'Escribe un teléfono válido, por ejemplo +56 9 1234 5678 o 22 345 6789.'

/** Reglas de cada campo de persona: las comparten el alta de administración y la invitación a un familiar. */
export const userNameField = z
  .string()
  .trim()
  .min(1, 'Escribe el nombre completo.')
  .max(USER_NAME_MAX, `El nombre no puede tener más de ${USER_NAME_MAX} caracteres.`)

export const userRutField = z
  .string()
  .trim()
  .min(1, 'Escribe el RUT.')
  .refine((value) => isValidRUT(value), 'Ese RUT no es válido. Ejemplo: 12.345.678-5.')

export const userEmailField = z.string().trim().min(1, 'Escribe el correo.').email('Ese correo no es válido.').max(254, 'El correo es demasiado largo.')

/** Teléfono y edad opcionales (texto del formulario): agrega los errores a sus campos. */
export function checkPhoneAndAge(values: { phone: string; age: string }, context: z.RefinementCtx): void {
  if (values.phone !== '' && normalizePhone(values.phone) === null) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['phone'], message: PHONE_ERROR })
  }
  if (values.age !== '') {
    const age = Number(values.age)
    if (!Number.isInteger(age)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['age'], message: 'La edad debe ser un número entero.' })
    } else if (age < USER_AGE_MIN) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['age'], message: `La edad mínima es ${USER_AGE_MIN} años.` })
    } else if (age > USER_AGE_MAX) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['age'], message: `La edad máxima es ${USER_AGE_MAX} años.` })
    }
  }
}

export const userFormSchema = z
  .object({
    name: userNameField,
    rut: userRutField,
    email: userEmailField,
    phone: z.string().trim(),
    age: z.string().trim(),
    roleIds: z.array(z.string()).min(1, 'Elige al menos un rol.'),
    familyId: z.string(),
    organizationId: z.string(),
    /** Solo al crear, y solo con familia elegida: deja a la persona como titular de ese hogar. */
    isHouseholdHead: z.boolean(),
  })
  .superRefine(checkPhoneAndAge)

export type UserFormValues = z.infer<typeof userFormSchema>

export const EMPTY_USER_FORM: UserFormValues = {
  name: '',
  rut: '',
  email: '',
  phone: '',
  age: '',
  roleIds: [],
  familyId: '',
  organizationId: '',
  isHouseholdHead: false,
}

export function toUserFormValues(user: UserListItem): UserFormValues {
  return {
    name: user.name,
    rut: user.rut ?? '',
    email: user.email,
    phone: formatPhoneDisplay(user.phone),
    age: user.age === null || user.age === undefined ? '' : String(user.age),
    roleIds: user.roles.map((role) => role.id),
    familyId: user.family?.id ?? '',
    organizationId: '',
    isHouseholdHead: false,
  }
}

export function sameIds(a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean {
  if (a.length !== b.length) return false
  const set = new Set(a)
  return b.every((id) => set.has(id))
}

interface CreatePayloadOptions {
  /** Solo el super administrador envía el condominio (a cualquier otro el servidor le responde 403). */
  sendOrganization: boolean
}

export function toCreatePayload(values: UserFormValues, { sendOrganization }: CreatePayloadOptions): CreateUserByAdminPayload {
  const payload: CreateUserByAdminPayload = {
    name: values.name.trim(),
    email: values.email.trim(),
    rut: values.rut.trim(),
    roleIds: values.roleIds,
  }
  const phone = normalizePhone(values.phone)
  if (phone) payload.phone = phone
  if (values.age !== '') payload.age = Number(values.age)
  if (values.familyId) {
    payload.familyId = values.familyId
    // El servidor exige `familyId` para el titular: sin familia la casilla no cuenta.
    if (values.isHouseholdHead) payload.isHouseholdHead = true
  }
  if (sendOrganization && values.organizationId) payload.organizationId = values.organizationId
  return payload
}

interface UpdatePayloadOptions {
  /** El correo de otra persona solo lo cambia el super administrador (a otro actor el servidor le responde 403). */
  canChangeEmail: boolean
  /** Nadie (salvo el super administrador) edita sus propios roles: reenviarlos sería un 403. */
  canChangeRoles: boolean
}

/**
 * Cambios respecto de la cuenta original, listos para `PATCH /users/:id`. Solo viaja lo que cambió; vaciar la familia,
 * el teléfono o la edad envía `null`. Devuelve `{}` si no hay nada que guardar.
 */
export function toUpdatePayload(values: UserFormValues, original: UserListItem, options: UpdatePayloadOptions): UserUpdateData {
  const payload: UserUpdateData = {}
  const name = values.name.trim()
  if (name !== original.name) payload.name = name
  const rut = values.rut.trim()
  if (rut !== (original.rut ?? '')) payload.rut = rut
  if (options.canChangeEmail && values.email.trim() !== original.email) payload.email = values.email.trim()

  const phone = normalizePhone(values.phone)
  if ((phone ?? null) !== (original.phone ?? null)) payload.phone = phone

  const age = values.age === '' ? null : Number(values.age)
  if (age !== (original.age ?? null)) payload.age = age

  const familyId = values.familyId === '' ? null : values.familyId
  if (familyId !== (original.family?.id ?? null)) payload.familyId = familyId

  if (options.canChangeRoles && !sameIds(values.roleIds, original.roles.map((role) => role.id))) {
    payload.roleIds = values.roleIds
  }
  return payload
}
