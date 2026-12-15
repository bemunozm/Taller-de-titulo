/**
 * Qué puede hacer este equipo con los avisos con Vigilia cerrada. Funciones puras sobre un
 * "entorno" leído una sola vez, para probar cada rama sin navegador.
 *
 * Reglas de la plataforma:
 * - iPhone/iPad: solo con Vigilia agregada a la pantalla de inicio (iOS 16.4 o más nuevo).
 *   En una pestaña de Safari no existe `PushManager`: lo único que se puede hacer es guiar
 *   la instalación.
 * - Android y computador: hace falta service worker, `PushManager` y `Notification` en un
 *   contexto seguro (HTTPS o localhost).
 */

export type PushPlatform = 'ios' | 'android' | 'desktop' | 'other'

export interface PlatformEnv {
  userAgent: string
  platform: string
  maxTouchPoints: number
  standalone: boolean
  hasServiceWorker: boolean
  hasPushManager: boolean
  hasNotification: boolean
  isSecureContext: boolean
}

export type PushSupportReason = 'ios-needs-install' | 'ios-too-old' | 'no-browser-support' | 'insecure-context'

export type PushSupport =
  | { status: 'supported'; platform: PushPlatform; standalone: boolean }
  | { status: 'ios-install'; platform: 'ios'; standalone: false }
  | { status: 'unsupported'; platform: PushPlatform; standalone: boolean; reason: PushSupportReason }

const IOS_MARKERS = ['iphone', 'ipad', 'ipod']
const DESKTOP_MARKERS = ['windows', 'macintosh', 'x11', 'linux', 'cros']

export function detectPlatform(env: Pick<PlatformEnv, 'userAgent' | 'platform' | 'maxTouchPoints'>): PushPlatform {
  const agent = env.userAgent.toLowerCase()
  if (IOS_MARKERS.some((marker) => agent.includes(marker))) return 'ios'
  // iPadOS 13+ se presenta como un Mac: se distingue por la pantalla táctil.
  if (env.platform === 'MacIntel' && env.maxTouchPoints > 1) return 'ios'
  if (agent.includes('android')) return 'android'
  if (DESKTOP_MARKERS.some((marker) => agent.includes(marker))) return 'desktop'
  return 'other'
}

export function assessPushSupport(env: PlatformEnv): PushSupport {
  const platform = detectPlatform(env)

  if (platform === 'ios') {
    if (!env.standalone) return { status: 'ios-install', platform, standalone: false }
    if (!env.hasPushManager || !env.hasServiceWorker || !env.hasNotification) {
      return { status: 'unsupported', platform, standalone: true, reason: 'ios-too-old' }
    }
    return { status: 'supported', platform, standalone: true }
  }

  if (!env.isSecureContext) {
    return { status: 'unsupported', platform, standalone: env.standalone, reason: 'insecure-context' }
  }
  if (!env.hasServiceWorker || !env.hasPushManager || !env.hasNotification) {
    return { status: 'unsupported', platform, standalone: env.standalone, reason: 'no-browser-support' }
  }
  return { status: 'supported', platform, standalone: env.standalone }
}

interface NavigatorWithStandalone extends Navigator {
  /** Solo Safari de iPhone/iPad: `true` cuando la app se abrió desde la pantalla de inicio. */
  standalone?: boolean
}

/** Vigilia abierta como app (instalada), no como pestaña del navegador. */
export function isRunningStandalone(): boolean {
  if (typeof window === 'undefined') return false
  const nav = window.navigator as NavigatorWithStandalone
  if (nav.standalone === true) return true
  return typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches
}

export function readPlatformEnv(): PlatformEnv {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return {
      userAgent: '',
      platform: '',
      maxTouchPoints: 0,
      standalone: false,
      hasServiceWorker: false,
      hasPushManager: false,
      hasNotification: false,
      isSecureContext: false,
    }
  }
  return {
    userAgent: navigator.userAgent,
    platform: navigator.platform,
    maxTouchPoints: navigator.maxTouchPoints ?? 0,
    standalone: isRunningStandalone(),
    hasServiceWorker: 'serviceWorker' in navigator,
    hasPushManager: 'PushManager' in window,
    hasNotification: 'Notification' in window,
    isSecureContext: window.isSecureContext,
  }
}
