import { ArrowLeftIcon, ArrowRightIcon } from '@heroicons/react/16/solid'
import clsx from 'clsx'
import type { AccessAttempt, AnomalyListItem } from '@/api/DetectionsAPI'
import { LicensePlate } from '@/components/visits/LicensePlate'
import { getAttemptDirection, getDirectionLabel, getEffectiveDecision, type AttemptDirection } from '@/helpers/accessDecision'
import { alertAiText, alertTypeText } from '@/helpers/alertLabels'
import { anomalySnapshotPath, pedestrianPassageSnapshotPath, plateCropPath, plateFramePath } from '@/helpers/mediaPaths'
import { pedestrianDirectionMeta } from '@/helpers/pedestrianPassage'
import { getVehicleSummary } from '@/helpers/vehicleSummary'
import type { PedestrianPassageListItem } from '@/types/pedestrianPassage'
import { EventRow } from './EventRow'
import { AlertRiskTag, AlertStatusTag, DecisionTag, TraceTag } from './TraceTag'

const NO_CAMERA = 'Cámara sin identificar'

interface RowBase {
  href: string
  selected: boolean
  onOpen?: (id: string) => void
  replace?: boolean
  fromList?: boolean
}

function DirectionCell({ direction }: { direction: AttemptDirection }) {
  const label = getDirectionLabel(direction)
  if (direction === 'unknown') return <span>{label}</span>
  const Icon = direction === 'entry' ? ArrowRightIcon : ArrowLeftIcon
  return (
    <span className={clsx('inline-flex items-center gap-1.5 font-medium', direction === 'entry' ? 'text-success' : 'text-accent')}>
      <Icon aria-hidden="true" className="size-4" />
      {label}
    </span>
  )
}

interface VehicleRowProps extends RowBase {
  attempt: AccessAttempt
  now: Date
}

export function VehicleRow({ attempt, now, ...base }: VehicleRowProps) {
  const decision = getEffectiveDecision(attempt, now)
  const summary = getVehicleSummary({ ...attempt, decision }, now)
  const camera = attempt.detection.cameraName ?? NO_CAMERA
  return (
    <EventRow
      {...base}
      id={attempt.id}
      time={attempt.createdAt}
      thumbPath={plateFramePath(attempt.detection) ?? plateCropPath(attempt.detection)}
      lead={<LicensePlate plate={attempt.detection.plate} className="shrink-0 px-2 text-[13px]" />}
      title={summary.who}
      subtitle={summary.context ? `${camera} · ${summary.context}` : camera}
      direction={<DirectionCell direction={getAttemptDirection(attempt)} />}
      tags={<DecisionTag decision={decision} reason={attempt.reason} />}
      dimmed={decision === 'Duplicado'}
    />
  )
}

interface AlertRowProps extends RowBase {
  alert: AnomalyListItem
}

export function AlertRow({ alert, ...base }: AlertRowProps) {
  const ai = alertAiText(alert)
  const camera = alert.cameraName ?? NO_CAMERA
  return (
    <EventRow
      {...base}
      id={alert.id}
      time={alert.timestamp}
      thumbPath={anomalySnapshotPath(alert)}
      title={alertTypeText(alert.anomalyType)}
      subtitle={`${camera} · ${ai.text}`}
      tags={
        <>
          <AlertRiskTag suspicionLevel={alert.suspicionLevel} aiStatus={alert.aiStatus} />
          <AlertStatusTag status={alert.status} />
        </>
      }
    />
  )
}

interface PersonRowProps extends RowBase {
  passage: PedestrianPassageListItem
}

export function PersonRow({ passage, ...base }: PersonRowProps) {
  const meta = pedestrianDirectionMeta(passage.direction)
  return (
    <EventRow
      {...base}
      id={passage.id}
      time={passage.crossedAt}
      thumbPath={pedestrianPassageSnapshotPath(passage)}
      title={meta.sentence}
      subtitle={passage.cameraName ?? NO_CAMERA}
      tags={
        <>
          <TraceTag label={meta.label} tone={passage.direction === 'entry' ? 'success' : 'accent'} />
          {passage.hasFace ? <TraceTag label="Con rostro" tone="muted" /> : null}
        </>
      }
    />
  )
}
