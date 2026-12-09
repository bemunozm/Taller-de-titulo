import { useState, type KeyboardEvent, type PointerEvent } from 'react'
import clsx from 'clsx'
import { niceAxis, xLabelIndexes } from '@/helpers/metricsCharts'
import { formatCount, formatDayLong, formatDayShort, formatDayWithWeekday } from '@/helpers/metricsFormat'
import type { DailyMetrics, MetricsSection } from '@/types/metrics'
import { SectionEmpty, SectionError, SectionFrame, SrTable } from './SectionFrame'

interface DailyMovementSectionProps {
  section: MetricsSection<DailyMetrics>
  /** Texto del período ("Últimos 30 días"). */
  periodLabel: string
  onRetry: () => void
}

const TITLE = 'Movimiento por día'

function vehiclesText(count: number): string {
  return `${formatCount(count)} ${count === 1 ? 'vehículo' : 'vehículos'}`
}

function Legend() {
  return (
    <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-fg-muted">
      <span className="inline-flex items-center gap-[7px]">
        <span aria-hidden="true" className="size-2.5 rounded-[3px] bg-chart-1" />
        Vehículos
      </span>
      <span className="inline-flex items-center gap-[7px]">
        <span aria-hidden="true" className="size-2.5 rounded-[3px] bg-chart-2" />
        Personas a pie
      </span>
    </p>
  )
}

/**
 * Barras apiladas por día (vehículos abajo, personas a pie arriba). El detalle de un día se ve al
 * pasar el cursor, al tocar o al recorrer con las flechas (el área del gráfico es un control
 * deslizante con el día como valor). Sin selección muestra el último día.
 */
export function DailyMovementSection({ section, periodLabel, onRetry }: DailyMovementSectionProps) {
  const [active, setActive] = useState<number | null>(null)

  if (!section.ok) {
    return (
      <SectionFrame id="daily" title={TITLE} variant="card">
        <SectionError onRetry={onRetry} />
      </SectionFrame>
    )
  }

  const days = section.data
  const hasMovement = days.some((day) => day.vehicles + day.pedestrians > 0)
  if (days.length === 0 || !hasMovement) {
    return (
      <SectionFrame id="daily" title={TITLE} subtitle={periodLabel} variant="card">
        <SectionEmpty>Sin movimiento en este período.</SectionEmpty>
      </SectionFrame>
    )
  }

  const axis = niceAxis(Math.max(...days.map((day) => day.vehicles + day.pedestrians)))
  const shownIndex = active === null ? days.length - 1 : Math.min(active, days.length - 1)
  const shown = days[shownIndex]
  const labelIndexes = xLabelIndexes(days.length)
  const totalVehicles = days.reduce((sum, day) => sum + day.vehicles, 0)
  const totalPedestrians = days.reduce((sum, day) => sum + day.pedestrians, 0)

  const indexFromPointer = (event: PointerEvent<HTMLDivElement>): number => {
    const rect = event.currentTarget.getBoundingClientRect()
    if (rect.width === 0) return days.length - 1
    const ratio = (event.clientX - rect.left) / rect.width
    return Math.min(days.length - 1, Math.max(0, Math.floor(ratio * days.length)))
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const moves: Record<string, number> = {
      ArrowLeft: Math.max(0, shownIndex - 1),
      ArrowRight: Math.min(days.length - 1, shownIndex + 1),
      Home: 0,
      End: days.length - 1,
    }
    if (event.key in moves) {
      event.preventDefault()
      setActive(moves[event.key])
    }
  }

  return (
    <SectionFrame id="daily" title={TITLE} subtitle={periodLabel} variant="card" aside={<Legend />}>
      <div className="flex flex-col gap-2">
        <div className="flex gap-2 pt-3">
          <div aria-hidden="true" className="relative w-8 shrink-0 text-[11px] text-fg-muted">
            {axis.ticks.map((tick) => (
              <span
                key={tick}
                className="absolute right-0 -translate-y-1/2 tabular-nums"
                style={{ bottom: `${(tick / axis.max) * 100}%` }}
              >
                {formatCount(tick)}
              </span>
            ))}
          </div>

          <div className="relative h-[200px] min-w-0 flex-1 sm:h-[230px]">
            <div
              role="img"
              aria-label={`${TITLE}, ${periodLabel.toLowerCase()}. En total ${vehiclesText(totalVehicles)} y ${formatCount(totalPedestrians)} personas a pie.`}
              className="absolute inset-0"
            >
              {axis.ticks.map((tick) => (
                <div
                  key={tick}
                  className={clsx('absolute inset-x-0 border-t', tick === 0 ? 'border-border' : 'border-dashed border-border/60')}
                  style={{ bottom: `${(tick / axis.max) * 100}%` }}
                />
              ))}
              {active !== null ? (
                <div
                  className="absolute inset-y-0 rounded-sm bg-selected"
                  style={{ left: `${(active / days.length) * 100}%`, width: `${100 / days.length}%` }}
                />
              ) : null}
              <div className="absolute inset-0 flex items-end gap-px">
                {days.map((day) => (
                  <div key={day.date} className="flex h-full min-w-0 flex-1 flex-col justify-end">
                    <div className="flex origin-bottom flex-col justify-end motion-safe:animate-bar-rise" style={{ height: `${((day.vehicles + day.pedestrians) / axis.max) * 100}%` }}>
                      <div className="rounded-t-[2px] bg-chart-2" style={{ flexGrow: day.pedestrians, flexBasis: 0 }} />
                      <div className="bg-chart-1" style={{ flexGrow: day.vehicles, flexBasis: 0 }} />
                    </div>
                  </div>
                ))}
              </div>
            </div>
            <div
              role="slider"
              tabIndex={0}
              aria-label="Detalle por día. Usa las flechas para recorrer los días."
              aria-orientation="horizontal"
              aria-valuemin={1}
              aria-valuemax={days.length}
              aria-valuenow={shownIndex + 1}
              aria-valuetext={`${formatDayLong(shown.date)}: ${vehiclesText(shown.vehicles)} y ${formatCount(shown.pedestrians)} a pie`}
              className="absolute inset-0 cursor-crosshair touch-pan-y rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              onKeyDown={handleKeyDown}
              onFocus={() => setActive((current) => current ?? days.length - 1)}
              onBlur={() => setActive(null)}
              onPointerMove={(event) => setActive(indexFromPointer(event))}
              onPointerDown={(event) => setActive(indexFromPointer(event))}
              onPointerLeave={(event) => {
                // Con el dedo la selección se queda; con el mouse vuelve al último día.
                if (event.pointerType === 'mouse') setActive(null)
              }}
            />
          </div>
        </div>

        <div aria-hidden="true" className="relative ml-10 h-4 text-[11px] text-fg-muted">
          {labelIndexes.map((index) => (
            <span
              key={days[index].date}
              className="absolute -translate-x-1/2 whitespace-nowrap"
              style={{ left: `${((index + 0.5) / days.length) * 100}%` }}
            >
              {formatDayShort(days[index].date)}
            </span>
          ))}
        </div>

        <p aria-hidden="true" className="mt-1 flex min-h-6 flex-wrap items-baseline justify-between gap-x-4 text-[13px] text-fg-muted">
          <span className="font-semibold text-fg">{formatDayWithWeekday(shown.date)}</span>
          <span className="tabular-nums">
            {vehiclesText(shown.vehicles)} · {formatCount(shown.pedestrians)} a pie
          </span>
        </p>
      </div>

      <SrTable
        caption={`${TITLE}, ${periodLabel.toLowerCase()}`}
        headers={['Día', 'Vehículos', 'Personas a pie']}
        rows={days.map((day) => [formatDayLong(day.date), formatCount(day.vehicles), formatCount(day.pedestrians)])}
      />
    </SectionFrame>
  )
}
