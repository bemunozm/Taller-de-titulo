import clsx from 'clsx'

export interface TraceTotal {
  /** `null` mientras el número no llega. */
  value: number | null
  label: string
  tone?: 'default' | 'danger' | 'warning' | 'success' | 'accent'
}

const TONE: Record<NonNullable<TraceTotal['tone']>, string> = {
  default: 'text-fg',
  danger: 'text-danger',
  warning: 'text-warning',
  success: 'text-success',
  accent: 'text-accent',
}

/** Totales del rango a la derecha del filtro: "128 pasos hoy · 6 denegados · 1 por aprobar". */
export function TraceTotals({ totals }: { totals: ReadonlyArray<TraceTotal> }) {
  return (
    <dl className="flex flex-wrap items-baseline gap-x-5 gap-y-1">
      {totals.map((total) => (
        <div key={total.label} className="flex items-baseline gap-1.5">
          <dt className="order-2 text-sm text-fg-muted">{total.label}</dt>
          <dd
            className={clsx(
              'order-1 text-2xl font-semibold tracking-[-0.01em] tabular-nums',
              total.value && total.tone ? TONE[total.tone] : 'text-fg',
            )}
          >
            {total.value === null ? '–' : total.value.toLocaleString('es-CL')}
          </dd>
        </div>
      ))}
    </dl>
  )
}
