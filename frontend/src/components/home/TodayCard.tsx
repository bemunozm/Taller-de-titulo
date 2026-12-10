import clsx from 'clsx'
import { Link } from 'react-router-dom'
import { SrTable } from '@/components/metrics/SectionFrame'
import {
  buildWeekBars,
  formatAnomaliesToday,
  formatPeak,
  formatStayMinutes,
  formatYesterdaySameTime,
} from '@/helpers/homeFormat'
import { formatChileClock } from '@/helpers/chileTime'
import { formatCount } from '@/helpers/metricsFormat'
import type { DayCount, HomeSection, TodayFigures } from '@/types/home'
import { HomeCard, type HomeCardLink } from './HomeCard'
import { HOME_LINK_CLASS } from './homeStyles'
import { HomeSkeleton, SectionState } from './HomeStates'

interface FigureProps {
  label: string
  /** `null`: el dato no existe. Se dice "Sin dato", nunca 0. */
  value: number | null
  hints: ReadonlyArray<string>
  className?: string
}

function Figure({ label, value, hints, className }: FigureProps) {
  return (
    <div className={clsx('flex min-w-0 flex-col gap-0.5', className)}>
      <dt className="order-2 text-sm font-semibold text-fg">{label}</dt>
      <dd className={clsx('order-1 tabular-nums', value === null ? 'text-xl font-semibold text-fg-muted' : 'text-[34px] leading-tight font-semibold tracking-[-0.02em] text-fg')}>
        {value === null ? 'Sin dato' : formatCount(value)}
      </dd>
      {hints.map((hint) => (
        <dd key={hint} className="order-3 text-xs text-fg-muted">
          {hint}
        </dd>
      ))}
    </div>
  )
}

/** Separadores verticales: 2 por fila en celular, 4 en escritorio. */
function separator(index: number): string {
  if (index === 0) return ''
  if (index % 2 === 1) return 'border-l border-hairline pl-4 lg:pl-5'
  return 'lg:border-l lg:border-hairline lg:pl-5'
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-xs text-fg-muted">{label}</dt>
      <dd className="text-sm font-semibold text-fg">{value}</dd>
    </div>
  )
}

function insideText(insideNow: number): string {
  if (insideNow === 0) return 'ninguna dentro ahora'
  return insideNow === 1 ? '1 está dentro ahora' : `${formatCount(insideNow)} están dentro ahora`
}

function TodayBody({ figures }: { figures: TodayFigures }) {
  const { passes, visits, denied, manualOpenings, peak, anomalies, typicalStayMinutes } = figures
  const lastOpening = manualOpenings.lastAt ? formatChileClock(manualOpenings.lastAt) : ''
  return (
    <div className="flex flex-col gap-4">
      <dl className="grid grid-cols-2 gap-x-0 gap-y-5 lg:grid-cols-4">
        <Figure
          className={separator(0)}
          label="Pasos por el acceso"
          value={passes.total}
          hints={[
            `${formatCount(passes.entries)} ${passes.entries === 1 ? 'entrada' : 'entradas'} y ${formatCount(passes.exits)} ${passes.exits === 1 ? 'salida' : 'salidas'}`,
            formatYesterdaySameTime(passes.yesterdaySameTime),
          ]}
        />
        <Figure className={separator(1)} label="Visitas" value={visits.total} hints={[insideText(visits.insideNow)]} />
        <Figure
          className={separator(2)}
          label="Vehículos denegados"
          value={denied.total}
          hints={[formatYesterdaySameTime(denied.yesterdaySameTime)]}
        />
        <Figure
          className={separator(3)}
          label="Aperturas a mano"
          value={manualOpenings.total}
          hints={[lastOpening ? `la última, a las ${lastOpening}` : 'ninguna todavía hoy']}
        />
      </dl>

      <dl className="grid grid-cols-1 gap-3 border-t border-hairline pt-4 sm:grid-cols-3">
        <Fact label="Hora con más movimiento" value={peak ? formatPeak(peak) : 'Sin movimiento todavía'} />
        <Fact label="Alertas del Guardián" value={formatAnomaliesToday(anomalies)} />
        <Fact
          label="Estadía habitual de una visita"
          value={typicalStayMinutes === null ? 'Sin dato' : formatStayMinutes(typicalStayMinutes)}
        />
      </dl>
    </div>
  )
}

function WeekBars({ days }: { days: ReadonlyArray<DayCount> }) {
  const bars = buildWeekBars(days)
  if (bars.length === 0) {
    return <p className="rounded-[14px] bg-surface-2 px-4 py-5 text-center text-sm text-fg-muted">Sin movimiento en los últimos días.</p>
  }
  return (
    <div className="flex flex-col gap-2">
      {/* El dibujo es decorativo: los mismos datos van en la tabla para lectores de pantalla. */}
      <div aria-hidden="true" className="flex items-end gap-2 sm:gap-4">
        {bars.map((bar) => (
          <div key={bar.date} className="flex min-w-0 flex-1 flex-col items-center gap-1.5">
            <span className={clsx('text-sm font-semibold tabular-nums', bar.isToday ? 'text-fg' : 'text-fg-muted')}>
              {formatCount(bar.passes)}
            </span>
            <div className="flex h-[120px] w-full items-end justify-center">
              <div
                className={clsx('w-full max-w-14 rounded-t-lg', bar.isToday ? 'bg-chart-1' : 'bg-chart-2')}
                style={{ height: `${bar.ratio * 100}%` }}
              />
            </div>
            <span className={clsx('text-sm', bar.isToday ? 'font-semibold text-fg' : 'text-fg-muted')}>{bar.label}</span>
          </div>
        ))}
      </div>
      <SrTable
        caption="Pasos por día, últimos 7 días"
        headers={['Día', 'Pasos']}
        rows={bars.map((bar) => [bar.dayLong, String(bar.passes)])}
      />
      <p className="text-xs text-fg-muted">Hoy es una cifra parcial: el día termina a medianoche.</p>
    </div>
  )
}

interface TodayCardProps {
  today: HomeSection<TodayFigures> | undefined
  week: HomeSection<DayCount[]> | undefined
  loading: boolean
  onRetry: () => void
  /** Enlaces a Trazabilidad y a Métricas; `null` si la persona no puede abrirlas. */
  traceLink: HomeCardLink | null
  metricsLink: HomeCardLink | null
}

/** "Hoy": las cifras del día contra ayer a la misma hora y las barras de los últimos 7 días. */
export function TodayCard({ today, week, loading, onRetry, traceLink, metricsLink }: TodayCardProps) {
  return (
    <HomeCard id="today" title="Hoy" link={traceLink}>
      <SectionState
        section={today}
        loading={loading}
        onRetry={onRetry}
        skeleton={<HomeSkeleton rows={2} label="Cargando las cifras de hoy" />}
      >
        {(figures) => <TodayBody figures={figures} />}
      </SectionState>

      <div className="flex flex-col gap-3 border-t border-hairline pt-4">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-fg">Pasos por día, últimos 7 días</h3>
          {metricsLink ? (
            <Link to={metricsLink.to} className={clsx(HOME_LINK_CLASS, '-my-2.5')}>
              {metricsLink.label}
            </Link>
          ) : null}
        </div>
        <SectionState
          section={week}
          loading={loading}
          onRetry={onRetry}
          skeleton={<HomeSkeleton rows={1} label="Cargando los pasos de la semana" />}
        >
          {(days) => <WeekBars days={days} />}
        </SectionState>
      </div>
    </HomeCard>
  )
}
