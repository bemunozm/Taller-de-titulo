import {
  getPushConfig,
  identifyCurrentPushDevice,
  isPushTransferConflict,
  listPushDevices,
  registerPushDevice,
  releasePushDevice,
  removePushDevice,
} from '@/api/PushAPI'
import { ApiError } from '@/helpers/httpErrors'
import { sameApplicationServerKey, urlBase64ToUint8Array } from '@/helpers/pushKey'
import { getBrowserPermission, getCurrentSubscription, subscribeToPush } from '@/services/pushClient'
import type { PushDevice } from '@/types/notificationSettings'

/**
 * Qué pasa con "este equipo" cuando entra o sale una sesión. Se ejecuta aparte de los
 * componentes: el cierre de sesión no puede depender de que una pantalla esté montada.
 */

/** Espera máxima de la baja en el servidor al cerrar sesión: el cierre nunca se queda esperando la red. */
export const RELEASE_TIMEOUT_MS = 2500

const TRANSFER_FAILED_MESSAGE =
  'No pudimos activar los avisos en este equipo. Desactívalos en los ajustes del navegador y vuelve a activarlos.'

/** Los equipos de la persona, marcando cuál es el de ESTE navegador (el servidor ya no lo dice en la lista). */
export async function loadPushDevices(endpoint: string | null): Promise<PushDevice[]> {
  const [devices, current] = await Promise.all([
    listPushDevices(),
    endpoint ? identifyCurrentPushDevice(endpoint).catch(() => null) : Promise.resolve(null),
  ])
  return devices.map((device) => ({ ...device, current: current !== null && device.id === current.id }))
}

async function dropLocalSubscription(subscription: PushSubscription): Promise<void> {
  try {
    await subscription.unsubscribe()
  } catch {
    // El navegador la descartará; seguimos.
  }
}

/**
 * Registra esta suscripción en el servidor. Si el servidor responde que el equipo pertenece a otra
 * suscripción (409 de traspaso: otra persona lo usó), cancela la suscripción local, crea una nueva
 * con la clave del servidor y lo intenta UNA vez más; si persiste, un error claro.
 */
export async function registerThisDevice(subscription: PushSubscription, publicKey: string | null): Promise<PushDevice> {
  try {
    return await registerPushDevice(subscription.toJSON())
  } catch (error) {
    if (!isPushTransferConflict(error) || !publicKey) throw error
  }
  await dropLocalSubscription(subscription)
  try {
    const fresh = await subscribeToPush(publicKey)
    return await registerPushDevice(fresh.toJSON())
  } catch (error) {
    if (error instanceof ApiError && error.status === 409 && isPushTransferConflict(error)) {
      throw new ApiError(TRANSFER_FAILED_MESSAGE, 409)
    }
    throw error
  }
}

/**
 * Registra en el servidor la suscripción que este navegador YA tiene (sin pedir permiso ni
 * crear una nueva). Sirve para tres cosas, todas idempotentes por endpoint:
 * - mantener viva la actividad del equipo en cada apertura de la app;
 * - que el equipo pase a la persona nueva si entró otra cuenta en el mismo equipo;
 * - volver a registrar una suscripción que el navegador renovó.
 * Si el servidor cambió su clave pública, la suscripción local ya no sirve: se vuelve a suscribir.
 * `null` si no hay permiso, suscripción o el canal está apagado. Puede lanzar si el servidor la rechaza.
 */
export async function syncThisDevice(): Promise<PushDevice | null> {
  if (getBrowserPermission() !== 'granted') return null
  const subscription = await getCurrentSubscription()
  if (!subscription) return null
  const config = await getPushConfig()
  if (!config.enabled || !config.publicKey) return null

  let target = subscription
  const serverKey = urlBase64ToUint8Array(config.publicKey)
  if (!sameApplicationServerKey(subscription.options.applicationServerKey, serverKey)) {
    target = await subscribeToPush(config.publicKey)
  }
  return registerThisDevice(target, config.publicKey)
}

/**
 * Cierre de sesión: da de baja este equipo en el servidor (mientras la sesión aún vale) y
 * cancela la suscripción local, para que la próxima persona que use este equipo no reciba los
 * avisos de la anterior. Best-effort: nunca lanza y nunca demora más de `timeoutMs`; si el
 * servidor no responde, igual se cancela la suscripción local (el servicio de avisos la
 * descarta y el servidor la limpia al intentar enviarle).
 */
export async function releaseThisDevice(timeoutMs: number = RELEASE_TIMEOUT_MS): Promise<void> {
  const subscription = await getCurrentSubscription()
  if (!subscription) return

  const removeOnServer = (async () => {
    try {
      const current = await identifyCurrentPushDevice(subscription.endpoint)
      if (current) await removePushDevice(current.id)
    } catch {
      // Sin red o sesión ya vencida: se sigue con la baja local.
    }
  })()

  await raceWithDeadline(removeOnServer, timeoutMs)
  await dropLocalSubscription(subscription)
}

/**
 * La sesión venció o la revocaron: no se puede llamar a nada con sesión. Se da de baja el equipo por
 * prueba de posesión (sin sesión) y se cancela la suscripción local. Best-effort: nunca lanza ni
 * demora más de `timeoutMs`; aunque el servidor no responda (red, 429), la suscripción local se suelta.
 */
export async function releaseDeviceAfterSessionEnded(timeoutMs: number = RELEASE_TIMEOUT_MS): Promise<void> {
  try {
    const subscription = await getCurrentSubscription()
    if (!subscription) return
    const releaseOnServer = releasePushDevice(subscription.toJSON()).catch(() => undefined)
    await raceWithDeadline(releaseOnServer, timeoutMs)
    await dropLocalSubscription(subscription)
  } catch {
    // Nunca estorba al cierre de la sesión.
  }
}

async function raceWithDeadline(work: Promise<void>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms)
  })
  await Promise.race([work, deadline])
  clearTimeout(timer)
}
