export type ThemePreference = 'light' | 'dark' | 'system'
export type ResolvedTheme = 'light' | 'dark'

export const THEME_STORAGE_KEY = 'vigilia-theme'
export const DARK_MEDIA_QUERY = '(prefers-color-scheme: dark)'

/**
 * Color `bg` de cada tema, para la meta `theme-color` (barra del navegador).
 * Debe coincidir con `--c-bg` en `index.css` y con el script inline de `index.html`.
 */
export const THEME_BAR_COLORS: Record<ResolvedTheme, string> = {
  light: '#F4F7FA',
  dark: '#07121E',
}

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'light' || value === 'dark' || value === 'system'
}

export function readStoredPreference(): ThemePreference {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY)
    return isThemePreference(stored) ? stored : 'system'
  } catch {
    // localStorage puede estar bloqueado (modo privado, políticas del navegador).
    return 'system'
  }
}

export function storePreference(preference: ThemePreference): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, preference)
  } catch {
    // Sin almacenamiento la preferencia vale solo para esta sesión.
  }
}

export function systemPrefersDark(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia(DARK_MEDIA_QUERY).matches
}

export function resolveTheme(preference: ThemePreference, systemDark: boolean): ResolvedTheme {
  if (preference === 'system') {
    return systemDark ? 'dark' : 'light'
  }
  return preference
}

/**
 * Refleja el tema resuelto en <html>: clase `dark`, `color-scheme` y meta
 * `theme-color`. Mientras el kiosko está montado (`kiosk-dark`) él manda sobre
 * `color-scheme` y `theme-color`; solo se mantiene la clase `dark`, que es
 * inocua porque el kiosko ya fuerza el oscuro.
 */
export function applyThemeToDocument(theme: ResolvedTheme): void {
  const root = document.documentElement
  const isDark = theme === 'dark'

  if (root.classList.contains('dark') !== isDark) {
    root.classList.toggle('dark', isDark)
  }

  if (root.classList.contains('kiosk-dark')) {
    return
  }

  if (root.style.colorScheme !== theme) {
    root.style.colorScheme = theme
  }
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    if (meta.getAttribute('content') !== THEME_BAR_COLORS[theme]) {
      meta.setAttribute('content', THEME_BAR_COLORS[theme])
    }
  }
}
