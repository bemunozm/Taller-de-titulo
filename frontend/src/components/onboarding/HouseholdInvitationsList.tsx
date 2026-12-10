import { ExclamationCircleIcon } from '@heroicons/react/24/outline'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { useId, useState } from 'react'
import { toast } from 'react-toastify'
import { cancelHouseholdInvitation } from '@/api/FamilyAPI'
import { DANGER_SOLID_BUTTON } from '@/components/household/panelParts'
import { InlineConfirm } from '@/components/onboarding/InlineConfirm'
import { StatusChip } from '@/components/onboarding/StatusChip'
import { StepList, StepRow } from '@/components/onboarding/StepRow'
import { BottomSheet, BottomSheetBody, BottomSheetFooter, BottomSheetHeader } from '@/components/ui/BottomSheet'
import { DANGER_TEXT_BUTTON, SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import {
  RECENT_RESOLVED_VISIBLE,
  describeOwnInvitation,
  formatInvitationDate,
  splitOwnInvitations,
} from '@/helpers/householdInvitations'
import { getInitials } from '@/helpers/visitsView'
import { MY_HOUSEHOLD_KEY } from '@/hooks/useMyHousehold'
import type { HouseholdInvitation } from '@/types/household'

interface HouseholdInvitationsListProps {
  invitations: ReadonlyArray<HouseholdInvitation>
  /** Solo el titular cancela. */
  canCancel: boolean
  /** Más aire y bordes para el paso del asistente; el panel usa una versión compacta. */
  compact?: boolean
  /** `none`: la cancelación se confirma en una línea de la lista, sin aviso flotante (asistente de bienvenida). */
  successFeedback?: 'toast' | 'none'
}

function displayName(invitation: HouseholdInvitation): string {
  return invitation.name.trim() || invitation.email.trim() || 'Persona sin nombre'
}

/**
 * Las solicitudes que el titular envió para sumar a un familiar, con su estado en palabras claras. Las
 * pendientes se pueden cancelar (con confirmación); las ya resueltas quedan como historial, las más recientes
 * a la vista y el resto tras "Ver anteriores". No pinta nada si no hay solicitudes.
 */
export function HouseholdInvitationsList({ invitations, canCancel, compact = false, successFeedback = 'toast' }: HouseholdInvitationsListProps) {
  const titleId = useId()
  const [showAll, setShowAll] = useState(false)
  const [target, setTarget] = useState<HouseholdInvitation | null>(null)
  const [confirmation, setConfirmation] = useState<string | null>(null)

  if (invitations.length === 0) return null

  const { pending, resolved } = splitOwnInvitations(invitations)
  const hiddenCount = Math.max(resolved.length - RECENT_RESOLVED_VISIBLE, 0)
  const visible = [...pending, ...(showAll ? resolved : resolved.slice(0, RECENT_RESOLVED_VISIBLE))]

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-2.5">
      <div className="flex items-baseline justify-between gap-3">
        <h3
          id={titleId}
          className={clsx('font-semibold text-fg', compact ? 'text-sm' : 'text-xs tracking-wide text-fg-muted uppercase')}
        >
          Solicitudes enviadas
        </h3>
        {pending.length > 0 ? (
          <p className="text-xs text-fg-muted">
            {pending.length === 1 ? '1 espera respuesta' : `${pending.length} esperan respuesta`}
          </p>
        ) : null}
      </div>

      <InlineConfirm message={confirmation} />

      <StepList label="Solicitudes para sumar a tu hogar">
        {visible.map((invitation) => {
          const status = describeOwnInvitation(invitation)
          const name = displayName(invitation)
          const sentOn = formatInvitationDate(invitation.createdAt)
          return (
            <StepRow
              key={invitation.id}
              className={compact ? 'p-3' : undefined}
              leading={
                <span aria-hidden="true" className="flex size-10 shrink-0 items-center justify-center rounded-full bg-selected text-sm font-semibold text-accent">
                  {getInitials(name) || '·'}
                </span>
              }
              title={
                <span className="block truncate" title={name}>
                  {name}
                </span>
              }
              chips={<StatusChip tone={status.tone}>{status.label}</StatusChip>}
              detail={
                <>
                  {invitation.email ? (
                    <span className="block truncate text-xs" title={invitation.email}>
                      {invitation.email}
                    </span>
                  ) : null}
                  <span className="block text-[13px]">
                    {status.detail}
                    {sentOn ? <span> · Enviada el {sentOn}</span> : null}
                  </span>
                </>
              }
              trailing={
                canCancel && invitation.status === 'pending' ? (
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmation(null)
                      setTarget(invitation)
                    }}
                    aria-label={`Cancelar la solicitud de ${name}`}
                    className={clsx(DANGER_TEXT_BUTTON, 'px-3')}
                  >
                    Cancelar
                  </button>
                ) : undefined
              }
            />
          )
        })}
      </StepList>

      {hiddenCount > 0 ? (
        <button
          type="button"
          aria-expanded={showAll}
          onClick={() => setShowAll((current) => !current)}
          className="inline-flex min-h-11 items-center self-start rounded-lg px-1 text-sm font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          {showAll ? 'Ver menos' : `Ver anteriores (${hiddenCount})`}
        </button>
      ) : null}

      <CancelInvitationDialog
        invitation={target}
        onClose={() => setTarget(null)}
        onCancelled={(cancelled) => {
          if (successFeedback === 'toast') toast.success(`Cancelaste la solicitud de ${displayName(cancelled)}.`)
          else setConfirmation(`Cancelaste la solicitud de ${displayName(cancelled)}.`)
        }}
      />
    </section>
  )
}

interface CancelInvitationDialogProps {
  /** Solicitud a cancelar; `null` cierra. */
  invitation: HouseholdInvitation | null
  onClose: () => void
  /** La solicitud ya se canceló; quien llama decide cómo confirmarlo. */
  onCancelled: (invitation: HouseholdInvitation) => void
}

function CancelInvitationDialog({ invitation, onClose, onCancelled }: CancelInvitationDialogProps) {
  const queryClient = useQueryClient()
  // La última solicitud se conserva mientras la hoja se cierra, para que el texto no desaparezca antes.
  const [shown, setShown] = useState(invitation)
  const [previous, setPrevious] = useState(invitation)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  if (invitation !== previous) {
    setPrevious(invitation)
    if (invitation) {
      setShown(invitation)
      setErrorMessage(null)
    }
  }

  const cancel = useMutation({
    mutationFn: (target: HouseholdInvitation) => cancelHouseholdInvitation(target.id),
    onSuccess: (_result, target) => {
      onCancelled(target)
      onClose()
    },
    onError: (error) => setErrorMessage(error.message),
    // También si falló: el 409 quiere decir que la administración ya la había resuelto, y la lista debe reflejarlo.
    onSettled: () => queryClient.invalidateQueries({ queryKey: MY_HOUSEHOLD_KEY }),
  })

  const busy = cancel.isPending
  const handleClose = () => {
    if (!busy) onClose()
  }

  return (
    <BottomSheet open={invitation !== null} onClose={handleClose} dismissible={!busy} size="sm" desktopSurface="surface" spacious>
      <BottomSheetHeader title={`¿Cancelar la solicitud de ${shown ? displayName(shown) : 'esta persona'}?`} showClose={false} />
      <BottomSheetBody className="flex flex-col gap-3">
        <p className="text-sm leading-relaxed text-fg-muted">
          La administración dejará de verla y esa persona no recibirá ningún correo. Si cambias de idea, puedes enviar una solicitud nueva.
        </p>
        {errorMessage ? (
          <p role="alert" className="flex items-start gap-2 rounded-xl bg-danger/10 px-3.5 py-3 text-[13px] leading-snug text-danger">
            <ExclamationCircleIcon aria-hidden="true" className="mt-px size-[18px] shrink-0" />
            {errorMessage}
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
            disabled={busy}
            onClick={() => {
              setErrorMessage(null)
              if (shown) cancel.mutate(shown)
            }}
          >
            {busy ? 'Cancelando…' : 'Cancelar solicitud'}
          </button>
        </div>
      </BottomSheetFooter>
    </BottomSheet>
  )
}
