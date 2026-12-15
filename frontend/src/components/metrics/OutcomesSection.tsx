import { formatCount, formatDuration, share } from '@/helpers/metricsFormat'
import type { MetricsSection, OutcomesMetrics } from '@/types/metrics'
import { SectionEmpty, SectionError, SectionFrame } from './SectionFrame'

interface OutcomesSectionProps {
  section: MetricsSection<OutcomesMetrics>
  onRetry: () => void
}

interface Segment {
  key: 'openedAlone' | 'waitedApproval' | 'notOpened' | 'expired'
  label: string
  swatch: string
  /** Aclaración de qué mide el tiempo típico de esta categoría, cuando no es el tiempo de la decisión. */
  timeNote?: string
}

// Colores de serie distintos por tono y por luminosidad (ver tokens `chart-*` en index.css).
const SEGMENTS: ReadonlyArray<Segment> = [
  { key: 'openedAlone', label: 'Abrió solo', swatch: 'bg-chart-1' },
  {
    key: 'waitedApproval',
    label: 'Esperó aprobación',
    swatch: 'bg-chart-2',
    timeNote: 'Tiempo hasta avisar a conserjería, no hasta que alguien respondió.',
  },
  { key: 'notOpened', label: 'No se abrió', swatch: 'bg-chart-3' },
  {
    key: 'expired',
    label: 'Venció sin respuesta',
    swatch: 'bg-chart-4',
    timeNote: 'Tiempo hasta avisar a conserjería, sin contar la espera.',
  },
]

/** Qué pasó con cada pasada: barra apilada y los cuatro números. */
export function OutcomesSection({ section, onRetry }: OutcomesSectionProps) {
  const title = 'Qué pasó con cada pasada'

  if (!section.ok) {
    return (
      <SectionFrame id="outcomes" title={title}>
        <SectionError onRetry={onRetry} />
      </SectionFrame>
    )
  }

  const data = section.data
  if (data.total === 0) {
    return (
      <SectionFrame id="outcomes" title={title}>
        <SectionEmpty>Sin pasadas con decisión de acceso en este período.</SectionEmpty>
      </SectionFrame>
    )
  }

  const summary = SEGMENTS.map(
    (segment) => `${segment.label}: ${formatCount(data[segment.key])} (${Math.round(share(data[segment.key], data.total))} %)`,
  ).join('; ')

  return (
    <SectionFrame id="outcomes" title={title} subtitle={`De ${formatCount(data.total)} ${data.total === 1 ? 'pasada' : 'pasadas'}`}>
      <div className="flex flex-col gap-4">
        <div role="img" aria-label={`${title}. ${summary}.`} className="flex h-6 gap-[3px] overflow-hidden rounded-full">
          {SEGMENTS.map((segment) =>
            data[segment.key] > 0 ? (
              <div
                key={segment.key}
                className={segment.swatch}
                style={{ flexGrow: data[segment.key], flexBasis: 0, minWidth: 6 }}
              />
            ) : null,
          )}
        </div>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-4">
          {SEGMENTS.map((segment) => (
            <div key={segment.key} className="flex min-w-0 flex-col gap-0.5">
              <dt className="order-2 flex items-center gap-[7px] text-[13px] text-fg-muted">
                <span aria-hidden="true" className={`size-[9px] shrink-0 rounded-[3px] ${segment.swatch}`} />
                {segment.label}
              </dt>
              {/* `contents` lets the count sit above the label and the typical time below it. */}
              <dd className="contents">
                <span className="order-1 text-[22px] leading-tight font-semibold tracking-[-0.01em] text-fg tabular-nums">
                  {formatCount(data[segment.key])}
                </span>
                <TypicalTime segment={segment} ms={data.typicalMs?.[segment.key]} />
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </SectionFrame>
  )
}

/** "lo normal 1,6 s" bajo la categoría; sin dato (o sin tiempo medido) no se muestra nada. */
function TypicalTime({ segment, ms }: { segment: Segment; ms: number | null | undefined }) {
  if (ms === null || ms === undefined) return null
  return (
    <span className="order-3 text-xs font-normal text-fg-muted" title={segment.timeNote}>
      lo normal {formatDuration(ms)}
      {segment.timeNote ? <span className="sr-only">. {segment.timeNote}</span> : null}
    </span>
  )
}
