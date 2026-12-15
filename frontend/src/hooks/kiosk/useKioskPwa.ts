import { useEffect } from 'react'
import { KIOSK_ROUTE } from '@/helpers/kiosk'

export const KIOSK_MANIFEST_URL = '/kiosk.webmanifest'
export const KIOSK_SERVICE_WORKER_URL = '/kiosk-sw.js'

interface UseKioskPwaOptions {
  /**
   * Registrar el service worker. Por defecto solo en producción: en
   * desarrollo no hay `/assets/*` con hash y un SW activo solo estorbaría.
   */
  registerServiceWorker?: boolean
}

/**
 * PWA mínima del kiosko, solo mientras la vista del kiosko está montada:
 * - deja como manifest de la página el del kiosko. La app de gestión tiene el
 *   suyo (`/manifest.webmanifest`, enlazado en index.html): mientras el kiosko
 *   está montado ese enlace apunta al del kiosko, para que no se instale como la
 *   app de gestión (el navegador solo usa UN manifest por página), y al salir
 *   recupera el suyo. Sin un enlace previo, crea uno y lo retira al desmontar;
 * - registra `kiosk-sw.js` con alcance `/digital-concierge`, para que el
 *   kiosko recargue incluso sin red y muestre su pantalla "sin conexión".
 */
export function useKioskPwa({ registerServiceWorker = import.meta.env.PROD }: UseKioskPwaOptions = {}): void {
  useEffect(() => {
    const existing = document.head.querySelector<HTMLLinkElement>('link[rel="manifest"]')
    if (existing) {
      const previousHref = existing.getAttribute('href')
      existing.setAttribute('href', KIOSK_MANIFEST_URL)
      return () => {
        if (previousHref === null) existing.removeAttribute('href')
        else existing.setAttribute('href', previousHref)
      }
    }

    const link = document.createElement('link')
    link.rel = 'manifest'
    link.href = KIOSK_MANIFEST_URL
    document.head.appendChild(link)

    return () => {
      link.remove()
    }
  }, [])

  useEffect(() => {
    if (!registerServiceWorker || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
      return
    }
    // Un fallo de registro (HTTP sin TLS, navegador sin soporte) no debe romper el kiosko.
    navigator.serviceWorker.register(KIOSK_SERVICE_WORKER_URL, { scope: KIOSK_ROUTE }).catch(() => undefined)
  }, [registerServiceWorker])
}
