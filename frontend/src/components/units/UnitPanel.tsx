import { ChevronRightIcon, HomeIcon, PauseIcon, PencilIcon, PlayIcon, PlusIcon, TrashIcon, UserGroupIcon, ArrowUturnLeftIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ConfirmDangerButton } from '@/components/household/ConfirmDangerButton'
import { DetailPanelFrame, type PanelActionsLayout } from '@/components/household/DetailPanelFrame'
import { PersonAvatars } from '@/components/household/PersonAvatars'
import { ACCENT_LINK, Fact, FactGrid, PanelActions, PanelNotice, SECTION_TITLE } from '@/components/household/panelParts'
import { actionSize } from '@/components/household/panelStyles'
import { ConfirmInlineButton } from '@/components/ui/ConfirmInlineButton'
import { PRIMARY_BUTTON } from '@/components/traceability/traceButtons'
import { SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import { describePeriod, formatDayMonth, formatLongDate } from '@/helpers/householdDates'
import { describeFloor, describePeople, describeUnitKind, getUnitState, personName, unitTitle } from '@/helpers/unitDisplay'
import { useUnitActions } from '@/hooks/useUnitActions'
import type { FamilyPermissions } from '@/hooks/useFamilyPermissions'
import type { UnitPermissions } from '@/hooks/useUnitPermissions'
import type { UnitDetail, UnitListItem, UnitOccupancy } from '@/types/index'
import { UnitReleaseSheet } from './UnitReleaseSheet'

const DETAIL_LABEL = 'Detalle de la unidad'

export interface UnitPanelProps {
  unit: UnitListItem | UnitDetail
  /** El detalle (con el historial); `undefined` mientras llega. */
  detail: UnitDetail | undefined
  permissions: UnitPermissions
  familyPermissions: FamilyPermissions
  onClose: () => void
  onEdit: (unit: UnitListItem) => void
  onAssignFamily: (unit: UnitListItem) => void
}

// ---------------------------------------------------------------------------------------------
// Historial
// ---------------------------------------------------------------------------------------------

function HistoryRow({ entry, canOpenFamily }: { entry: UnitOccupancy; canOpenFamily: boolean }) {
  const current = entry.endedAt === null
  const name = canOpenFamily && !entry.familyDeleted ? (
    <Link
      to={`/settings/families?family=${encodeURIComponent(entry.familyId)}`}
      className="truncate rounded-sm text-sm font-semibold text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:underline"
    >
      {entry.familyName}
    </Link>
  ) : (
    <span className="truncate text-sm font-semibold text-fg">{entry.familyName}</span>
  )

  return (
    <li className="flex items-start gap-3 py-2.5 [&:not(:last-child)]:border-b [&:not(:last-child)]:border-hairline">
      <span
        aria-hidden="true"
        className={clsx('mt-1.5 size-2 shrink-0 rounded-full', current ? 'bg-success' : 'bg-fg-muted/35')}
      />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-baseline gap-1.5">
          {name}
          {entry.familyDeleted ? <small className="shrink-0 text-xs text-fg-muted">(eliminada)</small> : null}
        </span>
        <small className="text-xs text-fg-muted">{describePeriod(entry.startedAt, entry.endedAt)}</small>
      </span>
      {current ? <small className="shrink-0 pt-0.5 text-xs text-fg-muted">Ahora</small> : null}
    </li>
  )
}

function UnitHistory({ detail, canOpenFamily }: { detail: UnitDetail | undefined; canOpenFamily: boolean }) {
  let body: ReactNode
  if (!detail) {
    body = (
      <div role="status" aria-busy="true" className="flex flex-col gap-2.5 motion-safe:animate-pulse">
        <span className="sr-only">Cargando el historial</span>
        {[0, 1].map((slot) => (
          <span key={slot} aria-hidden="true" className="h-10 rounded-lg bg-surface-2" />
        ))}
      </div>
    )
  } else if (!detail.occupancyHistory || detail.occupancyHistory.length === 0) {
    body = (
      <p className="rounded-xl bg-surface-2 p-3.5 text-sm text-fg-muted">Esta unidad aún no ha tenido familias.</p>
    )
  } else {
    body = (
      <ul aria-label="Familias que han vivido aquí">
        {detail.occupancyHistory.map((entry) => (
          <HistoryRow key={entry.id} entry={entry} canOpenFamily={canOpenFamily} />
        ))}
      </ul>
    )
  }

  return (
    <section aria-labelledby="unit-history-title" className="flex flex-col gap-1.5">
      <h3 id="unit-history-title" className={SECTION_TITLE}>
        Historial
      </h3>
      {body}
    </section>
  )
}

// ---------------------------------------------------------------------------------------------
// Cuerpo
// ---------------------------------------------------------------------------------------------

function UnitFacts({ unit }: { unit: UnitListItem }) {
  const state = getUnitState(unit)
  const floor = describeFloor(unit.floor)
  return (
    <FactGrid>
      {unit.block ? <Fact label="Bloque">{unit.block}</Fact> : null}
      <Fact label="Número">{unit.number}</Fact>
      {unit.type ? <Fact label="Tipo">{unit.type}</Fact> : null}
      {floor ? <Fact label="Piso">{floor}</Fact> : null}
      <Fact label="En el citófono">Las visitas marcan {unit.identifier}</Fact>
      {state === 'inactive' && unit.deactivatedAt ? (
        <>
          <Fact label="Desactivada">{formatLongDate(unit.deactivatedAt)}</Fact>
          {unit.deactivatedBy ? <Fact label="Por">{personName(unit.deactivatedBy)}</Fact> : null}
        </>
      ) : (
        <Fact label="Creada">{formatLongDate(unit.createdAt) ?? '—'}</Fact>
      )}
    </FactGrid>
  )
}

function CurrentFamilyBlock({ unit, canOpenFamily }: { unit: UnitListItem; canOpenFamily: boolean }) {
  const family = unit.currentFamily
  if (!family) return null

  return (
    <section aria-labelledby="unit-lives-title" className="flex flex-col gap-2.5">
      <div className="flex min-h-8 items-center justify-between gap-3">
        <h3 id="unit-lives-title" className={SECTION_TITLE}>
          Vive aquí
        </h3>
        {canOpenFamily ? (
          <Link to={`/settings/families?family=${encodeURIComponent(family.id)}`} className={ACCENT_LINK}>
            Ver la familia
            <ChevronRightIcon aria-hidden="true" className="size-3.5" />
          </Link>
        ) : null}
      </div>
      <div className="flex items-center gap-3">
        <PersonAvatars people={family.memberPreview} total={family.memberCount} max={4} />
        <div className="flex min-w-0 flex-col">
          <b title={family.name} className="truncate text-[15px] font-semibold text-fg">
            {family.name}
          </b>
          <small className="text-[13px] text-fg-muted">
            {describePeople(family.memberCount)}
            {family.digitalConciergeEnabled ? ' · conserje digital encendido' : ''}
          </small>
        </div>
      </div>
    </section>
  )
}

function UnitBody({
  unit,
  detail,
  permissions,
  familyPermissions,
  onAssignFamily,
}: Pick<UnitPanelProps, 'unit' | 'detail' | 'permissions' | 'familyPermissions' | 'onAssignFamily'>) {
  const state = getUnitState(unit)
  const canOpenFamily = familyPermissions.canRead
  const canAssign = permissions.canUpdate && familyPermissions.canRead && familyPermissions.canUpdate
  const canCreateFamily = familyPermissions.canCreate

  return (
    <>
      {state === 'deleted' ? (
        <PanelNotice icon={TrashIcon} tone="muted" title={unit.deletedAt ? `Eliminada el ${formatDayMonth(unit.deletedAt)}` : 'Eliminada'}>
          {unit.deletedBy ? `Por ${personName(unit.deletedBy)}. ` : ''}No aparece en las listas ni en el citófono. Restaurarla la devuelve sin familia.
        </PanelNotice>
      ) : null}

      {state === 'inactive' ? (
        <PanelNotice icon={PauseIcon} tone="muted" title="Desactivada">
          No se puede asignar a una familia ni aparece en el citófono. Conserva su historial.
        </PanelNotice>
      ) : null}

      {state === 'available' ? (
        <PanelNotice
          icon={HomeIcon}
          tone="accent"
          title="Disponible"
          actions={
            canAssign || canCreateFamily ? (
              <>
                {canAssign ? (
                  <button type="button" className={clsx(SECONDARY_BUTTON, 'min-h-11 text-[13px]')} onClick={() => onAssignFamily(unit)}>
                    <UserGroupIcon aria-hidden="true" className="size-4" />
                    Asignar una familia
                  </button>
                ) : null}
                {canCreateFamily ? (
                  <Link to={`/settings/families?new=1&unit=${encodeURIComponent(unit.id)}`} className={clsx(ACCENT_LINK, 'gap-1.5')}>
                    <PlusIcon aria-hidden="true" className="size-4" />
                    Crear familia
                  </Link>
                ) : null}
              </>
            ) : null
          }
        >
          No vive ninguna familia.
          {canAssign || canCreateFamily ? ' Puedes asignarle una que ya exista o crear una nueva.' : ''}
        </PanelNotice>
      ) : null}

      {state === 'occupied' ? <CurrentFamilyBlock unit={unit} canOpenFamily={canOpenFamily} /> : null}

      <UnitFacts unit={unit} />
      <UnitHistory detail={detail} canOpenFamily={canOpenFamily} />
    </>
  )
}

// ---------------------------------------------------------------------------------------------
// Acciones: según los permisos reales, no según el nombre del rol
// ---------------------------------------------------------------------------------------------

interface UnitActionsProps {
  unit: UnitListItem
  permissions: UnitPermissions
  layout: PanelActionsLayout
  busy: boolean
  actions: ReturnType<typeof useUnitActions>
  onEdit: (unit: UnitListItem) => void
  onBlocked: (unit: UnitListItem) => void
}

function UnitActions({ unit, permissions, layout, busy, actions, onEdit, onBlocked }: UnitActionsProps) {
  const state = getUnitState(unit)
  const bar = layout === 'bar'
  const size = actionSize(layout)
  const occupied = state === 'occupied'

  const canEdit = permissions.canUpdate && state !== 'deleted'
  const canDeactivate = permissions.canUpdate && (state === 'occupied' || state === 'available')
  const canActivate = permissions.canUpdate && state === 'inactive'
  const canRemove = permissions.canDelete && state !== 'deleted'
  const canRestore = permissions.canDelete && state === 'deleted'
  if (!canEdit && !canDeactivate && !canActivate && !canRemove && !canRestore) return null

  // Con una familia viviendo ahí la regla es una sola: primero se libera. No hay nada que confirmar.
  const blockedButton = (label: string, icon: typeof PauseIcon) => {
    const BlockedIcon = icon
    return (
      <button type="button" className={clsx(SECONDARY_BUTTON, size, bar && 'min-w-0 px-2')} onClick={() => onBlocked(unit)}>
        <BlockedIcon aria-hidden="true" className="size-4" />
        {label}
      </button>
    )
  }

  const remove = canRemove ? (
    occupied ? (
      <button
        type="button"
        onClick={() => onBlocked(unit)}
        aria-label={bar ? 'Eliminar' : undefined}
        className={clsx(
          'inline-flex items-center justify-center gap-1.5 rounded-xl px-3 text-sm font-semibold text-danger focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2',
          bar ? 'size-12 shrink-0 px-0' : 'min-h-11',
        )}
      >
        <TrashIcon aria-hidden="true" className="size-[18px]" />
        {bar ? null : 'Eliminar'}
      </button>
    ) : (
      <ConfirmDangerButton
        icon={TrashIcon}
        confirmLabel="Toca de nuevo para eliminar"
        busy={actions.remove.isPending}
        busyLabel="Eliminando…"
        disabled={busy}
        bar={bar}
        onConfirm={() => actions.remove.mutate(unit)}
      >
        Eliminar
      </ConfirmDangerButton>
    )
  ) : undefined

  const deactivate = canDeactivate ? (
    occupied ? (
      blockedButton('Desactivar', PauseIcon)
    ) : (
      <ConfirmInlineButton
        icon={PauseIcon}
        armedTone="warning"
        confirmLabel="Toca de nuevo para desactivar"
        busy={actions.setActive.isPending}
        busyLabel="Desactivando…"
        disabled={busy}
        className={bar ? 'min-h-12 min-w-0 flex-1 text-[13px]' : undefined}
        onConfirm={() => actions.setActive.mutate({ unit, active: false })}
      >
        Desactivar
      </ConfirmInlineButton>
    )
  ) : null

  const edit = canEdit ? (
    <button type="button" className={clsx(SECONDARY_BUTTON, size, bar && 'min-w-0 px-2')} onClick={() => onEdit(unit)}>
      <PencilIcon aria-hidden="true" className="size-4" />
      Editar
    </button>
  ) : null

  const activate = canActivate ? (
    <button
      type="button"
      className={clsx(PRIMARY_BUTTON, size, bar && 'min-w-0 px-2')}
      disabled={busy}
      onClick={() => actions.setActive.mutate({ unit, active: true })}
    >
      <PlayIcon aria-hidden="true" className="size-4" />
      {actions.setActive.isPending ? 'Activando…' : 'Activar'}
    </button>
  ) : null

  const restore = canRestore ? (
    <button
      type="button"
      className={clsx(PRIMARY_BUTTON, size, bar && 'min-w-0 px-2')}
      disabled={busy}
      onClick={() => actions.restore.mutate(unit)}
    >
      <ArrowUturnLeftIcon aria-hidden="true" className="size-4" />
      {actions.restore.isPending ? 'Restaurando…' : 'Restaurar'}
    </button>
  ) : null

  return (
    <PanelActions layout={layout} start={remove}>
      {deactivate}
      {edit}
      {activate}
      {restore}
    </PanelActions>
  )
}

/**
 * Panel de la unidad: quién vive, los datos, el historial de familias y las acciones que el usuario
 * puede hacer. Una sola superficie junto a la lista (en celular, una página completa).
 */
export function UnitPanel({ unit, detail, permissions, familyPermissions, onClose, onEdit, onAssignFamily }: UnitPanelProps) {
  const [release, setRelease] = useState<{ unit: UnitListItem; message: string | null } | null>(null)
  const actions = useUnitActions({
    onBlocked: (message) => setRelease({ unit, message }),
  })

  return (
    <>
      <DetailPanelFrame
        label={DETAIL_LABEL}
        recordKey={unit.id}
        onClose={onClose}
        heading={
          <div className="flex min-w-0 flex-col">
            <h2 title={unitTitle(unit)} className="truncate text-lg leading-tight font-semibold text-fg">
              {unitTitle(unit)}
            </h2>
            <p className="truncate text-sm text-fg-muted">{describeUnitKind(unit)}</p>
          </div>
        }
        renderActions={(layout) => (
          <UnitActions
            unit={unit}
            permissions={permissions}
            layout={layout}
            busy={actions.busy}
            actions={actions}
            onEdit={onEdit}
            onBlocked={(blocked) => setRelease({ unit: blocked, message: null })}
          />
        )}
      >
        <UnitBody unit={unit} detail={detail} permissions={permissions} familyPermissions={familyPermissions} onAssignFamily={onAssignFamily} />
      </DetailPanelFrame>

      <UnitReleaseSheet
        unit={release?.unit ?? null}
        serverMessage={release?.message ?? null}
        canOpenFamily={familyPermissions.canRead}
        onClose={() => setRelease(null)}
      />
    </>
  )
}
