import { z } from 'zod'

/**
 * Contrato del centro de avisos (`/api/v1/notifications`). Los esquemas son
 * tolerantes: un campo ausente, nuevo o con un valor desconocido toma un valor
 * por defecto y no tumba la campana. Solo un aviso sin `id` o sin fecha válida
 * se descarta (nunca la lista completa).
 */

export const NOTIFICATION_TOPICS = ['visits', 'vehicles-gate', 'security', 'account', 'system'] as const
export type NotificationTopic = (typeof NOTIFICATION_TOPICS)[number]

export const NOTIFICATION_URGENCIES = ['needs-response', 'important', 'info'] as const
export type NotificationUrgency = (typeof NOTIFICATION_URGENCIES)[number]

export type NotificationStatus = 'pending' | 'resolved' | 'expired'
export type NotificationResolution = 'approved' | 'rejected' | 'expired' | 'cancelled'

export interface NotificationPerson {
  id: string
  name: string
}

export interface NotificationItem {
  id: string
  /** Clave estable del evento, p. ej. `vehicle.pending`. */
  eventKey: string
  topic: NotificationTopic
  urgency: NotificationUrgency
  title: string
  message: string
  createdAt: string
  read: boolean
  readAt: string | null
  /** Ruta interna a abrir al tocar el aviso. */
  targetPath: string | null
  data: Record<string, unknown>
  needsResponse: boolean
  status: NotificationStatus | null
  expiresAt: string | null
  resolution: NotificationResolution | null
  resolvedAt: string | null
  resolvedBy: NotificationPerson | null
  resolvedByMe: boolean
}

export interface NotificationDetail extends NotificationItem {
  alsoReceivedBy: { count: number; people: NotificationPerson[] | null }
}

export interface NotificationsPage {
  notifications: NotificationItem[]
  total: number
  unreadCount: number
  pendingResponseCount: number
  nextCursor: string | null
  hasMore: boolean
}

export interface NotificationSummary {
  unread: number
  pendingResponses: number
}

export interface NotificationPatch {
  read?: boolean
  readAt?: string | null
  deleted?: boolean
  status?: NotificationStatus
  resolution?: NotificationResolution
  resolvedAt?: string | null
  resolvedBy?: NotificationPerson | null
}

export interface NotificationUpdate {
  ids: string[]
  patch: NotificationPatch
}

const nullableString = z.string().nullable().catch(null)
const validDate = z.string().refine((value) => !Number.isNaN(Date.parse(value)))
const personSchema = z.object({ id: z.string(), name: z.string().catch('') })
const nullablePerson = personSchema.nullable().catch(null)
const statusSchema = z.enum(['pending', 'resolved', 'expired']).nullable().catch(null)
const resolutionSchema = z.enum(['approved', 'rejected', 'expired', 'cancelled']).nullable().catch(null)

const itemShape = {
  id: z.string().min(1),
  eventKey: z.string().catch('unknown'),
  topic: z.enum(NOTIFICATION_TOPICS).catch('system'),
  urgency: z.enum(NOTIFICATION_URGENCIES).catch('info'),
  title: z.string().catch(''),
  message: z.string().catch(''),
  createdAt: validDate,
  read: z.boolean().catch(false),
  readAt: nullableString,
  targetPath: nullableString,
  data: z.record(z.string(), z.unknown()).catch({}),
  needsResponse: z.boolean().catch(false),
  status: statusSchema,
  expiresAt: nullableString,
  resolution: resolutionSchema,
  resolvedAt: nullableString,
  resolvedBy: nullablePerson,
  resolvedByMe: z.boolean().catch(false),
}

type RawItem = z.infer<z.ZodObject<typeof itemShape>>

/** Una sola fuente de verdad para "pide respuesta": la urgencia o la columna. */
function normalizeItem(raw: RawItem): NotificationItem {
  const needsResponse = raw.needsResponse || raw.urgency === 'needs-response'
  return { ...raw, needsResponse, status: needsResponse ? (raw.status ?? 'pending') : raw.status }
}

const itemSchema = z.object(itemShape).transform(normalizeItem)

const detailSchema = z
  .object({
    ...itemShape,
    alsoReceivedBy: z
      .object({
        count: z.number().catch(0),
        people: z.array(personSchema).nullable().catch(null),
      })
      .catch({ count: 0, people: null }),
  })
  .transform((raw): NotificationDetail => ({ ...normalizeItem(raw), alsoReceivedBy: raw.alsoReceivedBy }))

const count = z.number().catch(0)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Un aviso suelto (socket o detalle); `null` si no sirve. */
export function parseNotificationItem(raw: unknown): NotificationItem | null {
  const parsed = itemSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

export function parseNotificationDetail(raw: unknown): NotificationDetail | null {
  const parsed = detailSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

/** Página de la lista: descarta los avisos inválidos y tolera contadores ausentes. */
export function parseNotificationsPage(raw: unknown): NotificationsPage {
  if (!isRecord(raw)) throw new Error('Respuesta de avisos inválida')
  const rawItems: unknown[] = Array.isArray(raw.notifications) ? raw.notifications : []
  const notifications: NotificationItem[] = []
  for (const entry of rawItems) {
    const item = parseNotificationItem(entry)
    if (item) notifications.push(item)
  }
  const nextCursor = typeof raw.nextCursor === 'string' && raw.nextCursor !== '' ? raw.nextCursor : null
  return {
    notifications,
    total: count.parse(raw.total),
    unreadCount: count.parse(raw.unreadCount),
    pendingResponseCount: count.parse(raw.pendingResponseCount),
    nextCursor,
    hasMore: raw.hasMore === true && nextCursor !== null,
  }
}

export function parseNotificationSummary(raw: unknown): NotificationSummary {
  const source = isRecord(raw) ? raw : {}
  return { unread: Math.max(0, count.parse(source.unread)), pendingResponses: Math.max(0, count.parse(source.pendingResponses)) }
}

const patchSchema = z.object({
  read: z.boolean().optional().catch(undefined),
  readAt: nullableString.optional(),
  deleted: z.boolean().optional().catch(undefined),
  status: z.enum(['pending', 'resolved', 'expired']).optional().catch(undefined),
  resolution: z.enum(['approved', 'rejected', 'expired', 'cancelled']).optional().catch(undefined),
  resolvedAt: nullableString.optional(),
  resolvedBy: nullablePerson.optional(),
})

/** Evento `notification:updated`: ids y solo los campos que cambiaron. */
export function parseNotificationUpdate(raw: unknown): NotificationUpdate | null {
  if (!isRecord(raw) || !Array.isArray(raw.ids)) return null
  const ids = raw.ids.filter((id): id is string => typeof id === 'string' && id !== '')
  if (ids.length === 0) return null
  const parsed = patchSchema.safeParse(isRecord(raw.patch) ? raw.patch : {})
  if (!parsed.success) return null
  const patch: NotificationPatch = {}
  for (const [key, value] of Object.entries(parsed.data)) {
    if (value !== undefined) Object.assign(patch, { [key]: value })
  }
  return { ids, patch }
}

/** Evento `notification:counters`. */
export function parseNotificationCounters(raw: unknown): NotificationSummary | null {
  if (!isRecord(raw) || typeof raw.unread !== 'number' || typeof raw.pendingResponses !== 'number') return null
  return parseNotificationSummary(raw)
}
