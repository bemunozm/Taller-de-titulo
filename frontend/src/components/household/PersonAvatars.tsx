import clsx from 'clsx'
import { getInitials } from '@/helpers/visitsView'
import type { PersonPreview } from '@/types/index'

interface PersonAvatarsProps {
  people: ReadonlyArray<PersonPreview>
  /** Cuántas personas hay en total (puede ser más que las mostradas); suma un "+N". */
  total?: number
  /** Cuántos círculos se dibujan como máximo. */
  max?: number
  className?: string
}

/**
 * Círculos con las iniciales de quienes viven ahí, encimados. Son decorativos: los nombres se leen en
 * el texto de al lado, por eso no se anuncian.
 */
export function PersonAvatars({ people, total, max = 3, className }: PersonAvatarsProps) {
  const shown = people.slice(0, max)
  const hidden = Math.max((total ?? people.length) - shown.length, 0)
  if (shown.length === 0) return null

  return (
    <span aria-hidden="true" className={clsx('flex shrink-0 items-center -space-x-1', className)}>
      {shown.map((person) => (
        <span
          key={person.id}
          className="flex size-[30px] items-center justify-center rounded-full bg-selected text-[11px] font-semibold text-accent ring-2 ring-surface"
        >
          {getInitials(person.name) || '·'}
        </span>
      ))}
      {hidden > 0 ? (
        <span className="flex size-[30px] items-center justify-center rounded-full bg-surface-2 text-[11px] font-semibold text-fg-muted ring-2 ring-surface">
          +{hidden}
        </span>
      ) : null}
    </span>
  )
}
