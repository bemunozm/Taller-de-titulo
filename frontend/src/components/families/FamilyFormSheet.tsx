import { zodResolver } from '@hookform/resolvers/zod'
import { ExclamationCircleIcon } from '@heroicons/react/24/outline'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { useId, useRef, useState, type MutableRefObject } from 'react'
import { useForm } from 'react-hook-form'
import { toast } from 'react-toastify'
import { createFamily, updateFamily } from '@/api/FamilyAPI'
import { getAvailableUnits } from '@/api/UnitAPI'
import { CondominiumSelect } from '@/components/condominiums/CondominiumSelect'
import { useSheetExit, type SheetExit } from '@/components/camera-settings/sheets/useSheetExit'
import { UnsavedChangesOverlay, useReportDirty } from '@/components/household/UnsavedChangesGuard'
import { BottomSheet, BottomSheetBody, BottomSheetFooter, BottomSheetHeader } from '@/components/ui/BottomSheet'
import { Button } from '@/components/ui/Button'
import { FormField } from '@/components/visits/VisitFormFields'
import { BRAND_BUTTON_FIT, SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import { fieldA11y, fieldClasses } from '@/components/visits/visitFieldUtils'
import { CONDOMINIUM_REQUIRED_MESSAGE, filterByOrganization } from '@/helpers/condominium'
import { familyUnitLabel, unitOptionLabel } from '@/helpers/familyDisplay'
import {
  EMPTY_FAMILY_FORM,
  FAMILY_LIMITS,
  familyFormSchema,
  familyToFormValues,
  toCreateFamilyPayload,
  toUpdateFamilyPayload,
  type FamilyFormValues,
} from '@/helpers/familyForm'
import { availableUnitsKey, invalidateHousehold } from '@/hooks/householdKeys'
import { useCondominiumScope } from '@/hooks/useCondominiumScope'
import { useFamilyPermissions } from '@/hooks/useFamilyPermissions'
import type { Family, FamilyDetail, FamilyListItem } from '@/types/index'

export type FamilyFormMode = 'create' | 'edit'
export type FamilyFormTarget =
  | { mode: 'create'; /** Unidad con la que se abre ("Crear familia" desde una unidad disponible). */ unitId?: string }
  | { mode: 'edit'; family: FamilyListItem | FamilyDetail }

interface FamilyFormSheetProps {
  /**
   * Qué abrir; `null` cierra. Debe tener identidad estable mientras esté abierto (un estado o un `useMemo`):
   * al cambiar, el formulario se reinicia.
   */
  target: FamilyFormTarget | null
  onClose: () => void
  /** Se llama con la familia ya guardada. El formulario no se cierra solo: lo decide quien lo abre. */
  onSaved: (family: Family, mode: FamilyFormMode) => void
}

const TITLES: Record<FamilyFormMode, string> = { create: 'Nueva familia', edit: 'Editar familia' }

export const UNIT_UNAVAILABLE_MESSAGE = 'Esa unidad ya no está disponible. Elige otra.'

/** Crear o editar una familia. Celular: hoja a pantalla completa con el botón principal siempre visible. */
export function FamilyFormSheet({ target, onClose, onSaved }: FamilyFormSheetProps) {
  const [shown, setShown] = useState<{ target: FamilyFormTarget; key: number } | null>(null)
  if (target && target !== shown?.target) {
    setShown({ target, key: (shown?.key ?? 0) + 1 })
  }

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
        <FamilyFormBody key={shown.key} target={shown.target} exit={exit} savingRef={savingRef} onSavingChange={setSaving} onSaved={onSaved} />
      ) : null}
    </BottomSheet>
  )
}

interface FamilyFormBodyProps {
  target: FamilyFormTarget
  exit: SheetExit
  savingRef: MutableRefObject<boolean>
  onSavingChange: (saving: boolean) => void
  onSaved: (family: Family, mode: FamilyFormMode) => void
}

function FamilyFormBody({ target, exit, savingRef, onSavingChange, onSaved }: FamilyFormBodyProps) {
  const idPrefix = useId()
  const fieldId = (name: string) => `${idPrefix}-${name}`
  const queryClient = useQueryClient()
  const { canViewAvailableUnits } = useFamilyPermissions()
  const mode = target.mode
  const editedFamily = target.mode === 'edit' ? target.family : undefined
  const isEditing = mode === 'edit'
  const { chooseCondominium } = useCondominiumScope(isEditing)
  const currentUnit = editedFamily?.unit ?? null

  const [formError, setFormError] = useState<string | null>(null)

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    setError,
    formState: { errors, isDirty },
  } = useForm<FamilyFormValues>({
    resolver: zodResolver(familyFormSchema),
    defaultValues: editedFamily ? familyToFormValues(editedFamily) : { ...EMPTY_FAMILY_FORM, unitId: target.mode === 'create' ? (target.unitId ?? '') : '' },
  })

  const values = watch()

  // Solo las unidades libres (más la actual al editar). Sin `units.view-available` no se ofrece ninguna otra.
  const available = useQuery({ queryKey: availableUnitsKey, queryFn: getAvailableUnits, enabled: canViewAvailableUnits })
  const scoped = chooseCondominium ? filterByOrganization(available.data ?? [], values.organizationId) : (available.data ?? [])
  const options = scoped.filter((unit) => unit.id !== currentUnit?.id)
  const optionIds = new Set<string>(options.map((unit) => unit.id))
  if (currentUnit) optionIds.add(currentUnit.id)
  // Lo elegido se conserva tal cual. Si tras volver a pedir las unidades libres la elegida ya no está (p. ej. se
  // ocupó mientras tanto) NO se degrada en silencio a "Sin unidad": se avisa en el campo y no se puede guardar
  // hasta que la persona elija otra. Sin la lista (error o sin permiso) no hay cómo saberlo y decide el servidor.
  const unitValue = values.unitId
  // El super administrador, mientras no elija condominio, no tiene una lista contra la que juzgar la unidad.
  const canJudgeUnit = available.isSuccess && !(chooseCondominium && !values.organizationId)
  const unitUnavailable = unitValue !== '' && canJudgeUnit && !optionIds.has(unitValue)
  const unitError = unitUnavailable ? UNIT_UNAVAILABLE_MESSAGE : undefined
  // Sin permiso para ver las unidades libres, una unidad que llegó preelegida no está en la lista: se muestra igual.
  const unlistedUnit = unitValue !== '' && !optionIds.has(unitValue) && !unitUnavailable

  const leavingUnit = isEditing && currentUnit !== null && unitValue === ''
  const movingUnit = isEditing && currentUnit !== null && unitValue !== '' && unitValue !== currentUnit.id && !unitUnavailable
  const currentLabel = familyUnitLabel(currentUnit)

  const mutation = useMutation({
    mutationFn: (input: FamilyFormValues) =>
      editedFamily
        ? updateFamily({ id: editedFamily.id, formData: toUpdateFamilyPayload(input, currentUnit?.id ?? null) })
        : createFamily(toCreateFamilyPayload(input, chooseCondominium ? input.organizationId : undefined)),
    onSuccess: (family) => {
      exit.setGuard({ dirty: false, busy: false })
      toast.success(isEditing ? 'Cambios guardados.' : 'Familia creada.')
      onSaved(family, mode)
    },
    onError: (error) => setFormError(error.message),
    // También tras un error: un 404 o 409 significa que la lista quedó vieja.
    onSettled: () => {
      savingRef.current = false
      onSavingChange(false)
      return invalidateHousehold(queryClient)
    },
  })

  const onValid = (data: FamilyFormValues) => {
    // La ref responde al instante; `isPending` llega con el siguiente render, tarde para un doble toque.
    if (savingRef.current || mutation.isPending) return
    // Nunca se envía `unitId: null` (ni se crea sin unidad) sin que la persona lo haya elegido.
    if (unitUnavailable) {
      document.getElementById(fieldId('unit'))?.focus()
      return
    }
    if (chooseCondominium && !data.organizationId) {
      setError('organizationId', { type: 'required', message: CONDOMINIUM_REQUIRED_MESSAGE })
      return
    }
    setFormError(null)
    savingRef.current = true
    onSavingChange(true)
    mutation.mutate({ ...data, unitId: unitValue })
  }

  const handleCancel = () => {
    if (!savingRef.current) exit.attemptClose()
  }
  useReportDirty(exit, isDirty)

  const unitHint = !canViewAvailableUnits
    ? 'No puedes ver las unidades disponibles: solo se conserva la unidad actual.'
    : isEditing
      ? 'Solo aparecen las unidades disponibles. Elige "Sin unidad" para que la familia deje la casa: queda anotado en el historial.'
      : 'Solo aparecen las unidades disponibles.'

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <form onSubmit={handleSubmit(onValid)} noValidate aria-label={TITLES[mode]} className="flex min-h-0 min-w-0 flex-1 flex-col">
        <BottomSheetHeader title={TITLES[mode]} />

        <BottomSheetBody className="flex flex-col gap-5 pt-1">
          {chooseCondominium ? (
            <CondominiumSelect
              {...register('organizationId', {
                // La unidad elegida era del condominio anterior.
                onChange: () => setValue('unitId', ''),
              })}
              errorMessage={errors.organizationId?.message}
              description="La familia se crea en este condominio."
            />
          ) : null}

          <FormField id={fieldId('name')} label="Nombre" error={errors.name?.message}>
            <input
              id={fieldId('name')}
              type="text"
              autoComplete="off"
              maxLength={FAMILY_LIMITS.name + 16}
              placeholder="Ej: Familia González"
              autoFocus={!isEditing}
              className={fieldClasses(Boolean(errors.name))}
              {...fieldA11y(fieldId('name'), errors.name?.message)}
              {...register('name')}
            />
          </FormField>

          <div aria-live="polite" className="flex min-w-0 flex-col">
            <FormField id={fieldId('unit')} label="Unidad" hint={unitHint} error={unitError}>
              <select
                id={fieldId('unit')}
                value={unitValue}
                onChange={(event) => setValue('unitId', event.target.value, { shouldDirty: true })}
                className={fieldClasses(Boolean(unitError))}
                {...fieldA11y(fieldId('unit'), unitError)}
              >
                <option value="">Sin unidad</option>
                {currentUnit ? <option value={currentUnit.id}>{unitOptionLabel(currentUnit)} · actual</option> : null}
                {options.map((unit) => (
                  <option key={unit.id} value={unit.id}>
                    {unitOptionLabel(unit)}
                  </option>
                ))}
                {unitUnavailable || unlistedUnit ? <option value={unitValue}>{unitUnavailable ? 'Unidad no disponible' : 'Unidad elegida'}</option> : null}
              </select>
            </FormField>
          </div>

          {leavingUnit ? (
            <p role="status" className="-mt-2 flex items-start gap-2 text-xs leading-snug text-warning">
              <ExclamationCircleIcon aria-hidden="true" className="mt-px size-4 shrink-0" />
              La familia dejará {currentLabel}. Queda anotado en el historial de la unidad con la fecha de hoy.
            </p>
          ) : null}
          {movingUnit ? (
            <p role="status" className="-mt-2 flex items-start gap-2 text-xs leading-snug text-fg-muted">
              <ExclamationCircleIcon aria-hidden="true" className="mt-px size-4 shrink-0" />
              La familia dejará {currentLabel} y pasará a la unidad nueva. Queda anotado en el historial.
            </p>
          ) : null}

          <FormField id={fieldId('description')} label="Descripción" error={errors.description?.message} hint="Opcional">
            <input
              id={fieldId('description')}
              type="text"
              autoComplete="off"
              maxLength={FAMILY_LIMITS.description + 16}
              placeholder="Ej: Propietarios"
              className={fieldClasses(Boolean(errors.description))}
              {...fieldA11y(fieldId('description'), errors.description?.message)}
              {...register('description')}
            />
          </FormField>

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
              {mutation.isPending ? 'Guardando…' : isEditing ? 'Guardar cambios' : 'Crear familia'}
            </Button>
          </div>
        </BottomSheetFooter>
      </form>
      <UnsavedChangesOverlay
        exit={exit}
        description={isEditing ? 'Hay cambios sin guardar. Si sales, se pierden.' : 'La familia todavía no se creó. Si sales, se pierde lo que escribiste.'}
      />
    </div>
  )
}
