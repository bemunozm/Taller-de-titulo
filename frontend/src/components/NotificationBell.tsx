import { useState } from 'react'
import clsx from 'clsx'
import { useNavigate } from 'react-router-dom'
import { BellIcon } from '@heroicons/react/24/outline'
import { NotificationsPanel } from '@/components/notifications/NotificationsPanel'
import { badgeText, describeUnread } from '@/helpers/notifications'
import { useNotificationSummary } from '@/hooks/useNotifications'
import { useIsDesktop } from '@/hooks/useMediaQuery'

/**
 * Campana de la barra superior. La insignia muestra el número real de avisos sin leer del servidor
 * (1…9 y `9+`) y un punto ámbar aparte avisa cuando algo espera una respuesta. En PC abre el panel
 * lateral; en celular lleva a la página de avisos.
 */
export function NotificationBell() {
  const isDesktop = useIsDesktop()
  const navigate = useNavigate()
  const { unread, pendingResponses } = useNotificationSummary()
  const [open, setOpen] = useState(false)
  const badge = badgeText(unread)
  const label = `Avisos. ${describeUnread(unread, pendingResponses)}`

  const handleClick = () => {
    if (isDesktop) setOpen(true)
    else navigate('/notifications')
  }

  return (
    <>
      <button
        type="button"
        aria-label={label}
        aria-haspopup={isDesktop ? 'dialog' : undefined}
        aria-expanded={isDesktop ? open : undefined}
        onClick={handleClick}
        className={clsx(
          'relative inline-flex size-11 items-center justify-center rounded-lg text-fg-muted sm:size-10',
          'transition-[background-color,color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100',
          'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
          'pointer-fine:hover:bg-surface-2 pointer-fine:hover:text-fg',
          open && 'bg-surface-2 text-fg',
        )}
      >
        <BellIcon aria-hidden="true" className="size-5" />
        {badge ? (
          <span
            aria-hidden="true"
            data-testid="bell-badge"
            className="absolute top-0.5 right-0.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-danger px-1 text-[11px] font-semibold text-bg ring-2 ring-surface"
          >
            {badge}
          </span>
        ) : null}
        {pendingResponses > 0 ? (
          <span
            aria-hidden="true"
            data-testid="bell-pending"
            className="absolute right-1 bottom-1 size-2.5 rounded-full bg-warning ring-2 ring-surface"
          />
        ) : null}
      </button>
      {isDesktop ? <NotificationsPanel open={open} onClose={() => setOpen(false)} /> : null}
    </>
  )
}
