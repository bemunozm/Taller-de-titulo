import { NotificationIcon } from '@/components/notifications/NotificationIcon'
import type { NotificationItem } from '@/types/notifications'

/** Contenido del aviso flotante: icono, título y una línea. */
export function NotificationToastBody({ item }: { item: NotificationItem }) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <NotificationIcon item={item} className="size-9" />
      <div className="flex min-w-0 flex-col">
        <p className="text-sm leading-snug font-semibold">{item.title}</p>
        <p className="line-clamp-1 text-[13px] leading-snug opacity-80">{item.message || 'Hace un momento'}</p>
      </div>
    </div>
  )
}
