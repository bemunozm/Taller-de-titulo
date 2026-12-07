import { ExclamationCircleIcon } from '@heroicons/react/16/solid'
import clsx from 'clsx'
import type { ReactNode } from 'react'

interface ToggleSwitchProps {
  checked: boolean
  onChange: (checked: boolean) => void
  /** Nombre accesible del interruptor. */
  label: string
  disabled?: boolean
}

/** Interruptor con los tonos del rediseño. Se desliza con `transform` (160 ms). */
export function ToggleSwitch({ checked, onChange, label, disabled = false }: ToggleSwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={clsx(
        'relative inline-flex h-[26px] w-[46px] shrink-0 items-center rounded-full transition-colors duration-150 ease-(--ease-out) motion-reduce:transition-none',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50',
        checked ? 'bg-brand' : 'bg-border',
      )}
    >
      <span
        aria-hidden="true"
        className={clsx(
          'block size-5 rounded-full bg-white shadow-sm transition-transform duration-150 ease-(--ease-out) motion-reduce:transition-none',
          checked ? 'translate-x-[23px]' : 'translate-x-[3px]',
        )}
      />
    </button>
  )
}

interface RadioChoiceProps<T extends string> {
  name: string
  legend: string
  value: T
  options: ReadonlyArray<{ value: T; label: string }>
  onChange: (value: T) => void
  disabled?: boolean
}

/** Grupo de opciones con casillas redondas de 44 px de alto. */
export function RadioChoice<T extends string>({ name, legend, value, options, onChange, disabled = false }: RadioChoiceProps<T>) {
  return (
    <fieldset disabled={disabled} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-0 p-0">
      <legend className="float-left mr-3 text-[13px] font-semibold text-fg">{legend}</legend>
      {options.map((option) => (
        <label key={option.value} className="flex min-h-11 cursor-pointer items-center gap-2 text-sm text-fg has-disabled:cursor-default has-disabled:opacity-60">
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={value === option.value}
            onChange={() => onChange(option.value)}
            className="size-5 accent-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          />
          {option.label}
        </label>
      ))}
    </fieldset>
  )
}

/** Aviso de un campo que no bloquea (ámbar), con el mismo aspecto que `FieldError`. */
export function FieldWarning({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="flex items-start gap-1.5 text-xs text-warning">
      <ExclamationCircleIcon aria-hidden="true" className="mt-px size-3.5 shrink-0" />
      {children}
    </p>
  )
}

interface ZoneToolCardProps {
  /** Color del cuadradito (el mismo con el que se dibuja). */
  color: string
  title: string
  description: string
  selected: boolean
  /** `false`: solo informa (solo lectura). */
  interactive: boolean
  actionLabel: string
  actionName: string
  onSelect: () => void
}

/** Tarjeta que elige la herramienta del editor de la misma hoja ("Zona de lectura", "Línea de sentido"). */
export function ToolCard({ color, title, description, selected, interactive, actionLabel, actionName, onSelect }: ZoneToolCardProps) {
  const content = (
    <>
      <span aria-hidden="true" className="mt-1 size-3 shrink-0 rounded-[4px]" style={{ backgroundColor: color }} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm font-semibold text-fg">{title}</span>
        <span className="text-[13px] leading-snug text-fg-muted">{description}</span>
      </span>
      {interactive && actionLabel ? <span className="shrink-0 self-center text-[13px] font-semibold text-accent">{actionLabel}</span> : null}
    </>
  )

  const frame = clsx(
    'flex w-full items-start gap-3 rounded-[14px] border px-3.5 py-3 text-left',
    selected ? 'border-accent bg-selected' : 'border-border bg-surface',
  )

  if (!interactive) return <div className={frame}>{content}</div>

  return (
    <button
      type="button"
      aria-pressed={selected}
      aria-label={actionName}
      onClick={onSelect}
      className={clsx(
        frame,
        'min-h-11 transition-[background-color,border-color,scale] duration-150 ease-(--ease-out) active:scale-[0.99] motion-reduce:transition-none motion-reduce:active:scale-100',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
        !selected && 'pointer-fine:hover:bg-surface-2',
      )}
    >
      {content}
    </button>
  )
}
