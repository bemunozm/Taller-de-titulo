import { useEffect, useRef, useState, type ComponentType, type MouseEvent, type SVGProps } from 'react'
import clsx from 'clsx'
import { Link } from 'react-router-dom'
import {
  ArrowsRightLeftIcon,
  BellAlertIcon,
  BellSlashIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  HomeIcon,
  ShieldExclamationIcon,
  SignalSlashIcon,
  TruckIcon,
  UserGroupIcon,
  UserIcon,
  VideoCameraSlashIcon,
  ViewfinderCircleIcon,
} from '@heroicons/react/24/outline'
import type { AccessUser } from '@/helpers/accessRequirement'
import { describeAttention, type AttentionTone, type AttentionView } from '@/helpers/homeAttention'
import { useServerNow } from '@/hooks/useServerNow'
import type { AttentionItem, AttentionKind } from '@/types/home'
import { HOME_CARD_CLASS } from './homeStyles'

type Icon = ComponentType<SVGProps<SVGSVGElement>>

const ICONS: Record<AttentionKind, Icon> = {
  'vehicle-pending': TruckIcon,
  'visit-awaiting': BellAlertIcon,
  'access-point-offline': ArrowsRightLeftIcon,
  'passage-no-signal': SignalSlashIcon,
  'camera-no-video': VideoCameraSlashIcon,
  'plates-stopped': ViewfinderCircleIcon,
  'guardian-stopped': ShieldExclamationIcon,
  'intercom-offline': BellSlashIcon,
  'anomalies-open': ShieldExclamationIcon,
  'accounts-not-activated': UserIcon,
  'units-without-family': HomeIcon,
  'families-without-unit': UserGroupIcon,
}

const TONE_ICON: Record<AttentionTone, string> = {
  danger: 'bg-danger/13 text-danger',
  warning: 'bg-warning/16 text-warning',
  muted: 'bg-surface-2 text-fg-muted',
}

/** Cuántas filas se ven en celular antes de "Ver los otros N". En escritorio se ven todas. */
export const MOBILE_VISIBLE_ROWS = 3

/** Lo que el texto de la fila dice además del color: el nivel, para quien no distingue colores o usa lector. */
const TONE_SR: Record<AttentionTone, string> = {
  danger: 'Urgente: ',
  warning: 'Atención: ',
  muted: 'Pendiente: ',
}

const ACTION_BASE =
  'min-h-11 items-center justify-center rounded-xl text-sm font-semibold whitespace-nowrap ' +
  'transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none motion-reduce:active:scale-100'
/** Celular: solo la flecha, con 44 px de objetivo. Desde `sm`: botón con borde y texto. */
const ACTION_CLASS = clsx(
  ACTION_BASE,
  'inline-flex size-11 shrink-0 text-fg-muted sm:size-auto sm:border sm:border-border sm:bg-surface sm:px-4 sm:text-fg',
  'pointer-fine:hover:bg-surface-2',
)

function scrollToAnchor(event: MouseEvent<HTMLAnchorElement>, hash: string): void {
  const target = document.getElementById(hash.slice(1))
  if (!target) return
  event.preventDefault()
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
  target.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' })
  target.focus({ preventScroll: true })
}

function AttentionAction({ view }: { view: AttentionView }) {
  if (!view.to || !view.actionLabel) return null
  const content = (
    <>
      <span className="max-sm:sr-only">{view.actionLabel}</span>
      <ChevronRightIcon aria-hidden="true" className="size-5 sm:hidden" />
    </>
  )
  const label = `${view.actionLabel}: ${view.title}`
  if (view.to.startsWith('#')) {
    const hash = view.to
    return (
      <a href={hash} aria-label={label} className={ACTION_CLASS} onClick={(event) => scrollToAnchor(event, hash)}>
        {content}
      </a>
    )
  }
  return (
    <Link to={view.to} aria-label={label} className={ACTION_CLASS}>
      {content}
    </Link>
  )
}

interface AttentionRowProps {
  view: AttentionView
  /** Oculta la fila en celular (la muestra "Ver los otros N"). */
  collapsedOnMobile: boolean
}

function AttentionRow({ view, collapsedOnMobile }: AttentionRowProps) {
  const Icon = ICONS[view.kind]
  return (
    <li className={clsx('flex items-center gap-3.5 py-3.5 first:pt-1', collapsedOnMobile && 'max-lg:hidden')}>
      <span
        aria-hidden="true"
        className={clsx('flex size-10 shrink-0 items-center justify-center rounded-full', TONE_ICON[view.tone])}
      >
        <Icon className="size-5" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-base leading-snug font-semibold text-fg">
          <span className="sr-only">{TONE_SR[view.tone]}</span>
          {view.title}
        </p>
        <p className="mt-0.5 text-sm text-fg-muted">{view.detail}</p>
      </div>
      <AttentionAction view={view} />
    </li>
  )
}

interface AttentionListProps {
  items: ReadonlyArray<AttentionItem>
  user: AccessUser | null | undefined
  /** Se llama una vez por cada pendiente cuya cuenta regresiva llega a 0: Inicio pide el resumen de nuevo. */
  onExpire?: () => void
}

/**
 * "Requiere tu atención": lo más grave primero (el servidor ya lo ordena). Cada fila dice qué pasa,
 * desde cuándo y qué deja de funcionar, y lleva al lugar donde se resuelve. En celular se ven tres filas
 * y el resto se abre en el lugar.
 */
export function AttentionList({ items, user, onExpire }: AttentionListProps) {
  const [expanded, setExpanded] = useState(false)
  const hasCountdown = items.some((item) => item.expiresAt !== undefined)
  const now = useServerNow(hasCountdown ? 1000 : 30_000)

  // Pendientes que ya vencieron; cada uno avisa una sola vez, no en cada segundo.
  const notified = useRef(new Set<string>())
  const expiredKeys = items
    .filter((item) => item.expiresAt !== undefined && Date.parse(item.expiresAt) <= now.getTime())
    .map((item) => `${item.kind}|${item.ref ?? ''}|${item.expiresAt}`)
    .join(',')
  useEffect(() => {
    if (!onExpire || expiredKeys === '') return
    const fresh = expiredKeys.split(',').filter((key) => !notified.current.has(key))
    if (fresh.length === 0) return
    fresh.forEach((key) => notified.current.add(key))
    onExpire()
  }, [expiredKeys, onExpire])

  const views = items.map((item) => describeAttention(item, user, now))
  const hidden = Math.max(views.length - MOBILE_VISIBLE_ROWS, 0)

  return (
    <section aria-labelledby="home-attention" className={clsx(HOME_CARD_CLASS, 'flex flex-col gap-2')}>
      <div className="flex items-center gap-2.5">
        <h2 id="home-attention" className="text-lg font-semibold text-fg">
          Requiere tu atención
        </h2>
        <span
          aria-label={views.length === 1 ? '1 pendiente' : `${views.length} pendientes`}
          className="inline-flex h-6 min-w-6 items-center justify-center gap-1.5 rounded-full bg-danger/13 px-2 text-xs font-bold text-danger tabular-nums"
        >
          <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
          {views.length}
        </span>
      </div>

      <ul id="home-attention-list" className="flex flex-col divide-y divide-hairline">
        {views.map((view, index) => (
          <AttentionRow key={view.key} view={view} collapsedOnMobile={!expanded && index >= MOBILE_VISIBLE_ROWS} />
        ))}
      </ul>

      {hidden > 0 ? (
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls="home-attention-list"
          onClick={() => setExpanded((open) => !open)}
          className="inline-flex min-h-11 items-center gap-1.5 self-start rounded-lg text-sm font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent lg:hidden"
        >
          {expanded ? 'Ver menos' : `Ver los otros ${hidden}`}
          <ChevronDownIcon aria-hidden="true" className={clsx('size-4 transition-transform motion-reduce:transition-none', expanded && 'rotate-180')} />
        </button>
      ) : null}
    </section>
  )
}

interface AllClearCardProps {
  /** El sistema está limpio: solo entonces se afirma que todo funciona. */
  systemClean: boolean
}

/**
 * Sin pendientes: una sola línea. Si no hay nada que atender, Inicio no inventa trabajo; y si el sistema
 * no está limpio (o no se pudo ver), no afirma que todo funciona.
 */
export function AllClearCard({ systemClean }: AllClearCardProps) {
  return (
    <section
      aria-labelledby="home-all-clear"
      className="flex items-center gap-3.5 rounded-[22px] border border-hairline bg-surface px-5 py-4 shadow-card sm:px-[22px]"
    >
      <span aria-hidden="true" className="flex size-10 shrink-0 items-center justify-center rounded-full bg-success/14 text-success">
        <CheckIcon className="size-5" />
      </span>
      <div className="min-w-0">
        <h2 id="home-all-clear" className="text-base font-semibold text-fg">
          {systemClean ? 'Todo en orden' : 'Nada pendiente de revisar'}
        </h2>
        <p className="text-sm text-fg-muted">
          {systemClean
            ? 'Cámaras, lectura de patentes, portón y puerta funcionan. No hay nada pendiente de revisar.'
            : 'No hay avisos que atender por ahora. Mira el estado del sistema para confirmar que todo funciona.'}
        </p>
      </div>
    </section>
  )
}
