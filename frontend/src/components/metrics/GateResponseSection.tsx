import type { ReactNode } from 'react'
import { GATE_STAGE_HELP, GATE_STAGE_LABELS, GATE_STAGE_SHADE } from '@/helpers/gateStages'
import { formatCount, formatDuration, formatRate, formatTarget } from '@/helpers/metricsFormat'
import type { GateResponseMetrics, MetricsSection } from '@/types/metrics'
import { MetricExportButton } from './MetricExportButton'
import { SectionEmpty, SectionError, SectionFrame, SrTable } from './SectionFrame'

interface GateResponseSectionProps {
  section: MetricsSection<GateResponseMetrics>
  periodLabel: string
  exporting: boolean
  onExport: () => void
  onRetry: () => void
}

const ID = 'gate-response'
const TITLE = 'Respuesta del portón'
const SUBTITLE = 'Desde que el vehículo aparece en cámara hasta que el portón confirma que abrió'

function stageColor(key: keyof typeof GATE_STAGE_SHADE): string {
  return `color-mix(in srgb, var(--c-chart-1) ${GATE_STAGE_SHADE[key]}%, var(--c-surface-2))`
}

function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <dd className="order-1 text-[28px] leading-none font-semibold tracking-[-0.02em] text-fg tabular-nums sm:text-[34px]">{value}</dd>
      <dt className="order-2 text-[13px] text-fg-muted">{label}</dt>
      {hint ? <dd className="order-3 text-xs text-fg-muted">{hint}</dd> : null}
    </div>
  )
}

/**
 * La segunda métrica de la tesis: cuánto pasa desde que el vehículo aparece hasta que el portón confirma
 * que abrió, partido en tramos. La barra usa el promedio de cada tramo (los promedios sí suman al total;
 * las medianas no) y la mediana va como cifra aparte.
 */
export function GateResponseSection({ section, periodLabel, exporting, onExport, onRetry }: GateResponseSectionProps) {
  if (!section.ok) {
    return (
      <SectionFrame id={ID} title={TITLE} variant="card">
        <SectionError onRetry={onRetry} />
      </SectionFrame>
    )
  }

  const data = section.data
  if (data.n === 0) {
    return (
      <SectionFrame id={ID} title={TITLE} subtitle={`${SUBTITLE} · ${periodLabel}`} variant="card">
        <SectionEmpty>
          Todavía no hay aperturas automáticas medidas en este período.
          {data.excluded > 0
            ? ` ${formatCount(data.excluded)} ${data.excluded === 1 ? 'apertura quedó' : 'aperturas quedaron'} sin el tiempo completo.`
            : ''}
        </SectionEmpty>
      </SectionFrame>
    )
  }

  const targetSeconds = formatTarget(data.targetMs / 1000)
  const meets = data.withinTargetPct !== null && data.withinTargetPct >= data.targetRate
  const stageTotal = data.stages.reduce((sum, stage) => sum + (stage.averageMs ?? 0), 0)

  return (
    <SectionFrame
      id={ID}
      title={TITLE}
      subtitle={`${SUBTITLE} · ${periodLabel}`}
      variant="card"
      aside={<MetricExportButton what="respuesta del portón" exporting={exporting} onExport={onExport} />}
    >
      <dl className="grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4">
        <Stat label="Lo normal (mediana)" value={formatDuration(data.medianMs)} />
        <Stat label="El 95 % tardó menos de" value={formatDuration(data.p95Ms)} />
        <Stat
          label={`Abrió en menos de ${targetSeconds} s`}
          value={data.withinTargetPct === null ? '–' : `${formatRate(data.withinTargetPct)} %`}
          hint={`Meta ${formatTarget(data.targetRate)} % · ${meets ? 'dentro de la meta' : 'bajo la meta'}`}
        />
        <Stat label="Aperturas medidas" value={formatCount(data.n)} hint={data.excluded > 0 ? `${formatCount(data.excluded)} sin el tiempo completo` : undefined} />
      </dl>

      <div className="flex flex-col gap-3">
        <h3 className="text-sm font-semibold text-fg">¿En qué se va el tiempo?</h3>
        <div
          role="img"
          aria-label={`Promedio de ${formatDuration(data.averageMs)} partido en tramos: ${data.stages
            .map((stage) => `${GATE_STAGE_LABELS[stage.key]} ${formatDuration(stage.averageMs)}`)
            .join('; ')}.`}
          className="flex h-6 w-full gap-0.5 overflow-hidden rounded-lg bg-surface-2"
        >
          {data.stages.map((stage) => (
            <span
              key={stage.key}
              className="block h-full min-w-0.5 first:rounded-l-lg last:rounded-r-lg"
              style={{ flexGrow: stageTotal > 0 ? (stage.averageMs ?? 0) : 1, flexBasis: 0, background: stageColor(stage.key) }}
            />
          ))}
        </div>
        <p className="text-[13px] text-fg-muted">
          En promedio, <span className="font-semibold text-fg tabular-nums">{formatDuration(data.averageMs)}</span> de punta a punta. La barra
          muestra el promedio de cada tramo.
        </p>

        <ul aria-label="Tramos de la respuesta del portón" className="flex flex-col">
          {data.stages.map((stage) => (
            <li key={stage.key} className="flex items-start gap-3 border-t border-hairline py-2.5 first:border-t-0">
              <span aria-hidden="true" className="mt-1.5 size-3 shrink-0 rounded-[4px]" style={{ background: stageColor(stage.key) }} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-sm font-semibold text-fg">{GATE_STAGE_LABELS[stage.key]}</span>
                <span className="text-xs text-fg-muted">{GATE_STAGE_HELP[stage.key]}</span>
              </span>
              <span className="flex shrink-0 flex-col items-end text-right">
                <span className="text-sm font-semibold text-fg tabular-nums">{formatDuration(stage.averageMs)}</span>
                <span className="text-xs text-fg-muted tabular-nums">
                  mediana {formatDuration(stage.medianMs)}
                </span>
              </span>
            </li>
          ))}
        </ul>
      </div>

      <SrTable
        caption={`${TITLE}: tiempo de cada tramo`}
        headers={['Tramo', 'Promedio', 'Mediana', '95 % tardó menos de']}
        rows={[
          ...data.stages.map((stage) => [GATE_STAGE_LABELS[stage.key], formatDuration(stage.averageMs), formatDuration(stage.medianMs), formatDuration(stage.p95Ms)]),
          ['Total', formatDuration(data.total.averageMs), formatDuration(data.total.medianMs), formatDuration(data.total.p95Ms)],
        ]}
      />
    </SectionFrame>
  )
}
