import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import { ThemeProvider } from '@/components/ThemeProvider'
import { appEntryFor } from '@/helpers/kiosk'

/*
 * Dos entradas, una sola descarga útil por dispositivo:
 * - `/acceso` y `/acceso/...` (el celular de un visitante, con datos móviles): solo la página del kiosco virtual.
 * - todo lo demás: la app completa.
 * La decisión es por la dirección al cargar; el resto se baja con `import()` para que cada una traiga solo lo suyo.
 */
const container = document.getElementById('root')!
const root = createRoot(container)

if (appEntryFor(window.location.pathname) === 'visitor') {
  void import('./VisitorApp').then(({ VisitorApp }) => {
    root.render(
      <StrictMode>
        <ThemeProvider>
          <VisitorApp />
        </ThemeProvider>
      </StrictMode>,
    )
  })
} else {
  void import('./AppRoot').then(({ AppRoot }) => {
    root.render(
      <StrictMode>
        <ThemeProvider>
          <AppRoot />
        </ThemeProvider>
      </StrictMode>,
    )
  })
}
