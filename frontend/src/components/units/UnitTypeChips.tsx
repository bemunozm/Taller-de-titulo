import clsx from 'clsx'

interface UnitTypeChipsProps {
  options: ReadonlyArray<string>
  value: string
  onChange: (value: string) => void
}

/** "Tipo" de la unidad como chips: se elige uno y se vuelve a tocar para quitarlo (el tipo es opcional). */
export function UnitTypeChips({ options, value, onChange }: UnitTypeChipsProps) {
  return (
    <fieldset className="flex min-w-0 flex-col gap-2">
      <legend className="mb-1 text-[13px] font-semibold text-fg">Tipo</legend>
      <div className="flex flex-wrap gap-2">
        {options.map((option) => {
          const selected = value === option
          return (
            <button
              key={option}
              type="button"
              aria-pressed={selected}
              onClick={() => onChange(selected ? '' : option)}
              className={clsx(
                'min-h-11 rounded-full border px-3.5 text-sm whitespace-nowrap transition-[background-color,border-color,color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] lg:min-h-10',
                'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none motion-reduce:active:scale-100',
                selected
                  ? 'border-accent bg-selected font-semibold text-accent'
                  : 'border-border bg-surface font-medium text-fg pointer-fine:hover:bg-surface-2',
              )}
            >
              {option}
            </button>
          )
        })}
      </div>
    </fieldset>
  )
}
