import { isKioskRoute } from '@/helpers/kiosk'
import { sameApplicationServerKey, urlBase64ToUint8Array } from '@/helpers/pushKey'

/**
 * Acceso del navegador a los avisos con Vigilia cerrada (service worker + suscripción).
 * Todo lo que toca APIs del navegador vive aquí; los componentes y hooks solo llaman a
 * estas funciones, así se prueban con un navegador simulado.
 */

export const APP_SERVICE_WORKER_URL = '/sw.js'
/** Mensajes entre el service worker (`public/sw.js`) y la app. Los mismos textos están en sw.js. */
export const NAVIGATE_MESSAGE = 'vigilia:navigate'
export const SUBSCRIPTION_CHANGED_MESSAGE = 'vigilia:push-subscription-changed'
export const GET_VERSION_MESSAGE = 'vigilia:get-version'
export const VERSION_MESSAGE = 'vigilia:version'

/** Espera máxima a que el service worker quede activo antes de rendirse. */
const READY_TIMEOUT_MS = 10_000

export type BrowserPermission = NotificationPermission | 'unsupported'

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error instanceof Error ? error : new Error(String(error)))
      },
    )
  })
}

export function canUseServiceWorker(): boolean {
  return typeof navigator !== 'undefined' && 'serviceWorker' in navigator && window.isSecureContext
}

export function getBrowserPermission(): BrowserPermission {
  return typeof window !== 'undefined' && 'Notification' in window ? window.Notification.permission : 'unsupported'
}

/**
 * Registra `/sw.js` con alcance `/`. Solo en un contexto seguro (HTTPS o localhost) y nunca
 * desde las rutas del kiosko, que tiene su propio service worker. Un fallo de registro no
 * debe romper la app: devuelve `null`.
 */
export async function registerAppServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!canUseServiceWorker() || isKioskRoute(window.location.pathname)) return null
  try {
    return await navigator.serviceWorker.register(APP_SERVICE_WORKER_URL, { scope: '/', updateViaCache: 'none' })
  } catch {
    return null
  }
}

/** La registración de la app, ya activa. Lanza si no se puede (sin soporte, sin HTTPS o demora excesiva). */
export async function getPushRegistration(): Promise<ServiceWorkerRegistration> {
  const registered = await registerAppServiceWorker()
  if (!registered) throw new Error('Este equipo no puede recibir avisos con Vigilia cerrada.')
  return withTimeout(navigator.serviceWorker.ready, READY_TIMEOUT_MS, 'Los avisos tardaron demasiado en prepararse.')
}

/** La suscripción de este navegador, o `null` si no hay (nunca lanza ni espera para siempre). */
export async function getCurrentSubscription(): Promise<PushSubscription | null> {
  if (!canUseServiceWorker()) return null
  try {
    const registration = await navigator.serviceWorker.getRegistration('/')
    return registration ? await registration.pushManager.getSubscription() : null
  } catch {
    return null
  }
}

/**
 * Suscribe este navegador con la clave pública del servidor. Si ya había una suscripción con otra
 * clave (el servidor cambió sus claves), la reemplaza: con la clave vieja el servidor no podría
 * enviarle avisos. Llamarla dentro del gesto de la persona (iOS lo exige).
 */
export async function subscribeToPush(publicKey: string): Promise<PushSubscription> {
  const key = urlBase64ToUint8Array(publicKey)
  const registration = await getPushRegistration()
  const existing = await registration.pushManager.getSubscription()
  if (existing) {
    if (sameApplicationServerKey(existing.options.applicationServerKey, key)) return existing
    await existing.unsubscribe()
  }
  try {
    return await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
  } catch {
    // El navegador responde en inglés y con términos técnicos ("Registration failed - permission denied").
    throw new Error('Este navegador no pudo activar los avisos. Prueba en otra ventana (no privada) o con otro navegador.')
  }
}

/** Cancela la suscripción local. `true` si había una que se canceló. Nunca lanza. */
export async function unsubscribeFromPush(): Promise<boolean> {
  const subscription = await getCurrentSubscription()
  if (!subscription) return false
  try {
    return await subscription.unsubscribe()
  } catch {
    return false
  }
}

/** Versión del service worker activo (para revisar qué está corriendo). `null` si no responde. */
export async function getServiceWorkerVersion(): Promise<string | null> {
  if (!canUseServiceWorker()) return null
  try {
    const registration = await navigator.serviceWorker.getRegistration('/')
    const worker = registration?.active
    if (!worker) return null
    return await withTimeout(
      new Promise<string>((resolve, reject) => {
        const channel = new MessageChannel()
        channel.port1.onmessage = (event: MessageEvent<unknown>) => {
          const data = event.data
          if (typeof data === 'object' && data !== null && (data as { type?: unknown }).type === VERSION_MESSAGE) {
            const version = (data as { version?: unknown }).version
            if (typeof version === 'string') resolve(version)
            else reject(new Error('Respuesta inválida'))
          }
        }
        worker.postMessage({ type: GET_VERSION_MESSAGE }, [channel.port2])
      }),
      2000,
      'Sin respuesta',
    )
  } catch {
    return null
  }
}

/** Datos que `sw.js` guarda en cada aviso del sistema (`notification.data`). */
export interface SystemNotificationData {
  notificationId: string | null
  eventKey: string | null
  expiresAt: string | null
}

function readSystemNotificationData(raw: unknown): SystemNotificationData {
  const data = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
  const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null)
  return { notificationId: text(data.notificationId), eventKey: text(data.eventKey), expiresAt: text(data.expiresAt) }
}

/**
 * Cierra los avisos del sistema (los que muestra el teléfono o el escritorio con Vigilia cerrada) que
 * cumplen `shouldClose`. Solo los de ESTE equipo: un aviso en otro equipo se cierra cuando ahí se abre
 * Vigilia. Devuelve cuántos cerró; nunca lanza (sin soporte o sin permiso, no hace nada).
 */
export async function closeSystemNotifications(shouldClose: (data: SystemNotificationData) => boolean): Promise<number> {
  if (!canUseServiceWorker()) return 0
  try {
    const registration = await navigator.serviceWorker.getRegistration('/')
    if (!registration || typeof registration.getNotifications !== 'function') return 0
    const shown = await registration.getNotifications()
    let closed = 0
    for (const notification of shown) {
      if (shouldClose(readSystemNotificationData(notification.data))) {
        notification.close()
        closed += 1
      }
    }
    return closed
  } catch {
    return 0
  }
}
