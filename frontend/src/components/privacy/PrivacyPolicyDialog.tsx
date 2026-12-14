import { lazy, Suspense } from 'react'
import { Button } from '@/components/ui/Button'
import { Dialog, DialogActions, DialogBody, DialogDescription, DialogTitle } from '@/components/ui/Dialog'
import { PRIVACY_POLICY_EFFECTIVE_DATE_LABEL, PRIVACY_POLICY_VERSION } from '@/helpers/privacyPolicy'

// El texto de la política pesa varios KB: se descarga solo cuando el visitante abre el diálogo.
const PrivacyPolicyEmbedded = lazy(() => import('./PrivacyPolicyEmbedded').then((module) => ({ default: module.PrivacyPolicyEmbedded })))

interface PrivacyPolicyDialogProps {
  open: boolean
  onClose: () => void
}

/**
 * La política completa sin salir de la pantalla: para el kiosko, donde
 * navegar a otra ruta dejaría al visitante fuera del citófono.
 */
export function PrivacyPolicyDialog({ open, onClose }: PrivacyPolicyDialogProps) {
  return (
    <Dialog open={open} onClose={onClose} size="4xl">
      <DialogTitle>Aviso de privacidad</DialogTitle>
      <DialogDescription>
        Versión {PRIVACY_POLICY_VERSION}, vigente desde el {PRIVACY_POLICY_EFFECTIVE_DATE_LABEL}.
      </DialogDescription>
      <DialogBody>
        <Suspense fallback={<p role="status" className="text-sm text-fg-muted">Cargando…</p>}>
          <PrivacyPolicyEmbedded />
        </Suspense>
      </DialogBody>
      <DialogActions>
        <Button color="brand" onClick={onClose} className="min-h-12 min-w-32 items-center!">
          Cerrar
        </Button>
      </DialogActions>
    </Dialog>
  )
}
