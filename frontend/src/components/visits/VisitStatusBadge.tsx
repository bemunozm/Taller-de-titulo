import clsx from 'clsx'
import { getVisitStatusLabel, getVisitStatusTone, type VisitStatusTone } from '@/helpers/visitStatus'

interface VisitStatusBadgeProps {
  /** Estado a mostrar; para visitas usa `getEffectiveVisitStatus` (una ventana vencida se ve "Vencida"). */
  status: string
  /** `onPass`: translúcida con punto de color, para ir sobre el fondo oscuro del pase. */
  variant?: 'default' | 'onPass'
  className?: string
}

const TONE_CLASSES: Record<VisitStatusTone, string> = {
  accent: 'bg-accent/13 text-accent',
  success: 'bg-success/14 text-success',
  warning: 'bg-warning/16 text-warning',
  danger: 'bg-danger/13 text-danger',
  muted: 'bg-surface-2 text-fg-muted',
}

// Sobre el pase (siempre oscuro) los tokens del tema no sirven en el tema claro: usa los `pass-tone-*`
// (tonos claros fijos, definidos una sola vez en index.css).
const PASS_DOT_CLASSES: Record<VisitStatusTone, string> = {
  accent: 'bg-pass-tone-accent',
  success: 'bg-pass-tone-success',
  warning: 'bg-pass-tone-warning',
  danger: 'bg-pass-tone-danger',
  muted: 'bg-pass-tone-muted',
}

export function VisitStatusBadge({ status, variant = 'default', className }: VisitStatusBadgeProps) {
  const tone = getVisitStatusTone(status)
  const isOnPass = variant === 'onPass'

  return (
    <span
      className={clsx(
        'inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-xs font-semibold whitespace-nowrap',
        isOnPass ? 'bg-white/13 text-white' : TONE_CLASSES[tone],
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={clsx('rounded-full', isOnPass ? ['size-[7px]', PASS_DOT_CLASSES[tone]] : 'size-1.5 bg-current')}
      />
      {getVisitStatusLabel(status)}
    </span>
  )
}
