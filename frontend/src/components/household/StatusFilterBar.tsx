import clsx from 'clsx'
import { SegmentedControl, type SegmentedControlOption } from '@/components/ui/SegmentedControl'

export interface StatusChip<T extends string> {
  value: T
  label: string
  /** Total del chip; `undefined` mientras llega. */
  count: number | undefined
}

interface StatusFilterBarProps<T extends string> {
  /** Nombre accesible del grupo de segmentos. */
  label: string
  segments: ReadonlyArray<SegmentedControlOption<T>>
  chips: ReadonlyArray<StatusChip<T>>
  value: T
  /** Lo que se elige al apagar un chip (el primer segmento). */
  defaultValue: T
  onChange: (value: T) => void
}

/**
 * Segmentos con sus totales y chips de estados aparte (Desactivadas, Eliminadas). Un chip sin elementos
 * se esconde, salvo que sea el que está activo. En celular todo va en una sola fila con scroll horizontal.
 */
export function StatusFilterBar<T extends string>({ label, segments, chips, value, defaultValue, onChange }: StatusFilterBarProps<T>) {
  return (
    // El relleno y el margen negativo dejan sitio al anillo de foco dentro del scroll horizontal.
    <div className="-m-1 flex items-center gap-3 overflow-x-auto p-1 lg:flex-wrap lg:overflow-visible">
      <SegmentedControl
        aria-label={label}
        className="shrink-0 max-lg:*:px-3"
        options={segments}
        value={value}
        onChange={onChange}
      />
      {chips.map((chip) => {
        const active = chip.value === value
        if (!active && !chip.count) return null
        return (
          <button
            key={chip.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(active ? defaultValue : chip.value)}
            className={clsx(
              'inline-flex h-11 shrink-0 items-center gap-2 rounded-full border px-4 text-sm whitespace-nowrap',
              'transition-[background-color,border-color,color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100',
              'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
              active
                ? 'border-accent bg-selected font-semibold text-accent'
                : 'border-border bg-surface font-medium text-fg pointer-fine:hover:bg-surface-2',
            )}
          >
            {chip.label}
            {chip.count !== undefined ? <span className="text-xs font-semibold tabular-nums opacity-75">{chip.count}</span> : null}
          </button>
        )
      })}
    </div>
  )
}
