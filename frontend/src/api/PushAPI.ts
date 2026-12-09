import { isAxiosError } from 'axios'
import api from '@/lib/axios'
import { ApiError, toApiError } from '@/helpers/httpErrors'
import {
  pushConfigSchema,
  pushDeviceSchema,
  pushDevicesSchema,
  pushSubscriptionJsonSchema,
  type PushConfig,
  type PushDevice,
  type PushServerDevice,
} from '@/types/notificationSettings'

const BASE = '/notifications/push'

/**
 * `GET /notifications/push/config`. Sin claves en el servidor responde
 * `{ enabled: false, publicKey: null }`: no es un error y no se ofrece nada.
 * Un `enabled: true` sin clave pública se trata como desactivado.
 */
export async function getPushConfig(): Promise<PushConfig> {
  const { data } = await api.get<unknown>(`${BASE}/config`)
  const config = pushConfigSchema.parse(data)
  return config.enabled && config.publicKey ? config : { enabled: false, publicKey: null }
}

/** Mensaje fijo del 409 de traspaso: el equipo está registrado con otras claves (otra persona lo usó). */
export const PUSH_TRANSFER_CONFLICT_MESSAGE =
  'No se pudieron activar los avisos en este equipo. Desactívalos desde el navegador y vuelve a activarlos.'

/** `true` si el servidor rechazó el alta porque el equipo pertenece a otra suscripción (hay que volver a suscribir). */
export function isPushTransferConflict(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409 && error.message === PUSH_TRANSFER_CONFLICT_MESSAGE
}

/**
 * `POST /notifications/push/devices`: alta o actualización idempotente por endpoint. Si el equipo
 * era de otra persona, solo pasa a quien lo registra cuando las claves son las mismas; si no, 409
 * (ver `isPushTransferConflict`). Se manda SOLO lo que el servidor espera.
 */
export async function registerPushDevice(subscription: unknown): Promise<PushDevice> {
  const parsed = pushSubscriptionJsonSchema.safeParse(subscription)
  if (!parsed.success) {
    throw new ApiError('Este equipo no entregó los datos necesarios para recibir avisos.', null)
  }
  const { endpoint, expirationTime, keys } = parsed.data
  try {
    const { data } = await api.post<unknown>(`${BASE}/devices`, {
      endpoint,
      expirationTime: expirationTime ?? null,
      keys: { p256dh: keys.p256dh, auth: keys.auth },
    })
    return { ...pushDeviceSchema.parse(data), current: true }
  } catch (error) {
    throw toApiError(error, 'No pudimos activar los avisos en este equipo.', {
      409: 'No se pueden activar más avisos: quita un equipo que ya no uses e inténtalo de nuevo.',
    })
  }
}

/** `GET /notifications/push/devices`: los equipos de la persona. No dice cuál es este navegador. */
export async function listPushDevices(): Promise<PushServerDevice[]> {
  const { data } = await api.get<unknown>(`${BASE}/devices`)
  return pushDevicesSchema.parse(data)
}

/**
 * `POST /notifications/push/devices/current`: el equipo registrado de ESTE navegador. El endpoint va
 * en el cuerpo, nunca en la URL. `null` si ese endpoint no está registrado a nombre de la persona.
 */
export async function identifyCurrentPushDevice(endpoint: string): Promise<PushDevice | null> {
  try {
    const { data } = await api.post<unknown>(`${BASE}/devices/current`, { endpoint })
    return { ...pushDeviceSchema.parse(data), current: true }
  } catch (error) {
    if (isAxiosError(error) && error.response?.status === 404) return null
    throw toApiError(error, 'No pudimos revisar este equipo.')
  }
}

/**
 * `POST /notifications/push/devices/release`: baja SIN sesión, por prueba de posesión (el servidor
 * compara las claves). Responde 204 aunque el equipo no exista. Es para cuando la sesión venció.
 */
export async function releasePushDevice(subscription: unknown): Promise<void> {
  const parsed = pushSubscriptionJsonSchema.safeParse(subscription)
  if (!parsed.success) return
  const { endpoint, expirationTime, keys } = parsed.data
  await api.post(`${BASE}/devices/release`, {
    endpoint,
    expirationTime: expirationTime ?? null,
    keys: { p256dh: keys.p256dh, auth: keys.auth },
  })
}

/** `DELETE /notifications/push/devices/:id`. Un 404 (ya no estaba) se trata como éxito. */
export async function removePushDevice(id: string): Promise<void> {
  try {
    await api.delete(`${BASE}/devices/${encodeURIComponent(id)}`)
  } catch (error) {
    if (isAxiosError(error) && error.response?.status === 404) return
    throw toApiError(error, 'No pudimos quitar el equipo. Inténtalo de nuevo.')
  }
}

/** Códigos del servidor para el aviso de prueba que la pantalla explica con palabras. */
export const PUSH_TEST_UNREGISTERED = 410

/** `POST /notifications/push/devices/:id/test`. 410: el equipo ya no recibe avisos (queda dado de baja). */
export async function sendPushDeviceTest(id: string): Promise<void> {
  try {
    await api.post(`${BASE}/devices/${encodeURIComponent(id)}/test`)
  } catch (error) {
    throw toApiError(error, 'No pudimos enviar el aviso de prueba.', {
      404: 'Este equipo ya no está en tu lista.',
      409: 'Los avisos con Vigilia cerrada no están disponibles por ahora.',
      [PUSH_TEST_UNREGISTERED]: 'Este equipo ya no recibe avisos. Actívalos de nuevo para volver a recibirlos.',
      429: 'Enviaste varios avisos de prueba seguidos. Espera un momento e inténtalo de nuevo.',
      502: 'El servicio de avisos no respondió. Inténtalo de nuevo en un momento.',
    })
  }
}
