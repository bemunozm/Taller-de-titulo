/**
 * El navegador (Chrome, Edge, Samsung Internet) dispara `beforeinstallprompt` una sola vez y
 * muy pronto: si nadie lo escucha en ese momento, se pierde. Este módulo se carga con la app y
 * guarda el evento hasta que una pantalla quiera ofrecer "Instalar Vigilia".
 * Safari de iPhone no tiene este evento: allí se guía a mano (ver `IosInstallGuide`).
 */

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform?: string }>
}

export type InstallOutcome = 'accepted' | 'dismissed' | 'unavailable'

export interface InstallPromptSnapshot {
  /** Hay un evento guardado: se puede abrir el diálogo de instalación del navegador. */
  available: boolean
  /** El navegador avisó que Vigilia se instaló (en esta sesión). */
  installed: boolean
}

let deferredPrompt: BeforeInstallPromptEvent | null = null
let snapshot: InstallPromptSnapshot = { available: false, installed: false }
const listeners = new Set<() => void>()

function publish(next: InstallPromptSnapshot): void {
  snapshot = next
  listeners.forEach((listener) => listener())
}

function isInstallPromptEvent(event: Event): event is BeforeInstallPromptEvent {
  return typeof (event as Partial<BeforeInstallPromptEvent>).prompt === 'function'
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (event) => {
    if (!isInstallPromptEvent(event)) return
    // Sin esto Chrome mostraría su propia barra de instalación en el momento que él elija.
    event.preventDefault()
    deferredPrompt = event
    publish({ ...snapshot, available: true })
  })
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null
    publish({ available: false, installed: true })
  })
}

export function subscribeInstallPrompt(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getInstallPromptSnapshot(): InstallPromptSnapshot {
  return snapshot
}

/** Abre el diálogo de instalación del navegador. El evento solo sirve una vez. */
export async function promptInstall(): Promise<InstallOutcome> {
  const event = deferredPrompt
  if (!event) return 'unavailable'
  deferredPrompt = null
  publish({ ...snapshot, available: false })
  try {
    await event.prompt()
    const choice = await event.userChoice
    return choice.outcome
  } catch {
    return 'unavailable'
  }
}
