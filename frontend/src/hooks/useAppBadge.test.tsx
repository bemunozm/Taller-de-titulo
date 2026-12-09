import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppBadge } from './useAppBadge'

const auth = vi.hoisted(() => ({ user: { id: 'user-1' } as { id: string } | undefined }))
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: auth.user }) }))

const summary = vi.hoisted(() => ({ value: { unread: 3, isLoading: false, isError: false } }))
vi.mock('@/hooks/useNotifications', () => ({ useNotificationSummary: () => summary.value }))

let setAppBadge: ReturnType<typeof vi.fn>
let clearAppBadge: ReturnType<typeof vi.fn>
let standalone: boolean

beforeEach(() => {
  auth.user = { id: 'user-1' }
  summary.value = { unread: 3, isLoading: false, isError: false }
  standalone = true
  setAppBadge = vi.fn(async () => undefined)
  clearAppBadge = vi.fn(async () => undefined)
  Object.defineProperty(navigator, 'setAppBadge', { configurable: true, value: setAppBadge })
  Object.defineProperty(navigator, 'clearAppBadge', { configurable: true, value: clearAppBadge })
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: standalone && query === '(display-mode: standalone)' }))
})

afterEach(() => {
  Reflect.deleteProperty(navigator, 'setAppBadge')
  Reflect.deleteProperty(navigator, 'clearAppBadge')
  vi.unstubAllGlobals()
})

describe('useAppBadge', () => {
  it('pone en el icono de la app instalada el número de avisos sin leer', async () => {
    renderHook(() => useAppBadge())

    await waitFor(() => expect(setAppBadge).toHaveBeenCalledWith(3))
  })

  it('sin avisos sin leer, quita la insignia', async () => {
    summary.value = { unread: 0, isLoading: false, isError: false }

    renderHook(() => useAppBadge())

    await waitFor(() => expect(clearAppBadge).toHaveBeenCalled())
    expect(setAppBadge).not.toHaveBeenCalled()
  })

  it('no toca el icono mientras los contadores cargan o fallaron (no inventa un 0)', () => {
    summary.value = { unread: 0, isLoading: true, isError: false }
    const { rerender } = renderHook(() => useAppBadge())
    summary.value = { unread: 0, isLoading: false, isError: true }
    rerender()

    expect(setAppBadge).not.toHaveBeenCalled()
    expect(clearAppBadge).not.toHaveBeenCalled()
  })

  it('en una pestaña normal (no instalada) no hace nada', () => {
    standalone = false

    renderHook(() => useAppBadge())

    expect(setAppBadge).not.toHaveBeenCalled()
  })

  it('donde no existe la Badging API no rompe nada', () => {
    Reflect.deleteProperty(navigator, 'setAppBadge')

    expect(() => renderHook(() => useAppBadge())).not.toThrow()
  })

  it('si el sistema niega la insignia (rechaza la promesa) no lanza', async () => {
    setAppBadge.mockRejectedValue(new Error('NotAllowedError'))

    expect(() => renderHook(() => useAppBadge())).not.toThrow()
    await waitFor(() => expect(setAppBadge).toHaveBeenCalled())
  })

  it('sin sesión (cerró sesión) limpia el número de la persona anterior', async () => {
    auth.user = undefined

    renderHook(() => useAppBadge())

    await waitFor(() => expect(clearAppBadge).toHaveBeenCalled())
    expect(setAppBadge).not.toHaveBeenCalled()
  })
})
