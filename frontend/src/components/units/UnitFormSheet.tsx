import { zodResolver } from '@hookform/resolvers/zod'
import { ChevronRightIcon, ExclamationCircleIcon } from '@heroicons/react/24/outline'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { useId, useRef, useState, type MutableRefObject } from 'react'
import { useForm } from 'react-hook-form'
import { toast } from 'react-toastify'
import { createUnit, listUnits, updateUnit } from '@/api/UnitAPI'
import { CondominiumSelect } from '@/components/condominiums/CondominiumSelect'
import { useSheetExit, type SheetExit } from '@/components/camera-settings/sheets/useSheetExit'
import { UnsavedChangesOverlay, useReportDirty } from '@/components/household/UnsavedChangesGuard'
import { BottomSheet, BottomSheetBody, BottomSheetFooter, BottomSheetHeader } from '@/components/ui/BottomSheet'
import { Button } from '@/components/ui/Button'
import { FormField } from '@/components/visits/VisitFormFields'
import { BRAND_BUTTON_FIT, SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import { fieldA11y, fieldClasses } from '@/components/visits/visitFieldUtils'
import { CONDOMINIUM_REQUIRED_MESSAGE } from '@/helpers/condominium'
import { getApiErrorStatus } from '@/helpers/httpErrors'
import { describeFloor } from '@/helpers/unitDisplay'
import {
  EMPTY_UNIT_FORM,
  parseFloor,
  previewIdentifier,
  toCreateUnitPayload,
  toUpdateUnitPayload,
  UNIT_LIMITS,
  UNIT_TYPE_OPTIONS,
  unitFormSchema,
  unitToFormValues,
  type UnitFormValues,
} from '@/helpers/unitForm'
import { invalidateHousehold } from '@/hooks/householdKeys'
import { useCondominiumScope } from '@/hooks/useCondominiumScope'
import type { Unit, UnitListItem } from '@/types/index'
import { UnitTypeChips } from './UnitTypeChips'

export type UnitFormMode = 'create' | 'edit'
export type UnitFormTarget = { mode: 'create' } | { mode: 'edit'; unit: UnitListItem }

interface UnitFormSheetProps {
  /**
   * Qué abrir; `null` cierra. Debe tener identidad estable mientras esté abierto (un estado o un `useMemo`):
   * al cambiar, el formulario se reinicia.
   */
  target: UnitFormTarget | null
  onClose: () => void
  /** Se llama con la unidad ya guardada. El formulario no se cierra solo: lo decide quien lo abre. */
  onSaved: (unit: Unit, mode: UnitFormMode) => void
  /** "Ver esa unidad" en el aviso de identificador duplicado. */
  onViewExisting?: (unitId: string) => void
}

const TITLES: Record<UnitFormMode, string> = { create: 'Nueva unidad', edit: 'Editar unidad' }

/** Crear o editar una unidad. Celular: hoja a pantalla completa con el botón principal siempre visible. */
export function UnitFormSheet({ target, onClose, onSaved, onViewExisting }: UnitFormSheetProps) {
  // El último destino se conserva mientras la hoja se cierra; cada apertura monta un formulario nuevo.
  const [shown, setShown] = useState<{ target: UnitFormTarget; key: number } | null>(null)
  if (target && target !== shown?.target) {
    setShown({ target, key: (shown?.key ?? 0) + 1 })
  }

  // Mientras se guarda no se cierra (Esc, clic afuera o botones): la respuesta llegaría a una hoja cerrada.
  const savingRef = useRef(false)
  const [saving, setSaving] = useState(false)
  // Con cambios sin guardar, cerrar (Esc, clic afuera, X o Cancelar) pregunta antes.
  const exit = useSheetExit(target !== null, onClose)

  return (
    <BottomSheet
      open={target !== null}
      onClose={onClose}
      dismissible={!saving}
      onCloseAttempt={exit.guard.dirty ? exit.attemptClose : undefined}
      size="lg"
      desktopSurface="surface"
      spacious
      mobileLayout="fullscreen"
    >
      {shown ? (
        <UnitFormBody
          key={shown.key}
          target={shown.target}
          exit={exit}
          savingRef={savingRef}
          onSavingChange={setSaving}
          onSaved={onSaved}
          onViewExisting={onViewExisting}
        />
      ) : null}
    </BottomSheet>
  )
}

interface UnitFormBodyProps {
  target: UnitFormTarget
  exit: SheetExit
  savingRef: MutableRefObject<boolean>
  onSavingChange: (saving: boolean) => void
  onSaved: (unit: Unit, mode: UnitFormMode) => void
  onViewExisting?: (unitId: string) => void
}

interface Duplicate {
  identifier: string
  existingId: string | null
}

function UnitFormBody({ target, exit, savingRef, onSavingChange, onSaved, onViewExisting }: UnitFormBodyProps) {
  const idPrefix = useId()
  const fieldId = (name: string) => `${idPrefix}-${name}`
  const queryClient = useQueryClient()
  const mode = target.mode
  const editedUnit = target.mode === 'edit' ? target.unit : undefined
  const isEditing = mode === 'edit'
  const { chooseCondominium } = useCondominiumScope(isEditing)

  const [duplicate, setDuplicate] = useState<Duplicate | null>(null)
  const [formError, setFormError] = useState<string | null>(null)

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    setError,
    clearErrors,
    formState: { errors, isDirty },
  } = useForm<UnitFormValues>({
    resolver: zodResolver(unitFormSchema),
    defaultValues: editedUnit ? unitToFormValues(editedUnit) : EMPTY_UNIT_FORM,
  })

  const values = watch()
  const identifier = previewIdentifier(values)
  const floor = parseFloor(values.floor ?? '')
  const floorHint = floor !== null && !Number.isNaN(floor) ? describeFloor(floor) : null
  const identifierChanged = editedUnit !== undefined && identifier !== '' && identifier !== editedUnit.identifier

  // Si la unidad ya tiene un tipo que no está en la lista (texto libre antiguo), se ofrece también.
  const initialType = editedUnit?.type?.trim() ?? ''
  const typeOptions = initialType && !UNIT_TYPE_OPTIONS.includes(initialType) ? [...UNIT_TYPE_OPTIONS, initialType] : UNIT_TYPE_OPTIONS

  const mutation = useMutation({
    mutationFn: (input: UnitFormValues) =>
      editedUnit
        ? updateUnit({ id: editedUnit.id, formData: toUpdateUnitPayload(input) })
        : createUnit(toCreateUnitPayload(input, chooseCondominium ? input.organizationId : undefined)),
    onSuccess: (unit) => {
      exit.setGuard({ dirty: false, busy: false })
      toast.success(isEditing ? 'Cambios guardados.' : 'Unidad creada.')
      onSaved(unit, mode)
    },
    onError: (error, input) => {
      if (getApiErrorStatus(error) === 409) {
        // El error queda en el campo, con el enlace a la unidad que ya tiene ese identificador.
        const attempted = previewIdentifier(input)
        setDuplicate({ identifier: attempted, existingId: null })
        void listUnits({ search: attempted, status: 'all', limit: 10 })
          .then((page) => {
            const existing = page.items.find((item) => item.identifier.toLowerCase() === attempted.toLowerCase())
            if (existing) setDuplicate((current) => (current ? { ...current, existingId: existing.id } : current))
          })
          .catch(() => undefined)
        return
      }
      setFormError(error.message)
    },
    // También tras un error: un 404 significa que la lista quedó vieja.
    onSettled: () => {
      savingRef.current = false
      onSavingChange(false)
      return invalidateHousehold(queryClient)
    },
  })

  const onValid = (data: UnitFormValues) => {
    // La ref responde al instante; `isPending` llega con el siguiente render, tarde para un doble toque.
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

  const handleCancel = () => {
    if (!savingRef.current) exit.attemptClose()
  }
  useReportDirty(exit, isDirty)

  const clearDuplicate = () => {
    if (duplicate) setDuplicate(null)
  }

  const numberError = errors.number?.message ?? (duplicate ? `Ya existe la unidad ${duplicate.identifier}.` : undefined)

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <form onSubmit={handleSubmit(onValid)} noValidate aria-label={TITLES[mode]} className="flex min-h-0 min-w-0 flex-1 flex-col">
        <BottomSheetHeader title={TITLES[mode]} />

        <BottomSheetBody className="flex flex-col gap-5 pt-1">
          {chooseCondominium ? (
            <CondominiumSelect
              {...register('organizationId')}
              errorMessage={errors.organizationId?.message}
              description="La unidad se crea en este condominio."
            />
          ) : null}

          <UnitTypeChips options={typeOptions} value={values.type ?? ''} onChange={(next) => setValue('type', next, { shouldDirty: true })} />

          <div className="grid grid-cols-2 gap-x-3 gap-y-4 sm:grid-cols-3">
            <FormField id={fieldId('block')} label="Bloque" error={errors.block?.message} hint="Opcional">
              <input
                id={fieldId('block')}
                type="text"
                autoComplete="off"
                maxLength={UNIT_LIMITS.block + 8}
                placeholder="A"
                className={fieldClasses(Boolean(errors.block))}
                {...fieldA11y(fieldId('block'), errors.block?.message)}
                {...register('block', { onChange: () => { clearDuplicate(); clearErrors('number') } })}
              />
            </FormField>

            <FormField id={fieldId('number')} label="Número" error={numberError}>
              <input
                id={fieldId('number')}
                type="text"
                autoComplete="off"
                maxLength={UNIT_LIMITS.number + 8}
                placeholder="Ej: 303"
                className={fieldClasses(Boolean(numberError))}
                {...fieldA11y(fieldId('number'), numberError)}
                {...register('number', { onChange: clearDuplicate })}
              />
              {duplicate?.existingId && onViewExisting ? (
                <button
                  type="button"
                  onClick={() => onViewExisting(duplicate.existingId as string)}
                  className="inline-flex min-h-11 items-center gap-0.5 self-start rounded-lg text-[13px] font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  Ver esa unidad
                  <ChevronRightIcon aria-hidden="true" className="size-3.5" />
                </button>
              ) : null}
            </FormField>

            <FormField
              id={fieldId('floor')}
              label="Piso"
              error={errors.floor?.message}
              hint={floorHint ?? 'Negativo para subterráneos'}
              className="col-span-2 sm:col-span-1"
            >
              <input
                id={fieldId('floor')}
                type="number"
                step={1}
                autoComplete="off"
                placeholder="3"
                className={fieldClasses(Boolean(errors.floor))}
                {...fieldA11y(fieldId('floor'), errors.floor?.message)}
                {...register('floor')}
              />
            </FormField>
          </div>

          <div aria-live="polite" className="flex flex-col gap-2.5">
            <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1 rounded-xl bg-surface-2 px-3.5 py-3">
              <div className="flex min-w-0 flex-col">
                <span className="text-xs text-fg-muted">Se identificará como</span>
                <output className="truncate text-xl font-semibold text-fg" aria-label="Identificador">
                  {identifier || '—'}
                </output>
              </div>
              <span className="text-xs text-fg-muted">Es lo que las visitas marcan en el citófono.</span>
            </div>
            {identifierChanged && editedUnit ? (
              <p className="flex items-start gap-2 text-xs leading-snug text-warning">
                <ExclamationCircleIcon aria-hidden="true" className="mt-px size-4 shrink-0" />
                Antes era {editedUnit.identifier}. Las visitas tendrán que marcar el número nuevo en el citófono.
              </p>
            ) : null}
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
            <button type="button" className={clsx(SECONDARY_BUTTON, 'flex-1 lg:flex-none')} onClick={handleCancel}>
              Cancelar
            </button>
            <Button type="submit" color="brand" disabled={mutation.isPending} className={clsx(BRAND_BUTTON_FIT, 'flex-[1.4] lg:flex-none')}>
              {mutation.isPending ? 'Guardando…' : isEditing ? 'Guardar cambios' : 'Crear unidad'}
            </Button>
          </div>
        </BottomSheetFooter>
      </form>
      <UnsavedChangesOverlay
        exit={exit}
        description={isEditing ? 'Hay cambios sin guardar. Si sales, se pierden.' : 'La unidad todavía no se creó. Si sales, se pierde lo que escribiste.'}
      />
    </div>
  )
}
