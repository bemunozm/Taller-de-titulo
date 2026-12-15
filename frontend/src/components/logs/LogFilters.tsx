import { ServerStackIcon, TagIcon } from '@heroicons/react/24/outline'
import { PeriodControl } from '@/components/records/PeriodControl'
import { FILTER_PRIMARY_ROW, FILTER_ROW, FILTER_STACK, filterGridClass } from '@/components/records/filterLayout'
import { FilterSelect } from '@/components/traceability/TraceFilters'
import { PRIMARY_BUTTON, TEXT_BUTTON } from '@/components/traceability/traceButtons'
import { BottomSheet, BottomSheetBody, BottomSheetFooter, BottomSheetHeader } from '@/components/ui/BottomSheet'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { hasActiveLogFilters, type LogFilters as LogFilterValues } from '@/helpers/logsUrl'
import { LOG_LEVEL_FILTER_LABELS, LOG_LEVEL_FILTERS, serviceLabel, typeLabel, type LogLevelFilter } from '@/helpers/logLabels'
import { LOG_TYPES, SERVICE_NAMES } from '@/types/logs'

const LEVEL_OPTIONS: ReadonlyArray<{ value: LogLevelFilter; label: string }> = LOG_LEVEL_FILTERS.map((value) => ({
  value,
  label: LOG_LEVEL_FILTER_LABELS[value],
}))

interface LogFilterProps {
  filters: LogFilterValues
  onChange: (filters: LogFilterValues) => void
  now: Date
}

function LevelControl({ filters, onChange, wide }: Pick<LogFilterProps, 'filters' | 'onChange'> & { wide: boolean }) {
  return (
    <SegmentedControl
      aria-label="Nivel"
      className={wide ? 'max-lg:w-full max-lg:flex-wrap max-lg:*:min-w-0 max-lg:*:flex-1 max-lg:*:px-2' : undefined}
      options={LEVEL_OPTIONS}
      value={filters.level}
      onChange={(level) => onChange({ ...filters, level })}
    />
  )
}

function selects(filters: LogFilterValues, onChange: (filters: LogFilterValues) => void, variant: 'pill' | 'field') {
  const pill = variant === 'pill'
  const services = [{ value: '', label: pill ? 'Servicio' : 'Todos' }, ...SERVICE_NAMES.map((name) => ({ value: name, label: serviceLabel(name) }))]
  const types = [{ value: '', label: pill ? 'Tipo' : 'Todos' }, ...LOG_TYPES.map((name) => ({ value: name, label: typeLabel(name) }))]
  return (
    <>
      <FilterSelect
        block={pill}
        variant={variant}
        label="Servicio"
        icon={pill ? ServerStackIcon : undefined}
        value={filters.service}
        options={services}
        onChange={(service) => onChange({ ...filters, service })}
        active={filters.service !== ''}
        onClear={() => onChange({ ...filters, service: '' })}
      />
      <FilterSelect
        block={pill}
        variant={variant}
        label="Tipo"
        icon={pill ? TagIcon : undefined}
        value={filters.type}
        options={types}
        onChange={(type) => onChange({ ...filters, type })}
        active={filters.type !== ''}
        onClear={() => onChange({ ...filters, type: '' })}
      />
    </>
  )
}

/** Filtros en PC, con la misma distribución que Auditoría: período y nivel; servicio y tipo en columnas iguales. */
export function LogFilters({ filters, onChange, onClear, now }: LogFilterProps & { onClear: () => void }) {
  return (
    <div role="group" aria-label="Filtros" className={FILTER_STACK}>
      <div className={FILTER_PRIMARY_ROW}>
        <PeriodControl value={filters.range} onChange={(range) => onChange({ ...filters, range })} now={now} />
        <LevelControl filters={filters} onChange={onChange} wide={false} />
      </div>
      <div className={FILTER_ROW}>
        <div className={filterGridClass(2)}>{selects(filters, onChange, 'pill')}</div>
        {hasActiveLogFilters(filters) ? (
          <button type="button" className={TEXT_BUTTON} onClick={onClear}>
            Limpiar
          </button>
        ) : null}
      </div>
    </div>
  )
}

export function LogFilterSheet({
  open,
  onClose,
  onClear,
  total,
  ...rest
}: LogFilterProps & { open: boolean; onClose: () => void; onClear: () => void; total: number | null }) {
  const { filters, onChange, now } = rest
  return (
    <BottomSheet open={open} onClose={onClose} size="md">
      <BottomSheetHeader title="Filtros" showClose={false} />
      <BottomSheetBody className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-medium text-fg">Nivel</span>
          <LevelControl filters={filters} onChange={onChange} wide />
        </div>
        {selects(filters, onChange, 'field')}
        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-medium text-fg">Período</span>
          <PeriodControl layout="inline" value={filters.range} onChange={(range) => onChange({ ...filters, range })} now={now} />
        </div>
      </BottomSheetBody>
      <BottomSheetFooter className="flex gap-2.5">
        {hasActiveLogFilters(filters) ? (
          <button type="button" className={`${TEXT_BUTTON} shrink-0`} onClick={onClear}>
            Limpiar
          </button>
        ) : null}
        <button type="button" className={`${PRIMARY_BUTTON} flex-1`} onClick={onClose}>
          {total === null ? 'Listo' : `Ver ${total.toLocaleString('es-CL')} ${total === 1 ? 'registro' : 'registros'}`}
        </button>
      </BottomSheetFooter>
    </BottomSheet>
  )
}
