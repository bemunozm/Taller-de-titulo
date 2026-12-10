import { ExclamationCircleIcon } from '@heroicons/react/24/outline'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { useId, useState } from 'react'
import { toast } from 'react-toastify'
import { cancelHouseholdInvitation } from '@/api/FamilyAPI'
import { DANGER_SOLID_BUTTON } from '@/components/household/panelParts'
import { BottomSheet, BottomSheetBody, BottomSheetFooter, BottomSheetHeader } from '@/components/ui/BottomSheet'
import { SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import {
  RECENT_RESOLVED_VISIBLE,
  describeOwnInvitation,
  formatInvitationDate,
  splitOwnInvitations,
  type InvitationTone,
} from '@/helpers/householdInvitations'
import { MY_HOUSEHOLD_KEY } from '@/hooks/useMyHousehold'
import type { HouseholdInvitation } from '@/types/household'

interface HouseholdInvitationsListProps {
  invitations: ReadonlyArray<HouseholdInvitation>
  /** Solo el titular cancela. */
  canCancel: boolean
  /** Más aire y bordes para el paso del asistente; el panel usa una versión compacta. */
  compact?: boolean
}

const TONE_CLASS: Record<InvitationTone, string> = {
  warning: 'bg-warning/15 text-warning',
  success: 'bg-success/15 text-success',
  danger: 'bg-danger/12 text-danger',
  muted: 'bg-surface-2 text-fg-muted',
}

function displayName(invitation: HouseholdInvitation): string {
  return invitation.name.trim() || invitation.email.trim() || 'Persona sin nombre'
}

/**
 * Las solicitudes que el titular envió para sumar a un familiar, con su estado en palabras claras. Las
 * pendientes se pueden cancelar (con confirmación); las ya resueltas quedan como historial, las más recientes
 * a la vista y el resto tras "Ver anteriores". No pinta nada si no hay solicitudes.
 */
export function HouseholdInvitationsList({ invitations, canCancel, compact = false }: HouseholdInvitationsListProps) {
  const titleId = useId()
  const [showAll, setShowAll] = useState(false)
  const [target, setTarget] = useState<HouseholdInvitation | null>(null)

  if (invitations.length === 0) return null

  const { pending, resolved } = splitOwnInvitations(invitations)
  const hiddenCount = Math.max(resolved.length - RECENT_RESOLVED_VISIBLE, 0)
  const visible = [...pending, ...(showAll ? resolved : resolved.slice(0, RECENT_RESOLVED_VISIBLE))]

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-2.5">
      <div className="flex items-baseline justify-between gap-3">
        <h3 id={titleId} className={clsx('font-semibold text-fg', compact ? 'text-sm' : 'text-[15px]')}>
          Solicitudes enviadas
        </h3>
        {pending.length > 0 ? (
          <p className="text-xs text-fg-muted">
            {pending.length === 1 ? '1 espera respuesta' : `${pending.length} esperan respuesta`}
          </p>
        ) : null}
      </div>

      <ul aria-label="Solicitudes para sumar a tu hogar" className="flex flex-col gap-2">
        {visible.map((invitation) => {
          const status = describeOwnInvitation(invitation)
          const name = displayName(invitation)
          const sentOn = formatInvitationDate(invitation.createdAt)
          return (
            <li key={invitation.id} className={clsx('flex flex-col gap-2 rounded-2xl border border-border bg-surface', compact ? 'p-3' : 'p-3.5')}>
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 flex-col">
                  <p className="truncate text-[15px] font-semibold text-fg" title={name}>
                    {name}
                  </p>
                  {invitation.email ? (
                    <p className="truncate text-xs text-fg-muted" title={invitation.email}>
                      {invitation.email}
                    </p>
                  ) : null}
                </div>
                <span className={clsx('shrink-0 rounded-full px-2 py-0.5 text-[11px] leading-4 font-semibold whitespace-nowrap', TONE_CLASS[status.tone])}>
                  {status.label}
                </span>
              </div>
              <p className="text-[13px] leading-snug text-fg-muted">
                {status.detail}
                {sentOn ? <span className="text-fg-muted/80"> · Enviada el {sentOn}</span> : null}
              </p>
              {canCancel && invitation.status === 'pending' ? (
                <button
                  type="button"
                  onClick={() => setTarget(invitation)}
                  aria-label={`Cancelar la solicitud de ${name}`}
                  className={clsx(SECONDARY_BUTTON, 'w-full text-[13px] sm:w-auto sm:self-start')}
                >
                  Cancelar solicitud
                </button>
              ) : null}
            </li>
          )
        })}
      </ul>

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

      <CancelInvitationDialog invitation={target} onClose={() => setTarget(null)} />
    </section>
  )
}

interface CancelInvitationDialogProps {
  /** Solicitud a cancelar; `null` cierra. */
  invitation: HouseholdInvitation | null
  onClose: () => void
}

function CancelInvitationDialog({ invitation, onClose }: CancelInvitationDialogProps) {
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
      toast.success(`Cancelaste la solicitud de ${displayName(target)}.`)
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
