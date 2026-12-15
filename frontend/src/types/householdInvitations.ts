import { z } from 'zod'
import { INVITATION_STATUSES, type HouseholdInvitationStatus } from '@/types/household'

/**
 * Lado de la administración de las solicitudes de invitación (`GET /families/invitations` y sus acciones;
 * `contracts/resident-onboarding.json`). Parseo tolerante: una fila ilegible se descarta, no tumba la lista.
 */

const personRefSchema = z.object({ id: z.string().min(1), name: z.string().catch('') })
const unitRefSchema = z.object({ id: z.string().catch(''), identifier: z.string().catch('') })

/** Ocupación del hogar al momento de pedir la lista (la manda el backend nuevo; uno anterior no la trae). */
const occupancySchema = z.object({
  currentMembers: z.number().int().nonnegative(),
  maxMembers: z.number().int().positive(),
  pendingInvitations: z.number().int().nonnegative(),
})

export interface HouseholdOccupancy {
  /** Miembros vigentes + solicitudes pendientes (lo que cuenta contra el tope). */
  currentMembers: number
  maxMembers: number
  pendingInvitations: number
}

const nullableText = z.string().nullable().optional().catch(null)

export const adminInvitationSchema = z.object({
  id: z.string().min(1),
  family: z
    .object({
      id: z.string().catch(''),
      name: z.string().catch(''),
      unit: unitRefSchema.nullable().optional().catch(null),
    })
    .catch({ id: '', name: '', unit: null }),
  requestedBy: personRefSchema.nullable().optional().catch(null),
  // Los datos personales son `null` si la solicitud fue depurada por privacidad.
  rut: nullableText,
  name: nullableText,
  email: nullableText,
  phone: nullableText,
  age: z.number().nullable().optional().catch(null),
  status: z.enum(INVITATION_STATUSES),
  createdAt: z.string().catch(''),
  decidedAt: nullableText,
  decidedBy: personRefSchema.nullable().optional().catch(null),
  rejectionReason: nullableText,
  createdUserId: nullableText,
  // Opcional a propósito: un backend anterior no manda `household` y la pantalla simplemente no muestra la ocupación.
  household: occupancySchema.nullable().optional().catch(null),
})

export interface AdminInvitation {
  id: string
  family: { id: string; name: string; unit: { id: string; identifier: string } | null }
  requestedBy: { id: string; name: string } | null
  rut: string | null
  name: string | null
  email: string | null
  phone: string | null
  age: number | null
  status: HouseholdInvitationStatus
  createdAt: string
  decidedAt: string | null
  decidedBy: { id: string; name: string } | null
  rejectionReason: string | null
  createdUserId: string | null
  /** `null` si el backend no la manda o el hogar ya no existe. */
  household: HouseholdOccupancy | null
}

export function normalizeAdminInvitation(raw: z.infer<typeof adminInvitationSchema>): AdminInvitation {
  return {
    id: raw.id,
    family: { id: raw.family.id, name: raw.family.name, unit: raw.family.unit ?? null },
    requestedBy: raw.requestedBy ?? null,
    rut: raw.rut ?? null,
    name: raw.name ?? null,
    email: raw.email ?? null,
    phone: raw.phone ?? null,
    age: raw.age ?? null,
    status: raw.status,
    createdAt: raw.createdAt,
    decidedAt: raw.decidedAt ?? null,
    decidedBy: raw.decidedBy ?? null,
    rejectionReason: raw.rejectionReason ?? null,
    createdUserId: raw.createdUserId ?? null,
    household: raw.household ?? null,
  }
}

export function parseAdminInvitation(data: unknown): AdminInvitation | null {
  const parsed = adminInvitationSchema.safeParse(data)
  return parsed.success ? normalizeAdminInvitation(parsed.data) : null
}

export interface AdminInvitationPage {
  items: AdminInvitation[]
  total: number
  page: number
  limit: number
}

const nonNegative = z.number().int().nonnegative()

export function parseAdminInvitationPage(data: unknown, fallback: { page: number; limit: number }): AdminInvitationPage {
  const record = typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {}
  const items = (Array.isArray(record.items) ? record.items : []).flatMap((entry) => {
    const parsed = parseAdminInvitation(entry)
    return parsed ? [parsed] : []
  })
  const total = nonNegative.safeParse(record.total)
  const page = nonNegative.safeParse(record.page)
  const limit = nonNegative.safeParse(record.limit)
  return {
    items,
    total: total.success ? total.data : items.length,
    page: page.success && page.data > 0 ? page.data : fallback.page,
    limit: limit.success && limit.data > 0 ? limit.data : fallback.limit,
  }
}

export interface ListInvitationsParams {
  /** Sin estado, todas. */
  status?: HouseholdInvitationStatus
  familyId?: string
  page?: number
  limit?: number
}

export interface ApproveInvitationResult {
  invitation: AdminInvitation | null
  user: { id: string; name: string; email: string } | null
  /** `false`: la cuenta se creó pero el correo de activación no salió. */
  activationEmailSent: boolean
}

export function parseApproveInvitationResult(data: unknown): ApproveInvitationResult {
  const record = typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {}
  const user = personWithEmail(record.user)
  return {
    invitation: parseAdminInvitation(record.invitation),
    user,
    // Solo un `false` explícito cuenta como "no salió": sin el campo no se inventa una falla.
    activationEmailSent: record.activationEmailSent !== false,
  }
}

function personWithEmail(value: unknown): { id: string; name: string; email: string } | null {
  if (typeof value !== 'object' || value === null) return null
  const { id, name, email } = value as Record<string, unknown>
  if (typeof id !== 'string' || id === '') return null
  return { id, name: typeof name === 'string' ? name : '', email: typeof email === 'string' ? email : '' }
}
