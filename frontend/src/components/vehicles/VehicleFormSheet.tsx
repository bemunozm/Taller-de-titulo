import { zodResolver } from '@hookform/resolvers/zod'
import { BellIcon, LockOpenIcon, UserIcon } from '@heroicons/react/24/outline'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { useId, useRef, useState, type ComponentType, type MutableRefObject, type SVGProps } from 'react'
import { useForm } from 'react-hook-form'
import { toast } from 'react-toastify'
import { createVehicle, getVehicleByPlate, updateVehicle } from '@/api/VehicleAPI'
import { CondominiumSelect } from '@/components/condominiums/CondominiumSelect'
import { BottomSheet, BottomSheetBody, BottomSheetFooter, BottomSheetHeader } from '@/components/ui/BottomSheet'
import { Button } from '@/components/ui/Button'
import { SegmentedControl, type SegmentedControlOption } from '@/components/ui/SegmentedControl'
import { FormField } from '@/components/visits/VisitFormFields'
import { BRAND_BUTTON_FIT, SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import { fieldA11y, fieldClasses } from '@/components/visits/visitFieldUtils'
import { CONDOMINIUM_REQUIRED_MESSAGE, scopeCreatePayload } from '@/helpers/condominium'
import { getApiErrorStatus } from '@/helpers/httpErrors'
import { isOutcomeUncertain, UNCERTAIN_SAVE_MESSAGE } from '@/helpers/uncertainOutcome'
import {
  ACCESS_LEVEL_OPTIONS,
  PLATE_LOCKED_HINT,
  VEHICLE_ESCALATION_FORBIDDEN_MESSAGE,
  VEHICLE_TYPE_OPTIONS,
  isAccessLevelUpgrade,
  isVehicleEscalation,
  toAccessLevelFieldValue,
  toVehiclePayload,
  toVehicleTypeFieldValue,
} from '@/helpers/vehicleAccess'
import { getAccessChoiceSentence, getUnownedResidentWarning } from '@/helpers/vehicleGate'
import { normalizePlate } from '@/helpers/visitsView'
import { useCondominiumScope } from '@/hooks/useCondominiumScope'
import { isIdempotencyConflict } from '@/helpers/idempotency'
import { useFormSession } from '@/hooks/useFormSession'
import { useIdempotencyKey } from '@/hooks/useIdempotencyKey'
import { usePermissions } from '@/hooks/usePermissions'
import { formatUserOptionLabel, useUserOptions, withAssignedUser } from '@/hooks/useUserOptions'
import { VEHICLES_KEY } from '@/hooks/useVehicleList'
import { useVehiclePermissions } from '@/hooks/useVehiclePermissions'
import {
  createVehicleSchema,
  type CreateVehicleFormData,
  type CreateVehiclePayload,
  type UpdateVehiclePayload,
  type Vehicle,
  type VehicleAccessLevel,
  type VehicleFormValues,
  type VehicleView,
} from '@/types/index'
import { PlateField } from './PlateField'

export type VehicleFormMode = 'create' | 'edit'

export type VehicleFormTarget = { mode: 'create'; plate?: string } | { mode: 'edit'; vehicle: VehicleView }

interface VehicleFormSheetProps {
  /**
   * Qué abrir; `null` cierra. Debe tener identidad estable mientras esté abierto
   * (un estado o un `useMemo`): al cambiar, el formulario se reinicia.
   */
  target: VehicleFormTarget | null
  onClose: () => void
  /** Se llama con el vehículo ya guardado. El formulario no se cierra solo: lo decide quien lo abre. */
  onSaved: (vehicle: Vehicle, mode: VehicleFormMode) => void
  /** "Ver ese vehículo" en el aviso de patente duplicada. */
  onViewExisting?: (vehicleId: string) => void
  /** `none`: no muestra el aviso flotante de éxito (el asistente de bienvenida confirma en el lugar). */
  successFeedback?: 'toast' | 'none'
}

const ACCESS_CHOICE_HINT = 'Elige cómo entra este vehículo.'
const ACCESS_REQUIRED_MESSAGE = 'Falta elegir cómo entra: Residente, Visitante o Servicio.'

const TITLES: Record<VehicleFormMode, string> ={ create: 'Registrar vehículo', edit: 'Editar vehículo' }

// `*:min-w-0`: sin él, cada segmento no baja de su texto y la fila se desborda en pantallas angostas.
const FULL_WIDTH_SEGMENTS = 'flex! w-full *:min-w-0 *:flex-1'

const CHOICE_ICONS: Record<'residente' | 'visitante' | 'servicio', ComponentType<SVGProps<SVGSVGElement>>> = {
  residente: LockOpenIcon,
  visitante: UserIcon,
  servicio: BellIcon,
}

/**
 * Registrar o editar un vehículo. Celular: hoja inferior con los botones fijos abajo. Escritorio:
 * diálogo. La patente se escribe sobre una patente dibujada y el acceso se elige con un control y una
 * frase que explica qué hará el portón.
 */
export function VehicleFormSheet({ target, onClose, onSaved, onViewExisting, successFeedback = 'toast' }: VehicleFormSheetProps) {
  // El último destino se conserva mientras la hoja se cierra; cada apertura (aunque sea con el mismo objeto) monta un formulario nuevo.
  const shown = useFormSession(target)

  // Mientras se guarda no se cierra (Esc, clic afuera, arrastre o botones): la respuesta llegaría a una hoja cerrada.
  const savingRef = useRef(false)
  const [saving, setSaving] = useState(false)

  return (
    <BottomSheet open={target !== null} onClose={onClose} dismissible={!saving} size="lg" desktopSurface="surface" spacious>
      {shown ? (
        <VehicleFormBody
          key={shown.key}
          target={shown.target}
          savingRef={savingRef}
          onSavingChange={setSaving}
          onClose={onClose}
          onSaved={onSaved}
          successFeedback={successFeedback}
          onViewExisting={onViewExisting}
        />
      ) : null}
    </BottomSheet>
  )
}

interface VehicleFormBodyProps {
  target: VehicleFormTarget
  savingRef: MutableRefObject<boolean>
  onSavingChange: (saving: boolean) => void
  onClose: () => void
  onSaved: (vehicle: Vehicle, mode: VehicleFormMode) => void
  onViewExisting?: (vehicleId: string) => void
  successFeedback: 'toast' | 'none'
}

type SaveInput =
  | { mode: 'create'; payload: CreateVehiclePayload }
  | { mode: 'edit'; id: string; payload: UpdateVehiclePayload }

function toFormValues(target: VehicleFormTarget, viewerId: string | undefined, canViewAll: boolean): VehicleFormValues {
  if (target.mode === 'edit') {
    const { vehicle } = target
    return {
      plate: normalizePlate(vehicle.plate),
      brand: vehicle.brand ?? '',
      model: vehicle.model ?? '',
      color: vehicle.color ?? '',
      year: vehicle.year ?? undefined,
      vehicleType: toVehicleTypeFieldValue(vehicle.vehicleType),
      accessLevel: toAccessLevelFieldValue(vehicle.accessLevel),
      ownerId: vehicle.owner?.id ?? '',
      organizationId: '',
    }
  }
  return {
    plate: normalizePlate(target.plate ?? ''),
    brand: '',
    model: '',
    color: '',
    year: undefined,
    vehicleType: '',
    // Con la patente que viene de un enlace (p. ej. "Registrar esta patente" de Trazabilidad) el acceso NO se
    // preselecciona: abrir el portón solo por haber seguido un enlace sería una decisión que nadie tomó.
    accessLevel: target.plate ? '' : 'residente',
    // Quien no ve todo el condominio registra el vehículo a su nombre.
    ownerId: canViewAll ? '' : (viewerId ?? ''),
    active: true,
    organizationId: '',
  }
}

// Un campo de año vacío llega como '' (con valueAsNumber sería NaN y zod lo rechazaría aunque es opcional).
function toOptionalYear(value: unknown): number | undefined {
  if (value === '' || value === null || value === undefined) return undefined
  const year = Number(value)
  return Number.isNaN(year) ? undefined : year
}

function VehicleFormBody({ target, savingRef, onSavingChange, onClose, onSaved, onViewExisting, successFeedback }: VehicleFormBodyProps) {
  const idPrefix = useId()
  const fieldId = (name: string) => `${idPrefix}-${name}`
  const queryClient = useQueryClient()
  const { user } = usePermissions()
  const { canViewAll } = useVehiclePermissions()

  const mode = target.mode
  const isEditing = target.mode === 'edit'
  const editedVehicle = target.mode === 'edit' ? target.vehicle : undefined
  // Super-admin creando: elige el condominio (obligatorio); nadie más lo envía.
  const { chooseCondominium } = useCondominiumScope(isEditing)
  // Cambiar la patente, quitar el propietario y subir el acceso son de quien ve todo el condominio.
  const plateLocked = isEditing && !canViewAll

  const [duplicate, setDuplicate] = useState<{ vehicleId: string | null } | null>(null)
  const [accessError, setAccessError] = useState<string | null>(null)

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    setError,
    clearErrors,
    formState: { errors, isSubmitted },
  } = useForm<VehicleFormValues, unknown, CreateVehicleFormData>({
    resolver: zodResolver(createVehicleSchema),
    defaultValues: toFormValues(target, user?.id, canViewAll),
  })

  // Estos campos no son <input> nativos: se registran para que entren al envío.
  register('plate')
  register('accessLevel')
  register('vehicleType')

  const plate = watch('plate') ?? ''
  const accessLevel = watch('accessLevel') ?? ''
  const vehicleType = watch('vehicleType') ?? ''
  const selectedOrganizationId = watch('organizationId')

  // Con users.read: GET /users (proyección mínima sin users.update); sin ese permiso (Residente) solo el propio
  // usuario, y el campo ni se muestra. El super-admin ve a toda la plataforma: solo se ofrecen los usuarios
  // del condominio elegido (un dueño ajeno sería un 403).
  const { options: userOptions } = useUserOptions()
  const scopedUserOptions = chooseCondominium
    ? userOptions.filter((option) => !!selectedOrganizationId && option.family?.organizationId === selectedOrganizationId)
    : userOptions
  const ownerOptions = withAssignedUser(scopedUserOptions, editedVehicle?.owner)

  // Un residente puede reducir el acceso al editar, pero no volver a subirlo.
  const locksUpgrade = isEditing && !canViewAll
  const accessOptions: SegmentedControlOption<VehicleAccessLevel | ''>[] = ACCESS_LEVEL_OPTIONS.map((option) => ({
    value: option.value,
    label: option.label,
    disabled: locksUpgrade && isAccessLevelUpgrade(editedVehicle?.accessLevel, option.value),
  }))
  const upgradeLocked = accessOptions.some((option) => option.disabled)
  const ChoiceIcon = accessLevel ? CHOICE_ICONS[accessLevel] : BellIcon

  // Una clave por apertura del formulario (cada apertura monta este cuerpo de nuevo): reintentar tras un error la reenvía
  // igual y el servidor devuelve el vehículo ya creado en vez de duplicarlo. Solo rota al crear con éxito.
  const idempotencyKey = useIdempotencyKey()

  const mutation = useMutation({
    mutationFn: (input: SaveInput) =>
      input.mode === 'edit'
        ? updateVehicle({ id: input.id, formData: input.payload })
        : createVehicle(input.payload, idempotencyKey.current()),
    onSuccess: (vehicle) => {
      if (!isEditing) idempotencyKey.rotate()
      if (successFeedback === 'toast') toast.success(isEditing ? 'Cambios guardados' : 'Vehículo registrado')
      onSaved(vehicle, mode)
    },
    onError: (error: Error, input) => {
      if (input.mode === 'create' && isOutcomeUncertain(error)) {
        toast.error(UNCERTAIN_SAVE_MESSAGE)
        return
      }
      if (input.mode === 'create' && isIdempotencyConflict(error)) {
        // La creación ya se procesó: la lista se refresca en onSettled y el mensaje del servidor explica qué pasó.
        toast.error(error.message)
        return
      }
      const status = getApiErrorStatus(error)
      if (status === 409) {
        // El error queda en el campo, con el enlace al vehículo que ya la tiene (si quien mira puede verlo).
        const attempted = normalizePlate(plate)
        setDuplicate({ vehicleId: null })
        void getVehicleByPlate(attempted)
          .then((existing) => setDuplicate((current) => (current ? { vehicleId: existing.id } : current)))
          .catch(() => undefined)
        return
      }
      if (status === 403 && editedVehicle && input.mode === 'edit' && isVehicleEscalation(editedVehicle, input.payload)) {
        toast.error(VEHICLE_ESCALATION_FORBIDDEN_MESSAGE)
        return
      }
      toast.error(error.message || 'No pudimos guardar el vehículo. Inténtalo de nuevo.')
    },
    // También tras un error: un 403 o 404 significa que la lista quedó vieja.
    onSettled: () => {
      savingRef.current = false
      onSavingChange(false)
      return queryClient.invalidateQueries({ queryKey: VEHICLES_KEY })
    },
  })

  const onValid = (data: CreateVehicleFormData) => {
    // La ref responde al instante; `isPending` llega con el siguiente render, tarde para un doble toque.
    if (savingRef.current || mutation.isPending) return

    if (editedVehicle) {
      const payload = toVehiclePayload(data, 'update', { allowOwnerRemoval: canViewAll, omitPlate: plateLocked })
      // El estado activo se cambia desde el panel, no desde el formulario.
      delete payload.active
      // Sin ver todo el condominio el propietario no se toca: el servidor lo dejaría igual.
      if (!canViewAll) delete payload.ownerId
      savingRef.current = true
      onSavingChange(true)
      mutation.mutate({ mode: 'edit', id: editedVehicle.id, payload })
      return
    }

    if (!data.accessLevel) {
      setAccessError(ACCESS_REQUIRED_MESSAGE)
      return
    }
    if (chooseCondominium && !data.organizationId) {
      setError('organizationId', { type: 'required', message: CONDOMINIUM_REQUIRED_MESSAGE })
      return
    }
    const payload = scopeCreatePayload(
      { ...toVehiclePayload(data, 'create'), organizationId: data.organizationId },
      chooseCondominium,
    )
    savingRef.current = true
    onSavingChange(true)
    mutation.mutate({ mode: 'create', payload })
  }

  const handlePlateChange = (next: string) => {
    setValue('plate', next, { shouldDirty: true, shouldValidate: isSubmitted })
    if (duplicate) setDuplicate(null)
    else if (errors.plate) clearErrors('plate')
  }

  // Mientras se guarda, "Cancelar" no cierra: la respuesta llegaría a una hoja ya cerrada.
  const handleCancel = () => {
    if (!savingRef.current) onClose()
  }

  const yearError = errors.year ? 'Ingresa un año válido' : undefined
  const ownerId = watch('ownerId') ?? ''
  // No bloquea el guardado: solo explica que el portón pedirá aprobación en cada pasada.
  const unownedResidentWarning = getUnownedResidentWarning({ accessLevel, hasOwner: ownerId !== '' })

  return (
    <form onSubmit={handleSubmit(onValid)} noValidate aria-label={TITLES[mode]} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <BottomSheetHeader title={TITLES[mode]} />

      <BottomSheetBody className="flex flex-col gap-5 pt-1">
        {chooseCondominium ? (
          <CondominiumSelect
            {...register('organizationId', {
              // El propietario elegido era del condominio anterior.
              onChange: () => setValue('ownerId', ''),
            })}
            errorMessage={errors.organizationId?.message}
            description="El vehículo queda registrado en este condominio."
          />
        ) : null}

        <div className="flex flex-col gap-2">
          <label htmlFor={fieldId('plate')} className="text-[13px] font-semibold text-fg">
            Patente
          </label>
          <PlateField
            id={fieldId('plate')}
            value={plate}
            onChange={handlePlateChange}
            locked={plateLocked}
            lockedHint={PLATE_LOCKED_HINT}
            duplicate={duplicate !== null}
            onViewDuplicate={
              duplicate?.vehicleId && onViewExisting ? () => onViewExisting(duplicate.vehicleId as string) : undefined
            }
            error={errors.plate?.message}
            autoFocus={!isEditing}
          />
        </div>

        <div className="flex flex-col gap-2">
          <span id={fieldId('access-label')} className="text-[13px] font-semibold text-fg">
            ¿Cómo entra?
          </span>
          <SegmentedControl
            aria-label="Cómo entra"
            aria-describedby={clsx(fieldId('access-sentence'), accessError && fieldId('access-error'))}
            className={FULL_WIDTH_SEGMENTS}
            options={accessOptions}
            value={accessLevel}
            onChange={(value) => {
              if (!value) return
              setValue('accessLevel', value, { shouldDirty: true })
              setAccessError(null)
            }}
          />
          <p
            id={fieldId('access-sentence')}
            aria-live="polite"
            className="flex items-start gap-2 text-[13px] leading-snug text-fg-muted"
          >
            <ChoiceIcon aria-hidden="true" className="mt-px size-4 shrink-0" />
            {!accessLevel && !isEditing ? ACCESS_CHOICE_HINT : getAccessChoiceSentence(accessLevel)}
          </p>
          {accessError ? (
            <p id={fieldId('access-error')} role="alert" className="text-xs font-semibold text-danger">
              {accessError}
            </p>
          ) : null}
          {upgradeLocked ? (
            <small className="text-xs leading-snug text-fg-muted">
              Puedes reducir el acceso. Para volver a "Residente", pídeselo a la administración.
            </small>
          ) : null}
        </div>

        {canViewAll ? (
          <FormField id={fieldId('owner')} label="Propietario">
            <select
              id={fieldId('owner')}
              value={ownerId}
              onChange={(event) => setValue('ownerId', event.target.value, { shouldDirty: true })}
              aria-describedby={unownedResidentWarning ? fieldId('owner-warning') : undefined}
              className={fieldClasses(false)}
            >
              <option value="">Sin propietario</option>
              {ownerOptions.map((option) => (
                <option key={option.id} value={option.id}>
                  {formatUserOptionLabel(option)}
                </option>
              ))}
            </select>
            {unownedResidentWarning ? (
              <small id={fieldId('owner-warning')} className="text-xs leading-snug text-warning">
                {unownedResidentWarning}
              </small>
            ) : null}
          </FormField>
        ) : null}

        <fieldset className="flex min-w-0 flex-col gap-2">
          <legend className="mb-1 text-[13px] font-semibold text-fg">Tipo</legend>
          <div className="flex flex-wrap gap-2">
            {VEHICLE_TYPE_OPTIONS.map((option) => {
              const isSelected = vehicleType === option.value
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => setValue('vehicleType', isSelected ? '' : option.value, { shouldDirty: true })}
                  className={clsx(
                    'min-h-11 rounded-full border px-3.5 text-sm whitespace-nowrap transition-[background-color,border-color,color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] lg:min-h-10',
                    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none motion-reduce:active:scale-100',
                    isSelected
                      ? 'border-accent bg-selected font-semibold text-accent'
                      : 'border-border bg-surface font-medium text-fg pointer-fine:hover:bg-surface-2',
                  )}
                >
                  {option.label}
                </button>
              )
            })}
          </div>
        </fieldset>

        <fieldset className="flex min-w-0 flex-col gap-2.5">
          <legend className="mb-2.5 flex w-full flex-wrap items-baseline justify-between gap-x-3 text-[13px] font-semibold text-fg">
            Descripción
            <small className="text-xs font-normal text-fg-muted">Opcional: ayuda a portería a reconocerlo</small>
          </legend>
          <div className="grid grid-cols-2 gap-2.5">
            <FormField id={fieldId('brand')} label="Marca">
              <input id={fieldId('brand')} type="text" autoComplete="off" placeholder="Toyota" className={fieldClasses(false)} {...register('brand')} />
            </FormField>
            <FormField id={fieldId('model')} label="Modelo">
              <input id={fieldId('model')} type="text" autoComplete="off" placeholder="Corolla" className={fieldClasses(false)} {...register('model')} />
            </FormField>
            <FormField id={fieldId('color')} label="Color">
              <input id={fieldId('color')} type="text" autoComplete="off" placeholder="Blanco" className={fieldClasses(false)} {...register('color')} />
            </FormField>
            <FormField id={fieldId('year')} label="Año" error={yearError}>
              <input
                id={fieldId('year')}
                type="text"
                inputMode="numeric"
                autoComplete="off"
                placeholder="2021"
                maxLength={4}
                className={fieldClasses(Boolean(yearError))}
                {...fieldA11y(fieldId('year'), yearError)}
                {...register('year', { setValueAs: toOptionalYear })}
              />
            </FormField>
          </div>
        </fieldset>
      </BottomSheetBody>

      <BottomSheetFooter>
        <div className="flex gap-2.5 lg:justify-end">
          <button type="button" className={clsx(SECONDARY_BUTTON, 'flex-1 lg:flex-none')} onClick={handleCancel}>
            Cancelar
          </button>
          <Button type="submit" color="brand" disabled={mutation.isPending} className={clsx(BRAND_BUTTON_FIT, 'flex-[1.4] lg:flex-none')}>
            {mutation.isPending ? 'Guardando…' : isEditing ? 'Guardar cambios' : 'Registrar vehículo'}
          </Button>
        </div>
      </BottomSheetFooter>
    </form>
  )
}
