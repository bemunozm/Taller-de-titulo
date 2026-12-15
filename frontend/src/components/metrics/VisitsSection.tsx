import { formatCount, formatStay, share } from '@/helpers/metricsFormat'
import type { MetricsSection, VisitsMetrics } from '@/types/metrics'
import { SectionEmpty, SectionError, SectionFrame } from './SectionFrame'

interface VisitsSectionProps {
  section: MetricsSection<VisitsMetrics>
  onRetry: () => void
}

const TITLE = 'Visitas'

/** Visitas del período: total, estadía típica y cuántas llegaron en vehículo o a pie. */
export function VisitsSection({ section, onRetry }: VisitsSectionProps) {
  if (!section.ok) {
    return (
      <SectionFrame id="visits" title={TITLE}>
        <SectionError onRetry={onRetry} />
      </SectionFrame>
    )
  }

  const data = section.data
  if (data.total === 0) {
    return (
      <SectionFrame id="visits" title={TITLE}>
        <SectionEmpty>Sin visitas en este período.</SectionEmpty>
      </SectionFrame>
    )
  }

  const classified = data.vehicular + data.pedestrian
  const vehicularPct = Math.round(share(data.vehicular, classified))
  const pedestrianPct = classified > 0 ? 100 - vehicularPct : 0

  return (
    <SectionFrame id="visits" title={TITLE}>
      <div className="flex flex-col gap-4">
        <p className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
          <span className="flex items-baseline gap-1.5">
            <span className="text-[32px] leading-none font-semibold tracking-[-0.02em] text-fg tabular-nums">
              {formatCount(data.total)}
            </span>
            <span className="text-sm text-fg-muted">{data.total === 1 ? 'visita' : 'visitas'}</span>
          </span>
          {data.typicalStayMinutes !== null ? (
            <span className="text-sm text-fg-muted">
              estadía típica <strong className="font-semibold text-fg">{formatStay(data.typicalStayMinutes)}</strong>
            </span>
          ) : null}
        </p>
        {classified > 0 ? (
          <>
            <div
              role="img"
              aria-label={`Cómo llegaron las visitas: ${vehicularPct} % en vehículo y ${pedestrianPct} % a pie.`}
              className="flex h-3 gap-[3px] overflow-hidden rounded-full"
            >
              {data.vehicular > 0 ? <div className="bg-chart-1" style={{ flexGrow: data.vehicular, flexBasis: 0 }} /> : null}
              {data.pedestrian > 0 ? <div className="bg-chart-2" style={{ flexGrow: data.pedestrian, flexBasis: 0 }} /> : null}
            </div>
            <p className="flex items-center justify-between gap-4 text-[13px] text-fg-muted">
              <span className="inline-flex items-center gap-2">
                <span aria-hidden="true" className="size-[9px] rounded-[3px] bg-chart-1" />
                <span>
                  <strong className="font-semibold text-fg tabular-nums">{vehicularPct} %</strong> en vehículo
                </span>
              </span>
              <span className="inline-flex items-center gap-2">
                <span aria-hidden="true" className="size-[9px] rounded-[3px] bg-chart-2" />
                <span>
                  <strong className="font-semibold text-fg tabular-nums">{pedestrianPct} %</strong> a pie
                </span>
              </span>
            </p>
          </>
        ) : null}
      </div>
    </SectionFrame>
  )
}
