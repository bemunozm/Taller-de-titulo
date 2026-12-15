import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Store = typeof import('./installPromptStore')

/** El módulo se registra en `window` al cargarse: cada prueba lo carga de nuevo, con un `window` limpio. */
async function loadStore(): Promise<Store> {
  vi.resetModules()
  return import('./installPromptStore')
}

function installEvent(outcome: 'accepted' | 'dismissed' = 'accepted') {
  const event = new Event('beforeinstallprompt', { cancelable: true }) as Event & {
    prompt: ReturnType<typeof vi.fn>
    userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
  }
  event.prompt = vi.fn(async () => undefined)
  event.userChoice = Promise.resolve({ outcome })
  return event
}

const added: Array<[string, EventListener]> = []
beforeEach(() => {
  const original = window.addEventListener.bind(window)
  vi.spyOn(window, 'addEventListener').mockImplementation(((type: string, listener: EventListener, options?: unknown) => {
    added.push([type, listener])
    original(type, listener, options as AddEventListenerOptions)
  }) as typeof window.addEventListener)
})

afterEach(() => {
  added.splice(0).forEach(([type, listener]) => window.removeEventListener(type, listener))
})

describe('installPromptStore', () => {
  it('guarda el evento de instalación (y evita la barra automática del navegador)', async () => {
    const store = await loadStore()
    const listener = vi.fn()
    store.subscribeInstallPrompt(listener)

    const event = installEvent()
    window.dispatchEvent(event)

    expect(event.defaultPrevented).toBe(true)
    expect(store.getInstallPromptSnapshot()).toEqual({ available: true, installed: false })
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('abre el diálogo del navegador y entrega lo que la persona eligió; el evento sirve una sola vez', async () => {
    const store = await loadStore()
    const event = installEvent('accepted')
    window.dispatchEvent(event)

    await expect(store.promptInstall()).resolves.toBe('accepted')
    expect(event.prompt).toHaveBeenCalledTimes(1)
    expect(store.getInstallPromptSnapshot().available).toBe(false)
    await expect(store.promptInstall()).resolves.toBe('unavailable')
  })

  it('si la persona lo rechaza, lo informa', async () => {
    const store = await loadStore()
    window.dispatchEvent(installEvent('dismissed'))

    await expect(store.promptInstall()).resolves.toBe('dismissed')
  })

  it('sin evento guardado no hay nada que abrir', async () => {
    const store = await loadStore()

    await expect(store.promptInstall()).resolves.toBe('unavailable')
  })

  it('un fallo al abrir el diálogo no rompe: queda como no disponible', async () => {
    const store = await loadStore()
    const event = installEvent()
    event.prompt.mockRejectedValue(new Error('ya usado'))
    window.dispatchEvent(event)

    await expect(store.promptInstall()).resolves.toBe('unavailable')
  })

  it('al instalarse (appinstalled) marca la app como instalada y retira el evento', async () => {
    const store = await loadStore()
    window.dispatchEvent(installEvent())

    window.dispatchEvent(new Event('appinstalled'))

    expect(store.getInstallPromptSnapshot()).toEqual({ available: false, installed: true })
  })

  it('un evento que no es de instalación se ignora, y quien deja de escuchar ya no recibe avisos', async () => {
    const store = await loadStore()
    const listener = vi.fn()
    const unsubscribe = store.subscribeInstallPrompt(listener)

    window.dispatchEvent(new Event('beforeinstallprompt'))
    expect(store.getInstallPromptSnapshot().available).toBe(false)

    unsubscribe()
    window.dispatchEvent(installEvent())
    expect(listener).not.toHaveBeenCalled()
  })
})
