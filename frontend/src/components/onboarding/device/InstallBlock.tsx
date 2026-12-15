import { ArrowDownTrayIcon, ArrowUpOnSquareIcon } from '@heroicons/react/24/outline'
import { useState } from 'react'
import { DeviceBlock, type DeviceBlockStatus } from '@/components/onboarding/device/DeviceBlock'
import { IosInstallSteps } from '@/components/pwa/IosInstallSteps'
import { Button } from '@/components/ui/Button'
import { BRAND_BUTTON_FIT } from '@/components/visits/visitButtonStyles'
import { useInstallPrompt } from '@/hooks/useInstallPrompt'

/**
 * Bloque "Instalar la aplicación". Reutiliza el estado y la guía del PR de la app instalable
 * (`useInstallPrompt`, `IosInstallSteps`): el diálogo del navegador donde existe (Android y computador), la guía
 * de tres toques en iPhone y la confirmación si ya corre instalada.
 */
export function InstallBlock() {
  const install = useInstallPrompt()
  const [declined, setDeclined] = useState(false)

  let status: DeviceBlockStatus
  if (install.isInstalled) status = 'done'
  else if (install.needsManualSteps || install.canPrompt || declined) status = 'pending'
  else status = 'unavailable'

  return (
    <DeviceBlock
      icon={ArrowDownTrayIcon}
      title="Instalar la aplicación"
      status={status}
      description="Vigilia queda en tu pantalla de inicio, a un toque, y se abre en su propia ventana. En iPhone es lo que permite recibir avisos."
    >
      {install.isInstalled ? (
        <p className="text-sm text-fg">Ya está instalada. Estás usando Vigilia como app.</p>
      ) : install.needsManualSteps ? (
        <div className="flex flex-col gap-3">
          <IosInstallSteps />
          <p className="flex items-start gap-2 rounded-xl bg-selected px-3.5 py-3 text-[13px] leading-snug text-fg">
            <ArrowUpOnSquareIcon aria-hidden="true" className="mt-px size-[18px] shrink-0 text-accent" />
            Cuando la abras desde su icono vas a tener que iniciar sesión de nuevo: seguirás justo en este paso.
          </p>
        </div>
      ) : install.canPrompt ? (
        <div className="flex flex-col gap-2">
          <Button
            type="button"
            color="brand"
            className={`${BRAND_BUTTON_FIT} self-start`}
            onClick={() => {
              void install.install().then((outcome) => {
                if (outcome === 'dismissed') setDeclined(true)
              })
            }}
          >
            <ArrowDownTrayIcon data-slot="icon" aria-hidden="true" />
            Instalar
          </Button>
          <p className="text-[13px] text-fg-muted">No es obligatorio: puedes seguir usando Vigilia desde el navegador.</p>
        </div>
      ) : declined ? (
        <p role="status" className="text-sm text-fg-muted">
          No se instaló. Si cambias de idea, usa la opción “Instalar” del menú del navegador.
        </p>
      ) : (
        <p className="text-sm text-fg-muted">
          Este navegador no ofrece instalar Vigilia. No pasa nada: puedes seguir usándola desde el navegador.
        </p>
      )}
    </DeviceBlock>
  )
}
