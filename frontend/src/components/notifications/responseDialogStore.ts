import { useSyncExternalStore } from 'react'

/**
 * Qué aviso que pide respuesta se muestra a pantalla completa (hoja en celular, diálogo en PC).
 * Lo abre el salto automático de un aviso nuevo o el "Ver" de una tarjeta; lo lee `ResponseDialogs`.
 * `held` guarda los avisos que no deben cerrarse solos (p. ej. "el portón no respondió").
 */
let openId: string | null = null
const held = new Set<string>()
const listeners = new Set<() => void>()

function emit(): void {
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const responseDialog = {
  open(id: string): void {
    if (openId === id) return
    openId = id
    emit()
  },
  close(): void {
    if (openId === null) return
    held.delete(openId)
    openId = null
    emit()
  },
  /** El aviso queda abierto hasta que la persona lo cierre ("Entendido"). */
  hold(id: string): void {
    held.add(id)
    emit()
  },
  isHeld(id: string): boolean {
    return held.has(id)
  },
  /** Para pruebas: vuelve al estado inicial. */
  reset(): void {
    openId = null
    held.clear()
    emit()
  },
}

export function useOpenResponseId(): string | null {
  return useSyncExternalStore(subscribe, () => openId, () => null)
}

export function useIsResponseHeld(id: string): boolean {
  return useSyncExternalStore(subscribe, () => held.has(id), () => false)
}

/**
 * ¿Está abierto el panel de avisos? Mientras lo está, un aviso nuevo no suma un aviso flotante y los
 * avisos flotantes de la app se corren a la izquierda del panel para no taparle la cabecera.
 */
let panelOpen = false
const panelListeners = new Set<() => void>()

function subscribePanel(listener: () => void): () => void {
  panelListeners.add(listener)
  return () => {
    panelListeners.delete(listener)
  }
}

export const notificationPanel = {
  setOpen(value: boolean): void {
    if (panelOpen === value) return
    panelOpen = value
    panelListeners.forEach((listener) => listener())
  },
  isOpen(): boolean {
    return panelOpen
  },
}

export function useIsNotificationPanelOpen(): boolean {
  return useSyncExternalStore(subscribePanel, () => panelOpen, () => false)
}
