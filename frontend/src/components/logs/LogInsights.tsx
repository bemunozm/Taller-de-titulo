import clsx from 'clsx'
import { LEVELS_BY_SEVERITY, levelMeta } from '@/helpers/logLabels'
import { formatMoment } from '@/helpers/traceFormat'
import type { SystemLogStats } from '@/types/logs'

const LEVEL_SWATCH: Record<(typeof LEVELS_BY_SEVERITY)[number], string> = {
  FATAL: 'bg-danger',
  ERROR: 'bg-danger/55',
  WARN: 'bg-warning',
  INFO: 'bg-accent',
  DEBUG: 'bg-fg-muted/40',
}

const SECTION_TITLE = 'text-xs font-semibold tracking-[0.06em] text-fg-muted uppercase'

interface LogInsightsProps {
  stats: Pick<SystemLogStats, 'totalLogs' | 'byLevel' | 'topErrors'>
  /** Filtra la lista por el mensaje de un error común. */
  onPickError: (message: string) => void
}

/** "última vez martes 8 de diciembre, 14:32" sin los segundos; vacío si el servidor no la envió. */
function lastSeen(value: string): string {
  const moment = formatMoment(value, false)
  return moment ? `última vez ${moment.charAt(0).toLowerCase()}${moment.slice(1)}` : ''
}

/**
 * Lo que pasó en el período, sin tarjetas repetidas: una barra apilada por nivel con su leyenda
 * (cada nivel dice su nombre y su cantidad, el color solo ayuda) y los errores más comunes, cada
 * uno un botón que filtra la lista por ese mensaje.
 */
export function LogInsights({ stats, onPickError }: LogInsightsProps) {
  const levels = LEVELS_BY_SEVERITY.map((level) => ({ level, count: stats.byLevel[level] ?? 0 })).filter((item) => item.count > 0)
  if (stats.totalLogs === 0 && levels.length === 0) return null

  const summary = levels.map((item) => `${levelMeta(item.level).label}: ${item.count.toLocaleString('es-CL')}`).join('; ')
  const errors = stats.topErrors.slice(0, 5)

  return (
    <section aria-label="Resumen del período" className="grid gap-x-10 gap-y-5 rounded-[18px] border border-hairline bg-surface p-4 shadow-card lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] lg:p-5">
      <div className="flex min-w-0 flex-col gap-3">
        <h2 className={SECTION_TITLE}>Registros por nivel</h2>
        {levels.length > 0 ? (
          <>
            <div role="img" aria-label={`Registros por nivel. ${summary}.`} className="flex h-3 gap-[2px] overflow-hidden rounded-full bg-surface-2">
              {levels.map((item) => (
                <div key={item.level} className={LEVEL_SWATCH[item.level]} style={{ flexGrow: item.count, flexBasis: 0, minWidth: 4 }} />
              ))}
            </div>
            <ul className="flex flex-wrap gap-x-5 gap-y-1.5 text-sm">
              {levels.map((item) => (
                <li key={item.level} className="flex items-center gap-2">
                  <span aria-hidden="true" className={clsx('size-2.5 shrink-0 rounded-[3px]', LEVEL_SWATCH[item.level])} />
                  <span className="text-fg-muted">{levelMeta(item.level).label}</span>
                  <span className="font-semibold text-fg tabular-nums">{item.count.toLocaleString('es-CL')}</span>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="text-sm text-fg-muted">Sin desglose por nivel.</p>
        )}
      </div>

      <div className="flex min-w-0 flex-col gap-2">
        <h2 className={SECTION_TITLE}>Errores más comunes</h2>
        {errors.length === 0 ? (
          <p className="text-sm text-fg-muted">Sin errores en este período.</p>
        ) : (
          <ol className="flex flex-col">
            {errors.map((error) => (
              <li key={error.message} className="border-t border-hairline first:border-t-0">
                <button
                  type="button"
                  onClick={() => onPickError(error.message)}
                  aria-label={`Ver los registros con este error (${error.count.toLocaleString('es-CL')} ${error.count === 1 ? 'vez' : 'veces'}): ${error.message}`}
                  className="flex min-h-11 w-full items-center gap-3 rounded-lg px-1 py-1.5 text-left focus-visible:outline-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2/60"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-fg">{error.message}</span>
                    {error.lastAt ? <span className="block truncate text-xs text-fg-muted">{lastSeen(error.lastAt)}</span> : null}
                  </span>
                  <span className="shrink-0 text-sm font-semibold text-danger tabular-nums">
                    {error.count.toLocaleString('es-CL')} {error.count === 1 ? 'vez' : 'veces'}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        )}
      </div>
    </section>
  )
}
