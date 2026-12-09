import clsx from 'clsx'
import { isActionable } from '@/helpers/notifications'
import type { NotificationItem } from '@/types/notifications'
import { ResponseCard, RESPONSE_SURFACE } from './ResponseCard'

interface ResponsesSectionProps {
  items: ReadonlyArray<NotificationItem>
  nowMs: number
  /** `panel`: una columna. `page`: dos columnas cuando caben. */
  variant: 'panel' | 'page'
}

/**
 * "Esperan tu respuesta": lo vigente primero y, mientras la persona sigue mirando, lo que se resolvió
 * o venció con su resultado. El contador cuenta solo lo que todavía se puede responder.
 */
export function ResponsesSection({ items, nowMs, variant }: ResponsesSectionProps) {
  if (items.length === 0) return null
  const waiting = items.filter((item) => isActionable(item, nowMs)).length

  return (
    <section aria-labelledby="responses-heading" className={clsx(RESPONSE_SURFACE, 'flex flex-col gap-3 p-3.5')}>
      <div className="flex items-center justify-between gap-3 px-1">
        <h2 id="responses-heading" className="text-lg font-semibold">
          Esperan tu respuesta
        </h2>
        {waiting > 0 ? (
          <span
            aria-label={waiting === 1 ? '1 aviso espera tu respuesta' : `${waiting} avisos esperan tu respuesta`}
            className="flex size-7 items-center justify-center rounded-full bg-pass-tone-accent text-sm font-bold text-pass"
          >
            {waiting}
          </span>
        ) : null}
      </div>
      <div className={clsx('grid gap-3', variant === 'page' && 'lg:grid-cols-2')}>
        {items.map((item) => (
          <ResponseCard key={item.id} item={item} layout="card" />
        ))}
      </div>
    </section>
  )
}
