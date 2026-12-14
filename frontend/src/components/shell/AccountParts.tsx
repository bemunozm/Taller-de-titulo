import clsx from 'clsx'
import type { ComponentType, ReactNode, SVGProps } from 'react'
import { Link } from 'react-router-dom'
import { ProfileAvatar } from '@/components/profile/ProfileAvatar'
import { useAuth } from '@/hooks/useAuth'
import { homeLine } from '@/helpers/profileIdentity'

/** Cabecera del menú de la cuenta (escritorio y celular): quién tiene la sesión abierta. */
export function AccountHeader({ className }: { className?: string }) {
  const { data: user } = useAuth()
  if (!user) return null
  const home = homeLine(user)

  return (
    <div className={clsx('flex items-center gap-3', className)}>
      <ProfileAvatar user={user} className="size-11 bg-selected text-accent" />
      <div className="flex min-w-0 flex-1 flex-col">
        <p className="truncate text-[15px] font-semibold text-fg">{user.name}</p>
        <p className="truncate text-xs text-fg-muted">{user.email}</p>
        {home ? <p className="truncate text-xs text-fg-muted">{home}</p> : null}
      </div>
    </div>
  )
}

type RowIcon = ComponentType<SVGProps<SVGSVGElement>>

const ROW_BASE =
  'flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-left text-sm font-medium text-fg ' +
  'transition-colors duration-150 ease-(--ease-out) motion-reduce:transition-none ' +
  'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2'

interface AccountRowProps {
  icon: RowIcon
  children: ReactNode
  /** Con destino es un enlace; sin él, un botón. */
  to?: string | { pathname: string; hash: string }
  onClick?: () => void
  danger?: boolean
}

/** Fila de acción del menú de la cuenta. */
export function AccountRow({ icon: Icon, children, to, onClick, danger = false }: AccountRowProps) {
  const className = clsx(ROW_BASE, danger && 'text-danger')
  const content = (
    <>
      <Icon aria-hidden="true" className={clsx('size-5 shrink-0', danger ? 'text-danger' : 'text-fg-muted')} />
      {children}
    </>
  )
  if (to !== undefined) {
    return (
      <Link to={to} onClick={onClick} className={className}>
        {content}
      </Link>
    )
  }
  return (
    <button type="button" onClick={onClick} className={className}>
      {content}
    </button>
  )
}

/** Separador entre grupos de filas. */
export function AccountDivider() {
  return <div role="separator" className="mx-1 my-1.5 h-px bg-hairline" />
}
