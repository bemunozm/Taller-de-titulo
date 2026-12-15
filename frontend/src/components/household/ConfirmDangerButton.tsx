import clsx from 'clsx'
import { useEffect, useState, type ComponentType, type KeyboardEvent, type ReactNode, type SVGProps } from 'react'

interface ConfirmDangerButtonProps {
  /** Texto en reposo: "Eliminar". */
  children: ReactNode
  /** Texto de la confirmación: "Toca de nuevo para eliminar". */
  confirmLabel: string
  onConfirm: () => void | Promise<void>
  icon?: ComponentType<SVGProps<SVGSVGElement>>
  busy?: boolean
  busyLabel?: string
  disabled?: boolean
  /** Barra del celular: alto de 48 px y el botón crece al pedir la confirmación. */
  bar?: boolean
  resetAfterMs?: number
  className?: string
}

const DEFAULT_RESET_MS = 4000

/**
 * Confirmación dentro del mismo botón para una acción destructiva (eliminar). En reposo es un botón de
 * texto rojo; el primer toque lo vuelve rojo sólido por unos segundos y el segundo ejecuta. Si nadie
 * confirma, pierde el foco o se pulsa Escape, vuelve al reposo.
 */
export function ConfirmDangerButton({
  children,
  confirmLabel,
  onConfirm,
  icon: Icon,
  busy = false,
  busyLabel,
  disabled = false,
  bar = false,
  resetAfterMs = DEFAULT_RESET_MS,
  className,
}: ConfirmDangerButtonProps) {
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

  const label = busy && busyLabel ? busyLabel : armed ? confirmLabel : children
  // En la barra del celular, en reposo, solo el icono (como en el diseño); el nombre queda en aria-label.
  const iconOnly = bar && !armed && !busy && Icon !== undefined && typeof children === 'string'

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        onKeyDown={handleKeyDown}
        onBlur={() => setIsArmed(false)}
        disabled={disabled || busy}
        aria-busy={busy || undefined}
        aria-label={iconOnly ? (children as string) : undefined}
        className={clsx(
          'inline-flex items-center justify-center gap-1.5 rounded-xl px-3 text-sm font-semibold',
          bar ? 'min-h-12 min-w-0 text-[13px] leading-tight' : 'min-h-11 whitespace-nowrap',
          iconOnly && 'size-12 shrink-0 px-0',
          'transition-[background-color,color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100',
          'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50 disabled:active:scale-100',
          armed ? 'bg-danger text-surface pointer-fine:hover:opacity-90' : 'text-danger pointer-fine:hover:bg-surface-2',
          bar && armed && 'flex-[2] text-center',
          className,
        )}
      >
        {Icon && !armed ? <Icon aria-hidden="true" className="size-[18px] shrink-0" /> : null}
        {iconOnly ? null : label}
      </button>
      <span role="status" className="sr-only">
        {armed ? `${confirmLabel}. Vuelve a tocar el botón para confirmar.` : ''}
      </span>
    </>
  )
}
