import clsx from 'clsx'
import type { ComponentType, SVGProps } from 'react'

export interface SegmentedControlOption<T extends string> {
  value: T
  label: string
  /** Texto corto para pantallas angostas (hasta `sm`); el nombre accesible sigue siendo `label`. */
  compactLabel?: string
  icon?: ComponentType<SVGProps<SVGSVGElement>>
  /** Contador junto al texto (p. ej. alertas abiertas); con 0 no se muestra. */
  badge?: number
  /** Cómo se lee el contador, p. ej. "2 abiertas"; por defecto, el número. */
  badgeLabel?: string
}

interface SegmentedControlProps<T extends string> {
  options: ReadonlyArray<SegmentedControlOption<T>>
  value: T
  onChange: (value: T) => void
  /** Nombre accesible del grupo, p. ej. "Modo de visualización". */
  'aria-label': string
  className?: string
}

/**
 * Selector segmentado de una sola opción. Cada segmento es un botón con
 * `aria-pressed`, así que se recorre con Tab y se activa con Enter o Espacio.
 */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  'aria-label': ariaLabel,
  className,
}: SegmentedControlProps<T>) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={clsx('inline-flex gap-0.5 rounded-[10px] bg-surface-2 p-[3px]', className)}
    >
      {options.map((option) => {
        const isSelected = option.value === value
        const Icon = option.icon

        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={isSelected}
            aria-label={
              option.badge
                ? `${option.label}, ${option.badgeLabel ?? option.badge}`
                : option.compactLabel
                  ? option.label
                  : undefined
            }
            onClick={() => onChange(option.value)}
            className={clsx(
              // 44px de alto en táctil; 38px con puntero fino, como en la referencia.
              'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-3.5 text-sm sm:min-h-[38px]',
              'transition-[background-color,color,box-shadow,transform] duration-150 ease-(--ease-out) active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100',
              'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
              isSelected
                ? 'bg-surface font-semibold text-fg shadow-[0_1px_2px_rgba(4,10,18,0.25)]'
                : 'font-medium text-fg-muted pointer-fine:hover:text-fg',
            )}
          >
            {Icon ? <Icon aria-hidden="true" className="size-4 shrink-0" /> : null}
            {option.compactLabel ? (
              <>
                <span className="sm:hidden">{option.compactLabel}</span>
                <span className="hidden sm:inline">{option.label}</span>
              </>
            ) : (
              option.label
            )}
            {option.badge ? (
              <span
                aria-hidden="true"
                className="min-w-5 rounded-full bg-warning/16 px-1.5 py-px text-center text-xs font-semibold text-warning"
              >
                {option.badge}
              </span>
            ) : null}
          </button>
        )
      })}
    </div>
  )
}
