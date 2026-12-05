import clsx from 'clsx'
import { getInitials } from '@/helpers/visitsView'

interface VisitorAvatarProps {
  name: string
  size?: 'sm' | 'md'
  className?: string
}

/** Iniciales del visitante en un círculo. Decorativo: el nombre ya está en el texto cercano. */
export function VisitorAvatar({ name, size = 'md', className }: VisitorAvatarProps) {
  return (
    <span
      aria-hidden="true"
      className={clsx(
        'flex shrink-0 items-center justify-center rounded-full bg-selected font-bold text-accent',
        size === 'md' ? 'size-10 text-[13px]' : 'size-8 text-xs',
        className,
      )}
    >
      {getInitials(name)}
    </span>
  )
}
