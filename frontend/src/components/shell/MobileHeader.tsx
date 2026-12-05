import { Link } from 'react-router-dom'
import { NotificationBell } from '@/components/NotificationBell'
import { useAuth } from '@/hooks/useAuth'
import { homePathFor } from '@/helpers/homePath'
import { PageContainer } from './PageContainer'
import { UserAvatar } from './UserAvatar'
import { Wordmark } from './Wordmark'

/** Cabecera mínima de celular (hasta `lg`): logo, notificaciones y avatar. */
export function MobileHeader() {
  const { data: user } = useAuth()

  return (
    <header className="shrink-0 border-b border-border bg-surface pt-[env(safe-area-inset-top)] lg:hidden">
      <PageContainer className="flex min-h-14 items-center justify-between gap-2">
        <Wordmark to={homePathFor(user)} />
        <div className="flex items-center gap-1">
          <NotificationBell />
          <Link
            to="/my-profile"
            aria-label="Mi perfil"
            className="inline-flex size-11 items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <UserAvatar className="size-8" />
          </Link>
        </div>
      </PageContainer>
    </header>
  )
}
