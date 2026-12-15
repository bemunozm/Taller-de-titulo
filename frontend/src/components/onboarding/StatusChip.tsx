import clsx from 'clsx'

export type StatusChipTone = 'success' | 'warning' | 'danger' | 'accent' | 'muted'

const TONE_CLASS: Record<StatusChipTone, string> = {
  // En claro el verde de marca sobre su propio tinte da 3,9:1 con 11 px: se oscurece hasta pasar de 4,5:1.
  success: 'bg-success/12 text-[color-mix(in_srgb,var(--c-success),black_20%)] dark:text-success',
  warning: 'bg-warning/15 text-warning',
  danger: 'bg-danger/12 text-danger',
  accent: 'bg-selected text-accent',
  muted: 'bg-surface-2 text-fg-muted',
}

interface StatusChipProps {
  tone: StatusChipTone
  children: string
  /** Anuncia el cambio de estado a quien usa lector de pantalla (instalar, activar, conceder un permiso). */
  live?: boolean
  className?: string
}

/**
 * Etiqueta de estado única del asistente y de "Solicitudes": un punto de color y el nombre del estado. El
 * estado siempre va escrito: el color solo lo refuerza.
 */
export function StatusChip({ tone, children, live = false, className }: StatusChipProps) {
  return (
    <span
      aria-live={live ? 'polite' : undefined}
      className={clsx(
        'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] leading-4 font-semibold whitespace-nowrap',
        TONE_CLASS[tone],
        className,
      )}
    >
      <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-current" />
      {children}
    </span>
  )
}
