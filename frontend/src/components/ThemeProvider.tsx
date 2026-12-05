import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { ThemeContext, type ThemeContextValue } from '@/hooks/useTheme'
import {
  DARK_MEDIA_QUERY,
  THEME_STORAGE_KEY,
  applyThemeToDocument,
  isThemePreference,
  readStoredPreference,
  resolveTheme,
  storePreference,
  systemPrefersDark,
  type ThemePreference,
} from '@/helpers/theme'

interface ThemeProviderProps {
  children: ReactNode
}

export function ThemeProvider({ children }: ThemeProviderProps) {
  const [preference, setPreferenceState] = useState<ThemePreference>(readStoredPreference)
  const [systemDark, setSystemDark] = useState<boolean>(systemPrefersDark)

  const resolvedTheme = resolveTheme(preference, systemDark)

  // Solo en modo "sistema" importa lo que haga el dispositivo.
  useEffect(() => {
    if (preference !== 'system' || typeof window.matchMedia !== 'function') {
      return
    }
    const query = window.matchMedia(DARK_MEDIA_QUERY)
    const onChange = (event: MediaQueryListEvent) => setSystemDark(event.matches)
    setSystemDark(query.matches)
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [preference])

  // Otra pestaña cambió la preferencia.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === THEME_STORAGE_KEY) {
        setPreferenceState(isThemePreference(event.newValue) ? event.newValue : 'system')
      }
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  // Refleja el tema en <html>. El observador reaplica cuando el kiosko suelta
  // `kiosk-dark` al desmontarse, para que `color-scheme` y `theme-color`
  // vuelvan al tema de la persona aunque ella lo cambiara mientras tanto.
  useEffect(() => {
    applyThemeToDocument(resolvedTheme)
    const observer = new MutationObserver(() => applyThemeToDocument(resolvedTheme))
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
    return () => observer.disconnect()
  }, [resolvedTheme])

  const setPreference = useCallback((next: ThemePreference) => {
    storePreference(next)
    setPreferenceState(next)
  }, [])

  const value = useMemo<ThemeContextValue>(
    () => ({ preference, resolvedTheme, setPreference }),
    [preference, resolvedTheme, setPreference],
  )

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}
