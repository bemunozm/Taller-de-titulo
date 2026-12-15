import clsx from 'clsx'

interface FunctionSwitchProps {
  /** Nombre accesible: "Patentes" o "Guardián". */
  label: string
  checked: boolean
  /** El servidor está respondiendo: el interruptor queda a media opacidad. */
  pending: boolean
  disabled?: boolean
  onChange: (next: boolean) => void
}

/** Interruptor accesible (`role="switch"`). Se desliza en 160 ms; con "reducir movimiento" solo cambia de color. */
export function FunctionSwitch({ label, checked, pending, disabled = false, onChange }: FunctionSwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-busy={pending || undefined}
      disabled={disabled || pending}
      onClick={() => onChange(!checked)}
      className={clsx(
        'relative inline-flex h-7 w-12 shrink-0 items-center rounded-full p-0.5 before:absolute before:-inset-x-1 before:-inset-y-2 before:content-[""]',
        'transition-[background-color,opacity] duration-160 ease-(--ease-out) motion-reduce:transition-none',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
        checked ? 'bg-brand' : 'bg-fg-muted/35',
        pending ? 'opacity-50' : 'disabled:opacity-40',
      )}
    >
      <span
        aria-hidden="true"
        className={clsx(
          'size-6 rounded-full bg-white shadow-sm transition-transform duration-160 ease-(--ease-out) motion-reduce:transition-none',
          checked ? 'translate-x-5' : 'translate-x-0',
        )}
      />
    </button>
  )
}
