import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ChevronUpIcon, ExclamationTriangleIcon, InformationCircleIcon } from '@heroicons/react/16/solid'
import clsx from 'clsx'
import { PageContainer } from '@/components/shell/PageContainer'
import type { PendingAction } from '@/helpers/pendingActions'
import { usePendingActions } from '@/hooks/usePendingActions'

const FOCUS = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent'
const TEXT_BUTTON = clsx('inline-flex min-h-11 shrink-0 items-center rounded-lg px-2 text-sm font-medium text-fg-muted pointer-fine:hover:text-fg', FOCUS)

interface PendingRowProps {
  action: PendingAction
  /** Solo la fila principal ofrece "Ahora no" y plegar; las de la lista de "y N más", no. */
  onSnooze?: () => void
  onFold?: () => void
  /** "y N más": solo la fila principal, cuando hay otros pendientes. */
  more?: { label: string; expanded: boolean; onToggle: () => void }
  /** Quita el padding vertical de la fila principal para que la franja sea una sola línea en escritorio. */
  compact?: boolean
}

function PendingRow({ action, onSnooze, onFold, more, compact = false }: PendingRowProps) {
  const Icon = action.tone === 'warning' ? ExclamationTriangleIcon : InformationCircleIcon
  return (
    // Celular: texto arriba (con el botón de ocultar a la derecha, a la altura de su primera línea) y la acción debajo,
    // alineada al texto. Desde `sm`: una sola fila (texto, acciones, ocultar).
    <div className={clsx('grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-1 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-center sm:gap-x-3', compact ? 'py-1' : 'py-0', !onFold && 'sm:pr-11')}>
      <p className="col-start-1 row-start-1 flex min-w-0 items-start gap-2 py-3 text-sm leading-snug text-fg sm:py-2">
        <Icon aria-hidden="true" className={clsx('mt-0.5 size-4 shrink-0', action.tone === 'warning' ? 'text-warning' : 'text-accent')} />
        <span>{action.message}</span>
      </p>
      <div className="col-start-1 row-start-2 flex flex-wrap items-center gap-x-1 gap-y-0 pb-2 pl-6 sm:col-start-2 sm:row-start-1 sm:pb-0 sm:pl-0">
        <Link
          to={action.to}
          state={action.from ? { from: action.from } : undefined}
          className={clsx('inline-flex min-h-11 shrink-0 items-center rounded-lg border border-hairline bg-surface px-4 text-sm font-semibold text-accent sm:border-0 sm:bg-transparent sm:px-2 pointer-fine:hover:underline', FOCUS)}
        >
          {action.actionLabel}
        </Link>
        {action.dismissible && onSnooze ? (
          <button type="button" onClick={onSnooze} className={TEXT_BUTTON}>
            Ahora no
          </button>
        ) : null}
        {more ? (
          <button type="button" onClick={more.onToggle} aria-expanded={more.expanded} className={TEXT_BUTTON}>
            {more.label}
          </button>
        ) : null}
      </div>
      {onFold ? (
        <button
          type="button"
          onClick={onFold}
          aria-label="Ocultar pendientes"
          className={clsx('col-start-2 row-start-1 inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-fg-muted sm:col-start-3 pointer-fine:hover:text-fg', FOCUS)}
        >
          <ChevronUpIcon aria-hidden="true" className="size-4" />
        </button>
      ) : null}
    </div>
  )
}

/**
 * Franja fija sobre el contenido del armazón autenticado con lo que la persona tiene pendiente (política del
 * personal, autorización o fotos del rostro). Muestra el más prioritario con su acción directa y, si hay más, un
 * "y N más" que despliega el resto. Se puede plegar mientras dure la sesión (vuelve al recargar); solo
 * la invitación a registrar el rostro se puede descartar ("Ahora no", ~30 días), porque ese consentimiento debe
 * ser libre y no se presiona con un aviso imposible de cerrar.
 */
export function PendingActionsBanner() {
  const { actions, snoozeInvitation } = usePendingActions()
  const [folded, setFolded] = useState(false)
  const [listOpen, setListOpen] = useState(false)

  if (actions.length === 0) return null
  const [first, ...rest] = actions

  return (
    <aside aria-label="Pendientes de tu cuenta" className="border-b border-hairline bg-surface-2" data-testid="pending-actions-banner">
      <PageContainer className="py-0">
        {folded ? (
          <div className="flex items-center justify-between gap-3">
            <p className="min-w-0 text-sm text-fg-muted">{actions.length === 1 ? 'Tienes 1 pendiente.' : `Tienes ${actions.length} pendientes.`}</p>
            <button type="button" onClick={() => setFolded(false)} aria-expanded={false} className={clsx('inline-flex min-h-11 shrink-0 items-center rounded-lg px-2 text-sm font-semibold text-accent pointer-fine:hover:underline', FOCUS)}>
              Ver
            </button>
          </div>
        ) : (
          <>
            <PendingRow
              action={first}
              compact
              onSnooze={snoozeInvitation}
              onFold={() => setFolded(true)}
              more={rest.length > 0 ? { label: listOpen ? 'Ver menos' : `y ${rest.length} más`, expanded: listOpen, onToggle: () => setListOpen((open) => !open) } : undefined}
            />
            {rest.length > 0 && listOpen ? (
              <ul className="divide-y divide-hairline border-t border-hairline">
                {rest.map((action) => (
                  <li key={action.id}>
                    <PendingRow action={action} onSnooze={snoozeInvitation} />
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        )}
      </PageContainer>
    </aside>
  )
}
