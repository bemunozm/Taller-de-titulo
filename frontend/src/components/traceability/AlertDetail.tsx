import { CheckIcon, SparklesIcon } from '@heroicons/react/24/outline'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { getAnomaly, type AnomalyEvent, type AnomalyListItem } from '@/api/DetectionsAPI'
import { alertAiText, alertStatusLabel, alertTypeText } from '@/helpers/alertLabels'
import { anomalyAiPollInterval, anomalyStatusActions, formatAnomalyConfidence, formatAnomalyDuration, type AnomalyStatusAction } from '@/helpers/anomaly'
import { anomalySnapshotPath } from '@/helpers/mediaPaths'
import { getAlertTechnicalData } from '@/helpers/technicalData'
import { formatMoment } from '@/helpers/traceFormat'
import { DetailShell } from './DetailShell'
import { DetailFailure, DetailLoading } from './DetailStates'
import { EvidenceStage } from './EvidenceStage'
import { Facts, type Fact } from './Facts'
import { ResolveAlertDialog } from './ResolveAlertDialog'
import { TechnicalData } from './TechnicalData'
import { AlertRiskTag, AlertStatusTag } from './TraceTag'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from './traceButtons'

const DETAIL_LABEL = 'Detalle de la alerta'

interface AlertDetailProps {
  id: string
  /** Fila ya cargada en la lista: se muestra al instante mientras llega el registro completo. */
  initial?: AnomalyListItem
  /** ¿Puede resolver y reabrir alertas? (`anomalies.resolve`) */
  canResolve: boolean
  onClose: () => void
}

function durationText(seconds: number | null | undefined): string | null {
  if (seconds === null || seconds === undefined) return null
  const formatted = formatAnomalyDuration(seconds)
  if (!formatted) return null
  return seconds < 60 ? `duró ${Math.round(seconds)} segundos` : `duró ${formatted}`
}

function ConfidenceBar({ confidence }: { confidence: number }) {
  const percent = Math.max(0, Math.min(100, Math.round(confidence * 100)))
  return (
    <div className="flex items-center gap-3 text-xs text-fg-muted">
      <span>Seguridad de la IA</span>
      <div
        role="meter"
        aria-label="Seguridad de la IA"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={formatAnomalyConfidence(confidence)}
        className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-2"
      >
        <div className="h-full rounded-full bg-accent" style={{ width: `${percent}%` }} />
      </div>
      <span className="font-semibold text-fg">{formatAnomalyConfidence(confidence)}</span>
    </div>
  )
}

function ResolveActions({ alert, onPick }: { alert: AnomalyEvent; onPick: (action: AnomalyStatusAction) => void }) {
  const actions = anomalyStatusActions(alert.status)
  if (alert.status !== 'open') {
    return (
      <button type="button" className={SECONDARY_BUTTON} onClick={() => onPick(actions[0])}>
        Volver a abrir
      </button>
    )
  }
  const [review, ...others] = actions
  return (
    <>
      <button type="button" className={PRIMARY_BUTTON} onClick={() => onPick(review)}>
        <CheckIcon aria-hidden="true" className="size-[18px]" />
        {review.label}
      </button>
      <div className="grid grid-cols-2 gap-2.5">
        {others.map((action) => (
          <button key={action.target} type="button" className={SECONDARY_BUTTON} onClick={() => onPick(action)}>
            {action.label}
          </button>
        ))}
      </div>
    </>
  )
}

export function AlertDetail({ id, initial, canResolve, onClose }: AlertDetailProps) {
  const [resolving, setResolving] = useState<{ alertId: string; action: AnomalyStatusAction } | null>(null)
  const query = useQuery({
    queryKey: ['anomalies', 'detail', id],
    queryFn: () => getAnomaly(id),
    placeholderData: initial,
    retry: false,
    // Mientras la IA analiza se revisa cada 5 s (el socket lo completa si está conectado).
    refetchInterval: (current) =>
      anomalyAiPollInterval(current.state.data?.aiStatus === 'pending', current.state.dataUpdateCount),
  })
  const alert = query.data

  if (!alert) {
    if (query.isError) {
      return <DetailFailure label={DETAIL_LABEL} error={query.error} onRetry={() => void query.refetch()} onClose={onClose} />
    }
    return <DetailLoading label={DETAIL_LABEL} onClose={onClose} />
  }

  const type = alertTypeText(alert.anomalyType)
  const ai = alertAiText(alert)
  const cameraName = alert.cameraName ?? null
  const moment = formatMoment(alert.timestamp, false)
  const duration = durationText(alert.durationSeconds)
  const status = alertStatusLabel(alert.status)
  const resolvedMoment = alert.resolvedAt ? formatMoment(alert.resolvedAt, false) : null
  const facts: Fact[] = [['Cámara', cameraName ?? 'Cámara sin identificar']]

  return (
    <>
      <DetailShell
        label={DETAIL_LABEL}
        onClose={onClose}
        evidence={
          <EvidenceStage
            path={anomalySnapshotPath(alert)}
            cameraName={cameraName}
            alt={`Foto de la alerta${cameraName ? ` en ${cameraName}` : ''}`}
            recordedAt={alert.timestamp}
            downloadName={`alerta-${alert.id.slice(0, 8)}`}
          />
        }
        lead={
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap gap-2">
              <AlertStatusTag status={alert.status} />
              <AlertRiskTag suspicionLevel={alert.suspicionLevel} aiStatus={alert.aiStatus} />
            </div>
            <div className="flex flex-col gap-1">
              <h2 className="text-[22px] leading-tight font-semibold tracking-[-0.01em] text-fg">{type}</h2>
              <p className="text-sm text-fg-muted">{[moment, duration].filter(Boolean).join(' · ')}</p>
            </div>

            <section aria-labelledby="alert-ai-title" className="flex flex-col gap-2.5">
              <h3 id="alert-ai-title" className="flex items-center gap-1.5 text-xs font-semibold tracking-[0.06em] text-fg-muted">
                <SparklesIcon aria-hidden="true" className="size-3.5" />
                LO QUE VIO LA IA
              </h3>
              <p
                role={ai.kind === 'pending' ? 'status' : undefined}
                className="rounded-xl bg-surface-2 p-3.5 text-sm whitespace-pre-line text-fg"
              >
                {ai.text}
              </p>
              {alert.aiFalsePositive === true ? (
                <p role="note" className="text-sm text-warning">
                  La IA cree que podría ser una falsa alarma. Mira la foto antes de resolver.
                </p>
              ) : null}
              {ai.kind === 'text' && alert.confidence > 0 ? <ConfidenceBar confidence={alert.confidence} /> : null}
            </section>

            {alert.status !== 'open' ? (
              <section aria-label="Resolución" className="rounded-xl bg-surface-2 p-3.5 text-sm text-fg">
                <p className="font-semibold">
                  {status.label} · {alert.resolvedByName ?? 'Usuario eliminado'}
                </p>
                {resolvedMoment ? <p className="text-xs text-fg-muted">{resolvedMoment}</p> : null}
                {alert.resolutionNote ? <p className="mt-1 whitespace-pre-line text-fg-muted">{alert.resolutionNote}</p> : null}
              </section>
            ) : null}
          </div>
        }
        actions={canResolve ? <ResolveActions alert={alert} onPick={(action) => setResolving({ alertId: alert.id, action })} /> : null}
      >
        <Facts facts={facts} />
        <TechnicalData model={getAlertTechnicalData(alert)} />
      </DetailShell>
      <ResolveAlertDialog target={resolving} onClose={() => setResolving(null)} />
    </>
  )
}
