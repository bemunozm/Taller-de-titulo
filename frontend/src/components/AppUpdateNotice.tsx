import { useEffect, useRef } from 'react'
import { useLocation } from 'react-router-dom'
import { ArrowPathIcon } from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/Button'
import { BRAND_BUTTON_FIT } from '@/components/visits/visitButtonStyles'
import { shouldReloadOnNavigation } from '@/helpers/appVersion'
import { isKioskRoute } from '@/helpers/kiosk'
import { reloadPage } from '@/helpers/reloadPage'
import { useAppVersionCheck } from '@/hooks/useAppVersionCheck'

/**
 * Avisa que hay una versión nueva de la app y la aplica sin perder trabajo: el aviso es persistente pero no
 * bloquea, y la recarga automática ocurre solo al cambiar de ruta (`pathname`). Las hojas y formularios viven
 * en la query, así que un formulario a medio llenar no se recarga. No se monta en el kiosko: tiene su propio
 * service worker y no debe recargarse ni mostrar avisos.
 */
export function AppUpdateNotice() {
  const { pathname } = useLocation()
  return isKioskRoute(pathname) ? null : <AppUpdateWatcher pathname={pathname} />
}

function AppUpdateWatcher({ pathname }: { pathname: string }) {
  const hasNewVersion = useAppVersionCheck()
  const previousPathname = useRef(pathname)

  useEffect(() => {
    const previous = previousPathname.current
    previousPathname.current = pathname
    if (shouldReloadOnNavigation(previous, pathname, hasNewVersion)) reloadPage()
  }, [pathname, hasNewVersion])

  if (!hasNewVersion) return null

  return (
    // Sobre la barra inferior del celular (76px + zona segura); las hojas (z-50) quedan por encima.
    <div className="pointer-events-none fixed inset-x-3 bottom-[calc(76px+env(safe-area-inset-bottom)+0.75rem)] z-40 flex justify-center lg:inset-x-auto lg:right-5 lg:bottom-5">
      <div
        role="status"
        className="pointer-events-auto flex w-full max-w-sm animate-camera-fade items-center gap-3 rounded-2xl border border-border bg-surface py-2.5 pr-2.5 pl-4 shadow-card motion-reduce:animate-none"
      >
        <ArrowPathIcon aria-hidden="true" className="size-5 shrink-0 text-accent" />
        <p className="min-w-0 flex-1 text-sm leading-snug font-medium text-fg">Hay una versión nueva de Vigilia.</p>
        <Button type="button" color="brand" className={BRAND_BUTTON_FIT} onClick={reloadPage}>
          Actualizar
        </Button>
      </div>
    </div>
  )
}
