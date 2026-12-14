import { useRef, useState } from 'react'
import { NotificationBell } from '@/components/NotificationBell'
import { useAuth } from '@/hooks/useAuth'
import { homePathFor } from '@/helpers/homePath'
import { AvatarSheet } from './AvatarSheet'
import { PageContainer } from './PageContainer'
import { UserAvatar } from './UserAvatar'
import { Wordmark } from './Wordmark'

/** Cabecera mínima de celular (hasta `lg`): logo, notificaciones y avatar, que abre la hoja de la cuenta. */
export function MobileHeader() {
  const { data: user } = useAuth()
  const [sheetOpen, setSheetOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement | null>(null)

  return (
    <header className="shrink-0 border-b border-border bg-surface pt-[env(safe-area-inset-top)] lg:hidden">
      <PageContainer className="flex min-h-14 items-center justify-between gap-2">
        <Wordmark to={homePathFor(user)} />
        <div className="flex items-center gap-1">
          <NotificationBell />
          <button
            ref={triggerRef}
            type="button"
            aria-label="Menú de la cuenta"
            aria-haspopup="dialog"
            aria-expanded={sheetOpen}
            onClick={() => setSheetOpen(true)}
            className="inline-flex size-11 items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <UserAvatar className="size-8" />
          </button>
        </div>
      </PageContainer>
      <AvatarSheet open={sheetOpen} onClose={() => setSheetOpen(false)} triggerRef={triggerRef} />
    </header>
  )
}
