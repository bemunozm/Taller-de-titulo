import { ArrowPathIcon, CheckIcon, ExclamationCircleIcon, InboxIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'react-toastify'
import { RejectInvitationSheet } from '@/components/families/RejectInvitationSheet'
import { ListFooter } from '@/components/household/panelParts'
import { Button } from '@/components/ui/Button'
import { StateBox } from '@/components/visits/VisitsPageStates'
import { BRAND_BUTTON_FIT, SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import {
  INVITATION_STATUS_LABEL,
  describeApproveError,
  formatInvitationDate,
  invitationErrorMeansStale,
  type InvitationTone,
} from '@/helpers/householdInvitations'
import {
  EMPTY_INVITATIONS_TITLE,
  INVITATION_FILTER_OPTIONS,
  type InvitationStatusFilter,
} from '@/helpers/invitationFilters'
import { useInvitationActions, useInvitationList } from '@/hooks/useHouseholdInvitations'
import type { HouseholdInvitationStatus } from '@/types/household'
import type { AdminInvitation, ApproveInvitationResult } from '@/types/householdInvitations'

interface HouseholdInvitationsSectionProps {
  status: InvitationStatusFilter
  onStatusChange: (status: InvitationStatusFilter) => void
  /** Solicitud que viene destacada desde una notificación (`?invitation=`). */
  highlightId: string | null
}

const STATUS_TONE: Record<HouseholdInvitationStatus, InvitationTone> = {
  pending: 'warning',
  approved: 'success',
  rejected: 'danger',
  cancelled: 'muted',
  expired: 'muted',
}

const TONE_CLASS: Record<InvitationTone, string> = {
  warning: 'bg-warning/15 text-warning',
  success: 'bg-success/15 text-success',
  danger: 'bg-danger/12 text-danger',
  muted: 'bg-surface-2 text-fg-muted',
}

const PURGED = 'Dato eliminado'

/** Antes de aprobar: la administración es quien verifica; y el motivo del rechazo lo lee el titular. */
export const ADMIN_REVIEW_NOTE =
  'Antes de aprobar, confirma la identidad de la persona y su vínculo con el hogar. Al rechazar, no indiques en el motivo si la persona ya tiene cuenta en otro hogar.'

type Notice =
  | { kind: 'approved'; name: string; email: string; emailSent: true }
  | { kind: 'approved'; name: string; email: string; emailSent: false; userId: string | null }

/**
 * "Solicitudes": lo que los titulares piden y la administración decide (`users.create`). Lista las pendientes
 * por defecto, con filtro por estado, y permite aprobar (crea la cuenta y envía el correo) o rechazar (con un
 * motivo opcional). Una solicitud que llega por el enlace de una notificación aparece destacada.
 */
export function HouseholdInvitationsSection({ status, onStatusChange, highlightId }: HouseholdInvitationsSectionProps) {
  const list = useInvitationList(status === 'all' ? null : status)
  const { approve, reject } = useInvitationActions()

  const [notice, setNotice] = useState<Notice | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [rejectTarget, setRejectTarget] = useState<AdminInvitation | null>(null)
  const [rejectError, setRejectError] = useState<string | null>(null)

  const approvingId = approve.isPending ? approve.variables : undefined

  const runApprove = (invitation: AdminInvitation) => {
    setNotice(null)
    setActionError(null)
    approve.mutate(invitation.id, {
      onSuccess: (result) => setNotice(buildNotice(invitation, result)),
      onError: (error) => {
        const who = invitation.name ?? 'la solicitud'
        setActionError(`No pudimos aprobar la solicitud de ${who}. ${describeApproveError(error)}`)
        // Otra persona ya la resolvió o desapareció: la lista se vuelve a leer sola (invalida al terminar).
        if (invitationErrorMeansStale(error)) list.refetch()
      },
    })
  }

  const runReject = (invitation: AdminInvitation, reason: string | undefined) => {
    setRejectError(null)
    reject.mutate(
      { invitationId: invitation.id, reason },
      {
        onSuccess: () => {
          toast.success(`Rechazaste la solicitud de ${invitation.name ?? 'la persona'}.`)
          setRejectTarget(null)
        },
        onError: (error) => setRejectError(error.message),
      },
    )
  }

  const highlighted = highlightId ? list.invitations.find((invitation) => invitation.id === highlightId) : undefined
  const highlightMissing = Boolean(highlightId) && !list.isLoading && !list.isError && !highlighted && !list.hasMore

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <p className="rounded-xl bg-surface-2 px-3.5 py-3 text-[13px] leading-snug text-fg-muted">{ADMIN_REVIEW_NOTE}</p>
      <StatusFilter value={status} onChange={onStatusChange} />

      {notice ? <ApprovedNotice notice={notice} onClose={() => setNotice(null)} /> : null}
      {actionError ? (
        <p role="alert" className="flex items-start gap-2 rounded-xl bg-danger/10 px-3.5 py-3 text-sm leading-snug text-danger">
          <ExclamationCircleIcon aria-hidden="true" className="mt-px size-[18px] shrink-0" />
          {actionError}
        </p>
      ) : null}
      {highlightMissing ? (
        <div role="status" className="flex flex-col items-start gap-2 rounded-xl bg-surface-2 px-3.5 py-3 text-sm text-fg-muted">
          <p>No encontramos esa solicitud entre las {status === 'all' ? 'de la lista' : INVITATION_STATUS_LABEL[status].toLowerCase() + 's'}. Puede que ya se haya resuelto.</p>
          {status !== 'all' ? (
            <button type="button" className={SECONDARY_BUTTON} onClick={() => onStatusChange('all')}>
              Ver todas las solicitudes
            </button>
          ) : null}
        </div>
      ) : null}

      {list.isLoading ? (
        <InvitationsSkeleton />
      ) : list.isError ? (
        <StateBox
          icon={ExclamationCircleIcon}
          iconClassName="text-danger"
          title="No pudimos cargar las solicitudes"
          description="Inténtalo de nuevo."
          role="alert"
          action={
            <button type="button" className={SECONDARY_BUTTON} onClick={list.refetch}>
              <ArrowPathIcon aria-hidden="true" className="size-[18px]" />
              Reintentar
            </button>
          }
        />
      ) : list.invitations.length === 0 ? (
        <StateBox
          icon={InboxIcon}
          title={EMPTY_INVITATIONS_TITLE[status]}
          description={
            status === 'pending'
              ? 'Cuando un titular pida sumar a un familiar, aparecerá aquí para que la apruebes.'
              : 'Prueba con otro estado.'
          }
        />
      ) : (
        <div className="rounded-[22px] border border-hairline bg-surface p-1.5 shadow-card">
          <ul aria-label="Solicitudes para sumar a un familiar">
            {list.invitations.map((invitation) => (
              <InvitationRow
                key={invitation.id}
                invitation={invitation}
                highlighted={invitation.id === highlightId}
                approving={approvingId === invitation.id}
                busy={approve.isPending || reject.isPending}
                onApprove={() => runApprove(invitation)}
                onReject={() => {
                  setRejectError(null)
                  setRejectTarget(invitation)
                }}
              />
            ))}
          </ul>
          <ListFooter shown={list.invitations.length} total={list.total} hasMore={list.hasMore} isFetchingMore={list.isFetchingMore} onMore={list.fetchMore} />
        </div>
      )}

      <RejectInvitationSheet
        invitation={rejectTarget}
        busy={reject.isPending}
        error={rejectError}
        onClose={() => setRejectTarget(null)}
        onConfirm={runReject}
      />
    </div>
  )
}

function buildNotice(invitation: AdminInvitation, result: ApproveInvitationResult): Notice {
  const name = result.user?.name || result.invitation?.name || invitation.name || 'la persona'
  const email = result.user?.email || result.invitation?.email || invitation.email || 'su correo'
  return result.activationEmailSent
    ? { kind: 'approved', name, email, emailSent: true }
    : { kind: 'approved', name, email, emailSent: false, userId: result.user?.id ?? null }
}

function ApprovedNotice({ notice, onClose }: { notice: Notice; onClose: () => void }) {
  const sent = notice.emailSent
  return (
    <div
      role={sent ? 'status' : 'alert'}
      className={clsx('flex items-start gap-3 rounded-2xl p-3.5', sent ? 'bg-success/10' : 'bg-warning/10')}
    >
      <span
        aria-hidden="true"
        className={clsx('flex size-9 shrink-0 items-center justify-center rounded-full', sent ? 'bg-success/14 text-success' : 'bg-warning/18 text-warning')}
      >
        {sent ? <CheckIcon className="size-5" /> : <ExclamationCircleIcon className="size-5" />}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="text-[15px] font-semibold text-fg">
          {sent ? `Aprobaste la solicitud de ${notice.name}` : `Se creó la cuenta de ${notice.name}, pero el correo no salió`}
        </p>
        <p className="text-sm leading-snug text-fg-muted">
          {sent
            ? `Le enviamos el correo de activación a ${notice.email}.`
            : 'No pudimos enviar el correo de activación. Reenvíalo desde Usuarios, en el detalle de su cuenta.'}
        </p>
        {!sent && notice.userId ? (
          <Link
            to={`/settings/users?user=${notice.userId}`}
            className="inline-flex min-h-11 items-center self-start text-sm font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            Abrir su cuenta
          </Link>
        ) : null}
      </div>
      <button
        type="button"
        onClick={onClose}
        className="inline-flex min-h-11 shrink-0 items-center rounded-lg px-2 text-[13px] font-semibold text-fg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2"
      >
        Cerrar
      </button>
    </div>
  )
}

function StatusFilter({ value, onChange }: { value: InvitationStatusFilter; onChange: (status: InvitationStatusFilter) => void }) {
  return (
    // El relleno y el margen negativo dejan sitio al anillo de foco dentro del scroll horizontal.
    <div role="group" aria-label="Qué solicitudes ver" className="-m-1 flex items-center gap-2 overflow-x-auto p-1 lg:flex-wrap lg:overflow-visible">
      {INVITATION_FILTER_OPTIONS.map((option) => {
        const active = option.value === value
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={clsx(
              'inline-flex h-11 shrink-0 items-center rounded-full border px-4 text-sm whitespace-nowrap',
              'transition-[background-color,border-color,color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100',
              'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
              active ? 'border-accent bg-selected font-semibold text-accent' : 'border-border bg-surface font-medium text-fg pointer-fine:hover:bg-surface-2',
            )}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}

function InvitationsSkeleton() {
  return (
    <div role="status" aria-busy="true" className="flex flex-col gap-2.5 motion-safe:animate-pulse">
      <span className="sr-only">Cargando solicitudes</span>
      {[0, 1, 2].map((slot) => (
        <span key={slot} aria-hidden="true" className="h-28 rounded-2xl bg-surface-2" />
      ))}
    </div>
  )
}

interface InvitationRowProps {
  invitation: AdminInvitation
  highlighted: boolean
  approving: boolean
  /** Hay otra acción en curso: se deshabilitan los botones para no cruzar dos decisiones. */
  busy: boolean
  onApprove: () => void
  onReject: () => void
}

function InvitationRow({ invitation, highlighted, approving, busy, onApprove, onReject }: InvitationRowProps) {
  const rowRef = useRef<HTMLLIElement>(null)
  const name = invitation.name ?? PURGED
  const unit = invitation.family.unit?.identifier
  const requestedOn = formatInvitationDate(invitation.createdAt)
  const decidedOn = formatInvitationDate(invitation.decidedAt)
  const pending = invitation.status === 'pending'

  // Una solicitud que llega por el enlace de una notificación se lleva a la vista y recibe el foco.
  useEffect(() => {
    if (!highlighted) return
    rowRef.current?.scrollIntoView?.({ block: 'center' })
    rowRef.current?.focus({ preventScroll: true })
  }, [highlighted])

  const contact = [invitation.email, invitation.rut, invitation.phone].filter((value): value is string => Boolean(value))

  return (
    <li
      ref={rowRef}
      tabIndex={-1}
      aria-current={highlighted ? 'true' : undefined}
      data-row-id={invitation.id}
      className={clsx(
        'flex flex-col gap-3 rounded-2xl p-3.5 outline-none [&:not(:last-child)]:border-b [&:not(:last-child)]:border-hairline',
        highlighted && 'bg-selected ring-2 ring-accent ring-inset',
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="truncate text-[15px] font-semibold text-fg" title={name}>
            {name}
          </p>
          <p className="text-[13px] leading-snug break-words text-fg-muted">
            {contact.length > 0 ? contact.join(' · ') : 'Los datos de contacto se eliminaron por privacidad.'}
            {invitation.age ? ` · ${invitation.age} años` : ''}
          </p>
        </div>
        <span
          className={clsx(
            'shrink-0 rounded-full px-2 py-0.5 text-[11px] leading-4 font-semibold whitespace-nowrap',
            TONE_CLASS[STATUS_TONE[invitation.status]],
          )}
        >
          {INVITATION_STATUS_LABEL[invitation.status]}
        </span>
      </div>

      <dl className="grid grid-cols-1 gap-x-4 gap-y-1.5 text-[13px] sm:grid-cols-2">
        <div className="flex min-w-0 gap-1.5">
          <dt className="shrink-0 text-fg-muted">Hogar</dt>
          <dd className="min-w-0 truncate font-medium text-fg" title={invitation.family.name}>
            {invitation.family.id ? (
              <Link
                to={`/settings/families?family=${invitation.family.id}`}
                className="rounded text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                {invitation.family.name || 'Familia sin nombre'}
              </Link>
            ) : (
              invitation.family.name || 'Familia sin nombre'
            )}
            {unit ? <span className="font-normal text-fg-muted"> · {unit}</span> : null}
          </dd>
        </div>
        <div className="flex min-w-0 gap-1.5">
          <dt className="shrink-0 text-fg-muted">Pedida por</dt>
          <dd className="min-w-0 truncate font-medium text-fg">
            {invitation.requestedBy?.name ?? 'Un titular que ya no está'}
            {requestedOn ? <span className="font-normal text-fg-muted"> · {requestedOn}</span> : null}
          </dd>
        </div>
        {!pending && (invitation.decidedBy || decidedOn) ? (
          <div className="flex min-w-0 gap-1.5 sm:col-span-2">
            <dt className="shrink-0 text-fg-muted">{decisionLabel(invitation.status)}</dt>
            <dd className="min-w-0 font-medium text-fg">
              {invitation.decidedBy?.name ?? (invitation.status === 'expired' ? 'Venció sin respuesta' : 'Sin registro')}
              {decidedOn ? <span className="font-normal text-fg-muted"> · {decidedOn}</span> : null}
            </dd>
          </div>
        ) : null}
        {invitation.status === 'rejected' && invitation.rejectionReason ? (
          <div className="flex min-w-0 gap-1.5 sm:col-span-2">
            <dt className="shrink-0 text-fg-muted">Motivo</dt>
            <dd className="min-w-0 font-medium break-words text-fg">{invitation.rejectionReason}</dd>
          </div>
        ) : null}
      </dl>

      {pending ? (
        <div className="flex gap-2.5">
          <Button
            type="button"
            color="brand"
            className={clsx(BRAND_BUTTON_FIT, 'flex-[1.4] sm:flex-none')}
            disabled={busy}
            aria-label={`Aprobar la solicitud de ${name}`}
            onClick={onApprove}
          >
            {approving ? 'Aprobando…' : 'Aprobar'}
          </Button>
          <button
            type="button"
            className={clsx(SECONDARY_BUTTON, 'flex-1 sm:flex-none')}
            disabled={busy}
            aria-label={`Rechazar la solicitud de ${name}`}
            onClick={onReject}
          >
            Rechazar
          </button>
        </div>
      ) : invitation.status === 'approved' && invitation.createdUserId ? (
        <Link
          to={`/settings/users?user=${invitation.createdUserId}`}
          className="inline-flex min-h-11 items-center self-start text-sm font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          Abrir su cuenta
        </Link>
      ) : null}
    </li>
  )
}

function decisionLabel(status: HouseholdInvitationStatus): string {
  switch (status) {
    case 'approved':
      return 'Aprobada por'
    case 'rejected':
      return 'Rechazada por'
    case 'cancelled':
      return 'Cancelada por'
    default:
      return 'Resuelta'
  }
}
