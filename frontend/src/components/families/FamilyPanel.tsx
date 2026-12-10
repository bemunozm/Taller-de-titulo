import { ArrowUturnLeftIcon, PauseIcon, PencilIcon, PlayIcon, SparklesIcon, TrashIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { Link } from 'react-router-dom'
import { FunctionSwitch } from '@/components/camera-settings/FunctionSwitch'
import { DetailPanelFrame, type PanelActionsLayout } from '@/components/household/DetailPanelFrame'
import { Fact, PanelActions, PanelNotice, SECTION_TITLE } from '@/components/household/panelParts'
import { actionSize } from '@/components/household/panelStyles'
import { ConfirmInlineButton } from '@/components/ui/ConfirmInlineButton'
import { PRIMARY_BUTTON } from '@/components/traceability/traceButtons'
import { SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import { familyUnitLabel, previousUnitLabel } from '@/helpers/familyDisplay'
import { getFamilyState } from '@/helpers/familyFilters'
import { describePeriod, formatDayMonth, formatLongDate } from '@/helpers/householdDates'
import { personName } from '@/helpers/unitDisplay'
import { useFamilyActions } from '@/hooks/useFamilyActions'
import type { FamilyPermissions } from '@/hooks/useFamilyPermissions'
import type { FamilyDetail, FamilyListItem } from '@/types/index'
import { FamilyMembersSection } from './FamilyMembersSection'

const DETAIL_LABEL = 'Detalle de la familia'

export interface FamilyPanelProps {
  family: FamilyListItem | FamilyDetail
  /** El detalle (con miembros y unidades anteriores); `undefined` mientras llega. */
  detail: FamilyDetail | undefined
  permissions: FamilyPermissions
  /** Sin él el panel no trae botón de cerrar (el residente ve su única familia siempre abierta). */
  onClose?: () => void
  /** `false` cuando el panel ya estaba abierto al cargar la página: no le quita el foco a la página. */
  autoFocus?: boolean
  onEdit: (family: FamilyListItem | FamilyDetail) => void
  onDelete: (family: FamilyListItem | FamilyDetail) => void
}

// ---------------------------------------------------------------------------------------------
// Conserje digital
// ---------------------------------------------------------------------------------------------

function ConciergeRow({
  checked,
  pending,
  hasUnit,
  active,
  canUpdate,
  onChange,
}: {
  checked: boolean
  pending: boolean
  hasUnit: boolean
  active: boolean
  canUpdate: boolean
  onChange: (next: boolean) => void
}) {
  // Apagarlo siempre se puede; encenderlo pide unidad (el citófono atiende por unidad) y una familia activa.
  const blocked = !checked && (!hasUnit || !active)
  const description = blocked
    ? !hasUnit
      ? 'Asígnale una unidad para poder encenderlo.'
      : 'Actívala para poder encenderlo.'
    : checked
      ? 'El citófono atiende con IA a las visitas de esta familia.'
      : 'Las visitas de esta familia no pasan por el conserje digital.'

  return (
    <div className="flex items-center gap-3 border-t border-hairline pt-[18px]">
      <span
        aria-hidden="true"
        className={clsx(
          'flex size-10 shrink-0 items-center justify-center rounded-xl',
          blocked ? 'bg-surface-2 text-fg-muted/60' : 'bg-selected text-accent',
        )}
      >
        <SparklesIcon className="size-5" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col">
        <p className={clsx('text-sm font-semibold', blocked ? 'text-fg-muted' : 'text-fg')}>Conserje digital</p>
        <p className="text-xs leading-snug text-fg-muted">{description}</p>
      </div>
      <FunctionSwitch label="Conserje digital" checked={checked} pending={pending} disabled={!canUpdate || blocked} onChange={onChange} />
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// Cuerpo
// ---------------------------------------------------------------------------------------------

function FamilyBody({
  family,
  detail,
  permissions,
  actions,
}: Pick<FamilyPanelProps, 'family' | 'detail' | 'permissions'> & { actions: ReturnType<typeof useFamilyActions> }) {
  const state = getFamilyState(family)
  const unit = family.unit ?? null
  const unitLabel = familyUnitLabel(unit)
  const previousUnits = detail?.previousUnits ?? []
  const deletedBy = detail?.deletedBy ?? family.deletedBy ?? null
  const conciergeChecked = actions.setConcierge.isPending ? actions.setConcierge.variables === true : family.digitalConciergeEnabled === true

  return (
    <>
      {state === 'deleted' ? (
        <PanelNotice icon={TrashIcon} tone="muted" title={family.deletedAt ? `Eliminada el ${formatDayMonth(family.deletedAt)}` : 'Eliminada'}>
          {deletedBy ? `Por ${personName(deletedBy)}. ` : ''}Dejó su unidad y sus personas quedaron sin familia. Sus visitas anteriores se
          conservan.
        </PanelNotice>
      ) : null}

      {state === 'inactive' ? (
        <PanelNotice icon={PauseIcon} tone="muted" title="Desactivada">
          Conserva su unidad y sus miembros, pero el citófono no la atiende.
        </PanelNotice>
      ) : null}

      {state !== 'deleted' ? (
        <>
          <FamilyMembersSection
            key={family.id}
            members={detail?.members}
            headUserId={detail?.headUserId ?? ('headUserId' in family ? family.headUserId : null)}
            expectedCount={'memberCount' in family ? family.memberCount : 0}
            permissions={permissions}
            actions={actions}
            readOnly={false}
          />

          <ConciergeRow
            checked={conciergeChecked}
            pending={actions.setConcierge.isPending}
            hasUnit={unit !== null}
            active={state === 'active'}
            canUpdate={permissions.canUpdate}
            onChange={(next) => actions.setConcierge.mutate(next)}
          />

          <dl className="grid grid-cols-2 gap-x-4 gap-y-3.5 border-t border-hairline pt-[18px]">
            <Fact label="Unidad">
              {unit && unitLabel ? (
                permissions.canOpenUnits ? (
                  <Link
                    to={`/settings/units?unit=${encodeURIComponent(unit.id)}`}
                    className="font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                  >
                    {unitLabel}
                  </Link>
                ) : (
                  unitLabel
                )
              ) : (
                <span className="text-warning">Sin unidad</span>
              )}
            </Fact>
            {unit && detail?.unitSince ? <Fact label="Vive ahí desde">{formatLongDate(detail.unitSince)}</Fact> : null}
          </dl>
        </>
      ) : null}

      {previousUnits.length > 0 ? (
        <section aria-labelledby="family-previous-title" className="flex flex-col gap-1.5">
          <h3 id="family-previous-title" className={SECTION_TITLE}>
            Unidades anteriores
          </h3>
          <ul aria-label="Unidades anteriores">
            {previousUnits.map((previous) => (
              <li key={previous.id} className="flex items-start gap-3 py-2 [&:not(:last-child)]:border-b [&:not(:last-child)]:border-hairline">
                <span aria-hidden="true" className="mt-1.5 size-2 shrink-0 rounded-full bg-fg-muted/35" />
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-sm font-semibold text-fg">
                    {previousUnitLabel(previous)}
                  </span>
                  <small className="text-xs text-fg-muted">{describePeriod(previous.startedAt, previous.endedAt)}</small>
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  )
}

// ---------------------------------------------------------------------------------------------
// Acciones: según los permisos reales, no según el nombre del rol
// ---------------------------------------------------------------------------------------------

function FamilyActions({
  family,
  permissions,
  layout,
  actions,
  onEdit,
  onDelete,
}: {
  family: FamilyListItem | FamilyDetail
  permissions: FamilyPermissions
  layout: PanelActionsLayout
  actions: ReturnType<typeof useFamilyActions>
  onEdit: FamilyPanelProps['onEdit']
  onDelete: FamilyPanelProps['onDelete']
}) {
  const state = getFamilyState(family)
  const bar = layout === 'bar'
  const size = actionSize(layout)
  const busy = actions.setActive.isPending || actions.restore.isPending

  const canEdit = permissions.canUpdate && state !== 'deleted'
  const canDeactivate = permissions.canUpdate && state === 'active'
  const canActivate = permissions.canUpdate && state === 'inactive'
  const canRemove = permissions.canDelete && state !== 'deleted'
  const canRestore = permissions.canDelete && state === 'deleted'
  if (!canEdit && !canDeactivate && !canActivate && !canRemove && !canRestore) return null

  const remove = canRemove ? (
    <button
      type="button"
      aria-label={bar ? 'Eliminar' : undefined}
      onClick={() => onDelete(family)}
      className={clsx(
        'inline-flex items-center justify-center gap-1.5 rounded-xl text-sm font-semibold text-danger transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2',
        bar ? 'size-12 shrink-0' : 'min-h-11 px-3',
      )}
    >
      <TrashIcon aria-hidden="true" className="size-[18px]" />
      {bar ? null : 'Eliminar'}
    </button>
  ) : undefined

  return (
    <PanelActions layout={layout} start={remove}>
      {canDeactivate ? (
        <ConfirmInlineButton
          icon={PauseIcon}
          armedTone="warning"
          confirmLabel="Toca de nuevo para desactivar"
          busy={actions.setActive.isPending}
          busyLabel="Desactivando…"
          disabled={busy}
          className={bar ? 'min-h-12 min-w-0 flex-1 text-[13px]' : undefined}
          onConfirm={() => actions.setActive.mutate(false)}
        >
          Desactivar
        </ConfirmInlineButton>
      ) : null}
      {canEdit ? (
        <button type="button" className={clsx(SECONDARY_BUTTON, size, bar && 'min-w-0 px-2')} onClick={() => onEdit(family)}>
          <PencilIcon aria-hidden="true" className="size-4" />
          Editar
        </button>
      ) : null}
      {canActivate ? (
        <button
          type="button"
          className={clsx(PRIMARY_BUTTON, size, bar && 'min-w-0 px-2')}
          disabled={busy}
          onClick={() => actions.setActive.mutate(true)}
        >
          <PlayIcon aria-hidden="true" className="size-4" />
          {actions.setActive.isPending ? 'Activando…' : 'Activar'}
        </button>
      ) : null}
      {canRestore ? (
        <button
          type="button"
          className={clsx(PRIMARY_BUTTON, size, bar && 'min-w-0 px-2')}
          disabled={busy}
          onClick={() => actions.restore.mutate()}
        >
          <ArrowUturnLeftIcon aria-hidden="true" className="size-4" />
          {actions.restore.isPending ? 'Restaurando…' : 'Restaurar'}
        </button>
      ) : null}
    </PanelActions>
  )
}

/**
 * Panel de la familia: sus miembros (se agregan y se quitan aquí), el conserje digital, la unidad y las
 * unidades anteriores, con las acciones que el usuario puede hacer. Una sola superficie junto a la lista
 * (en celular, una página completa).
 */
export function FamilyPanel({ family, detail, permissions, onClose, autoFocus, onEdit, onDelete }: FamilyPanelProps) {
  const actions = useFamilyActions(family.id)
  const unitLabel = familyUnitLabel(family.unit)
  const description = family.description?.trim()

  return (
    <DetailPanelFrame
      label={DETAIL_LABEL}
      recordKey={family.id}
      onClose={onClose}
      autoFocus={autoFocus}
      heading={
        <div className="flex min-w-0 flex-col">
          <h2 title={family.name} className="truncate text-lg leading-tight font-semibold text-fg">
            {family.name}
          </h2>
          <p className="flex min-w-0 items-baseline gap-2 text-sm text-fg-muted">
            {unitLabel ? <b className="shrink-0 font-semibold text-fg">{unitLabel}</b> : null}
            {description ? <span className="truncate">{description}</span> : null}
            {!unitLabel && !description ? <span>Sin unidad</span> : null}
          </p>
        </div>
      }
      renderActions={(layout) => (
        <FamilyActions family={family} permissions={permissions} layout={layout} actions={actions} onEdit={onEdit} onDelete={onDelete} />
      )}
    >
      <FamilyBody family={family} detail={detail} permissions={permissions} actions={actions} />
    </DetailPanelFrame>
  )
}
