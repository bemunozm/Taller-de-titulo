import { ChevronDownIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { useId, type ReactNode } from 'react'
import { faceReviewReasonLabel } from '@/helpers/faceReview'
import {
  RANGE_DAYS,
  type RangeDays,
  type ReviewStatusFilter,
  REVIEW_STATUSES,
} from '@/helpers/faceReviewView'
import { CAMERA_FILTER, RANGE_FILTER, REASON_FILTER, STATUS_FILTER_LABELS } from '@/helpers/faceReviewViewText'
import { FACE_REVIEW_REASONS, type KnownFaceReviewReason } from '@/types/faceReview'
import type { FaceReviewCameraOption } from '@/hooks/useFaceReviewCameras'

interface PillSelectProps {
  label: string
  value: string
  onChange: (value: string) => void
  disabled?: boolean
  describedBy?: string
  children: ReactNode
}

function PillSelect({ label, value, onChange, disabled = false, describedBy, children }: PillSelectProps) {
  return (
    <label
      className={clsx(
        'relative inline-flex h-11 items-center gap-2 rounded-xl bg-surface ring-1 ring-border ring-inset pr-9 pl-3.5 text-sm transition-[border-color] duration-150 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent motion-reduce:transition-none',
        disabled && 'opacity-55',
      )}
    >
      <span className="text-fg-muted">{label}</span>
      <select
        value={value}
        disabled={disabled}
        aria-describedby={describedBy}
        onChange={(event) => onChange(event.target.value)}
        className={clsx('h-full max-w-44 min-w-0 cursor-pointer appearance-none truncate bg-transparent pr-1 text-base font-medium text-fg outline-none [field-sizing:content] sm:text-sm', disabled && 'cursor-not-allowed')}
      >
        {children}
      </select>
      <ChevronDownIcon aria-hidden="true" className="pointer-events-none absolute right-3 size-4 text-fg-muted" />
    </label>
  )
}

export interface FaceReviewFilterValues {
  status: ReviewStatusFilter
  reason: KnownFaceReviewReason | undefined
  days: RangeDays
  camera: string
}

interface FaceReviewFiltersProps {
  values: FaceReviewFilterValues
  cameras: readonly FaceReviewCameraOption[]
  onChange: (changes: Partial<FaceReviewFilterValues>) => void
}

/** Estado (Pendientes, Revisados, Todos) y filtros de la cola. El motivo solo se puede usar entre los revisados. */
export function FaceReviewFilters({ values, cameras, onChange }: FaceReviewFiltersProps) {
  const reasonHelpId = useId()
  const reasonDisabled = values.status !== 'reviewed'

  return (
    <div className="flex flex-col gap-3">
      <div role="group" aria-label="Estado de la revisión" className="flex flex-wrap gap-2">
        {REVIEW_STATUSES.map((status) => {
          const pressed = values.status === status
          return (
            <button
              key={status}
              type="button"
              aria-pressed={pressed}
              onClick={() => onChange({ status, reason: status === 'reviewed' ? values.reason : undefined })}
              className={clsx(
                'inline-flex min-h-11 items-center rounded-full border px-4 text-sm font-semibold transition-[background-color,border-color,color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none motion-reduce:active:scale-100',
                pressed ? 'border-accent bg-selected text-accent' : 'border-border bg-surface text-fg pointer-fine:hover:bg-surface-2',
              )}
            >
              {STATUS_FILTER_LABELS[status]}
            </button>
          )
        })}
      </div>

      <div className="flex flex-wrap gap-2">
        <PillSelect
          label={REASON_FILTER.label}
          value={values.reason ?? ''}
          disabled={reasonDisabled}
          describedBy={reasonDisabled ? reasonHelpId : undefined}
          onChange={(value) => onChange({ reason: FACE_REVIEW_REASONS.find((reason) => reason === value) })}
        >
          <option value="">{REASON_FILTER.all}</option>
          {FACE_REVIEW_REASONS.map((reason) => (
            <option key={reason} value={reason}>
              {faceReviewReasonLabel(reason)}
            </option>
          ))}
        </PillSelect>
        <PillSelect label={RANGE_FILTER.label} value={String(values.days)} onChange={(value) => onChange({ days: RANGE_DAYS.find((days) => String(days) === value) })}>
          {RANGE_DAYS.map((days) => (
            <option key={days} value={days}>
              {RANGE_FILTER.options[days]}
            </option>
          ))}
        </PillSelect>
        {cameras.length > 1 ? (
          <PillSelect label={CAMERA_FILTER.label} value={values.camera} onChange={(camera) => onChange({ camera })}>
            <option value="">{CAMERA_FILTER.all}</option>
            {cameras.map((camera) => (
              <option key={camera.id} value={camera.id}>
                {camera.name}
              </option>
            ))}
          </PillSelect>
        ) : null}
      </div>
      {reasonDisabled ? (
        <p id={reasonHelpId} className="text-[13px] leading-snug text-fg-muted">
          {REASON_FILTER.disabled}
        </p>
      ) : null}
    </div>
  )
}
