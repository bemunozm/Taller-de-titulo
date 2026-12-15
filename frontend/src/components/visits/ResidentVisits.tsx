import {
  EllipsisVerticalIcon,
  MagnifyingGlassIcon,
  PencilIcon,
  PlusIcon,
  ShareIcon,
  TrashIcon,
  UserIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline'
import { useMemo, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/Button'
import { Dropdown, DropdownButton, DropdownItem, DropdownMenu } from '@/components/ui/Dropdown'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import {
  classifyResidentVisits,
  formatCurrentPassCount,
  formatUnitLabel,
  getVisitPassFacts,
  isCurrentVisit,
  matchesVisitSearch,
} from '@/helpers/visitsView'
import { canCancelVisit, canDeleteVisit, canEditVisit, canShowVisitQr } from '@/helpers/visitStatus'
import { findPendingArrival } from '@/hooks/useArrivalRequest'
import { usePendingResponses } from '@/hooks/useNotifications'
import { useNow } from '@/hooks/useNow'
import { usePermissions } from '@/hooks/usePermissions'
import { useVisitPermissions } from '@/hooks/useVisitPermissions'
import { useVisitQrActions } from '@/hooks/useVisitQrActions'
import type { Visit } from '@/types/index'
import { ArrivalRequestCard } from './ArrivalRequestCard'
import { PASS_MUTED_TEXT_CLASS, VisitPass } from './VisitPass'
import { PassSkeletons, StateBox, VisitsLoadError } from './VisitsPageStates'
import { VisitQr } from './VisitQr'
import { BRAND_BUTTON_FIT, ON_PASS_BUTTON, SECONDARY_BUTTON } from './visitButtonStyles'

export interface ResidentVisitsProps {
  visits: ReadonlyArray<Visit>
  isLoading: boolean
  isError: boolean
  onRetry: () => void
  onCreate: () => void
  onOpenPass: (visit: Visit) => void
  onEdit: (visit: Visit) => void
  onCancel: (visit: Visit) => void
  onDelete: (visit: Visit) => void
  onInviteAgain: (visit: Visit) => void
}

type Segment = 'current' | 'history'

/**
 * Vista del residente: sus visitas como pases. Arriba, la solicitud de llegada
 * del citófono si hay una; después Vigentes / Historial, buscador y la grilla.
 */
export function ResidentVisits({
  visits,
  isLoading,
  isError,
  onRetry,
  onCreate,
  onOpenPass,
  onEdit,
  onCancel,
  onDelete,
  onInviteAgain,
}: ResidentVisitsProps) {
  const now = useNow()
  const { user } = usePermissions()
  const { canCreate } = useVisitPermissions()
  const { items: notifications } = usePendingResponses()
  const [segment, setSegment] = useState<Segment>('current')
  const [query, setQuery] = useState('')

  // La solicitud en curso ya se atiende en su tarjeta: su visita "por aprobar" no se repite como pase.
  const arrivalVisitId = findPendingArrival(notifications)?.visitId ?? null
  const { current, history } = useMemo(
    () => classifyResidentVisits(visits.filter((visit) => visit.id !== arrivalVisitId), now),
    [visits, arrivalVisitId, now],
  )

  const shown = useMemo(
    () => (segment === 'current' ? current : history).filter((visit) => matchesVisitSearch(visit, query)),
    [segment, current, history, query],
  )

  const unitLabel = formatUnitLabel(user?.family?.unit)
  const subtitle = [unitLabel, isLoading || isError ? null : formatCurrentPassCount(current.length)]
    .filter(Boolean)
    .join(' · ')
  const hasQuery = query.trim() !== ''

  return (
    <div className="flex flex-col gap-5 lg:gap-[22px]">
      <header className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h1 className="text-2xl font-semibold tracking-[-0.02em] text-fg lg:text-[28px]">Visitas</h1>
          {subtitle ? <p className="text-sm text-fg-muted">{subtitle}</p> : null}
        </div>
        {canCreate ? (
          <Button color="brand" aria-label="Nueva visita" className={BRAND_BUTTON_FIT} onClick={onCreate}>
            <PlusIcon aria-hidden="true" className="size-[18px]" />
            <span aria-hidden="true" className="lg:hidden">
              Nueva
            </span>
            <span aria-hidden="true" className="max-lg:hidden">
              Nueva visita
            </span>
          </Button>
        ) : null}
      </header>

      <ArrivalRequestCard />

      {isLoading ? (
        <PassSkeletons />
      ) : isError ? (
        <VisitsLoadError onRetry={onRetry} />
      ) : visits.length === 0 ? (
        <StateBox
          icon={UserIcon}
          title="Aún no tienes visitas"
          description="Crea un pase y compártelo para que entren sin esperar."
          action={canCreate ? <NewVisitButton onClick={onCreate} /> : null}
        />
      ) : (
        <>
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <SegmentedControl
              aria-label="Qué visitas ver"
              className="self-start"
              options={[
                { value: 'current', label: `Vigentes (${current.length})` },
                { value: 'history', label: 'Historial' },
              ]}
              value={segment}
              onChange={setSegment}
            />
            <label className="flex h-11 items-center gap-2 rounded-xl border border-border bg-surface px-3.5 text-fg-muted transition-[border-color,box-shadow] duration-150 ease-(--ease-out) focus-within:border-accent focus-within:ring-[3px] focus-within:ring-selected motion-reduce:transition-none lg:w-[300px]">
              <MagnifyingGlassIcon aria-hidden="true" className="size-[18px] shrink-0" />
              <input
                type="search"
                aria-label="Buscar visita"
                placeholder="Buscar por nombre o patente"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                className="min-w-0 flex-1 bg-transparent text-base text-fg outline-none placeholder:text-fg-muted lg:text-sm"
              />
            </label>
          </div>

          {shown.length > 0 ? (
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(320px,100%),1fr))] gap-5">
              {shown.map((visit) => (
                <li key={visit.id} className="flex">
                  <ResidentPassCard
                    visit={visit}
                    now={now}
                    onOpenPass={onOpenPass}
                    onEdit={onEdit}
                    onCancel={onCancel}
                    onDelete={onDelete}
                    onInviteAgain={onInviteAgain}
                  />
                </li>
              ))}
            </ul>
          ) : hasQuery ? (
            <StateBox
              icon={MagnifyingGlassIcon}
              title={`Ninguna visita coincide con "${query.trim()}"`}
              description="Revisa la patente o busca por nombre."
              action={
                <button type="button" className={SECONDARY_BUTTON} onClick={() => setQuery('')}>
                  Limpiar búsqueda
                </button>
              }
            />
          ) : segment === 'current' ? (
            <StateBox
              icon={UserIcon}
              title="No tienes pases vigentes"
              description="Cuando invites a alguien, su pase aparecerá aquí."
              action={canCreate ? <NewVisitButton onClick={onCreate} /> : null}
            />
          ) : (
            <StateBox
              icon={UserIcon}
              title="Aún no hay historial"
              description="Las visitas que terminen, venzan o se cancelen quedarán aquí."
            />
          )}
        </>
      )}
    </div>
  )
}

interface NewVisitButtonProps {
  onClick: () => void
}

function NewVisitButton({ onClick }: NewVisitButtonProps) {
  return (
    <Button color="brand" className={BRAND_BUTTON_FIT} onClick={onClick}>
      Nueva visita
    </Button>
  )
}

interface ResidentPassCardProps {
  visit: Visit
  now: Date
  onOpenPass: (visit: Visit) => void
  onEdit: (visit: Visit) => void
  onCancel: (visit: Visit) => void
  onDelete: (visit: Visit) => void
  onInviteAgain: (visit: Visit) => void
}

function ResidentPassCard({ visit, now, onOpenPass, onEdit, onCancel, onDelete, onInviteAgain }: ResidentPassCardProps) {
  const { canUpdate, canDelete } = useVisitPermissions()
  const facts = getVisitPassFacts(visit, now)
  const { qrRef, isBusy, share } = useVisitQrActions({
    filename: `visita-${visit.id.slice(0, 8)}`,
    shareText: `Pase de visita para ${visit.visitorName}. Muéstralo en la entrada.`,
    shortCode: visit.shortCode,
  })

  const isHistory = !isCurrentVisit(visit, now)
  const hasQr = canShowVisitQr(visit)
  const canShare = hasQr && facts.status === 'pending' && visit.usedCount === 0

  const canEditItem = canUpdate && canEditVisit(facts.status)
  const canCancelItem = canUpdate && canCancelVisit(facts.status)
  const canDeleteItem = canDelete && canDeleteVisit(visit, now)
  const hasMenu = canEditItem || canCancelItem || canDeleteItem

  const menu = hasMenu ? (
    <Dropdown>
      <DropdownButton
        as="button"
        type="button"
        aria-label={`Más acciones de ${visit.visitorName}`}
        className={`${ON_PASS_BUTTON} size-11 shrink-0 px-0`}
      >
        <EllipsisVerticalIcon aria-hidden="true" className="size-5" />
      </DropdownButton>
      <DropdownMenu anchor="top end">
        {canEditItem ? (
          <DropdownItem onClick={() => onEdit(visit)}>
            <PencilIcon className="size-4" />
            <span>Editar</span>
          </DropdownItem>
        ) : null}
        {canCancelItem ? (
          <DropdownItem onClick={() => onCancel(visit)}>
            <XMarkIcon className="size-4" />
            <span>Cancelar visita</span>
          </DropdownItem>
        ) : null}
        {canDeleteItem ? (
          <DropdownItem onClick={() => onDelete(visit)}>
            <TrashIcon className="size-4" />
            <span>Eliminar</span>
          </DropdownItem>
        ) : null}
      </DropdownMenu>
    </Dropdown>
  ) : null

  let footer: ReactNode
  if (isHistory) {
    footer = (
      <div className="flex items-center gap-3">
        <button type="button" className={`${ON_PASS_BUTTON} flex-1`} onClick={() => onInviteAgain(visit)}>
          Invitar de nuevo
        </button>
        {menu}
      </div>
    )
  } else if (facts.status === 'awaiting_approval') {
    footer = <p className={`text-[13px] ${PASS_MUTED_TEXT_CLASS}`}>Esperando tu respuesta.</p>
  } else if (hasQr) {
    footer = (
      <div className="flex items-center gap-3">
        <span aria-hidden="true" className="shrink-0 overflow-hidden rounded-lg bg-white">
          <VisitQr ref={qrRef} value={visit.qrCode} size={52} />
        </span>
        {canShare ? (
          <Button
            color="brand"
            className={`${BRAND_BUTTON_FIT} flex-1`}
            disabled={isBusy}
            onClick={() => void share()}
          >
            <ShareIcon aria-hidden="true" className="size-[18px]" />
            Compartir código
          </Button>
        ) : (
          <button type="button" className={`${ON_PASS_BUTTON} flex-1`} onClick={() => onOpenPass(visit)}>
            Ver código
          </button>
        )}
        {menu}
      </div>
    )
  } else {
    footer = (
      <div className="flex items-center gap-3">
        <p className={`flex-1 text-[13px] ${PASS_MUTED_TEXT_CLASS}`}>
          El código lo reciben solo el anfitrión y su familia.
        </p>
        {menu}
      </div>
    )
  }

  return (
    <VisitPass
      className="w-full"
      name={visit.visitorName}
      status={facts.status}
      when={facts.when}
      how={facts.how}
      uses={facts.uses}
      usesLabel={facts.usesLabel}
      dimmed={isHistory}
      footer={footer}
    />
  )
}
