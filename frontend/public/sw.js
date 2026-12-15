/*
 * Service worker de Vigilia (alcance "/"). Escrito a mano, sin dependencias.
 *
 * Para qué sirve: SOLO para recibir avisos con Vigilia cerrada (Web Push) y abrir
 * la app al tocarlos. No guarda nada en caché ni intercepta peticiones: no hay
 * manejador `fetch`. La app usa sesión por cookies y WebSocket, y ya tiene su
 * propio aviso de versión nueva (`AppUpdateNotice` + `/version.json`); un caché
 * de la app chocaría con eso. Por la misma razón `skipWaiting` y `clients.claim`
 * son seguros: una versión nueva de este archivo no puede servir archivos viejos.
 *
 * El kiosko (/digital-concierge) tiene su propio service worker (kiosk-sw.js,
 * alcance más específico). Esta app no se registra desde el kiosko y, si una
 * ventana del kiosko está abierta, un aviso nunca la usa.
 *
 * Reglas que cumple el manejador `push` (iOS revoca el permiso si se rompen):
 * - SIEMPRE muestra una notificación visible, incluso si el mensaje viene vacío,
 *   es ilegible o ya venció. Nunca hay un aviso silencioso.
 * - Un aviso que ya venció (`expiresAt`) NO se omite: se muestra con un texto
 *   discreto que dice que venció, sin sonido, para no mostrar un llamado viejo
 *   como si siguiera vigente.
 *
 * El texto del aviso es genérico (el servidor no manda patentes, RUT ni
 * unidades): se ve en la pantalla bloqueada. Excepción acordada: el aviso de una
 * visita que espera respuesta (`intercom.call`) trae el nombre que dio la visita
 * y si viene en vehículo, para decidir rápido.
 *
 * `intercom.call` (una visita espera aprobación) es el aviso más prioritario:
 * queda visible hasta que la persona lo toque o lo descarte (`requireInteraction`),
 * vuelve a sonar y vibrar con cada reenvío de la misma solicitud sin apilarse
 * (`tag` por solicitud + `renotify`), vibra con un patrón largo y ofrece la acción
 * "Ver y decidir", que abre la tarjeta de la solicitud. Aprobar o rechazar se hace
 * SIEMPRE dentro de la app (no hay acción de abrir sin sesión visible). En
 * iPhone (PWA instalada, iOS 16.4+) `requireInteraction`, `vibrate` y `actions`
 * no se aplican: se ve como un aviso normal.
 *
 * Para publicar un cambio, subir SW_VERSION (el navegador compara el archivo byte a byte).
 */
'use strict'

const SW_VERSION = '1.1.0'

const KIOSK_PATH = '/digital-concierge'
const NOTIFICATIONS_PATH = '/notifications'
const DEFAULT_URL = NOTIFICATIONS_PATH
const DEFAULT_TITLE = 'Vigilia'
const DEFAULT_BODY = 'Abre Vigilia para ver qué pasó.'
const EXPIRED_TITLE = 'Aviso vencido'
const EXPIRED_BODY = 'La espera de este aviso ya terminó. Abre Vigilia para ver qué pasó.'
const ICON = '/icons/pwa-192.png'
const BADGE = '/icons/badge-96.png'
const MAX_TITLE = 120
const MAX_BODY = 240
const MAX_TAG = 120
const MAX_PATH = 512
const MAX_ID = 64
/** Aviso de una visita que espera aprobación (el más prioritario). */
const CALL_EVENT_KEY = 'intercom.call'
/** Patrón de vibración del llamado: largo y fácil de distinguir (ms vibra / pausa / vibra...). */
const CALL_VIBRATE = [400, 150, 400, 150, 800]
const CALL_ACTIONS = [{ action: 'open', title: 'Ver y decidir' }]
/** Cuánto espera la respuesta de la página abierta antes de recargarla con `navigate`. */
const NAVIGATE_ACK_TIMEOUT_MS = 600

const NAVIGATE_MESSAGE = 'vigilia:navigate'
const SUBSCRIPTION_CHANGED_MESSAGE = 'vigilia:push-subscription-changed'
const GET_VERSION_MESSAGE = 'vigilia:get-version'
const VERSION_MESSAGE = 'vigilia:version'

function isRecord(value) {
  return typeof value === 'object' && value !== null
}

function cleanText(value, max) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed.slice(0, max)
}

/** Lee el JSON del aviso; si no hay datos o no es JSON, devuelve `{}` (igual se muestra un aviso). */
function readPayload(event) {
  try {
    if (!event.data) return {}
    const parsed = event.data.json()
    return isRecord(parsed) ? parsed : {}
  } catch (error) {
    return {}
  }
}

function isKioskPath(pathname) {
  return pathname === KIOSK_PATH || pathname.indexOf(KIOSK_PATH + '/') === 0
}

/** Solo rutas internas de la app (nunca otro origen ni el kiosko); si no, la bandeja de avisos. */
function safeTargetPath(raw) {
  if (typeof raw !== 'string') return DEFAULT_URL
  const value = raw.trim()
  if (value === '' || value.length > MAX_PATH) return DEFAULT_URL
  if (value.charAt(0) !== '/' || value.charAt(1) === '/' || value.charAt(1) === '\\') return DEFAULT_URL
  try {
    const resolved = new URL(value, self.location.origin)
    if (resolved.origin !== self.location.origin || isKioskPath(resolved.pathname)) return DEFAULT_URL
    return resolved.pathname + resolved.search + resolved.hash
  } catch (error) {
    return DEFAULT_URL
  }
}

/**
 * Adónde lleva el aviso: a su tarjeta en la bandeja (/notifications?item=ID), donde se
 * puede responder con la cuenta regresiva a la vista. Si el aviso no tiene fila (la persona
 * apagó "Dentro de Vigilia" para ese evento y notificationId es null), a la ruta propia
 * del evento, o a la bandeja.
 */
function resolveTarget(payload) {
  const id = cleanText(payload.notificationId, MAX_ID)
  if (id) return NOTIFICATIONS_PATH + '?item=' + encodeURIComponent(id)
  return safeTargetPath(payload.url)
}

function isExpired(expiresAt, now) {
  if (typeof expiresAt !== 'string') return false
  const time = Date.parse(expiresAt)
  return Number.isFinite(time) && time <= now
}

function buildNotification(payload, now) {
  const expired = isExpired(payload.expiresAt, now)
  const tag = cleanText(payload.tag, MAX_TAG)
  const urgent = payload.urgency === 'needs-response'
  const call = payload.eventKey === CALL_EVENT_KEY
  const sentAt = typeof payload.sentAt === 'string' ? Date.parse(payload.sentAt) : NaN

  const title = expired ? EXPIRED_TITLE : cleanText(payload.title, MAX_TITLE) || DEFAULT_TITLE
  const options = {
    body: expired ? EXPIRED_BODY : cleanText(payload.body, MAX_BODY) || DEFAULT_BODY,
    icon: ICON,
    badge: BADGE,
    lang: 'es-CL',
    data: {
      url: resolveTarget(payload),
      notificationId: typeof payload.notificationId === 'string' ? payload.notificationId : null,
      eventKey: typeof payload.eventKey === 'string' ? payload.eventKey : null,
      expiresAt: typeof payload.expiresAt === 'string' ? payload.expiresAt : null,
      expired,
    },
  }
  if (Number.isFinite(sentAt)) options.timestamp = sentAt
  // Con la misma etiqueta un aviso reemplaza al anterior del mismo hecho (y vuelve a sonar).
  if (tag) {
    options.tag = tag
    options.renotify = !expired
  }
  if (expired) {
    options.silent = true
  } else if (call) {
    options.requireInteraction = true
    options.silent = false
    options.vibrate = CALL_VIBRATE
    options.actions = CALL_ACTIONS
  } else if (urgent) {
    options.requireInteraction = true
    options.vibrate = [200, 100, 200]
  }
  return { title, options }
}

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting())
})

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim())
})

self.addEventListener('push', (event) => {
  const { title, options } = buildNotification(readPayload(event), Date.now())
  event.waitUntil(self.registration.showNotification(title, options))
})

function isAppWindow(client) {
  try {
    const url = new URL(client.url)
    return url.origin === self.location.origin && !isKioskPath(url.pathname)
  } catch (error) {
    return false
  }
}

function pickWindow(windows) {
  return (
    windows.find((client) => client.focused) ||
    windows.find((client) => client.visibilityState === 'visible') ||
    windows[0] ||
    null
  )
}

/** Pide a la app abierta que navegue por su router (sin recargar); `false` si no contesta. */
function askToNavigate(client, path) {
  return new Promise((resolve) => {
    let settled = false
    let timer = null
    const channel = new MessageChannel()
    const finish = (handled) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      channel.port1.close()
      resolve(handled)
    }
    timer = setTimeout(() => finish(false), NAVIGATE_ACK_TIMEOUT_MS)
    channel.port1.onmessage = () => finish(true)
    try {
      client.postMessage({ type: NAVIGATE_MESSAGE, path: path }, [channel.port2])
    } catch (error) {
      finish(false)
    }
  })
}

async function openTarget(path) {
  const windows = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).filter(isAppWindow)
  const client = pickWindow(windows)
  if (!client) {
    await self.clients.openWindow(path)
    return
  }
  try {
    await client.focus()
  } catch (error) {
    // Algunas plataformas no dejan enfocar; igual se intenta llevar la app a la ruta.
  }
  if (await askToNavigate(client, path)) return
  try {
    await client.navigate(path)
  } catch (error) {
    await self.clients.openWindow(path)
  }
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const data = isRecord(event.notification.data) ? event.notification.data : {}
  event.waitUntil(openTarget(safeTargetPath(data.url)))
})

async function notifyOpenWindows(message) {
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  windows.filter(isAppWindow).forEach((client) => client.postMessage(message))
}

/** El navegador cambió o venció la suscripción: se renueva y se avisa a la app para que registre el equipo. */
async function renewSubscription(event) {
  let renewed = Boolean(event.newSubscription)
  if (!renewed) {
    const previous = event.oldSubscription && event.oldSubscription.options
    const key = previous ? previous.applicationServerKey : null
    if (key) {
      try {
        await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
        renewed = true
      } catch (error) {
        renewed = false
      }
    }
  }
  await notifyOpenWindows({ type: SUBSCRIPTION_CHANGED_MESSAGE, renewed: renewed })
}

self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(renewSubscription(event))
})

self.addEventListener('message', (event) => {
  const data = event.data
  if (!isRecord(data) || data.type !== GET_VERSION_MESSAGE) return
  // Responde por el canal que mandó la página; sin canal, directo a quien preguntó.
  const reply = event.ports && event.ports[0] ? event.ports[0] : event.source
  if (reply) reply.postMessage({ type: VERSION_MESSAGE, version: SW_VERSION })
})
