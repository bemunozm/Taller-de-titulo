import clsx from 'clsx'
import type { CameraStatusTone } from '@/helpers/cameraStatus'
import { TONE_TEXT } from './toneClasses'


const TONE_DOT: Record<CameraStatusTone, string> = {
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-danger',
  accent: 'bg-accent',
  muted: 'bg-fg-muted/45',
}

/** Punto de color. Cambia de color con un fundido, sin pulso permanente. */
export function StatusDot({ tone, className }: { tone: CameraStatusTone; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={clsx('size-2 shrink-0 rounded-full transition-colors duration-200 ease-in-out motion-reduce:transition-none', TONE_DOT[tone], className)}
    />
  )
}

interface StatusLabelProps {
  tone: CameraStatusTone
  label: string
  className?: string
}

/** Punto y texto del estado de una cámara. */
export function StatusLabel({ tone, label, className }: StatusLabelProps) {
  return (
    <span className={clsx('inline-flex items-center gap-2 text-sm font-semibold whitespace-nowrap', TONE_TEXT[tone], className)}>
      <StatusDot tone={tone} />
      {label}
    </span>
  )
}
