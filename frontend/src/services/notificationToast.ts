import { createElement } from 'react'
import { toast } from 'react-toastify'
import { NotificationToastBody } from '@/components/notifications/NotificationToastBody'
import type { NotificationItem } from '@/types/notifications'

/** Cuánto dura el aviso flotante informativo. */
export const NOTIFICATION_TOAST_MS = 5000

/** Aviso flotante de un aviso nuevo: título, una línea y, al tocarlo, abre el aviso. */
export function showNotificationToast(item: NotificationItem, onOpen: (item: NotificationItem) => void): void {
  toast(createElement(NotificationToastBody, { item }), {
    toastId: `notification-${item.id}`,
    autoClose: NOTIFICATION_TOAST_MS,
    icon: false,
    closeOnClick: true,
    onClick: () => onOpen(item),
    style: { background: 'var(--c-pass)', color: 'var(--c-brand-fg)', borderRadius: 16 },
  })
}
