import clsx from 'clsx'
import type { RoleTagKind } from '@/helpers/roleDisplay'

const LABELS: Record<RoleTagKind, string> = {
  system: 'De sistema',
  custom: 'Personalizado',
  deleted: 'Eliminado',
}

const TONES: Record<RoleTagKind, string> = {
  system: 'bg-surface-2 text-fg-muted',
  custom: 'bg-accent/13 text-accent',
  deleted: 'bg-surface-2 text-fg-muted',
}

interface RoleTagProps {
  kind: RoleTagKind
  /** Sobre el pase oscuro: fondo translúcido y letra blanca. */
  onPass?: boolean
  className?: string
}

/** Etiqueta del tipo de rol: "De sistema", "Personalizado" o "Eliminado". */
export function RoleTag({ kind, onPass = false, className }: RoleTagProps) {
  return (
    <span
      className={clsx(
        'inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-semibold whitespace-nowrap',
        onPass ? 'bg-white/13 text-white' : TONES[kind],
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={clsx('size-1.5 rounded-full', onPass ? (kind === 'custom' ? 'bg-pass-tone-accent' : 'bg-pass-tone-muted') : 'bg-current')}
      />
      {LABELS[kind]}
    </span>
  )
}
