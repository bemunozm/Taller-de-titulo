import api from '@/lib/axios'
import { toApiError } from '@/helpers/httpErrors'
import {
  notificationPreferencesSchema,
  type NotificationPreferences,
  type UpdateNotificationPreferencesBody,
} from '@/types/notificationSettings'

const PREFERENCES_PATH = '/notifications/preferences'

/** `GET /notifications/preferences`: solo trae los avisos que le corresponden a la persona. */
export async function getNotificationPreferences(): Promise<NotificationPreferences> {
  try {
    const { data } = await api.get<unknown>(PREFERENCES_PATH)
    return notificationPreferencesSchema.parse(data)
  } catch (error) {
    throw toApiError(error, 'No pudimos cargar tus preferencias de avisos.')
  }
}

/**
 * `PUT /notifications/preferences`: todo o nada. Devuelve la vista ya actualizada.
 * Un 400 trae un mensaje claro del servidor (por ejemplo, que un aviso no se puede apagar).
 */
export async function updateNotificationPreferences(
  body: UpdateNotificationPreferencesBody,
): Promise<NotificationPreferences> {
  try {
    const { data } = await api.put<unknown>(PREFERENCES_PATH, body)
    return notificationPreferencesSchema.parse(data)
  } catch (error) {
    throw toApiError(error, 'No pudimos guardar el cambio. Inténtalo de nuevo.')
  }
}
