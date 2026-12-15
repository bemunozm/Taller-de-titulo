import clsx from 'clsx'
import type { ComponentType, ReactNode, SVGProps } from 'react'
import { describeShown } from '@/helpers/traceFormat'
import { SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'

export const SECTION_TITLE = 'text-xs font-semibold tracking-[0.06em] text-fg-muted uppercase'

/** Un dato con su etiqueta, para las rejillas de dos columnas del panel. */
export function Fact({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={clsx('flex min-w-0 flex-col gap-0.5', className)}>
      <dt className="text-xs text-fg-muted">{label}</dt>
      <dd className="min-w-0 text-sm font-medium break-words text-fg">{children}</dd>
    </div>
  )
}

export function FactGrid({ children }: { children: ReactNode }) {
  return <dl className="grid grid-cols-2 gap-x-4 gap-y-3.5 border-y border-hairline py-4">{children}</dl>
}

type Icon = ComponentType<SVGProps<SVGSVGElement>>

const NOTICE_TONES = {
  muted: 'bg-surface-2 text-fg-muted',
  accent: 'bg-selected text-accent',
} as const

/** Aviso grande del panel ("Disponible", "Desactivada", "Eliminada"): icono, título y explicación. */
export function PanelNotice({
  icon: NoticeIcon,
  tone,
  title,
  children,
  actions,
}: {
  icon: Icon
  tone: keyof typeof NOTICE_TONES
  title: string
  children?: ReactNode
  actions?: ReactNode
}) {
  return (
    <div className={clsx('flex items-start gap-3 rounded-2xl p-3.5', tone === 'accent' ? 'bg-selected' : 'bg-surface-2')}>
      <span
        aria-hidden="true"
        className={clsx('flex size-9 shrink-0 items-center justify-center rounded-full bg-surface/70', NOTICE_TONES[tone])}
      >
        <NoticeIcon className="size-[18px]" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="text-[15px] font-semibold text-fg">{title}</p>
        {children ? <div className="text-sm leading-snug text-fg-muted">{children}</div> : null}
        {actions ? <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">{actions}</div> : null}
      </div>
    </div>
  )
}

/** Pie de una lista: "Mostrando n de total" y "Ver más". */
export function ListFooter({
  shown,
  total,
  hasMore,
  isFetchingMore,
  onMore,
  footnote,
}: {
  shown: number
  total: number
  hasMore: boolean
  isFetchingMore: boolean
  onMore: () => void
  footnote?: string
}) {
  return (
    <div className="flex min-h-11 flex-wrap items-center justify-between gap-3 px-3.5 pt-3 pb-2">
      <p className="text-xs text-fg-muted" aria-live="polite">
        {footnote ?? describeShown(shown, total)}
      </p>
      {hasMore ? (
        <button type="button" className={SECONDARY_BUTTON} disabled={isFetchingMore} onClick={onMore}>
          {isFetchingMore ? 'Cargando…' : 'Ver más'}
        </button>
      ) : null}
    </div>
  )
}

/** Clases de un botón de texto destructivo del pie del panel (Eliminar). */
export const DANGER_ACTION =
  'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl px-3 text-sm font-semibold text-danger transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50 pointer-fine:hover:bg-surface-2 motion-reduce:transition-none motion-reduce:active:scale-100'

/** Enlace de texto en color de acento, con área táctil de 44 px. */
export const ACCENT_LINK =
  'inline-flex min-h-11 items-center gap-0.5 rounded-lg text-[13px] font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent'

export const DANGER_SOLID_BUTTON =
  'inline-flex min-h-11 items-center justify-center rounded-xl bg-danger px-4 text-sm font-semibold whitespace-nowrap text-surface transition-[opacity,scale] duration-150 ease-(--ease-out) active:scale-[0.97] pointer-fine:hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50 disabled:active:scale-100 motion-reduce:transition-none motion-reduce:active:scale-100'

/**
 * Pie de acciones. En el panel: lo destructivo a la izquierda y el resto a la derecha, bajo un filete. En
 * la barra del celular: todo en una fila, con los botones repartiendo el ancho.
 */
export function PanelActions({
  layout,
  start,
  children,
}: {
  layout: 'panel' | 'bar'
  start?: ReactNode
  children: ReactNode
}) {
  if (layout === 'bar') {
    return (
      <div className="flex items-center gap-2">
        {start}
        {children}
      </div>
    )
  }
  return (
    <div className="flex shrink-0 items-center justify-between gap-2 border-t border-hairline py-2.5 pr-3.5 pl-2">
      {start ?? <span />}
      <span className="flex items-center gap-2">{children}</span>
    </div>
  )
}

/** Un enlace con el aspecto del botón de marca (el botón de marca es un <button>; esto navega). */
export const BRAND_LINK_BUTTON =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-brand px-4 text-sm font-semibold whitespace-nowrap text-brand-fg transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] pointer-fine:hover:bg-brand-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none motion-reduce:active:scale-100'
