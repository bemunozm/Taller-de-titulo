import { z } from 'zod'

/**
 * Preferencias de avisos y equipos con avisos con la app cerrada, tal como los entrega
 * el backend (`/notifications/preferences` y `/notifications/push/*`).
 *
 * Los esquemas son tolerantes a propósito: un evento mal formado se descarta (no tumba
 * la pantalla) y los campos de texto opcionales traen un valor por defecto. Los campos
 * de los que depende un interruptor (`inApp`, `push`) sí son obligatorios: sin ellos no
 * hay nada seguro que mostrar.
 */

export const NOTIFICATION_URGENCIES = ['needs-response', 'important', 'info'] as const
export type NotificationUrgency = (typeof NOTIFICATION_URGENCIES)[number]

/** Hora de Chile `HH:mm` (el tramo puede cruzar la medianoche). */
const timeOfDaySchema = z.string().regex(/^\d{2}:\d{2}$/)

function lenientArray<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>) {
  return z.array(z.unknown()).transform((items): T[] =>
    items.flatMap((item) => {
      const result = schema.safeParse(item)
      return result.success ? [result.data] : []
    }),
  )
}

const topicSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
})

const inAppChannelSchema = z.object({
  value: z.boolean(),
  default: z.boolean(),
  /** `true`: no se puede apagar (pide una respuesta o es una alerta de seguridad). */
  locked: z.boolean(),
})

const pushChannelSchema = z.object({
  value: z.boolean(),
  default: z.boolean(),
  /** `false`: ese aviso nunca sale con la app cerrada; no se ofrece el interruptor. */
  available: z.boolean(),
})

const eventSchema = z.object({
  key: z.string().min(1),
  topic: z.string().min(1),
  label: z.string().min(1),
  description: z.string().catch(''),
  urgency: z.enum(NOTIFICATION_URGENCIES).catch('info'),
  inApp: inAppChannelSchema,
  push: pushChannelSchema,
})

const doNotDisturbSchema = z.object({
  enabled: z.boolean(),
  from: timeOfDaySchema,
  to: timeOfDaySchema,
  /** `true`: lo urgente suena igual dentro del horario. */
  allowUrgent: z.boolean(),
  timeZone: z.string().catch('America/Santiago'),
  activeNow: z.boolean().catch(false),
})

export const notificationPreferencesSchema = z.object({
  topics: lenientArray(topicSchema),
  events: lenientArray(eventSchema),
  doNotDisturb: doNotDisturbSchema,
})

export type NotificationTopic = z.infer<typeof topicSchema>
export type NotificationPreferenceEvent = z.infer<typeof eventSchema>
export type DoNotDisturbSettings = z.infer<typeof doNotDisturbSchema>
export type NotificationPreferences = z.infer<typeof notificationPreferencesSchema>

/** Un cambio de un evento; `null` vuelve al valor de fábrica. Un canal omitido conserva lo que había. */
export interface NotificationPreferenceChange {
  eventKey: string
  inApp?: boolean | null
  push?: boolean | null
}

export interface DoNotDisturbChange {
  enabled: boolean
  from: string
  to: string
  allowUrgent: boolean
}

export interface UpdateNotificationPreferencesBody {
  preferences?: NotificationPreferenceChange[]
  doNotDisturb?: DoNotDisturbChange
}

export const pushConfigSchema = z.object({
  enabled: z.boolean(),
  publicKey: z.string().nullable().catch(null),
})

export type PushConfig = z.infer<typeof pushConfigSchema>

const isoDateSchema = z.string().refine((value) => !Number.isNaN(Date.parse(value)))

/** Un equipo tal como lo entrega el servidor. La lista ya no dice cuál es "este equipo". */
export const pushDeviceSchema = z.object({
  id: z.string().min(1),
  label: z.string().catch('Equipo'),
  createdAt: isoDateSchema.nullable().catch(null),
  lastSeenAt: isoDateSchema.nullable().catch(null),
  lastSuccessAt: isoDateSchema.nullable().catch(null),
})

export type PushServerDevice = z.infer<typeof pushDeviceSchema>

/** Un equipo de la lista; `current` lo calcula la app comparando con el equipo de ESTE navegador. */
export type PushDevice = PushServerDevice & { current: boolean }

export const pushDevicesSchema = lenientArray(pushDeviceSchema)

/** Lo que entrega `PushSubscription.toJSON()` y espera `POST /notifications/push/devices`. */
export const pushSubscriptionJsonSchema = z.object({
  endpoint: z.string().min(1),
  expirationTime: z.number().nullable().optional(),
  keys: z.object({
    p256dh: z.string().min(1),
    auth: z.string().min(1),
  }),
})

export type PushSubscriptionPayload = z.infer<typeof pushSubscriptionJsonSchema>
