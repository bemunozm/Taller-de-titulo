import clsx from 'clsx'
import type { ReactNode } from 'react'
import { describeBand } from '@/helpers/plateReadChart'
import { formatCount, formatDuration, formatRate, formatTarget } from '@/helpers/metricsFormat'
import type { GatePeriodStats, PlateReadRateMetrics } from '@/types/metrics'
import { SectionEmpty } from './SectionFrame'

interface GateFigures {
  n: number
  medianMs: number | null
  p95Ms: number | null
  withinTargetPct: number | null
}

interface GateMeasureProps {
  id: string
  /** Sin título (servidor con una sola medida) el bloque no agrega encabezado ni caja. */
  title?: string
  description: string
  figures: GateFigures
  targetMs: number
  targetRate: number
  daytime?: GatePeriodStats
  nighttime?: GatePeriodStats
  band?: PlateReadRateMetrics['band']
  /** Aperturas que no entran en esta medida. */
  missingHint?: string
  emptyText?: string
  /** La medida que se lee primero: con fondo propio y la mediana más grande. */
  principal?: boolean
  children?: ReactNode
}

function percent(rate: number | null): string {
  return rate === null ? '–' : `${formatRate(rate)} %`
}

function Stat({ label, value, hint, large = false }: { label: string; value: ReactNode; hint?: string; large?: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <dd
        className={clsx(
          'order-1 whitespace-nowrap leading-none font-semibold tracking-[-0.02em] text-fg tabular-nums',
          large ? 'text-[34px] lg:text-[48px]' : 'text-[28px] sm:text-[34px]',
        )}
      >
        {value}
      </dd>
      <dt className="order-2 text-[13px] text-fg-muted">{label}</dt>
      {hint ? <dd className="order-3 text-xs text-fg-muted">{hint}</dd> : null}
    </div>
  )
}

interface DayNightProps {
  caption: string
  daytime: GatePeriodStats
  nighttime: GatePeriodStats
  band?: PlateReadRateMetrics['band']
}

function DayNightTable({ caption, daytime, nighttime, band }: DayNightProps) {
  const rows = [
    { label: 'De día', hours: band ? describeBand(band) : null, stats: daytime },
    { label: 'De noche', hours: band ? `${band.end} a ${band.start}` : null, stats: nighttime },
  ]
  return (
    <table className="w-full text-left text-sm whitespace-nowrap">
      <caption className="sr-only">{caption}</caption>
      <thead className="text-xs text-fg-muted">
        <tr>
          <th scope="col" className="py-1.5 pr-1.5 font-medium">Franja</th>
          <th scope="col" className="px-1.5 py-1.5 text-right font-medium">Casos</th>
          <th scope="col" className="px-1.5 py-1.5 text-right font-medium">Mediana</th>
          <th scope="col" className="py-1.5 pl-1.5 text-right font-medium">En la meta</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(({ label, hours, stats }) => (
          <tr key={label} className="border-t border-hairline tabular-nums">
            <th scope="row" className="py-2 pr-1.5 font-semibold text-fg">
              {label}
              {hours ? <span className="block text-xs font-normal text-fg-muted">{hours}</span> : null}
            </th>
            <td className="px-1.5 py-2 text-right">{formatCount(stats.n)}</td>
            <td className="px-1.5 py-2 text-right">{formatDuration(stats.medianMs)}</td>
            <td className="py-2 pl-1.5 text-right font-semibold text-fg">{percent(stats.withinTargetPct)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** Una medida de la apertura del portón: sus cifras contra la meta y el desglose de día y de noche. */
export function GateMeasure({
  id,
  title,
  description,
  figures,
  targetMs,
  targetRate,
  daytime,
  nighttime,
  band,
  missingHint,
  emptyText,
  principal = false,
  children,
}: GateMeasureProps) {
  const headingId = `metrics-${id}`
  const meets = figures.withinTargetPct !== null && figures.withinTargetPct >= targetRate
  const empty = figures.n === 0

  const content = (
    <>
      {title ? (
        <div className="flex flex-col gap-0.5">
          <h3 id={headingId} className="text-[15px] font-semibold text-fg">
            {title}
          </h3>
          <p className="text-xs text-fg-muted">{description}</p>
        </div>
      ) : null}
      {empty ? (
        <SectionEmpty>
          {emptyText}
          {missingHint ? ` Hay ${missingHint}.` : ''}
        </SectionEmpty>
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4">
            <Stat label="Lo normal (mediana)" value={formatDuration(figures.medianMs)} large={principal} />
            <Stat label="El 95 % tardó menos de" value={formatDuration(figures.p95Ms)} large={principal} />
            <Stat
              label={`Abrió en menos de ${formatTarget(targetMs / 1000)} s`}
              value={percent(figures.withinTargetPct)}
              hint={`Meta ${formatTarget(targetRate)} % · ${meets ? 'dentro de la meta' : 'bajo la meta'}`}
              large={principal}
            />
            <Stat label="Aperturas medidas" value={formatCount(figures.n)} hint={missingHint} large={principal} />
          </dl>
          {daytime && nighttime ? (
            <DayNightTable caption={`${title ?? 'Respuesta del portón'}: de día y de noche`} daytime={daytime} nighttime={nighttime} band={band} />
          ) : null}
          {children}
        </>
      )}
    </>
  )

  if (!title) return <div className="flex flex-col gap-4">{content}</div>
  return (
    <section
      aria-labelledby={headingId}
      className={clsx('flex flex-col gap-4', principal ? 'rounded-[18px] bg-surface-2 p-3 sm:p-5' : 'border-t border-hairline pt-5')}
    >
      {content}
    </section>
  )
}
