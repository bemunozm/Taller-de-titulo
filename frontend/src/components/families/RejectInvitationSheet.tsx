import { ExclamationCircleIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { useId, useState } from 'react'
import { DANGER_SOLID_BUTTON } from '@/components/household/panelParts'
import { BottomSheet, BottomSheetBody, BottomSheetFooter, BottomSheetHeader } from '@/components/ui/BottomSheet'
import { FormField } from '@/components/visits/VisitFormFields'
import { SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import { fieldA11y, fieldClasses } from '@/components/visits/visitFieldUtils'
import type { AdminInvitation } from '@/types/householdInvitations'

/** Largo máximo del motivo del rechazo (el servidor responde 400 con más). */
export const REJECTION_REASON_MAX = 300

interface RejectInvitationSheetProps {
  /** Solicitud a rechazar; `null` cierra. */
  invitation: AdminInvitation | null
  /** Rechazo en curso. */
  busy: boolean
  /** Por qué falló el último intento, si falló. */
  error: string | null
  onClose: () => void
  /** `reason` ya recortado; `undefined` si se dejó en blanco. */
  onConfirm: (invitation: AdminInvitation, reason: string | undefined) => void
}

/**
 * Diálogo para rechazar una solicitud. El motivo es opcional (hasta 300 caracteres) y lo ve el titular junto
 * con el rechazo; sin motivo, el titular solo sabe que la administración la rechazó.
 */
export function RejectInvitationSheet({ invitation, busy, error, onClose, onConfirm }: RejectInvitationSheetProps) {
  // La última solicitud se conserva mientras la hoja se cierra, para que el texto no desaparezca antes.
  const [shown, setShown] = useState(invitation)
  const [previous, setPrevious] = useState(invitation)
  const [reason, setReason] = useState('')
  if (invitation !== previous) {
    setPrevious(invitation)
    if (invitation) {
      setShown(invitation)
      setReason('')
    }
  }

  const reasonId = useId()
  const handleClose = () => {
    if (!busy) onClose()
  }
  const tooLong = reason.length > REJECTION_REASON_MAX
  const name = shown?.name?.trim() || 'esta persona'

  return (
    <BottomSheet open={invitation !== null} onClose={handleClose} dismissible={!busy} size="md" desktopSurface="surface" spacious initialFocus="first-control">
      <BottomSheetHeader
        title={`Rechazar la solicitud de ${name}`}
        description="No se crea ninguna cuenta. El titular recibirá un aviso con tu respuesta."
        showClose={false}
      />
      <BottomSheetBody className="flex flex-col gap-4">
        <FormField
          id={reasonId}
          label="Motivo"
          hint="Opcional. Lo ve el titular: no indiques si la persona ya tiene cuenta en otro hogar."
          error={tooLong ? `El motivo no puede tener más de ${REJECTION_REASON_MAX} caracteres.` : undefined}
        >
          <textarea
            id={reasonId}
            rows={3}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            disabled={busy}
            className={clsx(fieldClasses(tooLong), 'h-auto! min-h-24 resize-y py-2.5')}
            {...fieldA11y(reasonId, tooLong ? 'error' : undefined)}
          />
        </FormField>
        <p className="-mt-2 text-right text-xs text-fg-muted tabular-nums" aria-hidden="true">
          {reason.length} / {REJECTION_REASON_MAX}
        </p>
        {error ? (
          <p role="alert" className="flex items-start gap-2 rounded-xl bg-danger/10 px-3.5 py-3 text-[13px] leading-snug text-danger">
            <ExclamationCircleIcon aria-hidden="true" className="mt-px size-[18px] shrink-0" />
            {error}
          </p>
        ) : null}
      </BottomSheetBody>
      <BottomSheetFooter>
        <div className="flex gap-2.5 lg:justify-end">
          <button type="button" className={clsx(SECONDARY_BUTTON, 'flex-1 lg:flex-none')} disabled={busy} onClick={handleClose}>
            Volver
          </button>
          <button
            type="button"
            className={clsx(DANGER_SOLID_BUTTON, 'flex-1 lg:flex-none')}
            disabled={busy || tooLong}
            onClick={() => shown && onConfirm(shown, reason.trim() || undefined)}
          >
            {busy ? 'Rechazando…' : 'Rechazar solicitud'}
          </button>
        </div>
      </BottomSheetFooter>
    </BottomSheet>
  )
}
