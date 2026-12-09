import clsx from 'clsx'
import { LockClosedIcon } from '@heroicons/react/16/solid'

interface PreferenceSwitchProps {
  checked: boolean
  onChange: (next: boolean) => void
  /** Nombre accesible completo, p. ej. "Llegó una visita, dentro de Vigilia". */
  label: string
  /** No se puede apagar: sigue enfocable y se lee como activado, pero no responde al toque. */
  locked?: boolean
  /** Sobre una tarjeta oscura (el panel de "No molestar" en escritorio). */
  tone?: 'default' | 'onPass'
  describedBy?: string
}

/**
 * Interruptor accesible (`role="switch"`). El área táctil es de 44 px; el riel visible es más
 * chico. Los bloqueados llevan candado y NO usan `disabled`, para que el teclado y el lector de
 * pantalla sigan encontrándolos y diciendo que están activados.
 */
export function PreferenceSwitch({
  checked,
  onChange,
  label,
  locked = false,
  tone = 'default',
  describedBy,
}: PreferenceSwitchProps) {
  const onPass = tone === 'onPass'
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-disabled={locked || undefined}
      aria-describedby={describedBy}
      onClick={() => {
        if (!locked) onChange(!checked)
      }}
      className={clsx(
        'group inline-flex min-h-11 min-w-12 shrink-0 items-center justify-center rounded-full',
        'focus-visible:outline-2 focus-visible:outline-offset-2',
        onPass ? 'focus-visible:outline-white' : 'focus-visible:outline-accent',
        locked && 'cursor-not-allowed',
      )}
    >
      <span
        aria-hidden="true"
        className={clsx(
          'relative block h-6 w-11 rounded-full ring-1 ring-inset transition-colors duration-150 ease-(--ease-out) motion-reduce:transition-none',
          onPass
            ? 'bg-white/20 ring-white/25 group-aria-checked:bg-pass-tone-accent group-aria-checked:ring-transparent'
            : 'bg-surface-2 ring-border group-aria-checked:bg-brand group-aria-checked:ring-transparent',
          locked && (onPass ? 'group-aria-checked:opacity-70' : 'group-aria-checked:bg-brand/50'),
          !locked && 'group-active:scale-95',
        )}
      >
        <span
          className={clsx(
            'absolute top-0.5 left-0.5 flex size-5 items-center justify-center rounded-full bg-white shadow-sm',
            'transition-transform duration-150 ease-(--ease-out) group-aria-checked:translate-x-5 motion-reduce:transition-none',
          )}
        >
          {locked ? <LockClosedIcon className="size-3 text-brand" /> : null}
        </span>
      </span>
    </button>
  )
}
