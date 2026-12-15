import { zodResolver } from '@hookform/resolvers/zod'
import { CheckIcon, ExclamationCircleIcon } from '@heroicons/react/24/outline'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { useId, useRef, useState, type MutableRefObject } from 'react'
import { useForm } from 'react-hook-form'
import { createBulkUnits } from '@/api/UnitAPI'
import { FunctionSwitch } from '@/components/camera-settings/FunctionSwitch'
import { CondominiumSelect } from '@/components/condominiums/CondominiumSelect'
import { useSheetExit, type SheetExit } from '@/components/camera-settings/sheets/useSheetExit'
import { UnsavedChangesOverlay, useReportDirty } from '@/components/household/UnsavedChangesGuard'
import { BottomSheet, BottomSheetBody, BottomSheetFooter, BottomSheetHeader } from '@/components/ui/BottomSheet'
import { Button } from '@/components/ui/Button'
import { FormField } from '@/components/visits/VisitFormFields'
import { BRAND_BUTTON_FIT, SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import { fieldA11y, fieldClasses } from '@/components/visits/visitFieldUtils'
import { CONDOMINIUM_REQUIRED_MESSAGE } from '@/helpers/condominium'
import { describeBulkResult } from '@/helpers/unitDisplay'
import {
  bulkUnitsFormSchema,
  EMPTY_BULK_FORM,
  previewBulk,
  RANGE_ORDER_MESSAGE,
  RANGE_SIZE_MESSAGE,
  toBulkPayload,
  UNIT_LIMITS,
  UNIT_TYPE_OPTIONS,
  type BulkUnitsFormValues,
} from '@/helpers/unitForm'
import { invalidateHousehold } from '@/hooks/householdKeys'
import { useCondominiumScope } from '@/hooks/useCondominiumScope'
import type { BulkUnitsResult } from '@/types/index'
import { UnitTypeChips } from './UnitTypeChips'

interface BulkUnitsSheetProps {
  open: boolean
  onClose: () => void
}

const MAX_AT_ONCE = UNIT_LIMITS.bulkRangeMax.toLocaleString('es-CL')

/**
 * "Crear varias": un rango numérico con bloque, piso, tipo y estado. Muestra los identificadores que se
 * crearán y, al terminar, un resultado que se queda en pantalla con cuántas se crearon y cuáles se saltaron.
 */
export function BulkUnitsSheet({ open, onClose }: BulkUnitsSheetProps) {
  // Cada apertura monta un formulario nuevo; al cerrar se conserva mientras la hoja sale.
  const [session, setSession] = useState(open ? 1 : 0)
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setSession((current) => current + 1)
  }

  const savingRef = useRef(false)
  const [saving, setSaving] = useState(false)
  // Con cambios sin guardar, cerrar (Esc, clic afuera, X o Cancelar) pregunta antes.
  const exit = useSheetExit(open, onClose)

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      dismissible={!saving}
      onCloseAttempt={exit.guard.dirty ? exit.attemptClose : undefined}
      size="lg"
      desktopSurface="surface"
      spacious
      mobileLayout="fullscreen"
    >
      {session > 0 ? <BulkBody key={session} exit={exit} savingRef={savingRef} onSavingChange={setSaving} onClose={onClose} /> : null}
    </BottomSheet>
  )
}

function BulkBody({
  exit,
  savingRef,
  onSavingChange,
  onClose,
}: {
  exit: SheetExit
  savingRef: MutableRefObject<boolean>
  onSavingChange: (saving: boolean) => void
  onClose: () => void
}) {
  const idPrefix = useId()
  const fieldId = (name: string) => `${idPrefix}-${name}`
  const queryClient = useQueryClient()
  const { chooseCondominium } = useCondominiumScope(false)
  const [result, setResult] = useState<BulkUnitsResult | null>(null)
  const [formError, setFormError] = useState<string | null>(null)

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    setError,
    reset,
    formState: { errors, isDirty },
  } = useForm<BulkUnitsFormValues>({
    resolver: zodResolver(bulkUnitsFormSchema),
    defaultValues: EMPTY_BULK_FORM,
  })

  const values = watch()
  const preview = previewBulk({ block: values.block ?? '', numberFrom: values.numberFrom ?? '', numberTo: values.numberTo ?? '' })
  const rest = preview.count - preview.samples.length

  const mutation = useMutation({
    mutationFn: (input: BulkUnitsFormValues) =>
      createBulkUnits(toBulkPayload(input, chooseCondominium ? input.organizationId : undefined)),
    onSuccess: (data) => {
      // Ya se crearon: el resultado se queda en pantalla y cerrar no debe preguntar.
      exit.setGuard({ dirty: false, busy: false })
      setResult(data)
    },
    onError: (error) => setFormError(error.message),
    onSettled: () => {
      savingRef.current = false
      onSavingChange(false)
      return invalidateHousehold(queryClient)
    },
  })

  const onValid = (data: BulkUnitsFormValues) => {
    if (savingRef.current || mutation.isPending) return
    if (chooseCondominium && !data.organizationId) {
      setError('organizationId', { type: 'required', message: CONDOMINIUM_REQUIRED_MESSAGE })
      return
    }
    setFormError(null)
    savingRef.current = true
    onSavingChange(true)
    mutation.mutate(data)
  }

  // Con el resultado en pantalla no queda nada por guardar.
  useReportDirty(exit, isDirty && result === null)

  if (result) {
    const summary = describeBulkResult(result)
    return (
      <>
        <BottomSheetHeader title="Crear varias unidades" />
        <BottomSheetBody className="pt-1">
          <div role="status" className="flex items-start gap-3 rounded-2xl bg-surface-2 p-4">
            <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-full bg-success/14 text-success">
              <CheckIcon className="size-5" />
            </span>
            <div className="flex min-w-0 flex-col gap-1">
              <p className="text-[15px] font-semibold text-fg">{summary.title}</p>
              {summary.detail ? <p className="text-sm leading-snug break-words text-fg-muted">{summary.detail}</p> : null}
            </div>
          </div>
        </BottomSheetBody>
        <BottomSheetFooter>
          <div className="flex gap-2.5 lg:justify-end">
            <button
              type="button"
              className={clsx(SECONDARY_BUTTON, 'flex-1 lg:flex-none')}
              onClick={() => {
                setResult(null)
                reset(EMPTY_BULK_FORM)
              }}
            >
              Crear más
            </button>
            <Button type="button" color="brand" className={clsx(BRAND_BUTTON_FIT, 'flex-[1.4] lg:flex-none')} onClick={onClose}>
              Listo
            </Button>
          </div>
        </BottomSheetFooter>
      </>
    )
  }

  const submitLabel = preview.count > 0 ? `Crear ${preview.count} ${preview.count === 1 ? 'unidad' : 'unidades'}` : 'Crear unidades'
  const rangeProblem = preview.inverted ? RANGE_ORDER_MESSAGE : preview.tooLarge ? RANGE_SIZE_MESSAGE : null

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <form onSubmit={handleSubmit(onValid)} noValidate aria-label="Crear varias unidades" className="flex min-h-0 min-w-0 flex-1 flex-col">
        <BottomSheetHeader title="Crear varias unidades" />

        <BottomSheetBody className="flex flex-col gap-5 pt-1">
          {chooseCondominium ? (
            <CondominiumSelect
              {...register('organizationId')}
              errorMessage={errors.organizationId?.message}
              description="Las unidades se crean en este condominio."
            />
          ) : null}

          <UnitTypeChips options={UNIT_TYPE_OPTIONS} value={values.type ?? ''} onChange={(next) => setValue('type', next, { shouldDirty: true })} />

          <div className="grid grid-cols-2 gap-x-3 gap-y-4 sm:grid-cols-4">
            <FormField id={fieldId('block')} label="Bloque" error={errors.block?.message} hint="Opcional">
              <input
                id={fieldId('block')}
                type="text"
                autoComplete="off"
                placeholder="B"
                className={fieldClasses(Boolean(errors.block))}
                {...fieldA11y(fieldId('block'), errors.block?.message)}
                {...register('block')}
              />
            </FormField>
            <FormField id={fieldId('floor')} label="Piso" error={errors.floor?.message} hint="Negativo para subterráneos">
              <input
                id={fieldId('floor')}
                type="number"
                step={1}
                autoComplete="off"
                placeholder="1"
                className={fieldClasses(Boolean(errors.floor))}
                {...fieldA11y(fieldId('floor'), errors.floor?.message)}
                {...register('floor')}
              />
            </FormField>
            <FormField id={fieldId('from')} label="Desde" error={errors.numberFrom?.message}>
              <input
                id={fieldId('from')}
                type="text"
                inputMode="numeric"
                autoComplete="off"
                placeholder="101"
                className={fieldClasses(Boolean(errors.numberFrom))}
                {...fieldA11y(fieldId('from'), errors.numberFrom?.message)}
                {...register('numberFrom')}
              />
            </FormField>
            <FormField id={fieldId('to')} label="Hasta" error={errors.numberTo?.message}>
              <input
                id={fieldId('to')}
                type="text"
                inputMode="numeric"
                autoComplete="off"
                placeholder="112"
                className={fieldClasses(Boolean(errors.numberTo))}
                {...fieldA11y(fieldId('to'), errors.numberTo?.message)}
                {...register('numberTo')}
              />
            </FormField>
          </div>

          <div className="flex items-center justify-between gap-4">
            <div className="flex min-w-0 flex-col">
              <span id={fieldId('active-label')} className="text-[13px] font-semibold text-fg">
                Activas
              </span>
              <small className="text-xs text-fg-muted">
                {values.active ? 'Las unidades quedan activas.' : 'Las unidades se crean desactivadas.'}
              </small>
            </div>
            <FunctionSwitch
              label="Crear las unidades activas"
              checked={values.active ?? true}
              pending={false}
              onChange={(next) => setValue('active', next, { shouldDirty: true })}
            />
          </div>

          <div aria-live="polite" className="flex flex-col gap-2">
            {preview.count > 0 ? (
              <>
                <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                  <p className="text-[13px] font-semibold text-fg">
                    Se crearán {preview.count} {preview.count === 1 ? 'unidad' : 'unidades'}
                  </p>
                  <small className="text-xs text-fg-muted">Máximo {MAX_AT_ONCE} a la vez</small>
                </div>
                <ul aria-label="Identificadores que se crearán" className="flex flex-wrap items-center gap-2">
                  {preview.samples.map((identifier) => (
                    <li key={identifier} className="rounded-full bg-surface-2 px-3 py-1 text-[13px] font-medium text-fg">
                      {identifier}
                    </li>
                  ))}
                  {rest > 0 ? <li className="text-sm text-fg-muted">y {rest} más</li> : null}
                </ul>
                <small className="text-xs text-fg-muted">Las que ya existan se saltan y te decimos cuáles.</small>
              </>
            ) : rangeProblem ? (
              <p className="flex items-start gap-2 text-xs leading-snug text-warning">
                <ExclamationCircleIcon aria-hidden="true" className="mt-px size-4 shrink-0" />
                {rangeProblem}
              </p>
            ) : (
              <small className="text-xs text-fg-muted">Escribe desde qué número hasta cuál; verás aquí cómo quedan. Máximo {MAX_AT_ONCE} a la vez.</small>
            )}
          </div>

          {formError ? (
            <p role="alert" className="flex items-start gap-2 rounded-xl bg-danger/10 px-3.5 py-3 text-[13px] leading-snug text-danger">
              <ExclamationCircleIcon aria-hidden="true" className="mt-px size-[18px] shrink-0" />
              {formError}
            </p>
          ) : null}
        </BottomSheetBody>

        <BottomSheetFooter>
          <div className="flex gap-2.5 lg:justify-end">
            <button
              type="button"
              className={clsx(SECONDARY_BUTTON, 'flex-1 lg:flex-none')}
              onClick={() => {
                if (!savingRef.current) exit.attemptClose()
              }}
            >
              Cancelar
            </button>
            <Button type="submit" color="brand" disabled={mutation.isPending} className={clsx(BRAND_BUTTON_FIT, 'flex-[1.4] lg:flex-none')}>
              {mutation.isPending ? 'Creando…' : submitLabel}
            </Button>
          </div>
        </BottomSheetFooter>
      </form>
      <UnsavedChangesOverlay exit={exit} description="Las unidades todavía no se crearon. Si sales, se pierde lo que escribiste." />
    </div>
  )
}
