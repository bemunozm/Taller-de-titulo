import {
  BellIcon,
  ChevronRightIcon,
  DocumentArrowDownIcon,
  KeyIcon,
  UserCircleIcon,
  ViewfinderCircleIcon,
} from '@heroicons/react/24/outline'
import clsx from 'clsx'
import type { ComponentType, ReactNode, SVGProps } from 'react'
import { Link } from 'react-router-dom'
import { ProfileAvatar } from '@/components/profile/ProfileAvatar'
import { homeLine, roleNames } from '@/helpers/profileIdentity'
import {
  PROFILE_SECTION_TITLE,
  profileSectionTo,
  type ProfileSectionId,
} from '@/helpers/profileSections'
import type { User } from '@/types/index'

type SectionIcon = ComponentType<SVGProps<SVGSVGElement>>

const SECTION_ICON: Record<ProfileSectionId, SectionIcon> = {
  datos: UserCircleIcon,
  seguridad: KeyIcon,
  avisos: BellIcon,
  privacidad: DocumentArrowDownIcon,
  reconocimiento: ViewfinderCircleIcon,
}

/** Lo que cada sección dice de sí misma bajo su nombre en la lista de celular. */
const SECTION_HINT: Record<ProfileSectionId, string> = {
  datos: 'Nombre, teléfono y correo',
  seguridad: 'Cambia tu contraseña',
  avisos: 'Qué te avisan y dónde',
  privacidad: 'Descarga tus datos y tus derechos',
  reconocimiento: 'Tu registro de rostro y su autorización',
}

interface ProfileIdentityProps {
  user: User
  /** `inline`: foto a la izquierda (tarjeta de celular); `stacked`: foto arriba (menú lateral). */
  layout?: 'stacked' | 'inline'
  className?: string
}

/** Quién eres: foto, nombre, rol en palabras, casa y familia. El nombre es el único `h1` de la vista. */
export function ProfileIdentity({ user, layout = 'stacked', className }: ProfileIdentityProps) {
  const roles = roleNames(user)
  const home = homeLine(user)

  return (
    <div className={clsx('flex gap-3', layout === 'inline' ? 'items-center gap-4' : 'flex-col', className)}>
      <ProfileAvatar user={user} className="size-[72px] shrink-0 bg-selected text-accent ring-0" />
      <div className="flex min-w-0 flex-col gap-0.5">
        <h1 className="text-[22px] leading-tight font-semibold text-fg">{user.name}</h1>
        {roles || user.isHouseholdHead === true ? (
          <p className="text-sm text-fg-muted">
            {roles ? <span className="font-semibold text-fg">{roles}</span> : null}
            {roles && user.isHouseholdHead === true ? ' · ' : null}
            {user.isHouseholdHead === true ? 'Titular' : null}
          </p>
        ) : null}
        {home ? <p className="text-sm text-fg-muted">{home}</p> : null}
      </div>
    </div>
  )
}

interface ProfileSideNavProps {
  sections: ReadonlyArray<ProfileSectionId>
  active: ProfileSectionId | null
}

/** Menú de secciones de escritorio: enlaces con hash, así "atrás" y "adelante" cambian de sección. */
export function ProfileSideNav({ sections, active }: ProfileSideNavProps) {
  return (
    <nav aria-label="Secciones de Mi perfil" className="flex flex-col gap-1">
      {sections.map((id) => {
        const Icon = SECTION_ICON[id]
        const current = id === active
        return (
          <Link
            key={id}
            to={profileSectionTo(id)}
            aria-current={current ? 'page' : undefined}
            className={clsx(
              'flex min-h-11 items-center gap-3 rounded-xl px-3 text-sm transition-colors duration-150 ease-(--ease-out) motion-reduce:transition-none',
              'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
              current ? 'bg-selected font-semibold text-fg' : 'font-medium text-fg-muted pointer-fine:hover:bg-surface-2 pointer-fine:hover:text-fg',
            )}
          >
            <Icon aria-hidden="true" className={clsx('size-5 shrink-0', current && 'text-accent')} />
            {PROFILE_SECTION_TITLE[id]}
          </Link>
        )
      })}
    </nav>
  )
}

interface IndexRowProps {
  icon: SectionIcon
  title: string
  hint?: ReactNode
  trailing?: ReactNode
  to?: string | { pathname: string; hash: string }
  state?: unknown
  onClick?: () => void
  /** Chevron aunque no sea un enlace (abre un panel). */
  chevron?: boolean
  danger?: boolean
}

/** Fila de la lista de celular: icono, nombre, estado debajo y chevron. */
export function IndexRow({ icon: Icon, title, hint, trailing, to, state, onClick, chevron = false, danger = false }: IndexRowProps) {
  const className = clsx(
    'flex min-h-[64px] w-full items-center gap-3.5 px-4 py-2.5 text-left transition-colors duration-150 ease-(--ease-out) motion-reduce:transition-none',
    'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2',
  )
  const content = (
    <>
      <span
        aria-hidden="true"
        className={clsx('flex size-10 shrink-0 items-center justify-center rounded-xl ring-1 ring-hairline ring-inset', danger ? 'bg-danger/12' : 'bg-surface-2')}
      >
        <Icon className={clsx('size-5', danger ? 'text-danger' : 'text-fg-muted')} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={clsx('text-[15px] font-semibold', danger ? 'text-danger' : 'text-fg')}>{title}</span>
        {hint ? <span className="text-[13px] text-fg-muted">{hint}</span> : null}
      </span>
      {trailing ?? (to !== undefined || chevron ? <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-fg-muted" /> : null)}
    </>
  )

  if (to !== undefined) {
    return (
      <Link to={to} state={state} onClick={onClick} className={className}>
        {content}
      </Link>
    )
  }
  // Una fila con su propio control (el tema) no es un botón: no se anidan controles.
  if (onClick === undefined) {
    return <div className={className}>{content}</div>
  }
  return (
    <button type="button" onClick={onClick} className={className}>
      {content}
    </button>
  )
}

interface ProfileSectionRowsProps {
  sections: ReadonlyArray<ProfileSectionId>
  /** Estado conocido por sección (lo que ya está consultado); sin él se ve la descripción. */
  states: Partial<Record<ProfileSectionId, string | null>>
}

/** Las secciones de Mi perfil como filas de celular. Llevan `state` para que "‹ Mi perfil" vuelva con "atrás". */
export function ProfileSectionRows({ sections, states }: ProfileSectionRowsProps) {
  return (
    <ul className="divide-y divide-hairline overflow-hidden rounded-[22px] border border-hairline bg-surface shadow-card">
      {sections.map((id) => (
        <li key={id}>
          <IndexRow
            icon={SECTION_ICON[id]}
            title={PROFILE_SECTION_TITLE[id]}
            hint={states[id] ?? SECTION_HINT[id]}
            to={profileSectionTo(id)}
            state={{ fromProfileIndex: true }}
          />
        </li>
      ))}
    </ul>
  )
}
