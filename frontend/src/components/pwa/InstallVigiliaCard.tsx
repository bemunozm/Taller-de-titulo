import { useState } from 'react'
import { ArrowDownTrayIcon, CheckCircleIcon } from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/Button'
import { BRAND_BUTTON_FIT, SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import { isSnoozed, snoozeForDays } from '@/helpers/localSnooze'
import { useInstallPrompt } from '@/hooks/useInstallPrompt'
import { IosInstallSteps } from './IosInstallSteps'

export const INSTALL_SNOOZE_KEY = 'vigilia-install-card-snoozed-v1'
const INSTALL_SNOOZE_DAYS = 30

const CARD = 'rounded-[22px] border border-hairline bg-surface p-5 shadow-card'

/**
 * Instalar Vigilia como app. Android y computador: el botón abre el diálogo del navegador (el
 * evento `beforeinstallprompt`). iPhone/iPad: guía de tres toques, porque Safari no tiene diálogo.
 * Ya instalada: lo dice y no ofrece nada. En un navegador que no sabe instalar (p. ej. Firefox del
 * computador) no muestra nada: no hay qué ofrecer.
 */
export function InstallVigiliaCard() {
  const install = useInstallPrompt()
  const [snoozed, setSnoozed] = useState(() => isSnoozed(INSTALL_SNOOZE_KEY))
  const [declined, setDeclined] = useState(false)

  if (install.isInstalled) {
    return (
      <section aria-labelledby="install-title" className={CARD}>
        <div className="flex items-center gap-3">
          <CheckCircleIcon aria-hidden="true" className="size-6 shrink-0 text-success" />
          <h2 id="install-title" className="text-[15px] font-semibold text-fg">
            Vigilia está instalada en este equipo
          </h2>
        </div>
      </section>
    )
  }

  if (install.needsManualSteps) {
    return (
      <section aria-labelledby="install-title" id="instalar" className={CARD}>
        <h2 id="install-title" className="text-lg font-semibold text-fg">
          En iPhone, Vigilia necesita estar en tu pantalla de inicio para avisarte
        </h2>
        <p className="mt-0.5 mb-4 text-sm text-fg-muted">Son tres toques y se hace una sola vez.</p>
        <IosInstallSteps />
      </section>
    )
  }

  // El evento de instalación sirve una sola vez: tras rechazarlo se deja un texto, no un botón muerto.
  if ((!install.canPrompt && !declined) || snoozed) return null

  return (
    <section aria-labelledby="install-title" id="instalar" className={CARD}>
      <h2 id="install-title" className="text-lg font-semibold text-fg">
        Instala Vigilia en este equipo
      </h2>
      <p className="mt-0.5 text-sm text-fg-muted">Se abre en su propia ventana, como una app, y queda a un toque.</p>
      {install.canPrompt ? (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Button
            type="button"
            color="brand"
            className={BRAND_BUTTON_FIT}
            onClick={() => {
              void install.install().then((outcome) => {
                if (outcome === 'dismissed') setDeclined(true)
              })
            }}
          >
            <ArrowDownTrayIcon data-slot="icon" aria-hidden="true" />
            Instalar Vigilia
          </Button>
          <button
            type="button"
            className={SECONDARY_BUTTON}
            onClick={() => {
              snoozeForDays(INSTALL_SNOOZE_KEY, INSTALL_SNOOZE_DAYS)
              setSnoozed(true)
            }}
          >
            Ahora no
          </button>
        </div>
      ) : null}
      <p role="status" className="mt-3 text-[13px] text-fg-muted">
        {declined
          ? 'No se instaló. Si cambias de idea, usa la opción “Instalar” del menú del navegador.'
          : 'No es obligatorio: los avisos llegan igual si no la instalas.'}
      </p>
    </section>
  )
}
