import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { ThemeProvider } from '@/components/ThemeProvider'
import { THEME_STORAGE_KEY } from '@/helpers/theme'
import { useKioskDocumentMode } from '@/hooks/kiosk/useKioskDocumentMode'
import { useTheme } from './useTheme'

interface FakeMediaQuery {
  setMatches: (matches: boolean) => void
}

/** matchMedia controlable: permite simular que el dispositivo cambie de tema. */
function stubSystemTheme(initialDark: boolean): FakeMediaQuery {
  let matches = initialDark
  const listeners = new Set<(event: MediaQueryListEvent) => void>()

  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      get matches() {
        return matches
      },
      media: query,
      addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => listeners.add(listener),
      removeEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) =>
        listeners.delete(listener),
    })),
  )

  return {
    setMatches: (next) => {
      matches = next
      listeners.forEach((listener) => listener({ matches: next } as MediaQueryListEvent))
    },
  }
}

function wrapper({ children }: { children: ReactNode }) {
  return <ThemeProvider>{children}</ThemeProvider>
}

function themeColor(): string | null {
  return document.querySelector('meta[name="theme-color"]')?.getAttribute('content') ?? null
}

describe('useTheme', () => {
  beforeEach(() => {
    window.localStorage.clear()
    document.head.insertAdjacentHTML('beforeend', '<meta name="theme-color" content="#F4F7FA">')
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    document.querySelector('meta[name="theme-color"]')?.remove()
    document.documentElement.className = ''
    document.documentElement.style.colorScheme = ''
  })

  it('usa "system" por defecto y sigue al dispositivo', () => {
    stubSystemTheme(true)
    const { result } = renderHook(() => useTheme(), { wrapper })

    expect(result.current.preference).toBe('system')
    expect(result.current.resolvedTheme).toBe('dark')
    expect(document.documentElement).toHaveClass('dark')
    expect(document.documentElement.style.colorScheme).toBe('dark')
    expect(themeColor()).toBe('#07121E')
  })

  it('en modo sistema reacciona cuando el dispositivo cambia de tema', () => {
    const system = stubSystemTheme(false)
    const { result } = renderHook(() => useTheme(), { wrapper })
    expect(result.current.resolvedTheme).toBe('light')
    expect(document.documentElement).not.toHaveClass('dark')

    act(() => system.setMatches(true))

    expect(result.current.resolvedTheme).toBe('dark')
    expect(document.documentElement).toHaveClass('dark')

    act(() => system.setMatches(false))

    expect(result.current.resolvedTheme).toBe('light')
    expect(document.documentElement).not.toHaveClass('dark')
    expect(themeColor()).toBe('#F4F7FA')
  })

  it('persiste la preferencia y la recupera al volver a montar', () => {
    stubSystemTheme(false)
    const first = renderHook(() => useTheme(), { wrapper })

    act(() => first.result.current.setPreference('dark'))

    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')
    expect(first.result.current.resolvedTheme).toBe('dark')
    expect(document.documentElement).toHaveClass('dark')
    first.unmount()

    const second = renderHook(() => useTheme(), { wrapper })
    expect(second.result.current.preference).toBe('dark')
    expect(second.result.current.resolvedTheme).toBe('dark')
  })

  it('una preferencia explícita ignora al dispositivo', () => {
    const system = stubSystemTheme(true)
    window.localStorage.setItem(THEME_STORAGE_KEY, 'light')
    const { result } = renderHook(() => useTheme(), { wrapper })

    expect(result.current.resolvedTheme).toBe('light')
    expect(document.documentElement).not.toHaveClass('dark')

    act(() => system.setMatches(false))
    act(() => system.setMatches(true))

    expect(result.current.resolvedTheme).toBe('light')
  })

  it('ignora valores inválidos en localStorage', () => {
    stubSystemTheme(false)
    window.localStorage.setItem(THEME_STORAGE_KEY, 'azul')
    const { result } = renderHook(() => useTheme(), { wrapper })

    expect(result.current.preference).toBe('system')
  })

  it('falla con un mensaje claro fuera del ThemeProvider', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)

    expect(() => renderHook(() => useTheme())).toThrow('ThemeProvider')
  })

  describe('convivencia con el kiosko', () => {
    it('el kiosko gana mientras está montado y el tema se restaura al salir', async () => {
      stubSystemTheme(false)
      const theme = renderHook(() => useTheme(), { wrapper })
      expect(document.documentElement.style.colorScheme).toBe('light')

      const kiosk = renderHook(() => useKioskDocumentMode())
      expect(document.documentElement).toHaveClass('kiosk-dark')
      expect(document.documentElement.style.colorScheme).toBe('dark')
      expect(themeColor()).toBe('#000000')

      // Cambiar la preferencia en pleno kiosko no le toca color-scheme ni theme-color.
      act(() => theme.result.current.setPreference('light'))
      await act(async () => {
        await Promise.resolve()
      })
      expect(document.documentElement.style.colorScheme).toBe('dark')
      expect(themeColor()).toBe('#000000')

      kiosk.unmount()

      await waitFor(() => {
        expect(document.documentElement).not.toHaveClass('kiosk-dark')
        expect(document.documentElement.style.colorScheme).toBe('light')
        expect(themeColor()).toBe('#F4F7FA')
      })
    })

    it('no quita kiosk-dark al resolver el tema', () => {
      stubSystemTheme(false)
      const kiosk = renderHook(() => useKioskDocumentMode())
      const theme = renderHook(() => useTheme(), { wrapper })

      act(() => theme.result.current.setPreference('light'))

      expect(document.documentElement).toHaveClass('kiosk-dark')
      kiosk.unmount()
    })
  })
})
