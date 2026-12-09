import clsx from 'clsx'
import { TOPIC_LABELS, type NotificationFilter } from '@/helpers/notifications'
import type { NotificationTopic } from '@/types/notifications'

interface FilterTabsProps {
  value: NotificationFilter
  onChange: (value: NotificationFilter) => void
  unread: number
  pendingResponses: number
  className?: string
}

/** "Todos · Sin leer · Por responder", con el contador real de cada uno. */
export function FilterTabs({ value, onChange, unread, pendingResponses, className }: FilterTabsProps) {
  const options: ReadonlyArray<{ value: NotificationFilter; label: string; count?: number }> = [
    { value: 'all', label: 'Todos' },
    { value: 'unread', label: 'Sin leer', count: unread },
    { value: 'needs-response', label: 'Por responder', count: pendingResponses },
  ]

  return (
    <div role="group" aria-label="Filtrar avisos" className={clsx('flex w-full gap-0.5 rounded-[10px] bg-surface-2 p-[3px]', className)}>
      {options.map((option) => {
        const selected = option.value === value
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={selected}
            onClick={() => onChange(option.value)}
            className={clsx(
              'inline-flex min-h-11 min-w-0 flex-auto items-center justify-center gap-x-1.5 rounded-lg px-2 text-center text-[13px] leading-tight whitespace-nowrap sm:min-h-[38px] sm:text-sm',
              'transition-[background-color,color,box-shadow,transform] duration-150 ease-(--ease-out) active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100',
              'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
              selected ? 'bg-surface font-semibold text-fg shadow-[0_1px_2px_rgba(4,10,18,0.25)]' : 'font-medium text-fg-muted pointer-fine:hover:text-fg',
            )}
          >
            {option.label}
            {option.count !== undefined ? (
              <span className="min-w-5 rounded-full bg-surface-2 px-1.5 py-px text-center text-xs font-semibold text-fg-muted tabular-nums">
                <span className="sr-only">: </span>
                {option.count}
              </span>
            ) : null}
          </button>
        )
      })}
    </div>
  )
}

interface TopicChipsProps {
  value: NotificationTopic | null
  topics: ReadonlyArray<NotificationTopic>
  onChange: (value: NotificationTopic | null) => void
}

/** Un tema a la vez; tocar el tema elegido lo quita. Solo los temas que la persona puede recibir. */
export function TopicChips({ value, topics, onChange }: TopicChipsProps) {
  return (
    <div
      role="group"
      aria-label="Filtrar por tema"
      className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-0.5 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 [&::-webkit-scrollbar]:hidden"
    >
      {topics.map((topic) => {
        const selected = topic === value
        return (
          <button
            key={topic}
            type="button"
            aria-pressed={selected}
            onClick={() => onChange(selected ? null : topic)}
            className={clsx(
              'inline-flex min-h-11 shrink-0 items-center rounded-full border px-4 text-sm font-medium whitespace-nowrap transition-[background-color,color,border-color] duration-150 ease-(--ease-out) motion-reduce:transition-none sm:min-h-10',
              'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
              selected ? 'border-accent bg-selected font-semibold text-accent' : 'border-border bg-surface text-fg pointer-fine:hover:bg-surface-2',
            )}
          >
            {TOPIC_LABELS[topic]}
          </button>
        )
      })}
    </div>
  )
}
