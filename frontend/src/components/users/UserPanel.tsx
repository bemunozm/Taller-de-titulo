import {
  ArrowPathIcon,
  CheckIcon,
  ChevronRightIcon,
  EnvelopeIcon,
  HomeIcon,
  LockClosedIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  TrashIcon,
  UserIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { useEffect, useRef, type ComponentType, type ReactNode, type SVGProps } from 'react'
import { Link } from 'react-router-dom'
import { DetailShell } from '@/components/traceability/DetailShell'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '@/components/traceability/traceButtons'
import { hasAnyUserAction, type UserActions } from '@/helpers/userActions'
import { visibleUserEmail } from '@/helpers/userDisplay'
import { describeOrganization, describeUserHouse, userRolesText } from '@/helpers/userRow'
import { describeAccountState, formatDayMonth, formatFullDate, resolveUserStatus, type AccountStateTone } from '@/helpers/userStatus'
import { useIsDesktop } from '@/hooks/useMediaQuery'
import type { UserListItem } from '@/types/userAdmin'
import { UserAvatar } from './UserAvatar'

export const USER_DETAIL_LABEL = 'Detalle del usuario'

type Icon = ComponentType<SVGProps<SVGSVGElement>>

/** Estado del reenvío del correo para esta cuenta (lo calcula la vista a partir de su mutación). */
export interface ResendState {
  pending: boolean
  /** Se reenvió hace un momento: el panel lo confirma en lugar de repetir la invitación. */
  sent: boolean
  error: string | null
}

export interface UserPanelProps {
  user: UserListItem
  actions: UserActions
  now: Date
  /** Enlace a la familia en Familias; `null` si el actor no puede abrirla. */
  familyHref: string | null
  resend: ResendState
  /** Habilitar en curso. */
  enabling: boolean
  onClose: () => void
  onEdit: (user: UserListItem) => void
  onDisable: (user: UserListItem) => void
  onEnable: (user: UserListItem) => void
  onResend: (user: UserListItem) => void
  onErase: (user: UserListItem) => void
}

const TONE_ICON: Record<AccountStateTone, Icon> = {
  success: CheckIcon,
  warning: EnvelopeIcon,
  danger: LockClosedIcon,
  muted: UserIcon,
}

const TONE_CIRCLE: Record<AccountStateTone, string> = {
  success: 'bg-success/14 text-success',
  warning: 'bg-warning/18 text-warning',
  danger: 'bg-danger/14 text-danger',
  muted: 'bg-surface-2 text-fg-muted',
}

const TONE_BOX: Record<AccountStateTone, string | null> = {
  success: 'bg-success/10',
  warning: 'bg-warning/10',
  danger: 'bg-danger/10',
  muted: null,
}

const SECTION_TITLE = 'text-xs font-semibold tracking-[0.06em] text-fg-muted'

// ---------------------------------------------------------------------------------------------
// Piezas compartidas por el panel de PC y la página de celular
// ---------------------------------------------------------------------------------------------

function UserHeading({ user, isSelf, trailing }: { user: UserListItem; isSelf: boolean; trailing?: ReactNode }) {
  const email = visibleUserEmail(user.email)
  return (
    <div className="flex items-start justify-between gap-2">
      <div className="flex min-w-0 items-center gap-3.5">
        <UserAvatar user={user} size="lg" />
        <div className="flex min-w-0 flex-col">
          <h2 className="flex min-w-0 items-center gap-2 text-lg leading-tight font-semibold text-fg">
            <span className="truncate" title={user.name}>
              {user.name}
            </span>
            {isSelf ? <span className="shrink-0 rounded-full bg-selected px-2 py-px text-[11px] font-semibold text-accent">Tú</span> : null}
          </h2>
          {email ? (
            <p className="truncate text-sm text-fg-muted" title={email}>
              {email}
            </p>
          ) : null}
        </div>
      </div>
      {trailing}
    </div>
  )
}

interface AccountStateBlockProps {
  user: UserListItem
  now: Date
  resend: ResendState
  /** En PC el botón de reenviar vive dentro del bloque; en celular, en el pie fijo. */
  inlineResend: boolean
  canResend: boolean
  onResend: (user: UserListItem) => void
}

/** La frase de estado: qué le pasa a la cuenta, con las fechas reales. */
function AccountStateBlock({ user, now, resend, inlineResend, canResend, onResend }: AccountStateBlockProps) {
  const state = describeAccountState(user, now)
  const status = resolveUserStatus(user)
  const confirmed = status === 'pending' && resend.sent

  const tone: AccountStateTone = confirmed ? 'success' : state.tone
  const title = confirmed ? 'Correo reenviado' : state.title
  const description = confirmed ? `Le llegará en unos minutos a ${visibleUserEmail(user.email) ?? 'su correo'}.` : state.description
  const StateIcon = confirmed ? CheckIcon : TONE_ICON[tone]
  const box = TONE_BOX[tone]

  return (
    <div className={clsx('flex flex-col gap-3', box ? `rounded-2xl p-3.5 ${box}` : 'border-b border-hairline pb-4')}>
      <div className="flex items-start gap-3">
        <span aria-hidden="true" className={clsx('flex size-9 shrink-0 items-center justify-center rounded-full', TONE_CIRCLE[tone])}>
          <StateIcon className="size-[18px]" />
        </span>
        <div className="flex min-w-0 flex-col gap-0.5" aria-live={confirmed ? 'polite' : undefined}>
          <p className="text-[15px] font-semibold text-fg">{title}</p>
          <p className="text-sm leading-snug text-fg-muted">{description}</p>
        </div>
      </div>
      {resend.error ? (
        <p role="alert" className="text-sm font-medium text-danger">
          {resend.error}
        </p>
      ) : null}
      {status === 'pending' && canResend && inlineResend && !confirmed ? (
        <button type="button" className={clsx(SECONDARY_BUTTON, 'min-h-[38px] w-fit px-3.5 text-[13px] pointer-coarse:min-h-11')} disabled={resend.pending} onClick={() => onResend(user)}>
          <ArrowPathIcon aria-hidden="true" className="size-4" />
          {resend.pending ? 'Reenviando…' : 'Reenviar el correo'}
        </button>
      ) : null}
    </div>
  )
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-xs text-fg-muted">{label}</dt>
      <dd className="min-w-0 truncate text-sm font-medium text-fg" title={typeof children === 'string' ? children : undefined}>
        {children}
      </dd>
    </div>
  )
}

function UserFacts({ user, now }: { user: UserListItem; now: Date }) {
  const status = resolveUserStatus(user)
  const registered = formatFullDate(new Date(user.createdAt))
  const organization = describeOrganization(user)

  if (status === 'anonymized') {
    return (
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3.5">
        <Fact label="Registrada el">{registered}</Fact>
      </dl>
    )
  }

  const disabledAt = user.deletedAt ? new Date(user.deletedAt) : null
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-3.5">
      <Fact label="Roles">{userRolesText(user)}</Fact>
      <Fact label="RUT">{user.rut ?? 'Sin RUT'}</Fact>
      <Fact label="Teléfono">{user.phone ?? 'Sin teléfono'}</Fact>
      {status === 'disabled' ? (
        <>
          <Fact label="Deshabilitada">{disabledAt ? formatDayMonth(disabledAt, now) : 'Sin fecha'}</Fact>
          <Fact label="Por">{user.deletedBy?.name ?? 'Sin registro'}</Fact>
        </>
      ) : (
        <Fact label="Edad">{user.age ? `${user.age} años` : 'Sin edad'}</Fact>
      )}
      <Fact label="Registrada el">{registered}</Fact>
      {user.invitedBy?.name ? <Fact label="Invitado por">{user.invitedBy.name}</Fact> : null}
      {organization ? <Fact label="Condominio">{organization}</Fact> : null}
    </dl>
  )
}

function UserHouseSection({ user, familyHref }: { user: UserListItem; familyHref: string | null }) {
  const house = describeUserHouse(user)
  const wasLiving = resolveUserStatus(user) === 'disabled'
  const titleId = `user-house-${user.id}`

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-2.5 border-t border-hairline pt-4">
      <div className="flex min-h-8 items-center justify-between gap-3">
        <h3 id={titleId} className={SECTION_TITLE}>
          {wasLiving ? 'VIVÍA EN' : 'VIVE EN'}
        </h3>
        {house.hasFamily && familyHref ? (
          <Link
            to={familyHref}
            className="inline-flex min-h-8 items-center gap-0.5 rounded-lg text-[13px] font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            Ver la familia
            <ChevronRightIcon aria-hidden="true" className="size-3.5" />
          </Link>
        ) : null}
      </div>
      <div className="flex items-center gap-3">
        <span aria-hidden="true" className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-fg-muted">
          <HomeIcon className="size-5" />
        </span>
        <div className="flex min-w-0 flex-col">
          <p className={clsx('truncate text-sm font-semibold', house.hasFamily ? 'text-fg' : 'text-fg-muted')}>{house.family}</p>
          {house.unit ? <p className="truncate text-xs text-fg-muted">{house.unit}</p> : null}
        </div>
      </div>
    </section>
  )
}

function UserNotice({ text }: { text: string }) {
  return (
    <div className="flex items-start gap-2.5 rounded-xl bg-surface-2 p-3.5 text-sm text-fg-muted">
      <LockClosedIcon aria-hidden="true" className="mt-px size-[18px] shrink-0" />
      <p>{text}</p>
    </div>
  )
}

/** Todo lo que va entre la cabecera y las acciones; igual en PC y en celular. */
function UserBody({ user, actions, now, familyHref, resend, inlineResend, onResend }: Pick<UserPanelProps, 'user' | 'actions' | 'now' | 'familyHref' | 'resend' | 'onResend'> & { inlineResend: boolean }) {
  const status = resolveUserStatus(user)
  return (
    <>
      <AccountStateBlock user={user} now={now} resend={resend} inlineResend={inlineResend} canResend={actions.resend} onResend={onResend} />
      <UserFacts user={user} now={now} />
      {status === 'anonymized' ? null : <UserHouseSection user={user} familyHref={familyHref} />}
      {actions.notice ? <UserNotice text={actions.notice} /> : null}
    </>
  )
}

// ---------------------------------------------------------------------------------------------
// Acciones: según los permisos reales del actor, no según el nombre de su rol
// ---------------------------------------------------------------------------------------------

type ActionHandlers = Pick<UserPanelProps, 'user' | 'actions' | 'resend' | 'enabling' | 'onEdit' | 'onDisable' | 'onEnable' | 'onResend' | 'onErase'>

const DANGER_TEXT =
  'inline-flex items-center justify-center gap-1.5 rounded-xl text-sm font-semibold text-danger transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2 motion-reduce:transition-none motion-reduce:active:scale-100'

function UserActionsBar({ user, actions, resend, enabling, onEdit, onDisable, onEnable, onResend, onErase, layout }: ActionHandlers & { layout: 'panel' | 'bar' }) {
  const bar = layout === 'bar'
  const grow = bar ? 'min-h-12 flex-1' : 'min-h-[38px] px-3.5 text-[13px] pointer-coarse:min-h-11'

  const erase = actions.erase ? (
    <button type="button" className={clsx(DANGER_TEXT, bar ? 'min-h-12 flex-1 border border-border px-3' : 'min-h-11 px-3')} onClick={() => onErase(user)}>
      <TrashIcon aria-hidden="true" className="size-[18px]" />
      Borrar sus datos ahora
    </button>
  ) : null

  const enable = actions.enable ? (
    <button type="button" className={clsx(PRIMARY_BUTTON, bar ? 'min-h-12 w-full' : 'min-h-[38px] px-3.5 text-[13px] pointer-coarse:min-h-11')} disabled={enabling} onClick={() => onEnable(user)}>
      <PlayIcon aria-hidden="true" className="size-4" />
      {enabling ? 'Habilitando…' : 'Habilitar'}
    </button>
  ) : null

  const resendButton =
    bar && actions.resend && !resend.sent ? (
      <button type="button" className={clsx(PRIMARY_BUTTON, 'min-h-12 w-full')} disabled={resend.pending} onClick={() => onResend(user)}>
        <ArrowPathIcon aria-hidden="true" className="size-4" />
        {resend.pending ? 'Reenviando…' : 'Reenviar el correo'}
      </button>
    ) : null

  const disable = actions.disable ? (
    <button type="button" className={clsx(SECONDARY_BUTTON, grow)} onClick={() => onDisable(user)}>
      <PauseIcon aria-hidden="true" className="size-4" />
      Deshabilitar
    </button>
  ) : null

  const edit = actions.edit ? (
    <button type="button" className={clsx(SECONDARY_BUTTON, grow)} onClick={() => onEdit(user)}>
      <PencilIcon aria-hidden="true" className="size-4" />
      Editar
    </button>
  ) : null

  if (bar) {
    return (
      <>
        {resendButton}
        {enable}
        {disable || edit || erase ? (
          <div className="flex items-center gap-2">
            {erase}
            {disable}
            {edit}
          </div>
        ) : null}
      </>
    )
  }

  return (
    <div className="flex items-center justify-between gap-2 border-t border-hairline py-2.5 pr-3.5 pl-2">
      {erase ?? <span />}
      <span className="flex items-center gap-2">
        {disable}
        {edit}
        {enable}
      </span>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// PC: panel junto a la lista. Celular: página completa con las acciones fijas abajo.
// ---------------------------------------------------------------------------------------------

function DesktopPanel(props: UserPanelProps) {
  const { user, actions, now, familyHref, resend, onClose } = props
  const panelRef = useRef<HTMLElement | null>(null)

  // Al abrir el foco pasa al panel; al cambiar de cuenta ya está dentro.
  useEffect(() => {
    panelRef.current?.focus({ preventScroll: true })
  }, [])

  return (
    <aside
      ref={panelRef}
      tabIndex={-1}
      aria-label={USER_DETAIL_LABEL}
      className="flex max-h-[calc(100svh-3rem)] w-full animate-panel-in flex-col overflow-hidden rounded-[22px] border border-hairline bg-surface shadow-card focus:outline-none motion-reduce:animate-camera-fade"
    >
      {/* Al cambiar de cuenta solo cruza el contenido: el panel no se desplaza otra vez. */}
      <div key={user.id} className="flex min-h-0 flex-1 animate-camera-fade flex-col motion-reduce:animate-none">
        <div className="shrink-0 px-5 pt-[18px] pr-2.5">
          <UserHeading
            user={user}
            isSelf={actions.isSelf}
            trailing={
              <button
                type="button"
                onClick={onClose}
                aria-label="Cerrar detalle"
                className="flex size-11 shrink-0 items-center justify-center rounded-xl text-fg-muted transition-[background-color,color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2 pointer-fine:hover:text-fg motion-reduce:transition-none motion-reduce:active:scale-100"
              >
                <XMarkIcon aria-hidden="true" className="size-5" />
              </button>
            }
          />
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-[18px] overflow-y-auto overscroll-contain px-5 py-[18px]">
          <UserBody user={user} actions={actions} now={now} familyHref={familyHref} resend={resend} inlineResend onResend={props.onResend} />
        </div>
        {hasAnyUserAction(actions) ? <UserActionsBar {...props} layout="panel" /> : null}
      </div>
    </aside>
  )
}

/**
 * Panel de información rápida de una cuenta: quién es, en qué estado está, sus datos, dónde vive y, al pie,
 * lo que quien mira puede hacer con ella. En celular es una página completa con las acciones fijas abajo.
 */
export function UserPanel(props: UserPanelProps) {
  const isDesktop = useIsDesktop()
  if (isDesktop) return <DesktopPanel {...props} />

  const { user, actions, now, familyHref, resend } = props
  return (
    <DetailShell
      label={USER_DETAIL_LABEL}
      onClose={props.onClose}
      slideIn
      lead={<UserHeading user={user} isSelf={actions.isSelf} />}
      actions={hasAnyUserAction(actions) ? <UserActionsBar {...props} layout="bar" /> : null}
    >
      <UserBody user={user} actions={actions} now={now} familyHref={familyHref} resend={resend} inlineResend={false} onResend={props.onResend} />
    </DetailShell>
  )
}
