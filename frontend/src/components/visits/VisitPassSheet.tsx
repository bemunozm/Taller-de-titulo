import * as Headless from '@headlessui/react'
import { ArrowDownTrayIcon, ShareIcon, XMarkIcon } from '@heroicons/react/24/outline'
import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import { getVisitPassFacts } from '@/helpers/visitsView'
import { canCancelVisit, canEditVisit, canShowVisitQr, getVisitQrAbsence, type VisitQrAbsence } from '@/helpers/visitStatus'
import { useNow } from '@/hooks/useNow'
import { useVisitPermissions } from '@/hooks/useVisitPermissions'
import { useVisitQrActions } from '@/hooks/useVisitQrActions'
import type { Visit } from '@/types/index'
import { PASS_MUTED_TEXT_CLASS, VisitPass } from './VisitPass'
import { PassShortCode } from './PassShortCode'
import { VisitQr } from './VisitQr'
import { BRAND_BUTTON_FIT, DANGER_TEXT_BUTTON, SECONDARY_BUTTON, TEXT_BUTTON } from './visitButtonStyles'

interface VisitPassSheetProps {
  /** Visita a mostrar; `null` cierra la hoja. */
  visit: Visit | null
  onClose: () => void
  onEdit: (visit: Visit) => void
  onCancel: (visit: Visit) => void
}

/**
 * El pase abierto, con el código grande para mostrarlo en el tótem o al
 * conserje. Hoja inferior en celular y diálogo centrado desde `lg`.
 */
export function VisitPassSheet({ visit, onClose, onEdit, onCancel }: VisitPassSheetProps) {
  // La última visita se conserva mientras la hoja se cierra, para que no se vacíe a mitad de la animación.
  const [shown, setShown] = useState(visit)
  if (visit && visit !== shown) {
    setShown(visit)
  }

  return (
    <Headless.Dialog open={visit !== null} onClose={onClose} className="relative z-50">
      <Headless.DialogBackdrop
        transition
        className="fixed inset-0 bg-black/55 transition duration-250 ease-(--ease-out) data-closed:opacity-0 data-leave:duration-150 motion-reduce:transition-none"
      />
      <div className="fixed inset-0 flex items-end justify-center lg:items-center lg:p-8">
        <Headless.DialogPanel
          transition
          className="flex max-h-[94svh] w-full flex-col gap-3.5 overflow-y-auto rounded-t-3xl bg-bg px-4 pt-2.5 pb-[max(1.5rem,env(safe-area-inset-bottom))] shadow-2xl transition duration-250 ease-(--ease-out) data-closed:translate-y-6 data-closed:opacity-0 data-leave:duration-150 motion-reduce:transition-none lg:max-w-md lg:rounded-3xl lg:p-5 lg:data-closed:translate-y-2"
        >
          {shown ? <PassSheetContent visit={shown} onClose={onClose} onEdit={onEdit} onCancel={onCancel} /> : null}
        </Headless.DialogPanel>
      </div>
    </Headless.Dialog>
  )
}

const QR_ABSENCE_TEXT: Record<VisitQrAbsence, string> = {
  withheld: 'El código lo reciben solo el anfitrión y su familia.',
  'awaiting-approval': 'El código se genera cuando apruebas la visita.',
  'no-longer-valid': 'Esta visita ya no tiene un código vigente.',
}

interface PassSheetContentProps {
  visit: Visit
  onClose: () => void
  onEdit: (visit: Visit) => void
  onCancel: (visit: Visit) => void
}

function PassSheetContent({ visit, onClose, onEdit, onCancel }: PassSheetContentProps) {
  const now = useNow()
  const { canUpdate } = useVisitPermissions()
  const facts = getVisitPassFacts(visit, now)
  const hasQr = canShowVisitQr(visit)
  const { qrRef, isBusy, download, share } = useVisitQrActions({
    filename: `visita-${visit.id.slice(0, 8)}`,
    shareText: `Pase de visita para ${visit.visitorName}. Muéstralo en la entrada.`,
    shortCode: visit.shortCode,
  })

  const canEdit = canUpdate && canEditVisit(facts.status)
  const canCancel = canUpdate && canCancelVisit(facts.status)

  return (
    <>
      <Headless.DialogTitle className="sr-only">Pase de {visit.visitorName}</Headless.DialogTitle>

      <button
        type="button"
        onClick={onClose}
        aria-label="Cerrar"
        className="flex h-6 w-20 shrink-0 items-center justify-center self-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent lg:hidden"
      >
        <span aria-hidden="true" className="h-1 w-10 rounded-full bg-border" />
      </button>
      <button
        type="button"
        onClick={onClose}
        aria-label="Cerrar"
        className="hidden size-11 shrink-0 items-center justify-center self-end rounded-xl text-fg-muted transition-[background-color,color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2 pointer-fine:hover:text-fg motion-reduce:transition-none lg:-mb-1 lg:flex"
      >
        <XMarkIcon aria-hidden="true" className="size-5" />
      </button>

      <VisitPass
        size="detail"
        name={visit.visitorName}
        status={facts.status}
        when={facts.when}
        how={facts.how}
        uses={facts.uses}
        usesLabel={facts.usesLabel}
        footer={
          hasQr ? (
            <div className="flex flex-col items-center gap-2.5">
              <VisitQr ref={qrRef} value={visit.qrCode} size={204} className="rounded-2xl" />
              {visit.shortCode ? <PassShortCode code={visit.shortCode} /> : null}
              <p className={`text-center text-[13px] ${PASS_MUTED_TEXT_CLASS}`}>
                Lo muestra en el tótem de la entrada o al conserje.
                {visit.type === 'vehicular' ? (
                  <>
                    <br />
                    Si la cámara lee la patente, el portón se abre solo.
                  </>
                ) : null}
              </p>
            </div>
          ) : (
            <p className={`text-[13px] ${PASS_MUTED_TEXT_CLASS}`}>
              {QR_ABSENCE_TEXT[getVisitQrAbsence(visit, now) ?? 'no-longer-valid']}
            </p>
          )
        }
      />

      {hasQr ? (
        <div className="flex flex-col gap-2.5">
          <Button
            color="brand"
            className={`${BRAND_BUTTON_FIT} h-[50px] text-[15px]!`}
            disabled={isBusy}
            onClick={() => void share()}
          >
            <ShareIcon aria-hidden="true" className="size-[18px]" />
            Compartir código
          </Button>
          <button type="button" className={SECONDARY_BUTTON} disabled={isBusy} onClick={() => void download()}>
            <ArrowDownTrayIcon aria-hidden="true" className="size-[18px]" />
            Guardar como imagen
          </button>
        </div>
      ) : null}

      {canEdit || canCancel ? (
        <div className="flex gap-2.5">
          {canEdit ? (
            <button type="button" className={`${TEXT_BUTTON} flex-1`} onClick={() => onEdit(visit)}>
              Editar visita
            </button>
          ) : null}
          {canCancel ? (
            <button type="button" className={`${DANGER_TEXT_BUTTON} flex-1`} onClick={() => onCancel(visit)}>
              Cancelar visita
            </button>
          ) : null}
        </div>
      ) : null}
    </>
  )
}
