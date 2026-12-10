import { z } from 'zod'
import type { AuditLogRow } from '@/types/audit'

/**
 * Contrato de `GET /home/admin` y `GET /home/resident`. Cada sección viaja sola como
 * `{ ok: true, data } | { ok: false }`: una sección con forma inesperada se trata como fallida
 * (`.catch`) para que no tumbe el resto de la página ni se disfrace de cero.
 */

const failedSection = { ok: false as const }

function section<T extends z.ZodTypeAny>(data: T) {
  return z
    .union([z.object({ ok: z.literal(true), data }), z.object({ ok: z.literal(false) })])
    .catch(failedSection)
}

export type HomeSection<T> = { ok: true; data: T } | { ok: false }

const count = z.number().int()
const nullableIso = z.string().nullable()

// ───────────── Pendientes

export const ATTENTION_KINDS = [
  'vehicle-pending',
  'visit-awaiting',
  'access-point-offline',
  'passage-no-signal',
  'camera-no-video',
  'plates-stopped',
  'guardian-stopped',
  'intercom-offline',
  'anomalies-open',
  'accounts-not-activated',
  'units-without-family',
  'families-without-unit',
] as const
export type AttentionKind = (typeof ATTENTION_KINDS)[number]

export const attentionItemSchema = z.object({
  kind: z.enum(ATTENTION_KINDS),
  severity: z.enum(['critical', 'warning', 'info']),
  since: nullableIso,
  count: count.optional(),
  ref: z.string().optional(),
  label: z.string().optional(),
  expiresAt: z.string().optional(),
  unit: z.string().optional(),
})
export type AttentionItem = z.infer<typeof attentionItemSchema>

/**
 * La lista de pendientes descarta un ítem de un tipo que este frontend aún no conoce (un servidor
 * más nuevo) en vez de dejar sin lista a toda la sección.
 */
const attentionListSchema = z.array(z.unknown()).transform((items) =>
  items.flatMap((item) => {
    const parsed = attentionItemSchema.safeParse(item)
    return parsed.success ? [parsed.data] : []
  }),
)

// ───────────── Hoy

export const todayFiguresSchema = z.object({
  passes: z.object({ total: count, entries: count, exits: count, yesterdaySameTime: count }),
  visits: z.object({ total: count, insideNow: count }),
  denied: z.object({ total: count, yesterdaySameTime: count }),
  manualOpenings: z.object({ total: count, lastAt: nullableIso }),
  peak: z.object({ hour: z.number().int().min(0).max(23), passes: count }).nullable(),
  anomalies: z.object({ total: count, open: count }),
  typicalStayMinutes: z.number().nullable(),
})
export type TodayFigures = z.infer<typeof todayFiguresSchema>

export const dayCountSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  passes: count,
})
export type DayCount = z.infer<typeof dayCountSchema>

// ───────────── Sistema

export const HEALTH_VALUES = ['ok', 'degraded', 'down', 'unknown'] as const
export type Health = (typeof HEALTH_VALUES)[number]

export const systemStatusSchema = z.object({
  video: z.object({ health: z.enum(HEALTH_VALUES), registered: count, total: count }),
  plates: z.object({ health: z.enum(HEALTH_VALUES), reading: count, enabled: count }),
  guardian: z.object({ health: z.enum(HEALTH_VALUES), watching: count, enabled: count }),
  accessPoints: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      kind: z.enum(['vehicular', 'pedestrian']),
      connected: z.boolean(),
      since: nullableIso,
    }),
  ),
  passage: z.enum(['not-configured', 'clear', 'occupied', 'no-signal']),
  intercom: z.object({ connected: z.boolean(), lastCallAt: nullableIso }).nullable(),
})
export type SystemStatus = z.infer<typeof systemStatusSchema>

// ───────────── Portería

export const gateNowSchema = z.object({
  insideNow: count,
  awaitingResponse: count,
  expectedLaterToday: count,
  nextArrival: z.object({ at: z.string(), unit: z.string().nullable() }).nullable(),
  lastManualOpening: z
    .object({ at: z.string(), by: z.string().nullable(), accessPoint: z.string().nullable() })
    .nullable(),
})
export type GateNow = z.infer<typeof gateNowSchema>

// ───────────── Condominio

export const communitySchema = z.object({
  units: z.object({ total: count, withFamily: count, withoutFamily: count }),
  families: z.object({ total: count, withoutUnit: count }),
  accounts: z.object({ total: count, notActivated: count }),
  vehicles: z.object({ total: count, addedThisWeek: count }),
})
export type Community = z.infer<typeof communitySchema>

// ───────────── Casa

export const householdSchema = z.object({
  familyId: z.string(),
  familyName: z.string(),
  unit: z.string().nullable(),
  memberCount: count,
  members: z.array(z.object({ id: z.string(), name: z.string() })),
  canManage: z.boolean(),
})
export type Household = z.infer<typeof householdSchema>

export const VISIT_TODAY_STATES = ['expected', 'inside', 'left', 'awaiting'] as const
export type VisitTodayState = (typeof VISIT_TODAY_STATES)[number]

export const visitTodaySchema = z.object({
  id: z.string(),
  visitorName: z.string(),
  at: z.string(),
  state: z.enum(VISIT_TODAY_STATES),
  byVehicle: z.boolean(),
  validUntil: nullableIso,
  singleEntry: z.boolean(),
})
export type VisitToday = z.infer<typeof visitTodaySchema>

export const vehicleRowSchema = z.object({
  id: z.string(),
  plate: z.string(),
  label: z.string().nullable(),
  lastMovement: z.object({ at: z.string(), direction: z.enum(['entry', 'exit']) }).nullable(),
  away: z.boolean(),
})
export type VehicleRow = z.infer<typeof vehicleRowSchema>

export const MOVEMENT_KINDS = ['visit-entry', 'visit-exit', 'vehicle-entry', 'vehicle-exit', 'manual-open'] as const
export type MovementKind = (typeof MOVEMENT_KINDS)[number]

export const movementSchema = z.object({
  id: z.string(),
  at: z.string(),
  kind: z.enum(MOVEMENT_KINDS),
  subject: z.string(),
  own: z.boolean().optional(),
})
export type Movement = z.infer<typeof movementSchema>

// ───────────── Respuestas

/**
 * Respuesta tal como viaja. Las filas de `changes` tienen la forma de una fila de `GET /audit`: se
 * dejan sin tocar aquí y `HomeAPI` las convierte con el mismo lector de Auditoría (`toAuditRow`).
 */
export const adminHomeWireSchema = z.object({
  generatedAt: z.string(),
  /** Nombre del condominio; un servidor anterior no lo manda. */
  condominiumName: z.string().nullable().optional(),
  attention: section(attentionListSchema),
  today: section(todayFiguresSchema),
  week: section(z.array(dayCountSchema)),
  system: section(systemStatusSchema),
  gate: section(gateNowSchema),
  community: section(communitySchema),
  changes: section(z.array(z.unknown())).optional(),
  household: section(householdSchema).optional(),
  householdVehicles: section(z.array(vehicleRowSchema)).optional(),
})
type AdminHomeWire = z.infer<typeof adminHomeWireSchema>

export type AdminHome = Omit<AdminHomeWire, 'changes'> & { changes?: HomeSection<AuditLogRow[]> }

export const residentHomeSchema = z.object({
  generatedAt: z.string(),
  household: householdSchema.nullable(),
  visitsToday: section(z.array(visitTodaySchema)).optional(),
  vehicles: section(z.array(vehicleRowSchema)).optional(),
  movements: section(z.array(movementSchema)).optional(),
})
export type ResidentHome = z.infer<typeof residentHomeSchema>
