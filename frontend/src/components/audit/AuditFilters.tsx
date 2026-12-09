import clsx from 'clsx'
import { BoltIcon, BuildingOfficeIcon, Squares2X2Icon, UserIcon, XMarkIcon } from '@heroicons/react/24/outline'
import { FunctionSwitch } from '@/components/camera-settings/FunctionSwitch'
import { PeriodControl } from '@/components/records/PeriodControl'
import { FILTER_PRIMARY_ROW, FILTER_ROW, FILTER_STACK, filterGridClass } from '@/components/records/filterLayout'
import { FilterSelect } from '@/components/traceability/TraceFilters'
import { PRIMARY_BUTTON, TEXT_BUTTON } from '@/components/traceability/traceButtons'
import { BottomSheet, BottomSheetBody, BottomSheetFooter, BottomSheetHeader } from '@/components/ui/BottomSheet'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { entityNoun } from '@/helpers/auditFormat'
import { areaFilterLabel } from '@/helpers/auditSentence'
import type { FilterOption } from '@/helpers/traceFilterOptions'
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
}

interface FilterChoices {
  org: ReadonlyArray<FilterOption>
  person: ReadonlyArray<FilterOption>
  area: ReadonlyArray<FilterOption>
  action: ReadonlyArray<FilterOption>
}

/** Las opciones de cada select. `placeholders`: en PC el primer valor es el nombre del filtro ("Persona"); en la hoja, "Todas". */
function buildChoices({ filters, people, areas, actions, condominiums }: AuditFilterControlsProps, placeholders: boolean): FilterChoices {
  const person = [
    { value: '', label: placeholders ? 'Persona' : 'Todas' },
    ...people.map((item) => ({ value: item.id, label: item.name || 'Sin nombre' })),
  ]
  if (filters.person !== '' && !people.some((item) => item.id === filters.person)) {
    person.push({ value: filters.person, label: 'Persona elegida' })
  }
  const area = [{ value: '', label: placeholders ? 'Área' : 'Todas' }, ...areas.map((module) => ({ value: module, label: areaFilterLabel(module) }))]
  const action = [{ value: '', label: placeholders ? 'Acción' : 'Todas' }, ...actions.map((item) => ({ value: item, label: getAuditActionLabel(item) }))]
  if (filters.action !== '' && !actions.includes(filters.action)) {
    action.push({ value: filters.action, label: getAuditActionLabel(filters.action) })
  }
  const org = [{ value: '', label: placeholders ? 'Condominio' : 'Todos' }, ...(condominiums ?? []).map((item) => ({ value: item.id, label: item.name }))]
  return { org, person, area, action }
}

function KindControl({ filters, onChange, className }: Pick<AuditFilterControlsProps, 'filters' | 'onChange'> & { className?: string }) {
  return (
    <SegmentedControl
      aria-label="Tipo de registro"
      className={className}
      options={KIND_ORDER.filter((kind) => (AUDIT_KINDS as ReadonlyArray<string>).includes(kind)).map((kind) => ({ value: kind, label: KIND_LABELS[kind] }))}
      value={filters.kind}
      onChange={(kind) => onChange({ ...filters, kind })}
    />
  )
}

function ReadsSwitch({ filters, onChange, inline }: Pick<AuditFilterControlsProps, 'filters' | 'onChange'> & { inline: boolean }) {
  return (
    <div className="flex flex-col gap-1">
      <label className={clsx('flex items-center gap-3 text-sm font-medium text-fg', inline && 'min-h-11')} title={READS_HINT}>
        <span className={inline ? 'order-2 whitespace-nowrap' : 'flex-1'}>Incluir consultas</span>
        <FunctionSwitch label="Incluir consultas" checked={filters.includeReads} pending={false} onChange={(includeReads) => onChange({ ...filters, includeReads })} />
      </label>
      {inline ? null : <p className="text-xs text-fg-muted">{READS_HINT}</p>}
    </div>
  )
}

/** Controles de la hoja del celular: un campo por filtro, a ancho completo. */
function SheetControls(props: AuditFilterControlsProps) {
  const { filters, condominiums, onChange, now } = props
  const choices = buildChoices(props, false)
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium text-fg">Período</span>
        <PeriodControl layout="inline" value={filters.range} onChange={(range) => onChange({ ...filters, range })} now={now} />
      </div>
      {condominiums ? (
        <FilterSelect variant="field" label="Condominio" value={filters.org} options={choices.org} onChange={(org) => onChange({ ...filters, org })} active={filters.org !== ''} />
      ) : null}
      <div className="grid grid-cols-2 gap-3">
        <FilterSelect variant="field" label="Persona" value={filters.person} options={choices.person} onChange={(person) => onChange({ ...filters, person })} active={filters.person !== ''} />
        <FilterSelect variant="field" label="Área" value={filters.area} options={choices.area} onChange={(area) => onChange({ ...filters, area })} active={filters.area !== ''} />
      </div>
      <FilterSelect variant="field" label="Acción" value={filters.action} options={choices.action} onChange={(action) => onChange({ ...filters, action })} active={filters.action !== ''} />
      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium text-fg">Tipo</span>
        <KindControl
          filters={filters}
          onChange={onChange}
          className="max-lg:w-full max-lg:flex-wrap max-lg:*:min-w-fit max-lg:*:flex-1 max-lg:*:px-2 max-lg:*:whitespace-nowrap"
        />
      </div>
      <ReadsSwitch filters={filters} onChange={onChange} inline={false} />
    </>
  )
}

interface AuditFiltersProps extends AuditFilterControlsProps {
  onClear: () => void
}

/** Ficha "Solo esta cámara ✕" cuando la bitácora se filtró por una cosa concreta. */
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

/**
 * Filtros en PC, en tres filas con el mismo espacio entre ellas: cuándo y qué tipo (período y
 * tipo), afinar (persona, área y acción en columnas iguales, más consultas y Limpiar) y, solo
 * si existe, las fichas de filtros que no tienen control propio.
 */
export function AuditFilters(props: AuditFiltersProps) {
  const { filters, condominiums, onChange, onClear, now } = props
  const choices = buildChoices(props, true)
  const hasEntityFilter = filters.entityType !== ''
  return (
    <div role="group" aria-label="Filtros" className={FILTER_STACK}>
      <div className={FILTER_PRIMARY_ROW}>
        <PeriodControl value={filters.range} onChange={(range) => onChange({ ...filters, range })} now={now} />
        <KindControl filters={filters} onChange={onChange} />
      </div>

      <div className={FILTER_ROW}>
        <div className={filterGridClass(condominiums ? 4 : 3)}>
          {condominiums ? (
            <FilterSelect
              block
              variant="pill"
              label="Condominio"
              icon={BuildingOfficeIcon}
              value={filters.org}
              options={choices.org}
              onChange={(org) => onChange({ ...filters, org })}
              active={filters.org !== ''}
              onClear={() => onChange({ ...filters, org: '' })}
            />
          ) : null}
          <FilterSelect
            block
            variant="pill"
            label="Persona"
            icon={UserIcon}
            value={filters.person}
            options={choices.person}
            onChange={(person) => onChange({ ...filters, person })}
            active={filters.person !== ''}
            onClear={() => onChange({ ...filters, person: '' })}
          />
          <FilterSelect
            block
            variant="pill"
            label="Área"
            icon={Squares2X2Icon}
            value={filters.area}
            options={choices.area}
            onChange={(area) => onChange({ ...filters, area })}
            active={filters.area !== ''}
            onClear={() => onChange({ ...filters, area: '' })}
          />
          <FilterSelect
            block
            variant="pill"
            label="Acción"
            icon={BoltIcon}
            value={filters.action}
            options={choices.action}
            onChange={(action) => onChange({ ...filters, action })}
            active={filters.action !== ''}
            onClear={() => onChange({ ...filters, action: '' })}
          />
        </div>
        <div className="flex items-center gap-2">
          <ReadsSwitch filters={filters} onChange={onChange} inline />
          {hasActiveAuditFilters(filters) ? (
            <button type="button" className={TEXT_BUTTON} onClick={onClear}>
              Limpiar
            </button>
          ) : null}
        </div>
      </div>

      {hasEntityFilter ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span className="text-sm text-fg-muted">Mostrando:</span>
          <EntityChip filters={filters} onChange={onChange} />
        </div>
      ) : null}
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
        <SheetControls {...rest} />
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
