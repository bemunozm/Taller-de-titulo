import type { CSSProperties } from 'react'
import { buildHourlyGrid, heatLevel, HOURS, WEEKDAYS } from '@/helpers/metricsCharts'
import { formatCount, formatHour, formatWeekdayLong, formatWeekdayShort } from '@/helpers/metricsFormat'
import type { MetricsOverview } from '@/types/metrics'
import { SectionEmpty, SectionError, SectionFrame, SrTable } from './SectionFrame'

interface HourlyHeatmapSectionProps {
  section: MetricsOverview['hourly']
  onRetry: () => void
}

const TITLE = 'Horas con más movimiento'
const LABELED_HOURS = new Set([0, 6, 12, 18, 23])
const LEGEND_LEVELS = [10, 40, 70, 100]

// Mezcla del color de la serie con la superficie: más color = más pasadas (también cambia la luminosidad).
function heatStyle(level: number, peak: boolean): CSSProperties {
  return {
    background: `color-mix(in srgb, var(--c-chart-1) ${level}%, var(--c-surface-2))`,
    boxShadow: peak ? '0 0 0 1.5px var(--c-fg)' : undefined,
  }
}

function HourLabels({ leading }: { leading: boolean }) {
  return (
    <>
      {leading ? <span aria-hidden="true" /> : null}
      {HOURS.map((hour) => (
        <span
          key={hour}
          aria-hidden="true"
          className="text-center text-[11px] text-fg-muted"
          style={{ visibility: LABELED_HOURS.has(hour) ? 'visible' : 'hidden' }}
        >
          {String(hour).padStart(2, '0')}
        </span>
      ))}
    </>
  )
}

/**
 * Cuántas pasadas hubo en cada hora del día. En pantallas anchas, el mapa de 7 días × 24 horas; en
 * celular, una sola fila con todos los días sumados. La hora punta se marca con un borde.
 */
export function HourlyHeatmapSection({ section, onRetry }: HourlyHeatmapSectionProps) {
  if (!section.ok) {
    return (
      <SectionFrame id="hourly" title={TITLE} variant="card">
        <SectionError onRetry={onRetry} />
      </SectionFrame>
    )
  }

  const grid = buildHourlyGrid(section.data)
  const subtitle = 'Cuántas pasadas hubo en cada hora del día'
  if (grid.total === 0) {
    return (
      <SectionFrame id="hourly" title={TITLE} subtitle={subtitle} variant="card">
        <SectionEmpty>Sin movimiento en este período.</SectionEmpty>
      </SectionFrame>
    )
  }

  const peak = section.peak
  const peakText = peak ? `Punta: ${formatHour(peak.hourFrom)} a ${formatHour(peak.hourTo % 24)}` : null
  const label = `${TITLE}. ${peakText ?? 'Sin hora punta'}.`

  return (
    <SectionFrame id="hourly" title={TITLE} subtitle={subtitle} variant="card">
      <div className="flex flex-col gap-3">
        {/* PC: 7 días × 24 horas. */}
        <div role="img" aria-label={label} className="hidden md:block">
          <div className="grid grid-cols-[30px_repeat(24,minmax(0,1fr))] items-center gap-[3px]">
            <HourLabels leading />
            {WEEKDAYS.map((weekday) => (
              <HeatRow key={weekday} weekday={weekday} counts={grid.cells[weekday - 1]} max={grid.max} peakHour={peak?.hourFrom} />
            ))}
          </div>
        </div>

        {/* Celular: una fila con todos los días sumados. */}
        <div role="img" aria-label={label} className="md:hidden">
          <div className="grid grid-cols-[38px_repeat(24,minmax(0,1fr))] items-center gap-[3px]">
            <HourLabels leading />
            <span aria-hidden="true" className="text-[11px] text-fg-muted">
              Todos
            </span>
            {HOURS.map((hour) => (
              <i
                key={hour}
                aria-hidden="true"
                className="block h-10 rounded"
                style={heatStyle(heatLevel(grid.hourTotals[hour], grid.totalMax), peak?.hourFrom === hour)}
              />
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-[13px] text-fg-muted">
          {peakText ? <p className="font-semibold text-fg">{peakText}</p> : <span />}
          <p aria-hidden="true" className="flex items-center gap-2 text-xs">
            Menos
            <span className="flex gap-0.5">
              {LEGEND_LEVELS.map((level) => (
                <i key={level} className="block h-2.5 w-3.5 rounded-sm" style={heatStyle(level, false)} />
              ))}
            </span>
            Más
          </p>
        </div>
      </div>

      <SrTable
        caption={`${TITLE}: pasadas por día de la semana y hora`}
        headers={['Día', ...HOURS.map(formatHour)]}
        rows={WEEKDAYS.map((weekday) => [formatWeekdayLong(weekday), ...grid.cells[weekday - 1].map(formatCount)])}
      />
    </SectionFrame>
  )
}

interface HeatRowProps {
  weekday: number
  counts: ReadonlyArray<number>
  max: number
  peakHour: number | undefined
}

function HeatRow({ weekday, counts, max, peakHour }: HeatRowProps) {
  return (
    <>
      <span aria-hidden="true" className="text-[11px] text-fg-muted">
        {formatWeekdayShort(weekday)}
      </span>
      {HOURS.map((hour) => (
        <i
          key={hour}
          aria-hidden="true"
          className="block h-[15px] rounded"
          style={heatStyle(heatLevel(counts[hour], max), peakHour === hour)}
        />
      ))}
    </>
  )
}
