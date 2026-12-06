import clsx from 'clsx'
import { useEffect, useState, type ComponentType, type KeyboardEvent, type ReactNode, type SVGProps } from 'react'

interface ConfirmInlineButtonProps {
  /** Texto en reposo, p. ej. "Registrar entrada". */
  children: ReactNode
  /** Texto del estado de confirmación, p. ej. "Confirmar entrada". */
  confirmLabel: string
  /** Se ejecuta con el segundo toque, dentro de la ventana de confirmación. */
  onConfirm: () => void | Promise<void>
  /** Aspecto en reposo: discreto o celeste. Al confirmar siempre es celeste. */
  variant?: 'quiet' | 'brand'
  /** Color al pedir confirmar: celeste por defecto; `warning` para acciones que desactivan algo. */
  armedTone?: 'brand' | 'warning'
  icon?: ComponentType<SVGProps<SVGSVGElement>>
  /** Acción en curso: el botón se bloquea y muestra `busyLabel`. */
  busy?: boolean
  busyLabel?: string
  disabled?: boolean
  /** Cuánto dura el estado de confirmación antes de volver al reposo. */
  resetAfterMs?: number
  className?: string
}

const DEFAULT_RESET_MS = 4000

/**
 * Confirmación dentro del mismo botón, sin diálogo. El primer toque lo cambia a
 * su texto de confirmación por unos segundos; el segundo ejecuta la acción. Si
 * nadie confirma, pierde el foco o se pulsa Escape, vuelve al reposo.
 */
export function ConfirmInlineButton({
  children,
  confirmLabel,
  onConfirm,
  variant = 'quiet',
  armedTone = 'brand',
  icon: Icon,
  busy = false,
  busyLabel,
  disabled = false,
  resetAfterMs = DEFAULT_RESET_MS,
  className,
}: ConfirmInlineButtonProps) {
  const [isArmed, setIsArmed] = useState(false)
  const armed = isArmed && !busy && !disabled

  useEffect(() => {
    if (!armed) return
    const timer = window.setTimeout(() => setIsArmed(false), resetAfterMs)
    return () => window.clearTimeout(timer)
  }, [armed, resetAfterMs])

  const handleClick = () => {
    if (disabled || busy) return
    if (!armed) {
      setIsArmed(true)
      return
    }
    setIsArmed(false)
    void onConfirm()
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'Escape' && armed) {
      event.stopPropagation()
      setIsArmed(false)
    }
  }

  const isBrand = armed || variant === 'brand'
  const label = busy && busyLabel ? busyLabel : armed ? confirmLabel : children

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        onKeyDown={handleKeyDown}
        onBlur={() => setIsArmed(false)}
        disabled={disabled || busy}
        aria-busy={busy || undefined}
        className={clsx(
          'inline-flex min-h-11 items-center justify-center gap-2 rounded-[10px] px-3.5 text-[13px] font-semibold whitespace-nowrap sm:min-h-[38px]',
          'transition-[background-color,color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100',
          'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50 disabled:active:scale-100',
          armed && armedTone === 'warning'
            ? 'bg-warning text-surface pointer-fine:hover:opacity-90'
            : isBrand
              ? 'bg-brand text-brand-fg pointer-fine:hover:bg-brand-hover active:bg-brand-active'
              : 'border border-border bg-surface text-fg pointer-fine:hover:bg-surface-2',
          className,
        )}
      >
        {Icon ? <Icon aria-hidden="true" className="size-4 shrink-0" /> : null}
        {label}
      </button>
      <span role="status" className="sr-only">
        {armed ? `${confirmLabel}. Vuelve a tocar el botón para confirmar.` : ''}
      </span>
    </>
  )
}
