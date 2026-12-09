import type {
  DoNotDisturbSettings,
  NotificationPreferenceEvent,
  NotificationPreferences,
} from '@/types/notificationSettings'

export interface TopicGroup {
  id: string
  label: string
  events: NotificationPreferenceEvent[]
}

/** Texto de apoyo de cada tema (el servidor solo entrega su nombre). */
export const TOPIC_DESCRIPTIONS: Readonly<Record<string, string>> = {
  visits: 'Cuando alguien llega o se va.',
  'vehicles-gate': 'Lo que pasa en la entrada de autos.',
  security: 'Alertas y equipos que dejan de funcionar.',
  account: 'Cambios en tu acceso a Vigilia.',
  system: 'Errores internos de Vigilia.',
}

/**
 * Agrupa los avisos por tema, en el orden que entrega el servidor. Solo aparecen los avisos que
 * el servidor devolvió (los que le corresponden a la persona). Un aviso de un tema que no vino en
 * `topics` no se pierde: va en un grupo propio.
 */
export function groupEventsByTopic(preferences: Pick<NotificationPreferences, 'topics' | 'events'>): TopicGroup[] {
  const groups = new Map<string, TopicGroup>()
  preferences.topics.forEach((topic) => groups.set(topic.id, { id: topic.id, label: topic.label, events: [] }))
  preferences.events.forEach((event) => {
    const group = groups.get(event.topic) ?? { id: event.topic, label: 'Otros avisos', events: [] }
    group.events.push(event)
    groups.set(event.topic, group)
  })
  return [...groups.values()].filter((group) => group.events.length > 0)
}

/** Lo que dice al lado del interruptor "Dentro de Vigilia". */
export function inAppStateLabel(event: Pick<NotificationPreferenceEvent, 'inApp'>): string {
  if (event.inApp.locked) return 'Siempre'
  return event.inApp.value ? 'Activado' : 'Apagado'
}

export function pushStateLabel(event: Pick<NotificationPreferenceEvent, 'push'>): string {
  if (!event.push.available) return 'No se envía'
  return event.push.value ? 'Activado' : 'Apagado'
}

/** Opciones de hora cada 30 minutos; si el servidor guardó otra (p. ej. 22:15), se conserva. */
export function buildTimeOptions(...current: string[]): string[] {
  const options: string[] = []
  for (let hour = 0; hour < 24; hour += 1) {
    for (const minutes of [0, 30]) {
      options.push(`${String(hour).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`)
    }
  }
  current.forEach((value) => {
    if (!options.includes(value)) options.push(value)
  })
  return options.sort()
}

/** "22:00 a 07:00 · Lo urgente suena igual" o "Apagado" (resumen del botón de "No molestar" en celular). */
export function summarizeDoNotDisturb(settings: DoNotDisturbSettings): string {
  if (!settings.enabled) return 'Apagado'
  const range = `${settings.from} a ${settings.to}`
  return settings.allowUrgent ? `${range} · Lo urgente suena igual` : `${range} · Se silencia todo`
}
