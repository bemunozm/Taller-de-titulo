import type { ComponentType, ReactNode, SVGProps } from 'react'
import { Link } from 'react-router-dom'
import clsx from 'clsx'
import {
  ArrowRightStartOnRectangleIcon,
  LightBulbIcon,
  ShieldCheckIcon,
  UserIcon,
} from '@heroicons/react/24/outline'
import { ProfileAvatar } from '@/components/profile/ProfileAvatar'
import { ThemeSelector } from '@/components/ui/ThemeSelector'
import { PRIVACY_POLICY_ROUTE } from '@/helpers/privacyPolicy'
import { useAuth } from '@/hooks/useAuth'
import { useLogout } from '@/hooks/useLogout'
import { selectTabBar } from '@/navigation/tabBar'

type RowIcon = ComponentType<SVGProps<SVGSVGElement>>

const ROW_CLASS =
  'flex min-h-[52px] w-full items-center gap-3.5 px-4 text-left text-[15px] font-medium text-fg transition-colors duration-150 ease-(--ease-out) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none pointer-fine:hover:bg-surface-2'

function SectionHeading({ id, children }: { id: string; children: ReactNode }) {
  return (
    <h2 id={id} className="px-4 pt-3.5 pb-1.5 text-xs font-semibold tracking-wider text-fg-muted uppercase">
      {children}
    </h2>
  )
}

interface LinkRowProps {
  to: string
  icon: RowIcon
  children: ReactNode
}

function LinkRow({ to, icon: Icon, children }: LinkRowProps) {
  return (
    <Link to={to} className={ROW_CLASS}>
      <Icon aria-hidden="true" className="size-[22px] shrink-0 text-fg-muted" />
      {children}
    </Link>
  )
}

/** Pantalla "Más" del celular: lo que no cabe en la barra inferior y la cuenta. */
export function MoreView() {
  const { data: user } = useAuth()
  const logout = useLogout()
  const { more } = selectTabBar(user)
  const roles = user?.roles?.map((role) => role.name).join(', ') ?? ''

  return (
    <div className="-mx-4 -my-6 lg:mx-0 lg:my-0 lg:max-w-xl lg:rounded-xl lg:border lg:border-border lg:bg-surface">
      {user && (
        <div className="flex items-center gap-3.5 border-b border-border bg-surface px-4 py-5 lg:rounded-t-xl">
          <ProfileAvatar user={user} className="size-12" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-base font-semibold text-fg">{user.name}</p>
            {roles && <p className="truncate text-[13px] text-fg-muted">{roles}</p>}
          </div>
        </div>
      )}

      {more.length > 0 && (
        <section aria-labelledby="more-sections-heading">
          <SectionHeading id="more-sections-heading">Más secciones</SectionHeading>
          {more.map((item) => (
            <LinkRow key={item.id} to={item.to} icon={item.icon}>
              {item.label}
            </LinkRow>
          ))}
        </section>
      )}

      <section aria-labelledby="more-account-heading">
        <SectionHeading id="more-account-heading">Cuenta</SectionHeading>
        <div className={clsx(ROW_CLASS, 'justify-between pointer-fine:hover:bg-transparent')}>
          <span>Tema</span>
          <ThemeSelector />
        </div>
        <LinkRow to="/my-profile" icon={UserIcon}>
          Mi perfil
        </LinkRow>
        <LinkRow to="/share-feedback" icon={LightBulbIcon}>
          Enviar comentarios
        </LinkRow>
        <LinkRow to={PRIVACY_POLICY_ROUTE} icon={ShieldCheckIcon}>
          Política de privacidad
        </LinkRow>
        <button type="button" onClick={() => void logout()} className={clsx(ROW_CLASS, 'text-danger')}>
          <ArrowRightStartOnRectangleIcon aria-hidden="true" className="size-[22px] shrink-0" />
          Cerrar sesión
        </button>
      </section>
    </div>
  )
}
