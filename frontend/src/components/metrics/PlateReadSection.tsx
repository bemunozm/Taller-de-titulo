import clsx from 'clsx'
import type { CSSProperties, ReactNode } from 'react'
import { HOURS, WEEKDAYS, xLabelIndexes } from '@/helpers/metricsCharts'
import {
  formatCount,
  formatDayLong,
  formatDayShort,
  formatHour,
  formatRate,
  formatTarget,
  formatWeekdayLong,
  formatWeekdayShort,
} from '@/helpers/metricsFormat'
import { bandColumns, buildReadGrid, describeBand, readLevel, readRateOf } from '@/helpers/plateReadChart'
import type { MetricsSection, PlateReadRateMetrics } from '@/types/metrics'
import { MetricExportButton } from './MetricExportButton'
import { SectionEmpty, SectionError, SectionFrame, SrTable } from './SectionFrame'

interface PlateReadSectionProps {
  section: MetricsSection<PlateReadRateMetrics>
  /** Texto del período ("Últimos 30 días"). */
  periodLabel: string
  exporting: boolean
  onExport: () => void
  onRetry: () => void
}

const ID = 'plate-read'
const TITLE = 'Lectura de patentes'
const SUBTITLE = 'De los vehículos que entraron o salieron por el acceso, a cuántos se les leyó la patente'
const LABELED_HOURS = new Set([0, 6, 12, 18, 23])
const LEGEND_LEVELS = [10, 40, 70, 100]

function heatStyle(rate: number | null): CSSProperties {
  return { background: `color-mix(in srgb, var(--c-chart-1) ${readLevel(rate)}%, var(--c-surface-2))` }
}

function percent(rate: number | null): string {
  return rate === null ? '–' : `${formatRate(rate)} %`
}

function vehiclesText(count: number): string {
  return `${formatCount(count)} ${count === 1 ? 'vehículo' : 'vehículos'}`
}

interface RateCardProps {
  label: string
  rate: number | null
  read: number
  crossings: number
  target?: number
  meets?: boolean | null
  emptyText: string
  large?: boolean
}

/** Un porcentaje de lectura con su barra; la meta (si hay) es la marca punteada. */
function RateCard({ label, rate, read, crossings, target, meets, emptyText, large = false }: RateCardProps) {
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-[18px] bg-surface-2 p-4 sm:p-5">
      <h3 className="text-[13px] font-semibold text-fg-muted">{label}</h3>
      {rate === null ? (
        <p className="text-sm text-fg-muted">{emptyText}</p>
      ) : (
        <>
          <p className={clsx('leading-none font-semibold tracking-[-0.03em] text-fg tabular-nums', large ? 'text-[56px] sm:text-[64px]' : 'text-[40px]')}>
            {formatRate(rate)}
            <span className="ml-1 text-[0.45em] tracking-normal text-fg-muted">%</span>
          </p>
          <div
            role="img"
            aria-label={`${formatRate(rate)} % de los vehículos con la patente leída${target !== undefined ? `. Meta: ${formatTarget(target)} %` : ''}`}
            className="relative h-2.5 rounded-full bg-border/60"
          >
            <span className="block h-full rounded-full bg-chart-1" style={{ width: `${Math.min(100, rate)}%` }} />
            {target !== undefined ? (
              <span aria-hidden="true" className="absolute -top-1 -bottom-1 w-px border-l-2 border-dashed border-fg" style={{ left: `${target}%` }} />
            ) : null}
          </div>
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-fg-muted">
            <span className="tabular-nums">
              {formatCount(read)} de {vehiclesText(crossings)}
            </span>
            {target !== undefined && meets !== null && meets !== undefined ? (
              <span className="inline-flex h-6 items-center gap-1.5 rounded-full bg-surface px-2.5 text-xs font-semibold text-fg">
                <span aria-hidden="true" className={clsx('size-2 rounded-full', meets ? 'bg-success' : 'bg-warning')} />
                {meets ? 'Cumple la meta' : 'Bajo la meta'} ({formatTarget(target)}&nbsp;%)
              </span>
            ) : null}
          </p>
        </>
      )}
    </div>
  )
}

function HourLabels({ leading }: { leading: boolean }) {
  return (
    <>
      {leading ? <span aria-hidden="true" /> : null}
      {HOURS.map((hour) => (
        <span key={hour} aria-hidden="true" className="text-center text-[11px] text-fg-muted" style={{ visibility: LABELED_HOURS.has(hour) ? 'visible' : 'hidden' }}>
          {String(hour).padStart(2, '0')}
        </span>
      ))}
    </>
  )
}

interface BandMarkProps {
  band: PlateReadRateMetrics['band']
  leadingColumns: number
}

/** Línea bajo las horas que marca la franja diurna: lo que cuenta para la meta. */
function BandMark({ band, leadingColumns }: BandMarkProps) {
  const { from, to } = bandColumns(band)
  if (to <= from) return null
  return (
    <>
      <span aria-hidden="true" style={{ gridColumn: `1 / span ${leadingColumns}` }} />
      <span
        aria-hidden="true"
        className="flex h-4 items-start justify-center border-t-2 border-chart-1 pt-0.5 text-[11px] font-semibold whitespace-nowrap text-fg-muted"
        style={{ gridColumn: `${from + 1 + leadingColumns} / ${to + 1 + leadingColumns}` }}
      >
        De día
      </span>
    </>
  )
}

interface HeatmapProps {
  data: PlateReadRateMetrics
}

function ReadHeatmap({ data }: HeatmapProps) {
  const grid = buildReadGrid(data.hourly)
  const label = `Patentes leídas por hora. De día (${describeBand(data.band)}) cuenta para la meta.`
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <h3 className="text-sm font-semibold text-fg">¿A qué horas se leen más patentes?</h3>

      {/* PC: 7 días × 24 horas. */}
      <div role="img" aria-label={label} className="hidden md:block">
        <div className="grid grid-cols-[30px_repeat(24,minmax(0,1fr))] items-start gap-[3px]">
          <HourLabels leading />
          {WEEKDAYS.map((weekday) => (
            <HeatRow key={weekday} weekday={weekday} crossings={grid.crossings[weekday - 1]} read={grid.read[weekday - 1]} />
          ))}
          <BandMark band={data.band} leadingColumns={1} />
        </div>
      </div>

      {/* Celular: una sola fila con todos los días sumados. */}
      <div role="img" aria-label={label} className="md:hidden">
        <div className="grid grid-cols-[38px_repeat(24,minmax(0,1fr))] items-start gap-[3px]">
          <HourLabels leading />
          <span aria-hidden="true" className="self-center text-[11px] text-fg-muted">
            Todos
          </span>
          {HOURS.map((hour) => (
            <i
              key={hour}
              aria-hidden="true"
              title={cellTitle(hour, grid.hourRead[hour], grid.hourCrossings[hour])}
              className="block h-10 rounded"
              style={heatStyle(readRateOf(grid.hourRead[hour], grid.hourCrossings[hour]))}
            />
          ))}
          <BandMark band={data.band} leadingColumns={1} />
        </div>
      </div>

      <p aria-hidden="true" className="flex items-center justify-end gap-2 text-xs text-fg-muted">
        Menos leídas
        <span className="flex gap-0.5">
          {LEGEND_LEVELS.map((level) => (
            <i key={level} className="block h-2.5 w-3.5 rounded-sm" style={{ background: `color-mix(in srgb, var(--c-chart-1) ${level}%, var(--c-surface-2))` }} />
          ))}
        </span>
        Más leídas
      </p>

      <SrTable
        caption={`${TITLE}: vehículos con patente leída por día de la semana y hora`}
        headers={['Día', ...HOURS.map(formatHour)]}
        rows={WEEKDAYS.map((weekday) => [
          formatWeekdayLong(weekday),
          ...HOURS.map((hour) => cellText(grid.read[weekday - 1][hour], grid.crossings[weekday - 1][hour])),
        ])}
      />
    </div>
  )
}

function cellText(read: number, crossings: number): string {
  return crossings === 0 ? 'sin vehículos' : `${formatCount(read)} de ${formatCount(crossings)}`
}

function cellTitle(hour: number, read: number, crossings: number): string {
  return `${formatHour(hour)}: ${cellText(read, crossings)}`
}

interface HeatRowProps {
  weekday: number
  crossings: ReadonlyArray<number>
  read: ReadonlyArray<number>
}

function HeatRow({ weekday, crossings, read }: HeatRowProps) {
  return (
    <>
      <span aria-hidden="true" className="self-center text-[11px] text-fg-muted">
        {formatWeekdayShort(weekday)}
      </span>
      {HOURS.map((hour) => (
        <i
          key={hour}
          aria-hidden="true"
          title={`${formatWeekdayLong(weekday)} ${cellTitle(hour, read[hour], crossings[hour])}`}
          className="block h-[15px] rounded"
          style={heatStyle(readRateOf(read[hour], crossings[hour]))}
        />
      ))}
    </>
  )
}

function ReadingCameras({ data }: HeatmapProps) {
  const cameras = data.byReadingCamera
  const max = Math.max(0, ...cameras.map((camera) => camera.read))
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <h3 className="text-sm font-semibold text-fg">¿Qué cámara leyó las patentes?</h3>
      {cameras.length === 0 ? (
        <p className="rounded-[14px] bg-surface-2 px-4 py-5 text-center text-sm text-fg-muted">Ninguna cámara leyó patentes en este período.</p>
      ) : (
        <ul aria-label="Patentes leídas por cámara" className="flex flex-col gap-3">
          {cameras.map((camera) => (
            <li key={camera.id} className="flex min-h-7 items-center gap-3">
              <span title={camera.name} className="w-28 shrink-0 truncate text-sm font-medium text-fg sm:w-40">
                {camera.name}
              </span>
              <span aria-hidden="true" className="h-2.5 min-w-0 flex-1 overflow-hidden rounded-full bg-surface-2">
                <span className="block h-full rounded-full bg-chart-1" style={{ width: max > 0 ? `${(camera.read / max) * 100}%` : '0%' }} />
              </span>
              <span className="shrink-0 text-sm font-semibold text-fg tabular-nums">{formatCount(camera.read)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function DailyReadRate({ data, periodLabel }: HeatmapProps & { periodLabel: string }) {
  const days = data.daily
  const withData = days.filter((day) => day.daytimeReadRate !== null).length
  const labelIndexes = xLabelIndexes(days.length)
  const summary = `${TITLE} de día por día, ${periodLabel.toLowerCase()}. ${withData} ${withData === 1 ? 'día con vehículos' : 'días con vehículos'}. Meta: ${formatTarget(data.targetRate)} %.`

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <h3 className="text-sm font-semibold text-fg">Lectura de día, por día</h3>
      <div className="flex gap-2 pt-2">
        <div aria-hidden="true" className="relative h-[140px] w-9 shrink-0 text-[11px] text-fg-muted sm:h-[160px]">
          {[0, 50, 100].map((tick) => (
            <span key={tick} className="absolute right-0 translate-y-1/2 tabular-nums" style={{ bottom: `${tick}%` }}>
              {tick} %
            </span>
          ))}
        </div>
        <div role="img" aria-label={summary} className="relative h-[140px] min-w-0 flex-1 sm:h-[160px]">
          {[0, 50, 100].map((tick) => (
            <div key={tick} className={clsx('absolute inset-x-0 border-t', tick === 0 ? 'border-border' : 'border-dashed border-border/60')} style={{ bottom: `${tick}%` }} />
          ))}
          <div
            aria-hidden="true"
            className="absolute inset-x-0 border-t-2 border-dashed border-fg/70"
            style={{ bottom: `${data.targetRate}%` }}
          />
          <div className="absolute inset-0 flex items-end gap-px">
            {days.map((day) => (
              <div key={day.date} title={`${formatDayLong(day.date)}: ${percent(day.daytimeReadRate)}`} className="flex h-full min-w-0 flex-1 flex-col justify-end">
                <div
                  className={clsx('origin-bottom rounded-t-[2px] motion-safe:animate-bar-rise', day.daytimeReadRate !== null && day.daytimeReadRate >= data.targetRate ? 'bg-chart-1' : 'bg-chart-3')}
                  style={{ height: day.daytimeReadRate === null ? '0%' : `${Math.max(2, day.daytimeReadRate)}%` }}
                />
              </div>
            ))}
          </div>
        </div>
      </div>
      <div aria-hidden="true" className="relative ml-11 h-4 text-[11px] text-fg-muted">
        {labelIndexes.map((index) => (
          <span key={days[index].date} className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: `${((index + 0.5) / days.length) * 100}%` }}>
            {formatDayShort(days[index].date)}
          </span>
        ))}
      </div>
      <p aria-hidden="true" className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-fg-muted">
        <span className="inline-flex items-center gap-1.5">
          <span className="size-2.5 rounded-[3px] bg-chart-1" />
          Llegó a la meta
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="size-2.5 rounded-[3px] bg-chart-3" />
          Bajo la meta
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-4 border-t-2 border-dashed border-fg/70" />
          Meta {formatTarget(data.targetRate)} %
        </span>
      </p>

      <details className="group rounded-[14px] border border-border">
        <summary className="flex min-h-11 cursor-pointer items-center px-4 text-sm font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
          Ver la tabla día por día
        </summary>
        <div className="overflow-x-auto px-4 pb-3">
          <table className="w-full min-w-[320px] text-left text-sm">
            <caption className="sr-only">{TITLE}: tabla por día</caption>
            <thead className="text-xs text-fg-muted">
              <tr>
                <th scope="col" className="py-2 pr-3 font-medium">Día</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Vehículos</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Leídas</th>
                <th scope="col" className="py-2 pl-3 text-right font-medium">De día</th>
              </tr>
            </thead>
            <tbody>
              {days.map((day) => (
                <tr key={day.date} className="border-t border-hairline tabular-nums">
                  <th scope="row" className="py-2 pr-3 font-medium whitespace-nowrap text-fg">{formatDayShort(day.date)}</th>
                  <td className="px-3 py-2 text-right">{formatCount(day.crossings)}</td>
                  <td className="px-3 py-2 text-right">{formatCount(day.read)}</td>
                  <td className="py-2 pl-3 text-right font-semibold text-fg">{percent(day.daytimeReadRate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  )
}

function Frame({ children, subtitle = SUBTITLE, aside }: { children: ReactNode; subtitle?: string; aside?: ReactNode }) {
  return (
    <SectionFrame id={ID} title={TITLE} subtitle={subtitle} variant="card" aside={aside}>
      {children}
    </SectionFrame>
  )
}

/**
 * La primera métrica de la tesis: de los vehículos que pasaron por el acceso, a cuántos se les leyó la
 * patente. De día (franja que dice el servidor) se compara con la meta; de noche se muestra aparte.
 */
export function PlateReadSection({ section, periodLabel, exporting, onExport, onRetry }: PlateReadSectionProps) {
  if (!section.ok) {
    return (
      <SectionFrame id={ID} title={TITLE} variant="card">
        <SectionError onRetry={onRetry} />
      </SectionFrame>
    )
  }

  const data = section.data
  if (data.countingCameras.length === 0) {
    return (
      <Frame>
        <SectionEmpty>
          Aún no hay cruces contados: activa la cámara de conteo. En Cámaras, abre la hoja de patentes de la cámara del portón y enciende «Cuenta los vehículos del acceso».
        </SectionEmpty>
      </Frame>
    )
  }
  if (data.totals.crossings === 0) {
    return (
      <Frame subtitle={`${periodLabel} · cuenta ${data.countingCameras.map((camera) => camera.name).join(', ')}`}>
        <SectionEmpty>Todavía no hay vehículos contados en este período.</SectionEmpty>
      </Frame>
    )
  }

  const band = describeBand(data.band)
  const { totals } = data

  return (
    <Frame
      subtitle={`${periodLabel} · cuenta ${data.countingCameras.map((camera) => camera.name).join(', ')}`}
      aside={<MetricExportButton what="lectura de patentes" exporting={exporting} onExport={onExport} />}
    >
      <div className="grid gap-3 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        <RateCard
          label={`De día · ${band}`}
          rate={data.daytime.readRate}
          read={data.daytime.read}
          crossings={data.daytime.crossings}
          target={data.targetRate}
          meets={data.daytime.meetsTarget}
          emptyText="Sin vehículos de día en este período."
          large
        />
        <RateCard
          label={`De noche · ${data.band.end} a ${data.band.start}`}
          rate={data.nighttime.readRate}
          read={data.nighttime.read}
          crossings={data.nighttime.crossings}
          emptyText="Sin vehículos de noche en este período."
        />
      </div>

      <p className="text-[13px] text-fg-muted">
        <span className="tabular-nums">{vehiclesText(totals.crossings)}</span> en total:{' '}
        <span className="font-semibold text-fg tabular-nums">{formatCount(totals.bySelf)}</span> con la patente leída por la misma cámara,{' '}
        <span className="font-semibold text-fg tabular-nums">{formatCount(totals.byOtherCamera)}</span> por otra cámara y{' '}
        <span className="font-semibold text-fg tabular-nums">{formatCount(totals.unread)}</span> sin leer.
      </p>

      <div className="grid gap-8 border-t border-hairline pt-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <ReadHeatmap data={data} />
        <ReadingCameras data={data} />
      </div>
      <div className="border-t border-hairline pt-5">
        <DailyReadRate data={data} periodLabel={periodLabel} />
      </div>
    </Frame>
  )
}
