import { lazy, Suspense } from 'react'
import * as Headless from '@headlessui/react'
import { Button } from '@/components/ui/Button'
import { PRIVACY_POLICY_EFFECTIVE_DATE_LABEL, PRIVACY_POLICY_VERSION } from '@/helpers/privacyPolicy'

// El texto de la política pesa varios KB: se descarga solo cuando el visitante abre el diálogo.
const PrivacyPolicyEmbedded = lazy(() => import('./PrivacyPolicyEmbedded').then((module) => ({ default: module.PrivacyPolicyEmbedded })))

interface PrivacyPolicyDialogProps {
  open: boolean
  onClose: () => void
}

/**
 * La política completa sin salir de la pantalla: para el kiosko, donde navegar a otra ruta dejaría al visitante
 * fuera del citófono. El panel nunca excede el alto de la pantalla: solo el texto se desplaza por dentro, y el
 * título y "Cerrar" quedan siempre a la vista.
 */
export function PrivacyPolicyDialog({ open, onClose }: PrivacyPolicyDialogProps) {
  return (
    <Headless.Dialog open={open} onClose={onClose}>
      <Headless.DialogBackdrop transition className="fixed inset-0 z-50 bg-black/80 transition duration-100 data-closed:opacity-0" />
      <div className="fixed inset-0 z-50 flex items-center justify-center p-2">
        <Headless.DialogPanel
          transition
          className="flex max-h-full w-full max-w-md min-w-0 flex-col rounded-2xl bg-white p-4 shadow-lg ring-1 ring-zinc-950/10 transition duration-100 data-closed:opacity-0 dark:bg-zinc-900 dark:ring-white/10"
        >
          <Headless.DialogTitle className="shrink-0 text-lg/6 font-semibold text-balance text-zinc-950 dark:text-white">
            Aviso de privacidad
          </Headless.DialogTitle>
          <Headless.Description className="mt-1 shrink-0 text-sm text-zinc-600 dark:text-zinc-400">
            Versión {PRIVACY_POLICY_VERSION}, vigente desde el {PRIVACY_POLICY_EFFECTIVE_DATE_LABEL}.
          </Headless.Description>
          <div className="mt-3 min-h-0 flex-1 overflow-y-auto overscroll-contain pr-1">
            <Suspense fallback={<p role="status" className="text-sm text-fg-muted">Cargando…</p>}>
              <PrivacyPolicyEmbedded />
            </Suspense>
          </div>
          <div className="mt-3 flex shrink-0 justify-end">
            <Button color="brand" onClick={onClose} className="min-h-12 min-w-32 items-center!">
              Cerrar
            </Button>
          </div>
        </Headless.DialogPanel>
      </div>
    </Headless.Dialog>
  )
}
