import clsx from 'clsx'
import { useEffect, useId, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react'
import { SegmentedControl, type SegmentedControlOption } from '@/components/ui/SegmentedControl'
import { PRIMARY_BUTTON } from '@/components/traceability/traceButtons'
import {
  RECORDS_MAX_RANGE_DAYS,
  RECORDS_RANGE_LABELS,
  RECORDS_RANGE_PRESETS,
  resolveRecordsRange,
  shortCustomRange,
  type RecordsPreset,
  type RecordsRangeInput,
} from '@/helpers/recordsRange'
import { todayInputValue } from '@/helpers/traceRange'

interface PeriodControlProps {
  value: RecordsRangeInput
  onChange: (value: RecordsRangeInput) => void
  now: Date
  className?: string
  /**
   * Dónde se eligen las fechas de "Otro". `popover` (PC): panel flotante anclado al botón, sin
   * mover el resto de la página. `inline` (celular y hojas de filtros): bloque debajo del selector.
   */
  layout?: 'popover' | 'inline'
}

const DATE_INPUT =
  'h-11 w-full rounded-xl border bg-surface px-3 text-base text-fg outline-none focus:border-accent focus:ring-[3px] focus:ring-selected sm:text-sm'

/**
 * Período: Hoy · Ayer · 7 días · 30 días · Otro. "Otro" pide dos fechas y se aplica con el
 * botón, no con cada cambio: así no se consulta con un rango a medio escribir.
 */
export function PeriodControl({ value, onChange, now, className, layout = 'popover' }: PeriodControlProps) {
  const popover = layout === 'popover'
  const today = todayInputValue(now)
  const panelId = useId()
  const wrapperRef = useRef<HTMLDivElement>(null)
  const otherRef = useRef<HTMLButtonElement>(null)
  const fromRef = useRef<HTMLInputElement>(null)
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

  const showDates = popover ? editing : editing || value.preset === 'custom'
  const shown: RecordsPreset = editing ? 'custom' : value.preset
  const draft: RecordsRangeInput = { preset: 'custom', from, to }
  const resolution = resolveRecordsRange(draft, now)
  const error = resolution.ok ? null : resolution.error
  const swapped = from !== '' && to !== '' && from > to

  // Al abrir el panel el foco pasa a "Desde"; al cerrarlo con el teclado vuelve a "Otro".
  useEffect(() => {
    if (popover && editing) fromRef.current?.focus()
  }, [popover, editing])

  // Clic fuera del panel lo cierra (sin robar el foco a lo que se tocó).
  useEffect(() => {
    if (!popover || !editing) return
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !wrapperRef.current?.contains(event.target)) setEditing(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [popover, editing])

  const closePanel = () => {
    setEditing(false)
    otherRef.current?.focus()
  }

  const pick = (preset: RecordsPreset) => {
    if (preset === 'custom') {
      if (popover && editing) {
        closePanel()
        return
      }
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
    onChange(draft)
    if (popover) closePanel()
    else setEditing(false)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (popover && editing && event.key === 'Escape') {
      event.stopPropagation()
      closePanel()
    }
  }

  // Si el foco sale del control (Tab hacia otro lado), el panel se cierra.
  const onBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (popover && editing && event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) setEditing(false)
  }

  const customRange = value.preset === 'custom' ? shortCustomRange(value, now) : null
  const options: ReadonlyArray<SegmentedControlOption<RecordsPreset>> = RECORDS_RANGE_PRESETS.map((preset) => {
    const option: SegmentedControlOption<RecordsPreset> = { value: preset, label: RECORDS_RANGE_LABELS[preset] }
    if (preset !== 'custom' || !popover) return option
    return {
      ...option,
      detail: customRange ?? undefined,
      popup: { expanded: editing, controls: panelId },
      buttonRef: otherRef,
    }
  })

  const fields = (
    <>
      <div className="grid grid-cols-2 gap-3">
        <label className="flex flex-col gap-1 text-sm font-medium text-fg">
          Desde
          <input
            ref={fromRef}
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
    </>
  )

  return (
    <div ref={wrapperRef} className={clsx(popover && 'relative w-fit', className)} onKeyDown={onKeyDown} onBlur={onBlur}>
      <SegmentedControl
        aria-label="Período"
        className="max-lg:w-full max-lg:*:min-w-0 max-lg:*:flex-1 max-lg:*:px-1.5 max-lg:*:whitespace-nowrap"
        options={options}
        value={shown}
        onChange={pick}
      />
      {showDates ? (
        popover ? (
          <div
            id={panelId}
            role="dialog"
            aria-label="Elegir fechas"
            className="absolute top-full right-0 z-30 mt-2 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2 rounded-[18px] border border-hairline bg-surface p-3 shadow-card"
          >
            {fields}
          </div>
        ) : (
          <div className="mt-3 flex flex-col gap-2 rounded-[18px] border border-hairline bg-surface p-3 shadow-card lg:max-w-md">{fields}</div>
        )
      ) : null}
    </div>
  )
}
