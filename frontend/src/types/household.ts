import { z } from 'zod'

/**
 * Contrato de `GET /families/mine` (el hogar de quien tiene la sesión) y de las solicitudes de invitación del
 * titular (`contracts/resident-onboarding.json`). El parseo es tolerante a propósito: un campo ausente o con
 * otra forma toma un valor seguro y no rompe la pantalla contra un backend un poco distinto.
 */

export const HOUSEHOLD_MEMBER_STATUSES = ['active', 'pending', 'disabled'] as const
export type HouseholdMemberStatus = (typeof HOUSEHOLD_MEMBER_STATUSES)[number]

export const INVITATION_STATUSES = ['pending', 'approved', 'rejected', 'cancelled', 'expired'] as const
export type HouseholdInvitationStatus = (typeof INVITATION_STATUSES)[number]

export function isInvitationStatus(value: unknown): value is HouseholdInvitationStatus {
  return typeof value === 'string' && (INVITATION_STATUSES as readonly string[]).includes(value)
}

export const householdMemberSchema = z.object({
  id: z.string().min(1),
  name: z.string().catch(''),
  email: z.string().nullable().optional().catch(null),
  status: z.enum(HOUSEHOLD_MEMBER_STATUSES).catch('active'),
  isHead: z.boolean().catch(false),
})

export interface HouseholdMember {
  id: string
  name: string
  /** Casi siempre `null`: solo el titular ve el correo de las cuentas que aún no se activan. */
  email: string | null
  status: HouseholdMemberStatus
  isHead: boolean
}

/** Una solicitud del titular, tal como la ve él en `GET /families/mine` (`invitations`). */
export const householdInvitationSchema = z.object({
  id: z.string().min(1),
  name: z.string().catch(''),
  email: z.string().catch(''),
  // Un estado desconocido descarta la entrada: mostrarla con un estado inventado (y, peor, con "Cancelar")
  // sería mentirle a la persona.
  status: z.enum(INVITATION_STATUSES),
  createdAt: z.string().catch(''),
  decidedAt: z.string().nullable().optional().catch(null),
  rejectionReason: z.string().nullable().optional().catch(null),
})

export interface HouseholdInvitation {
  id: string
  /** "Dato eliminado" si la solicitud fue depurada por privacidad. */
  name: string
  email: string
  status: HouseholdInvitationStatus
  createdAt: string
  decidedAt: string | null
  rejectionReason: string | null
}

/** Las entradas que no se pueden leer se descartan en vez de tumbar toda la lista. */
function tolerantList<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>) {
  return z
    .array(z.unknown())
    .catch([])
    .transform((entries): T[] =>
      entries.flatMap((entry) => {
        const parsed = schema.safeParse(entry)
        return parsed.success ? [parsed.data] : []
      }),
    )
}

const membersSchema = tolerantList(householdMemberSchema).transform(
  (members): HouseholdMember[] => members.map((member) => ({ ...member, email: member.email ?? null })),
)
const invitationsSchema = tolerantList(householdInvitationSchema).transform(
  (invitations): HouseholdInvitation[] =>
    invitations.map((invitation) => ({
      ...invitation,
      decidedAt: invitation.decidedAt ?? null,
      rejectionReason: invitation.rejectionReason ?? null,
    })),
)

export const householdSchema = z.object({
  id: z.string().min(1),
  name: z.string().catch(''),
  /** La unidad llega como texto o como objeto: `householdUnitLabel` lo normaliza. */
  unit: z.unknown().optional(),
  headUserId: z.string().nullable().optional().catch(null),
  canInvite: z.boolean().catch(false),
  /** `null`: sin tope conocido. El contrato lo manda siempre numérico. */
  maxMembers: z.number().int().positive().nullable().optional().catch(null),
  /** Miembros vigentes + solicitudes pendientes: lo que cuenta contra `maxMembers`. */
  currentMembers: z.number().int().nonnegative().optional().catch(undefined),
  pendingInvitations: z.number().int().nonnegative().optional().catch(undefined),
  /** Solo el titular las recibe; para el resto es una lista vacía. */
  invitations: invitationsSchema.optional(),
  members: membersSchema,
})

export interface Household {
  id: string
  name: string
  unit: unknown
  headUserId: string | null
  canInvite: boolean
  maxMembers: number | null
  /** Lo que el servidor cuenta contra `maxMembers` (miembros vigentes + solicitudes pendientes). */
  currentMembers: number
  pendingInvitations: number
  invitations: HouseholdInvitation[]
  members: HouseholdMember[]
}

export function parseHousehold(data: unknown): Household | null {
  const parsed = householdSchema.safeParse(data)
  if (!parsed.success) return null
  const { headUserId, maxMembers, currentMembers, pendingInvitations, invitations, ...rest } = parsed.data
  const list = invitations ?? []
  const pending = pendingInvitations ?? list.filter((invitation) => invitation.status === 'pending').length
  return {
    ...rest,
    unit: rest.unit ?? null,
    headUserId: headUserId ?? null,
    maxMembers: maxMembers ?? null,
    // El servidor siempre manda `currentMembers`; el respaldo solo evita un número inventado contra un
    // backend antiguo: miembros no deshabilitados más solicitudes pendientes.
    currentMembers: currentMembers ?? rest.members.filter((member) => member.status !== 'disabled').length + pending,
    pendingInvitations: pending,
    invitations: list,
  }
}

/** "Casa 12" / "Depto 304": lo que se pueda leer de la unidad, o `null`. */
export function householdUnitLabel(unit: unknown): string | null {
  const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
  if (typeof unit === 'string') return houseLabel(unit.trim(), '', '') || null
  if (typeof unit !== 'object' || unit === null) return null
  const { identifier, number, type, block } = unit as Record<string, unknown>
  if (text(identifier) !== '') return houseLabel(text(identifier), text(type), text(block))
  if (text(number) !== '') return [text(type), text(number)].filter(Boolean).join(' ')
  return null
}

/**
 * Misma regla que Familias (`familyUnitLabel`): una casa sin bloque se dice "Casa 14" y el resto, su identificador
 * ("A-101"). `GET /families/mine` solo trae el identificador (sin tipo): uno puramente numérico es una casa.
 */
function houseLabel(identifier: string, type: string, block: string): string {
  if (identifier === '' || /^casa\b/i.test(identifier)) return identifier
  const isHouse = type !== '' ? type.toLowerCase() === 'casa' && block === '' : /^\d+$/.test(identifier)
  return isHouse ? `Casa ${identifier}` : identifier
}

/** Cuerpo de `POST /families/mine/invitations`. */
export interface InviteMemberPayload {
  rut: string
  name: string
  email: string
  phone?: string
  age?: number
}

/** Respuesta 201 de la solicitud: nada se crea todavía, solo queda pendiente de aprobación. */
export interface InviteMemberResult {
  id: string | null
  email: string | null
}

export function parseInviteMemberResult(data: unknown): InviteMemberResult {
  const record = typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {}
  return {
    id: typeof record.id === 'string' && record.id !== '' ? record.id : null,
    email: typeof record.email === 'string' && record.email !== '' ? record.email : null,
  }
}

/** Respuesta 200 de `DELETE /families/mine/invitations/:id`. */
export interface CancelInvitationResult {
  id: string
  decidedAt: string | null
}

export function parseCancelInvitationResult(data: unknown, fallbackId: string): CancelInvitationResult {
  const record = typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {}
  return {
    id: typeof record.id === 'string' && record.id !== '' ? record.id : fallbackId,
    decidedAt: typeof record.decidedAt === 'string' ? record.decidedAt : null,
  }
}
