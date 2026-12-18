import { CalendarDaysIcon, ChevronDownIcon, VideoCameraIcon, XMarkIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import type { ComponentType, SVGProps } from 'react'
import { BottomSheet, BottomSheetBody, BottomSheetFooter, BottomSheetHeader } from '@/components/ui/BottomSheet'
import { getResultOptions, RESULT_FILTER_LABEL, type FilterOption } from '@/helpers/traceFilterOptions'
import { DEFAULT_RANGE_PRESET, MAX_RANGE_DAYS, RANGE_LABELS, RANGE_PRESETS, resolveRange, todayInputValue, type RangePreset } from '@/helpers/traceRange'
import { hasActiveFilters, type TraceFilters as TraceFilterValues, type TraceTab } from '@/helpers/traceUrl'
import { PRIMARY_BUTTON, TEXT_BUTTON } from './traceButtons'

export interface CameraOption {
  id: string
  name: string
}

export interface FilterSelectProps {
  label: string
  value: string
  options: ReadonlyArray<FilterOption>
  onChange: (value: string) => void
  icon?: ComponentType<SVGProps<SVGSVGElement>>
  /** ¿Está en un valor distinto del inicial? Se destaca y se puede quitar. */
  active: boolean
  onClear?: () => void
  /** `pill`: en línea en PC; `field`: ancho completo con nombre visible, en la hoja del celular. */
  variant: 'pill' | 'field'
  /**
   * Solo con `pill`: llena el espacio que le da su contenedor (una rejilla de columnas iguales) en
   * vez de medirse por su texto, y el botón de quitar va dentro del campo, sobre la flecha, para
   * que el ancho no cambie al activarse.
   */
  block?: boolean
}

export function FilterSelect({ label, value, options, onChange, icon: Icon, active, onClear, variant, block = false }: FilterSelectProps) {
  const fill = variant === 'field' || block
  const clearInside = block && active && onClear !== undefined
  const current = options.find((option) => option.value === value)
  const select = (
    <span
      className={clsx(
        'relative inline-flex h-11 items-center rounded-xl border bg-surface transition-[border-color,background-color] duration-150 ease-(--ease-out) motion-reduce:transition-none',
        'focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent',
        fill && 'w-full',
        active ? 'border-accent bg-selected text-accent' : 'border-border text-fg',
      )}
    >
      {Icon ? <Icon aria-hidden="true" className="pointer-events-none absolute left-3 size-[18px]" /> : null}
      <select
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className={clsx(
          'h-full min-w-0 cursor-pointer appearance-none rounded-xl bg-transparent pr-9 text-base font-medium outline-none sm:text-sm',
          Icon ? 'pl-10' : 'pl-3.5',
          fill && 'w-full',
        )}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value} className="bg-surface text-fg">
            {option.label}
          </option>
        ))}
      </select>
      {clearInside ? (
        <button
          type="button"
          aria-label={`Quitar el filtro ${label.toLowerCase()}: ${current?.label ?? ''}`}
          onClick={onClear}
          className="absolute inset-y-0 right-0 flex w-10 items-center justify-center rounded-r-xl text-accent transition-colors duration-150 ease-(--ease-out) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2 motion-reduce:transition-none"
        >
          <XMarkIcon aria-hidden="true" className="size-4" />
        </button>
      ) : (
        <ChevronDownIcon aria-hidden="true" className="pointer-events-none absolute right-3 size-4" />
      )}
    </span>
  )

  if (variant === 'field') {
    return (
      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium text-fg">{label}</span>
        {select}
      </div>
    )
  }

  if (block) return select

  return (
    <span className="inline-flex items-center gap-1">
      {select}
      {active && onClear ? (
        <button
          type="button"
          aria-label={`Quitar el filtro ${label.toLowerCase()}: ${current?.label ?? ''}`}
          onClick={onClear}
          className="flex size-11 items-center justify-center rounded-full text-fg-muted transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2 motion-reduce:transition-none motion-reduce:active:scale-100"
        >
          <XMarkIcon aria-hidden="true" className="size-4" />
        </button>
      ) : null}
    </span>
  )
}

interface DateInputsProps {
  filters: TraceFilterValues
  onChange: (filters: TraceFilterValues) => void
  now: Date
}

function DateInputs({ filters, onChange, now }: DateInputsProps) {
  const { range } = filters
  const resolution = resolveRange(range, now)
  const today = todayInputValue(now)
  const update = (patch: Partial<typeof range>) => onChange({ ...filters, range: { ...range, ...patch } })
  const input =
    'h-11 rounded-xl border border-border bg-surface px-3 text-base text-fg outline-none focus:border-accent focus:ring-[3px] focus:ring-selected sm:text-sm'

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm font-medium text-fg">
          Desde
          <input type="date" className={input} value={range.from} max={range.to || today} onChange={(event) => update({ from: event.target.value })} />
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium text-fg">
          Hasta
          <input type="date" className={input} value={range.to} min={range.from || undefined} max={today} onChange={(event) => update({ to: event.target.value })} />
        </label>
      </div>
      {resolution.ok ? (
        <p className="text-xs text-fg-muted">Puedes mirar hasta {MAX_RANGE_DAYS} días a la vez.</p>
      ) : (
        <p role="alert" className="text-xs text-danger">
          {resolution.error}
        </p>
      )}
    </div>
  )
}

interface FilterControlsProps {
  tab: TraceTab
  filters: TraceFilterValues
  cameras: ReadonlyArray<CameraOption>
  onChange: (filters: TraceFilterValues) => void
  now: Date
  variant: 'pill' | 'field'
  withNoPlate: boolean
}

function FilterControls({ tab, filters, cameras, onChange, now, variant, withNoPlate }: FilterControlsProps) {
  const rangeOptions = RANGE_PRESETS.map((preset) => ({ value: preset, label: RANGE_LABELS[preset] }))
  const cameraOptions = [{ value: '', label: 'Todas las cámaras' }, ...cameras.map((camera) => ({ value: camera.id, label: camera.name }))]
  const resultOptions = getResultOptions(tab, withNoPlate)

  const changeRange = (preset: RangePreset) =>
    onChange({
      ...filters,
      range: { preset, from: preset === 'custom' ? filters.range.from || todayInputValue(now) : '', to: preset === 'custom' ? filters.range.to || todayInputValue(now) : '' },
    })

  return (
    <>
      <FilterSelect
        variant={variant}
        label="Rango de fechas"
        icon={CalendarDaysIcon}
        value={filters.range.preset}
        options={rangeOptions}
        onChange={(value) => changeRange(value as RangePreset)}
        active={filters.range.preset !== DEFAULT_RANGE_PRESET}
        onClear={() => changeRange(DEFAULT_RANGE_PRESET)}
      />
      <FilterSelect
        variant={variant}
        label="Cámara"
        icon={VideoCameraIcon}
        value={filters.camera}
        options={cameraOptions}
        onChange={(camera) => onChange({ ...filters, camera })}
        active={filters.camera !== ''}
        onClear={() => onChange({ ...filters, camera: '' })}
      />
      <FilterSelect
        variant={variant}
        label={RESULT_FILTER_LABEL[tab]}
        value={filters.result}
        options={resultOptions}
        onChange={(result) => onChange({ ...filters, result })}
        active={filters.result !== ''}
        onClear={() => onChange({ ...filters, result: '' })}
      />
    </>
  )
}

interface TraceFiltersProps {
  tab: TraceTab
  filters: TraceFilterValues
  cameras: ReadonlyArray<CameraOption>
  onChange: (filters: TraceFilterValues) => void
  onClear: () => void
  now: Date
  /** Ofrece "Sin patente leída" en vehículos (quien ve toda la trazabilidad). */
  withNoPlate?: boolean
}

/** Filtros en una línea (PC). El filtro activo se pinta celeste y se quita con su X. */
export function TraceFilters({ tab, filters, cameras, onChange, onClear, now, withNoPlate = false }: TraceFiltersProps) {
  return (
    <div role="group" aria-label="Filtros" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2.5">
        <FilterControls tab={tab} filters={filters} cameras={cameras} onChange={onChange} now={now} variant="pill" withNoPlate={withNoPlate} />
        {hasActiveFilters(filters) ? (
          <button type="button" className={TEXT_BUTTON} onClick={onClear}>
            Limpiar filtros
          </button>
        ) : null}
      </div>
      {filters.range.preset === 'custom' ? <DateInputs filters={filters} onChange={onChange} now={now} /> : null}
    </div>
  )
}

interface TraceFilterSheetProps extends TraceFiltersProps {
  open: boolean
  onClose: () => void
}

/** Filtros del celular: una hoja inferior con los mismos controles a ancho completo. */
export function TraceFilterSheet({ open, onClose, tab, filters, cameras, onChange, onClear, now, withNoPlate = false }: TraceFilterSheetProps) {
  return (
    <BottomSheet open={open} onClose={onClose} size="md">
      <BottomSheetHeader title="Filtros" showClose={false} />
      <BottomSheetBody className="flex flex-col gap-4">
        <FilterControls tab={tab} filters={filters} cameras={cameras} onChange={onChange} now={now} variant="field" withNoPlate={withNoPlate} />
        {filters.range.preset === 'custom' ? <DateInputs filters={filters} onChange={onChange} now={now} /> : null}
      </BottomSheetBody>
      <BottomSheetFooter className="flex gap-2.5">
        {hasActiveFilters(filters) ? (
          <button type="button" className={`${TEXT_BUTTON} flex-1`} onClick={onClear}>
            Limpiar filtros
          </button>
        ) : null}
        <button type="button" className={`${PRIMARY_BUTTON} flex-1`} onClick={onClose}>
          Listo
        </button>
      </BottomSheetFooter>
    </BottomSheet>
  )
}
