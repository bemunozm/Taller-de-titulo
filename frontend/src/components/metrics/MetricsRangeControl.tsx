import { useId } from 'react'
import { ExclamationCircleIcon } from '@heroicons/react/24/outline'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { Button } from '@/components/ui/Button'
import { BRAND_BUTTON_FIT } from '@/components/visits/visitButtonStyles'
import { chileDayKey } from '@/helpers/chileTime'
import {
  METRICS_PRESET_LABELS,
  METRICS_PRESETS,
  customRangeError,
  type MetricsPreset,
} from '@/helpers/metricsRange'

const OPTIONS = METRICS_PRESETS.map((value) => ({ value, label: METRICS_PRESET_LABELS[value] }))

interface MetricsRangeSelectorProps {
  value: MetricsPreset
  onChange: (value: MetricsPreset) => void
}

/** "Hoy · 7 días · 30 días · Otro". */
export function MetricsRangeSelector({ value, onChange }: MetricsRangeSelectorProps) {
  return (
    <SegmentedControl<MetricsPreset>
      aria-label="Período"
      options={OPTIONS}
      value={value}
      onChange={onChange}
      className="w-full sm:w-auto [&>button]:flex-1 sm:[&>button]:flex-none"
    />
  )
}

export interface CustomRangeDraft {
  from: string
  to: string
}

interface CustomRangePanelProps {
  draft: CustomRangeDraft
  onChange: (draft: CustomRangeDraft) => void
  onApply: () => void
}

const INPUT_CLASS =
  'h-11 w-full rounded-xl border border-border bg-surface px-3 text-base text-fg outline-none focus:border-accent focus:ring-[3px] focus:ring-selected sm:text-sm'

/** Dos fechas y el tope de 90 días dicho antes de que se pase. */
export function CustomRangePanel({ draft, onChange, onApply }: CustomRangePanelProps) {
  const errorId = useId()
  const today = chileDayKey(new Date())
  const error = customRangeError(draft.from, draft.to)
  const complete = Boolean(draft.from && draft.to)

  return (
    <form
      aria-label="Elegir fechas"
      className="mb-6 flex max-w-md flex-col gap-3 rounded-[18px] border border-hairline bg-surface p-4 shadow-card"
      onSubmit={(event) => {
        event.preventDefault()
        if (complete && !error) onApply()
      }}
    >
      <div className="grid grid-cols-2 gap-3">
        <label className="flex min-w-0 flex-col gap-1 text-sm font-medium text-fg">
          Desde
          <input
            type="date"
            className={INPUT_CLASS}
            value={draft.from}
            max={draft.to || today}
            aria-describedby={error ? errorId : undefined}
            aria-invalid={error ? true : undefined}
            onChange={(event) => onChange({ ...draft, from: event.target.value })}
          />
        </label>
        <label className="flex min-w-0 flex-col gap-1 text-sm font-medium text-fg">
          Hasta
          <input
            type="date"
            className={INPUT_CLASS}
            value={draft.to}
            min={draft.from || undefined}
            max={today}
            aria-describedby={error ? errorId : undefined}
            aria-invalid={error ? true : undefined}
            onChange={(event) => onChange({ ...draft, to: event.target.value })}
          />
        </label>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        {error ? (
          <p id={errorId} role="alert" className="flex items-center gap-1.5 text-xs font-medium text-warning">
            <ExclamationCircleIcon aria-hidden="true" className="size-4 shrink-0" />
            {error}
          </p>
        ) : (
          <p className="text-xs text-fg-muted">Puedes mirar hasta 90 días a la vez.</p>
        )}
        <Button type="submit" color="brand" className={BRAND_BUTTON_FIT} disabled={!complete || Boolean(error)}>
          Aplicar
        </Button>
      </div>
    </form>
  )
}
