import clsx from 'clsx'
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type SVGProps,
} from 'react'

export const DEFAULT_HOLD_MS = 1000

interface HoldButtonProps {
  label: string
  icon?: ComponentType<SVGProps<SVGSVGElement>>
  /** Texto de ayuda en reposo. */
  helpText?: string
  /** Texto de ayuda mientras se mantiene presionado. */
  holdingText?: string
  /** Texto en lugar de la ayuda mientras `busy` (envío o espera). */
  busyText?: string
  /** Mensaje para lectores de pantalla (resultado de la acción). */
  statusMessage?: string
  holdMs?: number
  disabled?: boolean
  /** Acción en curso o en espera: el botón no admite otra pulsación. */
  busy?: boolean
  onConfirm: () => void
  'aria-describedby'?: string
  className?: string
}

/**
 * Botón que solo confirma si se mantiene presionado `holdMs` (puntero, o Espacio /
 * Enter con el foco). Un toque corto no hace nada; soltar, salir del botón o
 * perder el foco cancela. Reemplaza a un diálogo de confirmación sin sumar un paso.
 */
export function HoldButton({
  label,
  icon: Icon,
  helpText = 'Mantén presionado para abrir',
  holdingText = 'Sigue presionando…',
  busyText = 'Espera un momento…',
  statusMessage,
  holdMs = DEFAULT_HOLD_MS,
  disabled = false,
  busy = false,
  onConfirm,
  'aria-describedby': describedBy,
  className,
}: HoldButtonProps) {
  const [holding, setHolding] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const onConfirmRef = useRef(onConfirm)
  const inactive = disabled || busy

  useEffect(() => {
    onConfirmRef.current = onConfirm
  })

  const cancel = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    setHolding(false)
  }, [])

  const start = useCallback(() => {
    if (timerRef.current !== null) return
    setHolding(true)
    timerRef.current = setTimeout(() => {
      timerRef.current = null
      setHolding(false)
      onConfirmRef.current()
    }, holdMs)
  }, [holdMs])

  // El timer no sobrevive al botón, ni a un estado que lo deshabilita.
  useEffect(() => cancel, [cancel])
  useEffect(() => {
    if (inactive) cancel()
  }, [inactive, cancel])

  const handlePointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    if (inactive || event.button > 0) return
    event.currentTarget.setPointerCapture?.(event.pointerId)
    start()
  }

  // Con pointer capture no hay `pointerleave`: se comprueba a mano si el puntero sigue encima.
  const handlePointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    if (timerRef.current === null) return
    const rect = event.currentTarget.getBoundingClientRect()
    const inside =
      event.clientX >= rect.left &&
      event.clientX <= rect.right &&
      event.clientY >= rect.top &&
      event.clientY <= rect.bottom
    if (!inside) cancel()
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== ' ' && event.key !== 'Enter') return
    // Sin esto, Enter dispara un click nativo y Espacio hace scroll.
    event.preventDefault()
    if (inactive || event.repeat) return
    start()
  }

  const handleKeyUp = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === ' ' || event.key === 'Enter') cancel()
  }

  return (
    <>
    <button
      type="button"
      disabled={disabled || busy}
      aria-describedby={describedBy}
      data-holding={holding}
      // Mantener presionado no debe iniciar el arrastre de una hoja que lo contenga.
      data-sheet-no-drag=""
      style={{ '--hold-ms': `${holdMs}ms` } as CSSProperties}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={cancel}
      onPointerCancel={cancel}
      onLostPointerCapture={cancel}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
      onBlur={cancel}
      onContextMenu={(event) => event.preventDefault()}
      className={clsx(
        'relative isolate flex min-h-[68px] w-full select-none items-center gap-3.5 overflow-hidden rounded-[14px] border border-border bg-surface px-[18px] text-left text-base font-semibold text-fg',
        '[-webkit-touch-callout:none] [-webkit-tap-highlight-color:transparent]',
        'transition-[border-color,scale] duration-150 ease-(--ease-out) data-[holding=true]:scale-[0.97] data-[holding=true]:border-brand-light',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
        'disabled:opacity-60 motion-reduce:transition-none motion-reduce:data-[holding=true]:scale-100',
        className,
      )}
    >
      {/* Relleno de progreso: recorta una capa de color con clip-path (solo se pinta, no se re-maqueta). */}
      <span
        aria-hidden="true"
        data-testid="hold-fill"
        className={clsx(
          'pointer-events-none absolute inset-0 -z-10 bg-selected',
          '[clip-path:inset(0_100%_0_0)] transition-[clip-path] duration-200 ease-(--ease-out)',
          'data-[holding=true]:[clip-path:inset(0_0_0_0)] data-[holding=true]:duration-(--hold-ms) data-[holding=true]:ease-linear',
          'motion-reduce:hidden',
        )}
        data-holding={holding}
      />
      {Icon ? <Icon aria-hidden="true" className="size-[26px] shrink-0 text-accent" /> : null}
      <span className="min-w-0">
        <span className="block">{label}</span>
        <span className="block text-[13px] font-normal text-fg-muted">
          {busy ? busyText : holding ? holdingText : helpText}
        </span>
      </span>
    </button>
    <span role="status" aria-live="polite" className="sr-only">
      {statusMessage}
    </span>
    </>
  )
}
