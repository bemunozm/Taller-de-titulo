import { ArrowPathIcon, CheckIcon, ChevronRightIcon, ExclamationCircleIcon, InboxIcon } from '@heroicons/react/24/outline'
import { useMutation } from '@tanstack/react-query'
import clsx from 'clsx'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'react-toastify'
import { resendActivation } from '@/api/UserAPI'
import { RejectInvitationSheet } from '@/components/families/RejectInvitationSheet'
import { DANGER_ACTION, ListFooter } from '@/components/household/panelParts'
import { ListDetailLayout } from '@/components/household/ListDetailLayout'
import { StatusChip } from '@/components/onboarding/StatusChip'
import { BottomSheet, BottomSheetBody, BottomSheetFooter, BottomSheetHeader } from '@/components/ui/BottomSheet'
import { Button } from '@/components/ui/Button'
import { StateBox } from '@/components/visits/VisitsPageStates'
import { BRAND_BUTTON_FIT, SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import {
  INVITATION_STATUS_LABEL,
  describeApproveError,
  describeOccupancy,
  formatInvitationDate,
  invitationErrorMeansStale,
  type InvitationTone,
} from '@/helpers/householdInvitations'
import {
  EMPTY_INVITATIONS_TITLE,
  INVITATION_FILTER_OPTIONS,
  type InvitationStatusFilter,
} from '@/helpers/invitationFilters'
import { formatAgo } from '@/helpers/notifications'
import { getInitials } from '@/helpers/visitsView'
import { useInvitationActions, useInvitationList } from '@/hooks/useHouseholdInvitations'
import { useIsDesktop } from '@/hooks/useMediaQuery'
import { useNow } from '@/hooks/useNow'
import { usePermissions } from '@/hooks/usePermissions'
import { householdUnitLabel, type HouseholdInvitationStatus } from '@/types/household'
import type { AdminInvitation, ApproveInvitationResult } from '@/types/householdInvitations'

interface HouseholdInvitationsSectionProps {
  status: InvitationStatusFilter
  onStatusChange: (status: InvitationStatusFilter) => void
  /** Solicitud elegida (`?invitation=`): el enlace de una notificación o la fila tocada. */
  highlightId: string | null
  /** Se llama al elegir (o soltar con `null`) una solicitud, para dejarla en la URL. */
  onSelect?: (id: string | null) => void
  /** Cuántas esperan decisión (el contador de la pestaña): se muestra en el filtro "Pendientes". */
  pendingCount?: number
}

/** Un error de aprobar queda atado a la solicitud que lo causó: no se muestra en otro panel. */
interface ActionError {
  id: string
  message: string
}

const STATUS_TONE: Record<HouseholdInvitationStatus, InvitationTone> = {
  pending: 'warning',
  approved: 'success',
  rejected: 'danger',
  cancelled: 'muted',
  expired: 'muted',
}

const PURGED = 'Dato eliminado'

/** Antes de aprobar: la administración es quien verifica; y el motivo del rechazo lo lee el titular. */
export const ADMIN_REVIEW_NOTE =
  'Antes de aprobar, confirma la identidad de la persona y su vínculo con el hogar. Al rechazar, no indiques en el motivo si la persona ya tiene cuenta en otro hogar.'

/** Lo que pasó al aprobar: la cuenta se creó y el correo salió o no. */
interface ApprovalResult {
  /** La solicitud tal como quedó, para seguir mostrándola aunque la lista (por estado) ya no la traiga. */
  invitation: AdminInvitation
  name: string
  email: string
  userId: string | null
  emailSent: boolean
}

/**
 * "Solicitudes": lo que los titulares piden y la administración decide (`users.create`). Lista a todo el ancho y,
 * al elegir una, su detalle: en PC un panel al lado, en celular una hoja. Aprobar pide confirmación dentro del
 * propio panel (crea la cuenta y envía el correo) y rechazar pide un motivo opcional. La solicitud elegida vive
 * en la URL (`?invitation=`), también la que llega por el enlace de una notificación.
 */
export function HouseholdInvitationsSection({ status, onStatusChange, highlightId, onSelect, pendingCount }: HouseholdInvitationsSectionProps) {
  const isDesktop = useIsDesktop()
  const now = useNow(60_000)
  const { hasPermission } = usePermissions()
  const canResend = hasPermission('users.update')
  const list = useInvitationList(status === 'all' ? null : status)
  const { approve, reject } = useInvitationActions()

  // La elección se refleja al instante y sigue a la URL cuando esta cambia (enlace, atrás del navegador).
  const [selectedId, setSelectedId] = useState<string | null>(highlightId)
  const [syncedHighlight, setSyncedHighlight] = useState(highlightId)
  // La fila que se eligió tocándola: su `?invitation=` lo escribimos nosotros, no llega "de fuera".
  const [pickedId, setPickedId] = useState<string | null>(null)
  if (highlightId !== syncedHighlight) {
    setSyncedHighlight(highlightId)
    setSelectedId(highlightId)
    if (highlightId !== pickedId) setPickedId(null)
  }

  const [confirmingId, setConfirmingId] = useState<string | null>(null)
  const [result, setResult] = useState<ApprovalResult | null>(null)
  const [actionError, setActionError] = useState<ActionError | null>(null)
  const [rejectTarget, setRejectTarget] = useState<AdminInvitation | null>(null)
  const [rejectError, setRejectError] = useState<string | null>(null)

  const select = (id: string | null) => {
    if (id !== selectedId) {
      setConfirmingId(null)
      setActionError(null)
      setResult(null)
    }
    setPickedId(id)
    setSelectedId(id)
    onSelect?.(id)
  }

  // Cambiar el filtro suelta la elección; quien recibe `onStatusChange` ya limpia `?invitation=` de la URL.
  const changeStatus = (next: InvitationStatusFilter) => {
    setConfirmingId(null)
    setActionError(null)
    setResult(null)
    setSelectedId(null)
    setPickedId(null)
    onStatusChange(next)
  }

  const approvingId = approve.isPending ? approve.variables : undefined

  const runApprove = (invitation: AdminInvitation) => {
    setActionError(null)
    approve.mutate(invitation.id, {
      onSuccess: (outcome) => {
        setConfirmingId((current) => (current === invitation.id ? null : current))
        setResult(buildResult(invitation, outcome))
      },
      onError: (error) => {
        const who = invitation.name ?? 'la solicitud'
        // La respuesta puede llegar con otra solicitud ya abierta: no se le cierra su confirmación ni se le muestra este error.
        setConfirmingId((current) => (current === invitation.id ? null : current))
        setActionError({ id: invitation.id, message: `No pudimos aprobar la solicitud de ${who}. ${describeApproveError(error)}` })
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
          select(null)
        },
        onError: (error) => setRejectError(error.message),
      },
    )
  }

  const highlighted = highlightId ? list.invitations.find((invitation) => invitation.id === highlightId) : undefined
  const highlightMissing = Boolean(highlightId) && !list.isLoading && !list.isError && !highlighted && !list.hasMore && result?.invitation.id !== highlightId

  // El panel muestra la elegida; en PC, sin elección, la primera (para que no quede vacío). Tras aprobar, la
  // lista por estado ya no la trae y se sigue mostrando la que quedó guardada.
  const chosen =
    (selectedId ? list.invitations.find((invitation) => invitation.id === selectedId) : undefined) ??
    (selectedId && result?.invitation.id === selectedId ? result.invitation : undefined)
  const panelInvitation = chosen ?? (!selectedId && isDesktop ? list.invitations[0] : undefined)
  const panelId = panelInvitation?.id ?? null

  const detailProps = panelInvitation
    ? {
        invitation: panelInvitation,
        confirming: confirmingId === panelInvitation.id,
        approving: approvingId === panelInvitation.id,
        busy: approve.isPending || reject.isPending,
        result: result?.invitation.id === panelInvitation.id ? result : null,
        actionError: actionError?.id === panelInvitation.id ? actionError.message : null,
        canResend,
        onAskApprove: () => {
          setActionError(null)
          setConfirmingId(panelInvitation.id)
        },
        onCancelApprove: () => setConfirmingId(null),
        onApprove: () => runApprove(panelInvitation),
        onReject: () => {
          setRejectError(null)
          setRejectTarget(panelInvitation)
        },
        onResent: () => setResult((current) => (current ? { ...current, emailSent: true } : current)),
      }
    : null

  const listContent: ReactNode = list.isLoading ? (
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
      <ul aria-label="Solicitudes para sumar a un familiar" className="flex flex-col gap-0.5">
        {list.invitations.map((invitation) => (
          <InvitationRow
            key={invitation.id}
            invitation={invitation}
            now={now}
            current={invitation.id === panelId && (isDesktop || invitation.id === selectedId)}
            highlighted={invitation.id === highlightId && highlightId !== pickedId}
            onSelect={() => select(invitation.id)}
          />
        ))}
      </ul>
      <ListFooter shown={list.invitations.length} total={list.total} hasMore={list.hasMore} isFetchingMore={list.isFetchingMore} onMore={list.fetchMore} />
    </div>
  )

  return (
    <div className="flex flex-col gap-4">
      <StatusFilter value={status} onChange={changeStatus} pendingCount={pendingCount} />

      {highlightMissing ? (
        <div role="status" className="flex flex-col items-start gap-2 rounded-xl bg-surface-2 px-3.5 py-3 text-sm text-fg-muted">
          <p>No encontramos esa solicitud entre las {status === 'all' ? 'de la lista' : INVITATION_STATUS_LABEL[status].toLowerCase() + 's'}. Puede que ya se haya resuelto.</p>
          {status !== 'all' ? (
            <button type="button" className={SECONDARY_BUTTON} onClick={() => changeStatus('all')}>
              Ver todas las solicitudes
            </button>
          ) : null}
        </div>
      ) : null}

      <ListDetailLayout
        list={listContent}
        detail={isDesktop && detailProps ? <InvitationPanel {...detailProps} /> : null}
        placeholder="Elige una solicitud para ver su detalle."
        isDesktop={isDesktop}
      />

      {!isDesktop ? (
        <BottomSheet
          open={detailProps !== null && selectedId === panelId && rejectTarget === null}
          onClose={() => select(null)}
          size="md"
          desktopSurface="surface"
          spacious
        >
          <BottomSheetHeader title={panelInvitation?.name ?? PURGED} hideTitle />
          {detailProps ? <InvitationSheetContent {...detailProps} /> : null}
        </BottomSheet>
      ) : null}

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

function buildResult(invitation: AdminInvitation, outcome: ApproveInvitationResult): ApprovalResult {
  const name = outcome.user?.name || outcome.invitation?.name || invitation.name || 'la persona'
  const email = outcome.user?.email || outcome.invitation?.email || invitation.email || 'su correo'
  return {
    invitation: { ...(outcome.invitation ?? invitation), status: 'approved', household: outcome.invitation?.household ?? invitation.household },
    name,
    email,
    userId: outcome.user?.id ?? invitation.createdUserId,
    emailSent: outcome.activationEmailSent,
  }
}

// ---------------------------------------------------------------------------------------------
// Filtro y esqueleto
// ---------------------------------------------------------------------------------------------

function StatusFilter({
  value,
  onChange,
  pendingCount,
}: {
  value: InvitationStatusFilter
  onChange: (status: InvitationStatusFilter) => void
  pendingCount?: number
}) {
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
            {option.value === 'pending' && pendingCount !== undefined && pendingCount > 0 ? `${option.label} · ${pendingCount}` : option.label}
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
        <span key={slot} aria-hidden="true" className="h-16 rounded-2xl bg-surface-2" />
      ))}
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// La lista: una fila por solicitud
// ---------------------------------------------------------------------------------------------

function unitOf(invitation: AdminInvitation): string {
  return householdUnitLabel(invitation.family.unit) || invitation.family.name || 'un hogar'
}

interface InvitationRowProps {
  invitation: AdminInvitation
  now: Date
  /** Es la que muestra el panel. */
  current: boolean
  /** Llegó elegida desde la URL: se lleva a la vista y recibe el foco. */
  highlighted: boolean
  onSelect: () => void
}

function InvitationRow({ invitation, now, current, highlighted, onSelect }: InvitationRowProps) {
  const rowRef = useRef<HTMLLIElement>(null)
  const name = invitation.name ?? PURGED
  const ago = formatAgo(invitation.createdAt, now.getTime())

  useEffect(() => {
    if (!highlighted) return
    rowRef.current?.scrollIntoView?.({ block: 'center' })
    rowRef.current?.focus({ preventScroll: true })
  }, [highlighted])

  return (
    <li
      ref={rowRef}
      tabIndex={-1}
      aria-current={current ? 'true' : undefined}
      data-row-id={invitation.id}
      className={clsx('rounded-2xl outline-none', current && 'bg-selected ring-2 ring-accent ring-inset')}
    >
      <button
        type="button"
        onClick={onSelect}
        className="flex min-h-[60px] w-full items-center gap-3 rounded-2xl p-3 text-left focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent pointer-fine:hover:bg-surface-2/60"
      >
        <Avatar name={name} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-[15px] font-semibold text-fg" title={name}>
            {name}
          </span>
          <span className="truncate text-[13px] text-fg-muted">
            {[unitOf(invitation), invitation.requestedBy ? `la pidió ${invitation.requestedBy.name}` : null, ago || null].filter(Boolean).join(' · ')}
          </span>
        </span>
        <StatusChip tone={STATUS_TONE[invitation.status]}>{INVITATION_STATUS_LABEL[invitation.status]}</StatusChip>
        <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-fg-muted lg:hidden" />
      </button>
    </li>
  )
}

function Avatar({ name, large = false }: { name: string; large?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={clsx(
        'flex shrink-0 items-center justify-center rounded-full bg-selected font-semibold text-accent',
        large ? 'size-14 text-base' : 'size-10 text-sm',
      )}
    >
      {getInitials(name) || '·'}
    </span>
  )
}

// ---------------------------------------------------------------------------------------------
// El detalle: panel en PC, hoja en celular
// ---------------------------------------------------------------------------------------------

interface InvitationDetailProps {
  invitation: AdminInvitation
  /** Pregunta "¿Aprobar a X?" abierta dentro del panel. */
  confirming: boolean
  approving: boolean
  /** Hay otra acción en curso: se deshabilitan los botones para no cruzar dos decisiones. */
  busy: boolean
  result: ApprovalResult | null
  actionError: string | null
  /** Solo quien puede editar usuarios reenvía el correo de activación desde aquí. */
  canResend: boolean
  onAskApprove: () => void
  onCancelApprove: () => void
  onApprove: () => void
  onReject: () => void
  onResent: () => void
}

function InvitationPanel(props: InvitationDetailProps) {
  return (
    <section
      aria-label="Detalle de la solicitud"
      className="flex min-h-0 flex-col overflow-hidden rounded-[22px] border border-hairline bg-surface shadow-card motion-safe:animate-panel-in"
    >
      <div className="min-h-0 flex-1 overflow-y-auto p-5">
        <InvitationDetailBody {...props} />
      </div>
      <InvitationActions {...props} variant="panel" />
    </section>
  )
}

function InvitationSheetContent(props: InvitationDetailProps) {
  return (
    <>
      <BottomSheetBody className="pt-1">
        <InvitationDetailBody {...props} />
      </BottomSheetBody>
      <BottomSheetFooter>
        <InvitationActions {...props} variant="sheet" />
      </BottomSheetFooter>
    </>
  )
}

function InvitationDetailBody({ invitation, confirming, approving, result, actionError, canResend, onCancelApprove, onApprove, onResent }: InvitationDetailProps) {
  const name = invitation.name ?? PURGED
  const pending = invitation.status === 'pending'
  const requestedOn = formatInvitationDate(invitation.createdAt)
  const decidedOn = formatInvitationDate(invitation.decidedAt)
  const unit = unitOf(invitation)
  const household = invitation.household
  const occupancy = household ? describeOccupancy(household, invitation.status) : null
  const requestedBy = invitation.requestedBy?.name ?? 'Un titular que ya no está'

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-start gap-3.5">
        <Avatar name={name} large />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h3 className="text-lg leading-snug font-semibold break-words text-fg">{name}</h3>
          <p className="text-sm break-words text-fg-muted">Quiere sumarse a {unit}</p>
        </div>
        <StatusChip tone={STATUS_TONE[invitation.status]}>{INVITATION_STATUS_LABEL[invitation.status]}</StatusChip>
      </div>

      {result ? <ApprovalNotice result={result} canResend={canResend} onResent={onResent} /> : null}

      <dl className="flex flex-col gap-2 text-sm">
        {invitation.name === null ? (
          <DetailRow label="Contacto">Los datos de contacto se eliminaron por privacidad.</DetailRow>
        ) : (
          <>
            {invitation.rut ? <DetailRow label="RUT">{invitation.rut}</DetailRow> : null}
            {invitation.email ? <DetailRow label="Correo">{invitation.email}</DetailRow> : null}
            {invitation.phone ? <DetailRow label="Teléfono">{invitation.phone}</DetailRow> : null}
            {invitation.age ? <DetailRow label="Edad">{invitation.age} años</DetailRow> : null}
          </>
        )}
        <DetailRow label="Hogar">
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
          {householdUnitLabel(invitation.family.unit) ? <span className="font-normal text-fg-muted"> · {householdUnitLabel(invitation.family.unit)}</span> : null}
        </DetailRow>
        {occupancy ? <DetailRow label="Ocupación">{occupancy}</DetailRow> : null}
        <DetailRow label="Pedida por">
          {requestedBy}
          {requestedOn ? <span className="font-normal text-fg-muted"> · {requestedOn}</span> : null}
        </DetailRow>
        {!pending && (invitation.decidedBy || decidedOn) ? (
          <DetailRow label={decisionLabel(invitation.status)}>
            {invitation.decidedBy?.name ?? (invitation.status === 'expired' ? 'Venció sin respuesta' : 'Sin registro')}
            {decidedOn ? <span className="font-normal text-fg-muted"> · {decidedOn}</span> : null}
          </DetailRow>
        ) : null}
        {invitation.status === 'rejected' && invitation.rejectionReason ? <DetailRow label="Motivo">{invitation.rejectionReason}</DetailRow> : null}
      </dl>

      {actionError ? (
        <p role="alert" className="flex items-start gap-2 rounded-xl bg-danger/10 px-3.5 py-3 text-sm leading-snug text-danger">
          <ExclamationCircleIcon aria-hidden="true" className="mt-px size-[18px] shrink-0" />
          {actionError}
        </p>
      ) : null}

      {pending && !result ? (
        confirming ? (
          <div className="flex flex-col gap-3 rounded-2xl bg-selected p-4">
            <div className="flex flex-col gap-1">
              <p className="text-[15px] font-semibold text-fg">¿Aprobar a {name}?</p>
              <p className="text-sm leading-snug text-fg-muted">
                Se crea su cuenta como residente de {unit} y le enviamos el correo de activación. Esto no se puede deshacer desde aquí.
              </p>
            </div>
            <div className="flex justify-end gap-2.5">
              <button type="button" className={SECONDARY_BUTTON} disabled={approving} onClick={onCancelApprove}>
                Volver
              </button>
              <Button type="button" color="brand" className={BRAND_BUTTON_FIT} disabled={approving} onClick={onApprove}>
                {approving ? 'Aprobando…' : 'Sí, aprobar'}
              </Button>
            </div>
          </div>
        ) : (
          <p className="flex items-start gap-2 rounded-xl bg-surface-2 px-3.5 py-3 text-[13px] leading-snug text-fg-muted">
            <ExclamationCircleIcon aria-hidden="true" className="mt-px size-4 shrink-0" />
            {ADMIN_REVIEW_NOTE}
          </p>
        )
      ) : null}
    </div>
  )
}

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-3">
      <dt className="text-fg-muted">{label}</dt>
      <dd className="min-w-0 font-medium break-words text-fg">{children}</dd>
    </div>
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

/** Acciones del pie: Aprobar y Rechazar mientras está pendiente; "Abrir su cuenta" cuando ya hay cuenta. */
function InvitationActions({ invitation, confirming, busy, result, onAskApprove, onReject, variant }: InvitationDetailProps & { variant: 'panel' | 'sheet' }) {
  const name = invitation.name ?? PURGED
  const pending = invitation.status === 'pending'
  const accountId = result?.userId ?? invitation.createdUserId
  const showDecision = pending && !result && !confirming

  const showAccountLink = Boolean(accountId) && !showDecision && result?.emailSent !== false && (result !== null || invitation.status === 'approved')

  if (!showDecision && !showAccountLink) return null

  const wrapper = variant === 'panel' ? 'flex items-center justify-between gap-2 border-t border-hairline px-5 py-3' : 'flex items-center gap-2.5'

  return (
    <div className={wrapper}>
      {showDecision ? (
        <>
          <button
            type="button"
            className={clsx(DANGER_ACTION, variant === 'sheet' && 'flex-1 border border-border bg-surface text-danger')}
            disabled={busy}
            aria-label={`Rechazar la solicitud de ${name}`}
            onClick={onReject}
          >
            Rechazar
          </button>
          <Button
            type="button"
            color="brand"
            className={clsx(BRAND_BUTTON_FIT, variant === 'sheet' ? 'flex-[1.4]' : 'min-w-36')}
            disabled={busy}
            aria-label={`Aprobar la solicitud de ${name}`}
            onClick={onAskApprove}
          >
            Aprobar
          </Button>
        </>
      ) : accountId ? (
        <Link to={`/settings/users?user=${accountId}`} className={clsx(SECONDARY_BUTTON, variant === 'sheet' ? 'w-full' : 'ml-auto')}>
          Abrir su cuenta
          <ChevronRightIcon aria-hidden="true" className="size-4" />
        </Link>
      ) : null}
    </div>
  )
}

/** Resultado de aprobar: verde si el correo salió; ámbar, con "Reenviar el correo", si no salió. */
function ApprovalNotice({ result, canResend, onResent }: { result: ApprovalResult; canResend: boolean; onResent: () => void }) {
  const resend = useMutation({
    mutationFn: (userId: string) => resendActivation(userId),
    onSuccess: (outcome) => {
      if (outcome.activationEmailSent) onResent()
    },
  })
  const sent = result.emailSent
  const failedAgain = resend.isSuccess && !resend.data.activationEmailSent

  return (
    <div role={sent ? 'status' : 'alert'} className={clsx('flex flex-col gap-3 rounded-2xl p-4', sent ? 'bg-success/10' : 'bg-warning/10')}>
      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className={clsx('flex size-8 shrink-0 items-center justify-center rounded-full', sent ? 'bg-success/14 text-success' : 'bg-warning/18 text-warning')}
        >
          {sent ? <CheckIcon className="size-[18px]" /> : <ExclamationCircleIcon className="size-[18px]" />}
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <p className="text-[15px] font-semibold text-fg">
            {sent ? `Aprobaste la solicitud de ${result.name}` : `Se creó la cuenta de ${result.name}, pero el correo no salió`}
          </p>
          <p className="text-sm leading-snug text-fg-muted">
            {sent
              ? `Le enviamos el correo de activación a ${result.email}.`
              : canResend && result.userId
                ? 'No pudimos enviar el correo de activación. Puedes reenviarlo ahora o hacerlo más tarde desde su cuenta.'
                : 'No pudimos enviar el correo de activación. Reenvíalo desde Usuarios, en el detalle de su cuenta.'}
          </p>
        </div>
      </div>
      {!sent && result.userId && !canResend ? (
        <div>
          <Link to={`/settings/users?user=${result.userId}`} className={SECONDARY_BUTTON}>
            Abrir su cuenta
          </Link>
        </div>
      ) : null}
      {!sent && canResend && result.userId ? (
        <div className="flex flex-col gap-2">
          {resend.isError ? <p className="text-[13px] leading-snug text-danger">{resend.error.message}</p> : null}
          {failedAgain ? <p className="text-[13px] leading-snug text-danger">El correo no salió otra vez. Inténtalo de nuevo en unos minutos.</p> : null}
          <div className="flex flex-wrap gap-2.5">
            <Button
              type="button"
              color="brand"
              className={BRAND_BUTTON_FIT}
              disabled={resend.isPending}
              onClick={() => {
                if (result.userId) resend.mutate(result.userId)
              }}
            >
              {resend.isPending ? 'Enviando…' : 'Reenviar el correo'}
            </Button>
            <Link to={`/settings/users?user=${result.userId}`} className={SECONDARY_BUTTON}>
              Abrir su cuenta
            </Link>
          </div>
        </div>
      ) : null}
    </div>
  )
}
