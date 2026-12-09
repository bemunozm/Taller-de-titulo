import { useState } from 'react'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { PRIMARY_BUTTON } from '@/components/traceability/traceButtons'
import {
  RECORDS_MAX_RANGE_DAYS,
  RECORDS_RANGE_LABELS,
  RECORDS_RANGE_PRESETS,
  resolveRecordsRange,
  type RecordsPreset,
  type RecordsRangeInput,
} from '@/helpers/recordsRange'
import { todayInputValue } from '@/helpers/traceRange'

interface PeriodControlProps {
  value: RecordsRangeInput
  onChange: (value: RecordsRangeInput) => void
  now: Date
  className?: string
}

const DATE_INPUT =
  'h-11 w-full rounded-xl border bg-surface px-3 text-base text-fg outline-none focus:border-accent focus:ring-[3px] focus:ring-selected sm:text-sm'

/**
 * Período: Hoy · Ayer · 7 días · 30 días · Otro. "Otro" pide dos fechas y se aplica con el
 * botón, no con cada cambio: así no se consulta con un rango a medio escribir.
 */
export function PeriodControl({ value, onChange, now, className }: PeriodControlProps) {
  const today = todayInputValue(now)
  const [editing, setEditing] = useState(false)
  const [from, setFrom] = useState(value.from || today)
  const [to, setTo] = useState(value.to || today)
  // Si el rango cambia desde afuera (p. ej. "Ver todo lo que pasó con…"), las fechas del borrador siguen al rango vigente.
  const [seen, setSeen] = useState({ from: value.from, to: value.to })
  if (seen.from !== value.from || seen.to !== value.to) {
    setSeen({ from: value.from, to: value.to })
    setFrom(value.from || today)
    setTo(value.to || today)
  }

  const showDates = editing || value.preset === 'custom'
  const shown: RecordsPreset = editing ? 'custom' : value.preset
  const draft: RecordsRangeInput = { preset: 'custom', from, to }
  const resolution = resolveRecordsRange(draft, now)
  const error = resolution.ok ? null : resolution.error
  const swapped = from !== '' && to !== '' && from > to

  const pick = (preset: RecordsPreset) => {
    if (preset === 'custom') {
      setFrom(value.from || today)
      setTo(value.to || today)
      setEditing(true)
      return
    }
    setEditing(false)
    onChange({ preset, from: '', to: '' })
  }

  const apply = () => {
    if (!resolution.ok) return
    setEditing(false)
    onChange(draft)
  }

  return (
    <div className={className}>
      <SegmentedControl
        aria-label="Período"
        className="max-lg:w-full max-lg:*:min-w-0 max-lg:*:flex-1 max-lg:*:px-1.5 max-lg:*:whitespace-nowrap"
        options={RECORDS_RANGE_PRESETS.map((preset) => ({ value: preset, label: RECORDS_RANGE_LABELS[preset] }))}
        value={shown}
        onChange={pick}
      />
      {showDates ? (
        <div className="mt-3 flex flex-col gap-2 rounded-[18px] border border-hairline bg-surface p-3 shadow-card lg:max-w-md">
          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1 text-sm font-medium text-fg">
              Desde
              <input
                type="date"
                className={`${DATE_INPUT} ${swapped ? 'border-danger' : 'border-border'}`}
                value={from}
                max={to || today}
                aria-invalid={swapped || undefined}
                onChange={(event) => setFrom(event.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm font-medium text-fg">
              Hasta
              <input
                type="date"
                className={`${DATE_INPUT} border-border`}
                value={to}
                min={from || undefined}
                max={today}
                onChange={(event) => setTo(event.target.value)}
              />
            </label>
          </div>
          {error ? (
            <p role="alert" className="text-xs text-danger">
              {swapped ? 'La fecha de inicio no puede ser después de la final.' : error}
            </p>
          ) : (
            <p className="text-xs text-fg-muted">Hasta {RECORDS_MAX_RANGE_DAYS} días por consulta.</p>
          )}
          <button type="button" className={`${PRIMARY_BUTTON} self-end`} disabled={!resolution.ok} onClick={apply}>
            Aplicar
          </button>
        </div>
      ) : null}
    </div>
  )
}
