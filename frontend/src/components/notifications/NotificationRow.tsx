import clsx from 'clsx'
import { effectiveStatus, formatItemClock, messageWithoutUnit, readUnit, TOPIC_LABELS } from '@/helpers/notifications'
import type { NotificationItem } from '@/types/notifications'
import { NotificationIcon } from './NotificationIcon'

interface NotificationRowProps {
  item: NotificationItem
  nowMs: number
  /** `panel`: compacta, con la hora a la derecha. `page`: ancha, con la hora al inicio y el tema. */
  variant: 'panel' | 'page'
  selected?: boolean
  /** Llegó en vivo mientras se miraba la lista. */
  highlighted?: boolean
  onOpen: (item: NotificationItem) => void
}

function settledTag(item: NotificationItem, nowMs: number): string | null {
  if (!item.needsResponse) return null
  const status = effectiveStatus(item, nowMs)
  if (status === 'resolved') return 'Respondido'
  if (status === 'expired') return 'Venció'
  return null
}

/** Una fila de la lista de avisos. Es un botón: abrir un aviso es una acción, no un enlace. */
export function NotificationRow({ item, nowMs, variant, selected = false, highlighted = false, onOpen }: NotificationRowProps) {
  const clock = formatItemClock(item, nowMs)
  const tag = settledTag(item, nowMs)
  const isPage = variant === 'page'
  const unit = readUnit(item)

  return (
    <button
      type="button"
      onClick={() => onOpen(item)}
      aria-current={selected ? 'true' : undefined}
      className={clsx(
        'flex min-h-14 w-full items-start gap-3 rounded-xl px-3 py-2.5 text-left transition-[background-color] duration-150 ease-(--ease-out) motion-reduce:transition-none',
        'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2',
        (selected || highlighted) && 'bg-selected pointer-fine:hover:bg-selected',
      )}
    >
      {isPage ? <span className="mt-2.5 hidden w-12 shrink-0 text-sm text-fg-muted tabular-nums sm:block">{clock}</span> : null}
      <NotificationIcon item={item} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className={clsx('text-[15px] leading-snug text-fg', item.read ? 'font-medium' : 'font-semibold')}>
          {item.read ? null : <span className="sr-only">Sin leer. </span>}
          {item.title}
        </span>
        <span className="line-clamp-2 text-sm leading-snug text-fg-muted">{messageWithoutUnit(item)}</span>
        {unit ? (
          <span className="mt-0.5 self-start rounded-md bg-surface-2 px-2 py-0.5 text-xs font-semibold text-fg">Unidad {unit}</span>
        ) : null}
        {isPage ? <span className="text-xs text-fg-muted sm:hidden">{clock}</span> : null}
      </span>
      <span className="flex shrink-0 flex-col items-end gap-1.5 pt-0.5">
        {isPage ? (
          <span className="hidden max-w-40 truncate rounded-full bg-surface-2 px-2.5 py-0.5 text-xs font-semibold text-fg-muted sm:inline-block">
            {TOPIC_LABELS[item.topic]}
          </span>
        ) : (
          <span className="text-[13px] font-medium text-fg-muted tabular-nums">{clock}</span>
        )}
        {tag ? <span className="rounded-full bg-surface-2 px-2 py-0.5 text-xs font-semibold text-fg-muted">{tag}</span> : null}
        {item.read ? null : <span aria-hidden="true" className="size-2 rounded-full bg-accent" />}
      </span>
    </button>
  )
}
