import { ArrowLeftEndOnRectangleIcon, ArrowRightEndOnRectangleIcon, UserIcon } from '@heroicons/react/16/solid'
import clsx from 'clsx'
import { memo, type MouseEvent, type ReactNode } from 'react'
import { ConfirmInlineButton } from '@/components/ui/ConfirmInlineButton'
import {
  formatChileanPlate,
  formatClock,
  formatUnitLabel,
  getAgendaTime,
  getStaffRowAction,
  type AgendaSection,
} from '@/helpers/visitsView'
import { getEffectiveVisitStatus, getVisitPlate } from '@/helpers/visitStatus'
import type { VisitCheckKind } from '@/hooks/useVisitCheck'
import { useVisitPermissions } from '@/hooks/useVisitPermissions'
import type { Visit } from '@/types/index'
import { LicensePlate } from './LicensePlate'
import { VisitorAvatar } from './VisitorAvatar'
import { VisitStatusBadge } from './VisitStatusBadge'

export interface AgendaRowProps {
  visit: Visit
  section: AgendaSection
  now: Date
  selected: boolean
  onSelect: (visit: Visit) => void
  /** Tarjeta apilada (celular) en lugar de fila de la agenda. */
  compact: boolean
  /** Entrada y salida solo aparecen en la pestaña "Hoy". */
  withActions: boolean
  busy: boolean
  onCheck: (kind: VisitCheckKind, visit: Visit) => void
}

/** Lo que cada fila muestra de "dónde va": la unidad en negrita y el anfitrión. */
function getDestination(visit: Visit): { unit: string | null; host: string | null } {
  return { unit: formatUnitLabel(visit.family?.unit), host: visit.host?.name ?? null }
}

/** Quien lee: el RUT si hay; si no, el motivo o nada. */
function getSubline(visit: Visit): string {
  return visit.visitorRut || visit.reason || ''
}

/**
 * Fila de la agenda. Con el mouse se selecciona en cualquier parte de la fila;
 * con teclado y lector de pantalla, con el botón del nombre ("Ver detalle de
 * …", `aria-pressed` si es la elegida). La acción de la fila es un botón
 * hermano, no uno anidado dentro de otro. Va en `memo`: con callbacks estables
 * solo se repinta si cambian sus datos, la hora, la selección o su estado
 * ocupado.
 */
export const AgendaRow = memo(function AgendaRow({
  visit,
  section,
  now,
  selected,
  onSelect,
  compact,
  withActions,
  busy,
  onCheck,
}: AgendaRowProps) {
  const time = getAgendaTime(visit, section, now)
  const status = getEffectiveVisitStatus(visit, now)
  const destination = getDestination(visit)
  const plate = visit.type === 'vehicular' ? getVisitPlate(visit) : null
  const subline = getSubline(visit)

  // Los botones de adentro (nombre y acción de la fila) manejan su propio clic.
  const handleClick = (event: MouseEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest('button')) return
    onSelect(visit)
  }

  const nameButton = (
    <button
      type="button"
      aria-label={`Ver detalle de ${visit.visitorName}`}
      aria-pressed={selected}
      onClick={() => onSelect(visit)}
      className="block max-w-full cursor-pointer truncate rounded-sm text-left text-[15px] font-semibold text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
    >
      {visit.visitorName}
    </button>
  )

  const action = (
    <RowAction
      visit={visit}
      section={section}
      now={now}
      selected={selected}
      compact={compact}
      withActions={withActions}
      busy={busy}
      onCheck={onCheck}
    />
  )

  const interaction = { onClick: handleClick, 'data-agenda-row': '' }

  if (compact) {
    const where = [destination.unit, plate ? formatChileanPlate(plate) : visit.type === 'vehicular' ? 'En vehículo' : 'a pie']
      .filter(Boolean)
      .join(' · ')
    return (
      <div
        {...interaction}
        className={clsx(
          'flex cursor-pointer flex-col gap-2.5 rounded-2xl border border-hairline p-3.5 shadow-card',
          selected ? 'bg-selected' : 'bg-surface',
        )}
      >
        <div className="flex items-start gap-3">
          <span className="flex w-14 shrink-0 flex-col tabular-nums">
            <b className="text-lg font-semibold">{time.primary}</b>
            <small className="text-xs text-fg-muted">{time.secondary}</small>
          </span>
          <VisitorAvatar name={visit.visitorName} />
          <span className="min-w-0 flex-1">
            {nameButton}
            <small className="block truncate text-xs text-fg-muted">{where}</small>
          </span>
        </div>
        <div className="flex items-center justify-between gap-3">
          <VisitStatusBadge status={status} />
          {action}
        </div>
      </div>
    )
  }

  return (
    <div
      {...interaction}
      className={clsx(
        'grid min-h-[72px] cursor-pointer grid-cols-[76px_minmax(0,2fr)_minmax(0,1.1fr)_110px_170px_200px] items-center gap-4 rounded-[14px] px-4',
        'transition-colors duration-150 ease-(--ease-out) motion-reduce:transition-none',
        selected ? 'bg-selected' : 'pointer-fine:hover:bg-surface-2',
      )}
    >
      <span className="flex flex-col tabular-nums">
        <b className="text-xl font-semibold tracking-[-0.01em]">{time.primary}</b>
        <small className="text-xs text-fg-muted">{time.secondary}</small>
      </span>
      <span className="flex min-w-0 items-center gap-3">
        <VisitorAvatar name={visit.visitorName} />
        <span className="min-w-0">
          {nameButton}
          {subline ? <small className="block truncate text-xs text-fg-muted">{subline}</small> : null}
        </span>
      </span>
      <span className="min-w-0">
        {destination.unit ? <b className="block truncate font-semibold text-fg">{destination.unit}</b> : null}
        {destination.host ? (
          <small className={clsx('block truncate text-xs', destination.unit ? 'text-fg-muted' : 'text-sm text-fg')}>
            {destination.host}
          </small>
        ) : null}
      </span>
      <span>
        {plate ? (
          <LicensePlate plate={plate} />
        ) : visit.type === 'vehicular' ? (
          <span className="text-sm text-fg">En vehículo</span>
        ) : (
          <span className="flex items-center gap-2 text-sm text-fg">
            <UserIcon aria-hidden="true" className="size-4 text-fg-muted" />A pie
          </span>
        )}
      </span>
      <span>
        <VisitStatusBadge status={status} />
      </span>
      <span className="flex justify-end">{action}</span>
    </div>
  )
})

interface RowActionProps {
  visit: Visit
  section: AgendaSection
  now: Date
  selected: boolean
  compact: boolean
  withActions: boolean
  busy: boolean
  onCheck: (kind: VisitCheckKind, visit: Visit) => void
}

function RowAction({ visit, section, now, selected, compact, withActions, busy, onCheck }: RowActionProps): ReactNode {
  const { canCheckIn, canCheckOut } = useVisitPermissions()

  if (!withActions) return null
  if (section === 'awaiting') {
    return <small className="text-xs text-fg-muted">Esperando al residente</small>
  }

  const action = getStaffRowAction(visit, now)
  const variant = selected ? 'brand' : 'quiet'

  if (action.kind === 'check-in' && canCheckIn) {
    return (
      <ConfirmInlineButton
        variant={variant}
        icon={ArrowRightEndOnRectangleIcon}
        confirmLabel="Confirmar entrada"
        busy={busy}
        busyLabel="Registrando…"
        onConfirm={() => onCheck('check-in', visit)}
      >
        {compact ? 'Entrada' : 'Registrar entrada'}
      </ConfirmInlineButton>
    )
  }
  if (action.kind === 'check-out' && canCheckOut) {
    return (
      <ConfirmInlineButton
        variant={variant}
        icon={ArrowLeftEndOnRectangleIcon}
        confirmLabel="Confirmar salida"
        busy={busy}
        busyLabel="Registrando…"
        onConfirm={() => onCheck('check-out', visit)}
      >
        {compact ? 'Salida' : 'Registrar salida'}
      </ConfirmInlineButton>
    )
  }
  if (action.kind === 'not-yet') {
    return <small className="text-xs text-fg-muted">Válida desde las {formatClock(action.from)}</small>
  }
  return null
}
