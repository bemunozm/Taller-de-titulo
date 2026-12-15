import { useId, type ChangeEvent, type ReactNode } from 'react'
import { FieldError, FormField } from '@/components/visits/VisitFormFields'
import { fieldA11y, fieldClasses } from '@/components/visits/visitFieldUtils'
import { LPR_RECOMMENDED_MIN_CONFIRM_READS, LPR_WORKER_DEFAULTS, type LprFormValues } from '@/helpers/lprSettings'
import { LPR_DETECTOR_IMGSZ_VALUES } from '@/types/index'
import { FieldWarning, ToggleSwitch } from './controls'
import { DETECTOR_SIZE_NAMES } from './platesCopy'

export type PlatesAdvancedValues = Pick<
  LprFormValues,
  | 'action'
  | 'detectorImgsz'
  | 'sampleFps'
  | 'minWidth'
  | 'maxWidth'
  | 'unlimitedMaxWidth'
  | 'minRatio'
  | 'maxRatio'
  | 'plateRotationDeg'
  | 'confirmReads'
>

type AdvancedKey = keyof PlatesAdvancedValues

interface PlatesAdvancedFieldsProps {
  id: string
  values: PlatesAdvancedValues
  /** Primer error de cada campo, ya escrito para la persona. */
  errors: Partial<Record<AdvancedKey, string>>
  disabled: boolean
  onChange: (patch: Partial<PlatesAdvancedValues>) => void
}

function Group({ legend, children }: { legend: string; children: ReactNode }) {
  return (
    <fieldset className="flex min-w-0 flex-col gap-2 border-0 p-0">
      <legend className="mb-0.5 text-[13px] font-semibold text-fg">{legend}</legend>
      {children}
    </fieldset>
  )
}

/**
 * Los siete ajustes de detalle de la lectura. Los errores salen al escribir (los calcula quien llama
 * con el esquema del formulario) y se muestran junto a cada campo.
 */
export function PlatesAdvancedFields({ id, values, errors, disabled, onChange }: PlatesAdvancedFieldsProps) {
  const uid = useId()
  const fid = (name: string) => `${id}-${uid}-${name}`
  const text = (key: AdvancedKey) => (event: ChangeEvent<HTMLInputElement>) => onChange({ [key]: event.target.value })
  const lowReads =
    values.action === 'register' &&
    values.confirmReads.trim() !== '' &&
    Number(values.confirmReads) < LPR_RECOMMENDED_MIN_CONFIRM_READS &&
    !errors.confirmReads

  return (
    <div id={id} className="flex flex-col gap-5 rounded-[14px] border border-border bg-surface p-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <FormField
          id={fid('size')}
          label="Tamaño de análisis"
          hint="Pequeño, mediano, grande o muy grande. Más grande ve patentes más pequeñas y tarda más."
        >
          <select
            id={fid('size')}
            value={values.detectorImgsz}
            disabled={disabled}
            onChange={(event) => onChange({ detectorImgsz: event.target.value })}
            className={fieldClasses(false)}
          >
            <option value="">Por defecto ({DETECTOR_SIZE_NAMES[LPR_WORKER_DEFAULTS.detectorImgsz]}, {LPR_WORKER_DEFAULTS.detectorImgsz})</option>
            {LPR_DETECTOR_IMGSZ_VALUES.map((size) => (
              <option key={size} value={String(size)}>
                {DETECTOR_SIZE_NAMES[size]} ({size})
              </option>
            ))}
          </select>
        </FormField>

        <FormField id={fid('fps')} label="Veces por segundo" error={errors.sampleFps} hint="De 1 a 15. Muy bajo no alcanza a leer un auto en movimiento.">
          <input
            id={fid('fps')}
            type="text"
            inputMode="decimal"
            autoComplete="off"
            value={values.sampleFps}
            disabled={disabled}
            placeholder={String(LPR_WORKER_DEFAULTS.sampleFps)}
            onChange={text('sampleFps')}
            className={fieldClasses(Boolean(errors.sampleFps))}
            {...fieldA11y(fid('fps'), errors.sampleFps)}
          />
        </FormField>
      </div>

      <Group legend="Ancho de la patente en la imagen">
        <div className="grid grid-cols-2 gap-3">
          <FormField id={fid('min-width')} label="Ancho mínimo" error={errors.minWidth}>
            <input
              id={fid('min-width')}
              type="text"
              inputMode="numeric"
              autoComplete="off"
              value={values.minWidth}
              disabled={disabled}
              placeholder={String(LPR_WORKER_DEFAULTS.minWidth)}
              onChange={text('minWidth')}
              className={fieldClasses(Boolean(errors.minWidth))}
              {...fieldA11y(fid('min-width'), errors.minWidth)}
            />
          </FormField>
          <FormField id={fid('max-width')} label="Ancho máximo" error={errors.maxWidth}>
            <input
              id={fid('max-width')}
              type="text"
              inputMode="numeric"
              autoComplete="off"
              value={values.maxWidth}
              disabled={disabled || values.unlimitedMaxWidth}
              placeholder={values.unlimitedMaxWidth ? 'Sin tope' : 'Por defecto'}
              onChange={text('maxWidth')}
              className={fieldClasses(Boolean(errors.maxWidth))}
              {...fieldA11y(fid('max-width'), errors.maxWidth)}
            />
          </FormField>
        </div>
        <div className="flex min-h-11 items-center gap-3">
          <ToggleSwitch
            label="Sin tope de ancho máximo"
            checked={values.unlimitedMaxWidth}
            disabled={disabled}
            onChange={(checked) => onChange(checked ? { unlimitedMaxWidth: true, maxWidth: '' } : { unlimitedMaxWidth: false })}
          />
          <span className="text-sm text-fg">Sin tope de ancho máximo</span>
        </div>
        <p className="text-xs text-fg-muted">Descarta lo que es demasiado chico o demasiado grande para ser una patente.</p>
      </Group>

      <Group legend="Forma de la patente (ancho dividido por alto)">
        <div className="grid grid-cols-2 gap-3">
          <FormField id={fid('min-ratio')} label="Forma mínima" error={errors.minRatio}>
            <input
              id={fid('min-ratio')}
              type="text"
              inputMode="decimal"
              autoComplete="off"
              value={values.minRatio}
              disabled={disabled}
              placeholder={String(LPR_WORKER_DEFAULTS.minRatio)}
              onChange={text('minRatio')}
              className={fieldClasses(Boolean(errors.minRatio))}
              {...fieldA11y(fid('min-ratio'), errors.minRatio)}
            />
          </FormField>
          <FormField id={fid('max-ratio')} label="Forma máxima" error={errors.maxRatio}>
            <input
              id={fid('max-ratio')}
              type="text"
              inputMode="decimal"
              autoComplete="off"
              value={values.maxRatio}
              disabled={disabled}
              placeholder={String(LPR_WORKER_DEFAULTS.maxRatio)}
              onChange={text('maxRatio')}
              className={fieldClasses(Boolean(errors.maxRatio))}
              {...fieldA11y(fid('max-ratio'), errors.maxRatio)}
            />
          </FormField>
        </div>
        <p className="text-xs text-fg-muted">Una patente es más ancha que alta. Descarta lo que no tiene esa proporción.</p>
      </Group>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <FormField
          id={fid('rotation')}
          label="Enderezar la patente"
          error={errors.plateRotationDeg}
          hint="De -45° a 45°, si la cámara la ve inclinada. Positivo gira hacia la izquierda."
        >
          <input
            id={fid('rotation')}
            type="text"
            inputMode="decimal"
            autoComplete="off"
            value={values.plateRotationDeg}
            disabled={disabled}
            placeholder="0"
            onChange={text('plateRotationDeg')}
            className={fieldClasses(Boolean(errors.plateRotationDeg))}
            {...fieldA11y(fid('rotation'), errors.plateRotationDeg)}
          />
        </FormField>

        <div className="flex min-w-0 flex-col gap-1.5">
          <label htmlFor={fid('reads')} className="text-[13px] font-semibold text-fg">
            Lecturas iguales para confiar
          </label>
          <input
            id={fid('reads')}
            type="text"
            inputMode="numeric"
            autoComplete="off"
            value={values.confirmReads}
            disabled={disabled}
            placeholder={String(LPR_WORKER_DEFAULTS.confirmReads)}
            onChange={text('confirmReads')}
            className={fieldClasses(Boolean(errors.confirmReads))}
            {...fieldA11y(fid('reads'), errors.confirmReads)}
          />
          {errors.confirmReads ? (
            <FieldError id={`${fid('reads')}-error`} message={errors.confirmReads} />
          ) : lowReads ? (
            <FieldWarning>Con menos de {LPR_RECOMMENDED_MIN_CONFIRM_READS} lecturas se pueden registrar patentes mal leídas.</FieldWarning>
          ) : (
            <p className="text-xs text-fg-muted">De 1 a 10. Con "Abrir el portón" el mínimo es {LPR_RECOMMENDED_MIN_CONFIRM_READS}.</p>
          )}
        </div>
      </div>
    </div>
  )
}
