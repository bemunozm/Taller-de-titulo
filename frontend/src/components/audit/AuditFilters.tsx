import { BuildingOfficeIcon, UserIcon, XMarkIcon } from '@heroicons/react/24/outline'
import { FunctionSwitch } from '@/components/camera-settings/FunctionSwitch'
import { PeriodControl } from '@/components/records/PeriodControl'
import { FilterSelect } from '@/components/traceability/TraceFilters'
import { PRIMARY_BUTTON, TEXT_BUTTON } from '@/components/traceability/traceButtons'
import { BottomSheet, BottomSheetBody, BottomSheetFooter, BottomSheetHeader } from '@/components/ui/BottomSheet'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { entityNoun } from '@/helpers/auditFormat'
import { areaFilterLabel } from '@/helpers/auditSentence'
import { hasActiveAuditFilters, type AuditFilters as AuditFilterValues } from '@/helpers/auditUrl'
import { AUDIT_KINDS, getAuditActionLabel, type AuditKind, type AuditPerson } from '@/types/audit'

export interface CondominiumChoice {
  id: string
  name: string
}

const KIND_LABELS: Record<AuditKind, string> = {
  changes: 'Cambios',
  gate: 'Portón',
  sessions: 'Sesiones',
  privacy: 'Privacidad',
  all: 'Todo',
}

/** El orden del selector: de lo más frecuente a "Todo". */
const KIND_ORDER: ReadonlyArray<AuditKind> = ['changes', 'gate', 'sessions', 'privacy', 'all']

/** Qué son las consultas: la búsqueda por patente en el historial de accesos es una de ellas. */
const READS_HINT = 'Consultas: ver una cámara en vivo, una foto de patente o buscar una patente en el historial de accesos.'

interface AuditFilterControlsProps {
  filters: AuditFilterValues
  people: ReadonlyArray<AuditPerson>
  areas: ReadonlyArray<string>
  actions: ReadonlyArray<string>
  /** Solo el super administrador recibe la lista; `null` oculta el filtro. */
  condominiums: ReadonlyArray<CondominiumChoice> | null
  onChange: (filters: AuditFilterValues) => void
  now: Date
  variant: 'pill' | 'field'
}

function FilterControls({ filters, people, areas, actions, condominiums, onChange, now, variant }: AuditFilterControlsProps) {
  const pill = variant === 'pill'
  const personOptions = [
    { value: '', label: pill ? 'Persona' : 'Todas' },
    ...people.map((person) => ({ value: person.id, label: person.name || 'Sin nombre' })),
  ]
  if (filters.person !== '' && !people.some((person) => person.id === filters.person)) {
    personOptions.push({ value: filters.person, label: 'Persona elegida' })
  }
  const areaOptions = [{ value: '', label: pill ? 'Área' : 'Todas' }, ...areas.map((module) => ({ value: module, label: areaFilterLabel(module) }))]
  const actionOptions = [{ value: '', label: pill ? 'Acción' : 'Todas' }, ...actions.map((action) => ({ value: action, label: getAuditActionLabel(action) }))]
  if (filters.action !== '' && !actions.includes(filters.action)) {
    actionOptions.push({ value: filters.action, label: getAuditActionLabel(filters.action) })
  }
  const orgOptions = [{ value: '', label: pill ? 'Condominio' : 'Todos' }, ...(condominiums ?? []).map((org) => ({ value: org.id, label: org.name }))]

  const kindControl = (
    <SegmentedControl
      aria-label="Tipo de registro"
      className="max-lg:w-full max-lg:flex-wrap max-lg:*:min-w-fit max-lg:*:flex-1 max-lg:*:px-2 max-lg:*:whitespace-nowrap"
      options={KIND_ORDER.filter((kind) => (AUDIT_KINDS as ReadonlyArray<string>).includes(kind)).map((kind) => ({ value: kind, label: KIND_LABELS[kind] }))}
      value={filters.kind}
      onChange={(kind) => onChange({ ...filters, kind })}
    />
  )
  const readsControl = (
    <div className="flex flex-col gap-1">
      <label className="flex items-center gap-3 text-sm font-medium text-fg" title={READS_HINT}>
        <span className={pill ? 'order-2' : 'flex-1'}>Incluir consultas</span>
        <FunctionSwitch label="Incluir consultas" checked={filters.includeReads} pending={false} onChange={(includeReads) => onChange({ ...filters, includeReads })} />
      </label>
      {pill ? null : <p className="text-xs text-fg-muted">{READS_HINT}</p>}
    </div>
  )

  if (pill) {
    return (
      <>
        {condominiums ? (
          <FilterSelect
            variant="pill"
            label="Condominio"
            icon={BuildingOfficeIcon}
            value={filters.org}
            options={orgOptions}
            onChange={(org) => onChange({ ...filters, org })}
            active={filters.org !== ''}
            onClear={() => onChange({ ...filters, org: '' })}
          />
        ) : null}
        <FilterSelect
          variant="pill"
          label="Persona"
          icon={UserIcon}
          value={filters.person}
          options={personOptions}
          onChange={(person) => onChange({ ...filters, person })}
          active={filters.person !== ''}
          onClear={() => onChange({ ...filters, person: '' })}
        />
        <FilterSelect
          variant="pill"
          label="Área"
          value={filters.area}
          options={areaOptions}
          onChange={(area) => onChange({ ...filters, area })}
          active={filters.area !== ''}
          onClear={() => onChange({ ...filters, area: '' })}
        />
        <FilterSelect
          variant="pill"
          label="Acción"
          value={filters.action}
          options={actionOptions}
          onChange={(action) => onChange({ ...filters, action })}
          active={filters.action !== ''}
          onClear={() => onChange({ ...filters, action: '' })}
        />
        {kindControl}
        {readsControl}
      </>
    )
  }

  return (
    <>
      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium text-fg">Período</span>
        <PeriodControl value={filters.range} onChange={(range) => onChange({ ...filters, range })} now={now} />
      </div>
      {condominiums ? (
        <FilterSelect variant="field" label="Condominio" value={filters.org} options={orgOptions} onChange={(org) => onChange({ ...filters, org })} active={filters.org !== ''} />
      ) : null}
      <div className="grid grid-cols-2 gap-3">
        <FilterSelect variant="field" label="Persona" value={filters.person} options={personOptions} onChange={(person) => onChange({ ...filters, person })} active={filters.person !== ''} />
        <FilterSelect variant="field" label="Área" value={filters.area} options={areaOptions} onChange={(area) => onChange({ ...filters, area })} active={filters.area !== ''} />
      </div>
      <FilterSelect variant="field" label="Acción" value={filters.action} options={actionOptions} onChange={(action) => onChange({ ...filters, action })} active={filters.action !== ''} />
      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium text-fg">Tipo</span>
        {kindControl}
      </div>
      {readsControl}
    </>
  )
}

interface AuditFiltersProps extends Omit<AuditFilterControlsProps, 'variant'> {
  onClear: () => void
}

/** Chip "Solo esta cámara ✕" cuando la bitácora se filtró por una cosa concreta. */
function EntityChip({ filters, onChange }: { filters: AuditFilterValues; onChange: (filters: AuditFilterValues) => void }) {
  if (filters.entityType === '') return null
  return (
    <button
      type="button"
      aria-label={`Quitar el filtro: solo ${entityNoun(filters.entityType)}`}
      onClick={() => onChange({ ...filters, entityType: '', entityId: '' })}
      className="inline-flex h-11 items-center gap-2 rounded-xl border border-accent bg-selected px-3.5 text-sm font-medium text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
    >
      Solo {entityNoun(filters.entityType)}
      <XMarkIcon aria-hidden="true" className="size-4" />
    </button>
  )
}

/** Filtros en línea (PC): período, persona, área, acción, tipo y consultas. */
export function AuditFilters(props: AuditFiltersProps) {
  const { filters, onChange, onClear, now } = props
  return (
    <div role="group" aria-label="Filtros" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-3">
        <PeriodControl value={filters.range} onChange={(range) => onChange({ ...filters, range })} now={now} />
        <FilterControls {...props} variant="pill" />
        <EntityChip filters={filters} onChange={onChange} />
        {hasActiveAuditFilters(filters) ? (
          <button type="button" className={TEXT_BUTTON} onClick={onClear}>
            Limpiar
          </button>
        ) : null}
      </div>
    </div>
  )
}

interface AuditFilterSheetProps extends AuditFiltersProps {
  open: boolean
  onClose: () => void
  /** Cuántas acciones quedan con estos filtros (el botón de abajo lo dice). */
  total: number | null
}

/** Filtros del celular: hoja inferior con los mismos controles. */
export function AuditFilterSheet({ open, onClose, total, onClear, ...rest }: AuditFilterSheetProps) {
  const { filters, onChange } = rest
  return (
    <BottomSheet open={open} onClose={onClose} size="md">
      <BottomSheetHeader title="Filtros" showClose={false} />
      <BottomSheetBody className="flex flex-col gap-4">
        <EntityChip filters={filters} onChange={onChange} />
        <FilterControls {...rest} variant="field" />
      </BottomSheetBody>
      <BottomSheetFooter className="flex gap-2.5">
        {hasActiveAuditFilters(filters) ? (
          <button type="button" className={`${TEXT_BUTTON} shrink-0`} onClick={onClear}>
            Limpiar
          </button>
        ) : null}
        <button type="button" className={`${PRIMARY_BUTTON} flex-1`} onClick={onClose}>
          {total === null ? 'Listo' : `Ver ${total.toLocaleString('es-CL')} ${total === 1 ? 'acción' : 'acciones'}`}
        </button>
      </BottomSheetFooter>
    </BottomSheet>
  )
}
