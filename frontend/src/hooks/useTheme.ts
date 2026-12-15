import { createContext, useContext } from 'react'
import type { ResolvedTheme, ThemePreference } from '@/helpers/theme'

export interface ThemeContextValue {
  /** Lo que eligió la persona: claro, oscuro o seguir al dispositivo. */
  preference: ThemePreference
  /** El tema que se está mostrando, ya resuelto (nunca `system`). */
  resolvedTheme: ResolvedTheme
  setPreference: (preference: ThemePreference) => void
}

export const ThemeContext = createContext<ThemeContextValue | null>(null)

/** Lee y cambia el tema. Requiere `ThemeProvider` más arriba en el árbol. */
export function useTheme(): ThemeContextValue {
  const context = useContext(ThemeContext)
  if (context === null) {
    throw new Error('useTheme debe usarse dentro de ThemeProvider')
  }
  return context
}
