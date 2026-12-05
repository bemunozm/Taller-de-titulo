import * as Headless from '@headlessui/react'
import { zodResolver } from '@hookform/resolvers/zod'
import { MinusIcon, PlusIcon, QrCodeIcon, TruckIcon, UserIcon, XMarkIcon } from '@heroicons/react/24/outline'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { useEffect, useId, useRef, useState, type MutableRefObject } from 'react'
import { Controller, useForm } from 'react-hook-form'
import PhoneInput from 'react-phone-number-input'
import 'react-phone-number-input/style.css'
import { toast } from 'react-toastify'
import type { z } from 'zod'
import { createVisit, updateVisit } from '@/api/VisitAPI'
import { Button } from '@/components/ui/Button'
import { PhoneTextInput } from '@/components/ui/PhoneTextInput'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { formatRUT } from '@/helpers/index'
import { getVisitPassFacts, normalizePlate, type DatePreset } from '@/helpers/visitsView'
import { useIsDesktop } from '@/hooks/useMediaQuery'
import { usePermissions } from '@/hooks/usePermissions'
import { formatUserOptionLabel, useUserOptions, withAssignedUser } from '@/hooks/useUserOptions'
import { createVisitSchema, type CreateVisitFormData, type Visit } from '@/types/index'
import { FormField } from './VisitFormFields'
import { PASS_MUTED_TEXT_CLASS, VisitPass } from './VisitPass'
import { BRAND_BUTTON_FIT, SECONDARY_BUTTON } from './visitButtonStyles'
import { fieldA11y, fieldClasses } from './visitFieldUtils'
import {
  applyPreset,
  buildFormDefaults,
  buildSchedule,
  buildVisitPayload,
  hasExtraDetails,
  scheduleToMaxUses,
  scheduleToRange,
  type UsesMode,
  type VisitFormMode,
  type VisitFormTarget,
  type VisitSchedule,
} from './visitFormModel'

type VisitFormInput = z.input<typeof createVisitSchema>

interface VisitFormSheetProps {
  /**
   * Qué abrir; `null` cierra. Debe tener identidad estable mientras esté abierto
   * (un estado o una constante): al cambiar, el formulario se reinicia.
   */
  target: VisitFormTarget | null
  onClose: () => void
  /** Se llama con la visita ya guardada. El formulario no se cierra solo: lo decide quien lo abre. */
  onSaved: (visit: Visit, mode: VisitFormMode) => void
}

const DATE_PRESETS: ReadonlyArray<{ value: DatePreset; label: string }> = [
  { value: 'today', label: 'Hoy' },
  { value: 'tomorrow', label: 'Mañana' },
  { value: 'weekend', label: 'Fin de semana' },
  { value: 'custom', label: 'Elegir fechas' },
]

const ARRIVAL_OPTIONS = [
  { value: 'pedestrian', label: 'A pie', icon: UserIcon },
  { value: 'vehicular', label: 'En vehículo', icon: TruckIcon },
] as const

const USES_OPTIONS: ReadonlyArray<{ value: UsesMode; label: string }> = [
  { value: 'once', label: 'Una vez' },
  { value: 'many', label: 'Varias' },
  { value: 'unlimited', label: 'Sin límite' },
]

const FULL_WIDTH_SEGMENTS = 'flex! w-full *:flex-1'
// Al editar, el servidor no cambia la marca, el modelo ni el color del vehículo ya registrado.
const VEHICLE_LOCKED_CLASS = 'cursor-not-allowed bg-surface-2 text-fg-muted'
const TITLES: Record<VisitFormMode, string> = {
  create: 'Nueva visita',
  edit: 'Editar visita',
  invite: 'Invitar de nuevo',
}

/**
 * Crear, editar e "invitar de nuevo" una visita. Celular: hoja a pantalla
 * completa con el botón fijo abajo. Escritorio: diálogo de dos columnas con la
 * vista previa viva del pase a la derecha.
 */
export function VisitFormSheet({ target, onClose, onSaved }: VisitFormSheetProps) {
  // El último destino se conserva mientras la hoja se cierra; cada apertura monta un formulario nuevo.
  const [shown, setShown] = useState<{ target: VisitFormTarget; key: number } | null>(null)
  if (target && target !== shown?.target) {
    setShown({ target, key: (shown?.key ?? 0) + 1 })
  }

  // Mientras se guarda no se cierra (Esc, clic afuera o botones): si no, la respuesta llegaría a una hoja ya cerrada.
  const savingRef = useRef(false)
  const handleClose = () => {
    if (!savingRef.current) onClose()
  }

  return (
    <Headless.Dialog open={target !== null} onClose={handleClose} className="relative z-50">
      <Headless.DialogBackdrop
        transition
        className="fixed inset-0 bg-black/55 transition duration-250 ease-(--ease-out) data-closed:opacity-0 data-leave:duration-150 motion-reduce:transition-none"
      />
      <div className="fixed inset-0 flex lg:items-center lg:justify-center lg:p-10">
        <Headless.DialogPanel
          transition
          className="flex h-full w-full flex-col overflow-hidden bg-bg shadow-2xl transition duration-250 ease-(--ease-out) data-closed:translate-y-6 data-closed:opacity-0 data-leave:duration-150 motion-reduce:transition-none lg:h-auto lg:max-h-[min(90svh,860px)] lg:max-w-[940px] lg:rounded-[18px] lg:bg-surface lg:data-closed:translate-y-2"
        >
          {shown ? (
            <VisitFormBody
              key={shown.key}
              target={shown.target}
              savingRef={savingRef}
              onClose={handleClose}
              onSaved={onSaved}
            />
          ) : null}
        </Headless.DialogPanel>
      </div>
    </Headless.Dialog>
  )
}

interface VisitFormBodyProps {
  target: VisitFormTarget
  /** `true` mientras hay un guardado en curso; la hoja no se cierra mientras tanto. */
  savingRef: MutableRefObject<boolean>
  onClose: () => void
  onSaved: (visit: Visit, mode: VisitFormMode) => void
}

function VisitFormBody({ target, savingRef, onClose, onSaved }: VisitFormBodyProps) {
  const idPrefix = useId()
  const fieldId = (name: string) => `${idPrefix}-${name}`
  const queryClient = useQueryClient()
  const isDesktop = useIsDesktop()
  const { user } = usePermissions()
  const { options: userOptions } = useUserOptions()

  const mode = target.mode
  const isEditing = mode === 'edit'
  const editedVisit = isEditing ? target.visit : undefined

  const [initial] = useState(() => {
    const schedule = buildSchedule(target, new Date())
    const defaults = buildFormDefaults(target, schedule, user?.id)
    return { schedule, defaults }
  })
  const [schedule, setSchedule] = useState<VisitSchedule>(initial.schedule)
  const [detailsOpen, setDetailsOpen] = useState(() => hasExtraDetails(initial.defaults))

  const {
    register,
    handleSubmit,
    control,
    watch,
    setValue,
    getValues,
    trigger,
    clearErrors,
    formState: { errors, isSubmitted },
  } = useForm<VisitFormInput, unknown, CreateVisitFormData>({
    resolver: zodResolver(createVisitSchema),
    mode: 'onBlur',
    reValidateMode: 'onChange',
    defaultValues: initial.defaults,
  })

  // Anfitriones posibles: con `users.read` salen de `GET /users`; sin ese permiso
  // (Residente) solo el propio usuario. El selector solo aparece si hay más de uno.
  const hostOptions = withAssignedUser(userOptions, editedVisit?.host)
  const defaultHostId = hostOptions.some((option) => option.id === user?.id) ? user?.id : hostOptions[0]?.id

  useEffect(() => {
    if (defaultHostId && !getValues('hostId')) {
      setValue('hostId', defaultHostId)
    }
  }, [defaultHostId, getValues, setValue])

  const visitType = watch('type')
  const visitorName = watch('visitorName')
  const vehiclePlate = watch('vehiclePlate')
  const isVehicular = visitType === 'vehicular'

  const applySchedule = (next: VisitSchedule) => {
    setSchedule(next)
    const range = scheduleToRange(next)
    const options = { shouldDirty: true, shouldValidate: isSubmitted || Boolean(errors.validFrom || errors.validUntil) }
    setValue('validFrom', range.validFrom, options)
    setValue('validUntil', range.validUntil, options)
    setValue('maxUses', scheduleToMaxUses(next), { shouldDirty: true, shouldValidate: isSubmitted || Boolean(errors.maxUses) })
  }

  const handlePreset = (preset: DatePreset) => applySchedule(applyPreset(schedule, preset, new Date()))

  const handleStartDate = (startDate: string) =>
    applySchedule({
      ...schedule,
      startDate,
      endDate: schedule.endDate < startDate ? startDate : schedule.endDate,
    })

  const mutation = useMutation({
    mutationFn: (payload: ReturnType<typeof buildVisitPayload>) =>
      editedVisit
        ? updateVisit({ id: editedVisit.id, formData: payload })
        : createVisit(payload as CreateVisitFormData),
    onSuccess: (visit) => {
      toast.success(isEditing ? 'Cambios guardados' : 'Visita creada')
      onSaved(visit, mode)
    },
    onError: (error: Error) => {
      toast.error(error.message || 'No pudimos guardar la visita. Inténtalo de nuevo.')
    },
    // También tras un error: un 409 significa que la visita cambió de estado y la lista quedó vieja.
    onSettled: () => {
      savingRef.current = false
      return queryClient.invalidateQueries({ queryKey: ['visits'] })
    },
  })

  const onValid = (data: CreateVisitFormData) => {
    // La ref responde al instante; `isPending` llega con el siguiente render, tarde para un doble toque.
    if (savingRef.current || mutation.isPending) return
    savingRef.current = true
    mutation.mutate(buildVisitPayload(data, { isEditing, usesMode: schedule.usesMode }))
  }

  const errorOf = (name: keyof VisitFormInput): string | undefined => {
    const message = errors[name]?.message
    return typeof message === 'string' ? message : undefined
  }

  const nameError = errorOf('visitorName')
  const plateError = errorOf('vehiclePlate')
  const rutError = errorOf('visitorRut')
  const phoneError = errorOf('visitorPhone')
  const reasonError = errorOf('reason')
  const hostError = errorOf('hostId')
  const rangeError = errorOf('validFrom') ?? errorOf('validUntil')
  const usesError = errorOf('maxUses')
  // Un error en un dato oculto abre la sección: si no, el envío fallaría sin explicación.
  const isDetailsOpen = detailsOpen || Boolean(rutError || phoneError || reasonError)

  const revalidateRange = () => void trigger(['validFrom', 'validUntil'])

  // Vista previa del pase con lo que hay escrito hasta ahora.
  const range = scheduleToRange(schedule)
  const hasValidRange = range.validFrom !== '' && range.validUntil !== '' && Date.parse(range.validUntil) > Date.parse(range.validFrom)
  const previewName = visitorName?.trim() || 'Nombre de la visita'
  const previewFacts = hasValidRange
    ? getVisitPassFacts({
        status: editedVisit?.status ?? 'pending',
        type: visitType,
        visitorName: previewName,
        validFrom: range.validFrom,
        validUntil: range.validUntil,
        maxUses: scheduleToMaxUses(schedule) || undefined,
        usedCount: editedVisit?.usedCount ?? 0,
        vehicle: vehiclePlate ? { plate: vehiclePlate } : null,
      })
    : null
  const preview = {
    status: previewFacts?.status ?? 'pending',
    when: previewFacts?.when ?? 'Elige cuándo viene',
    how: previewFacts?.how ?? (isVehicular ? 'En vehículo' : 'A pie'),
    uses: previewFacts?.uses ?? '—',
    usesLabel: previewFacts?.usesLabel,
  }

  const submitLabel = mutation.isPending
    ? 'Guardando…'
    : isEditing
      ? 'Guardar cambios'
      : isDesktop
        ? 'Crear visita'
        : 'Crear visita y compartir'

  return (
    <form
      onSubmit={handleSubmit(onValid)}
      noValidate
      className="flex min-h-0 flex-1 flex-col lg:flex-row"
      aria-label={TITLES[mode]}
    >
      <div className="flex min-h-0 flex-1 flex-col">
        <header className="flex shrink-0 items-center justify-between gap-3 px-4 pt-3 pb-2 lg:px-7 lg:pt-7 lg:pb-4">
          <Headless.DialogTitle className="text-xl font-semibold tracking-[-0.01em] text-fg lg:text-[22px]">
            {TITLES[mode]}
          </Headless.DialogTitle>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            className="-mr-2 flex size-11 shrink-0 items-center justify-center rounded-xl text-fg-muted transition-[background-color,color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2 pointer-fine:hover:text-fg motion-reduce:transition-none lg:-mr-3"
          >
            <XMarkIcon aria-hidden="true" className="size-[22px]" />
          </button>
        </header>

        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 pt-1 pb-4 lg:px-7">
          {!isDesktop ? (
            <VisitPass
              size="preview"
              label="ASÍ QUEDA EL PASE"
              name={previewName}
              status={preview.status}
              when={preview.when}
              how={preview.how}
              uses={preview.uses}
            />
          ) : null}

          <div className="flex flex-col gap-1.5">
            <span id={fieldId('arrival-label')} className="text-[13px] font-semibold text-fg">
              ¿Cómo llega?
            </span>
            <SegmentedControl
              aria-label="Cómo llega"
              className={FULL_WIDTH_SEGMENTS}
              options={ARRIVAL_OPTIONS}
              value={visitType}
              onChange={(value) => {
                setValue('type', value, { shouldDirty: true })
                if (value === 'pedestrian') clearErrors('vehiclePlate')
              }}
            />
          </div>

          <div className={clsx('grid gap-5', isVehicular && 'lg:grid-cols-[1.6fr_1fr] lg:gap-3.5')}>
            <FormField id={fieldId('name')} label="Nombre de la visita" error={nameError}>
              <input
                id={fieldId('name')}
                type="text"
                autoComplete="off"
                autoCapitalize="words"
                placeholder="Nombre y apellido"
                className={fieldClasses(Boolean(nameError))}
                {...fieldA11y(fieldId('name'), nameError)}
                {...register('visitorName')}
              />
            </FormField>

            {isVehicular ? (
              <FormField id={fieldId('plate')} label="Patente" error={plateError}>
                <input
                  id={fieldId('plate')}
                  type="text"
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  maxLength={10}
                  placeholder="ABCD12"
                  className={clsx(fieldClasses(Boolean(plateError)), 'font-mono font-semibold tracking-[0.08em]')}
                  {...fieldA11y(fieldId('plate'), plateError)}
                  {...register('vehiclePlate', {
                    onChange: (event: { target: { value: string } }) =>
                      setValue('vehiclePlate', normalizePlate(event.target.value).slice(0, 10)),
                  })}
                />
              </FormField>
            ) : null}
          </div>

          <fieldset className="flex flex-col gap-3">
            <legend className="mb-1.5 text-[13px] font-semibold text-fg">¿Cuándo viene?</legend>
            <div className="flex flex-wrap gap-2">
              {DATE_PRESETS.map((preset) => (
                <button
                  key={preset.value}
                  type="button"
                  aria-pressed={schedule.preset === preset.value}
                  onClick={() => handlePreset(preset.value)}
                  className={clsx(
                    'min-h-11 rounded-full border px-3.5 text-sm whitespace-nowrap transition-[background-color,border-color,color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] lg:min-h-10',
                    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none motion-reduce:active:scale-100',
                    schedule.preset === preset.value
                      ? 'border-accent bg-selected font-semibold text-accent'
                      : 'border-border bg-surface font-medium text-fg pointer-fine:hover:bg-surface-2',
                  )}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            {schedule.preset === 'custom' ? (
              <div className="grid grid-cols-2 gap-3.5">
                <FormField id={fieldId('start-date')} label="Fecha de inicio">
                  <input
                    id={fieldId('start-date')}
                    type="date"
                    value={schedule.startDate}
                    onChange={(event) => handleStartDate(event.target.value)}
                    onBlur={revalidateRange}
                    className={fieldClasses(false)}
                  />
                </FormField>
                <FormField id={fieldId('end-date')} label="Fecha de fin">
                  <input
                    id={fieldId('end-date')}
                    type="date"
                    value={schedule.endDate}
                    min={schedule.startDate}
                    onChange={(event) => applySchedule({ ...schedule, endDate: event.target.value })}
                    onBlur={revalidateRange}
                    className={fieldClasses(false)}
                  />
                </FormField>
              </div>
            ) : null}

            <div className="grid grid-cols-2 gap-3.5">
              <FormField id={fieldId('start-time')} label="Desde">
                <input
                  id={fieldId('start-time')}
                  type="time"
                  value={schedule.startTime}
                  onChange={(event) => applySchedule({ ...schedule, startTime: event.target.value, timesTouched: true })}
                  onBlur={revalidateRange}
                  className={fieldClasses(Boolean(rangeError))}
                  aria-invalid={rangeError ? true : undefined}
                  aria-describedby={rangeError ? fieldId('range-error') : undefined}
                />
              </FormField>
              <FormField id={fieldId('end-time')} label="Hasta">
                <input
                  id={fieldId('end-time')}
                  type="time"
                  value={schedule.endTime}
                  onChange={(event) => applySchedule({ ...schedule, endTime: event.target.value, timesTouched: true })}
                  onBlur={revalidateRange}
                  className={fieldClasses(Boolean(rangeError))}
                  aria-invalid={rangeError ? true : undefined}
                  aria-describedby={rangeError ? fieldId('range-error') : undefined}
                />
              </FormField>
            </div>
            {rangeError ? (
              <p id={fieldId('range-error')} className="text-xs text-danger">
                {rangeError}
              </p>
            ) : null}
          </fieldset>

          <div className="flex flex-col gap-1.5">
            <span className="text-[13px] font-semibold text-fg">¿Cuántas veces puede entrar?</span>
            <SegmentedControl
              aria-label="Cantidad de ingresos"
              className={FULL_WIDTH_SEGMENTS}
              options={USES_OPTIONS}
              value={schedule.usesMode}
              onChange={(usesMode) => applySchedule({ ...schedule, usesMode })}
            />
            {schedule.usesMode === 'many' ? (
              <FormField id={fieldId('uses')} label="Cantidad de ingresos" error={usesError} className="mt-1.5">
                <input
                  id={fieldId('uses')}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={1000}
                  value={schedule.usesCount}
                  onChange={(event) => applySchedule({ ...schedule, usesCount: event.target.value })}
                  onBlur={() => void trigger('maxUses')}
                  className={fieldClasses(Boolean(usesError))}
                  {...fieldA11y(fieldId('uses'), usesError)}
                />
              </FormField>
            ) : null}
          </div>

          {hostOptions.length > 1 ? (
            <FormField id={fieldId('host')} label="Anfitrión" error={hostError}>
              <select
                id={fieldId('host')}
                className={fieldClasses(Boolean(hostError))}
                {...fieldA11y(fieldId('host'), hostError)}
                {...register('hostId')}
              >
                {hostOptions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {formatUserOptionLabel(option)}
                    {option.id === user?.id ? ' (tú)' : ''}
                  </option>
                ))}
              </select>
            </FormField>
          ) : hostError ? (
            <p role="alert" className="text-xs text-danger">
              {hostError}
            </p>
          ) : null}

          <div className="flex flex-col gap-4">
            <button
              type="button"
              aria-expanded={isDetailsOpen}
              aria-controls={fieldId('details')}
              onClick={() => setDetailsOpen((open) => !open)}
              className="inline-flex min-h-11 items-center gap-2 self-start rounded-lg text-sm font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              {isDetailsOpen ? (
                <MinusIcon aria-hidden="true" className="size-[18px]" />
              ) : (
                <PlusIcon aria-hidden="true" className="size-[18px]" />
              )}
              {isDetailsOpen ? 'Ocultar RUT, teléfono y motivo' : 'Agregar RUT, teléfono o motivo'}
            </button>

            <div id={fieldId('details')} hidden={!isDetailsOpen} className="flex flex-col gap-5">
              <div className="grid gap-5 lg:grid-cols-2 lg:gap-3.5">
                <FormField id={fieldId('rut')} label="RUT o pasaporte" error={rutError}>
                  <input
                    id={fieldId('rut')}
                    type="text"
                    autoComplete="off"
                    placeholder="12.345.678-9"
                    className={fieldClasses(Boolean(rutError))}
                    {...fieldA11y(fieldId('rut'), rutError)}
                    {...register('visitorRut', {
                      onChange: (event: { target: { value: string } }) => {
                        const value = event.target.value
                        // Un RUT se formatea; un pasaporte solo se pasa a mayúsculas.
                        setValue('visitorRut', /^[\d.\-kK]+$/.test(value) ? formatRUT(value) : value.toUpperCase())
                      },
                    })}
                  />
                </FormField>

                <FormField id={fieldId('phone')} label="Teléfono" error={phoneError}>
                  <Controller
                    name="visitorPhone"
                    control={control}
                    render={({ field }) => (
                      <PhoneInput
                        id={fieldId('phone')}
                        value={field.value}
                        onChange={(value) => field.onChange(value ?? '')}
                        onBlur={field.onBlur}
                        defaultCountry="CL"
                        placeholder="+56 9 1234 5678"
                        international
                        withCountryCallingCode
                        countryCallingCodeEditable={false}
                        inputComponent={PhoneTextInput}
                        invalid={Boolean(phoneError)}
                        aria-invalid={phoneError ? true : undefined}
                        aria-describedby={phoneError ? `${fieldId('phone')}-error` : undefined}
                      />
                    )}
                  />
                </FormField>
              </div>

              <FormField id={fieldId('reason')} label="Motivo de la visita" error={reasonError}>
                <input
                  id={fieldId('reason')}
                  type="text"
                  placeholder="Cumpleaños, gasfíter, reunión…"
                  className={fieldClasses(Boolean(reasonError))}
                  {...fieldA11y(fieldId('reason'), reasonError)}
                  {...register('reason')}
                />
              </FormField>

              {isVehicular ? (
                <div className="flex flex-col gap-3">
                  <div className="grid gap-5 lg:grid-cols-3 lg:gap-3.5">
                    <FormField id={fieldId('brand')} label="Marca del vehículo">
                      <input
                        id={fieldId('brand')}
                        type="text"
                        placeholder="Toyota"
                        readOnly={isEditing}
                        aria-describedby={isEditing ? fieldId('vehicle-locked') : undefined}
                        className={clsx(fieldClasses(false), isEditing && VEHICLE_LOCKED_CLASS)}
                        {...register('vehicleBrand')}
                      />
                    </FormField>
                    <FormField id={fieldId('model')} label="Modelo">
                      <input
                        id={fieldId('model')}
                        type="text"
                        placeholder="Corolla"
                        readOnly={isEditing}
                        aria-describedby={isEditing ? fieldId('vehicle-locked') : undefined}
                        className={clsx(fieldClasses(false), isEditing && VEHICLE_LOCKED_CLASS)}
                        {...register('vehicleModel')}
                      />
                    </FormField>
                    <FormField id={fieldId('color')} label="Color">
                      <input
                        id={fieldId('color')}
                        type="text"
                        placeholder="Blanco"
                        readOnly={isEditing}
                        aria-describedby={isEditing ? fieldId('vehicle-locked') : undefined}
                        className={clsx(fieldClasses(false), isEditing && VEHICLE_LOCKED_CLASS)}
                        {...register('vehicleColor')}
                      />
                    </FormField>
                  </div>
                  {isEditing ? (
                    <p id={fieldId('vehicle-locked')} className="text-xs text-fg-muted">
                      La marca, el modelo y el color no se pueden cambiar al editar. Para corregirlos, crea una
                      visita nueva.
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        </div>

        <footer className="flex shrink-0 gap-3 border-t border-hairline px-4 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))] lg:justify-end lg:border-0 lg:px-7 lg:pt-4 lg:pb-7">
          <button type="button" onClick={onClose} className={`${SECONDARY_BUTTON} max-lg:hidden`}>
            Cancelar
          </button>
          <Button
            type="submit"
            color="brand"
            disabled={mutation.isPending}
            className={`${BRAND_BUTTON_FIT} max-lg:h-[50px] max-lg:w-full max-lg:text-[15px]!`}
          >
            {submitLabel}
          </Button>
        </footer>
      </div>

      {isDesktop ? (
        <aside className="flex w-[340px] shrink-0 flex-col justify-center gap-4 overflow-y-auto bg-bg p-7">
          <h2 className="text-xs font-semibold tracking-[0.06em] text-fg-muted">ASÍ QUEDA EL PASE</h2>
          <VisitPass
            size="list"
            name={previewName}
            status={preview.status}
            when={preview.when}
            how={preview.how}
            uses={preview.uses}
            usesLabel={preview.usesLabel}
            footer={
              <div className="flex items-center gap-3">
                <span
                  aria-hidden="true"
                  className="flex size-[52px] shrink-0 items-center justify-center rounded-lg bg-white text-[#06223b]"
                >
                  <QrCodeIcon className="size-8" />
                </span>
                <span className={`text-[13px] ${PASS_MUTED_TEXT_CLASS}`}>
                  {isEditing ? 'El código no cambia al guardar.' : 'El código se genera al crear la visita.'}
                </span>
              </div>
            }
          />
          {isVehicular ? (
            <p className="flex gap-2.5 rounded-xl bg-surface-2 p-3 text-[13px] leading-[1.45] text-fg-muted">
              <TruckIcon aria-hidden="true" className="mt-px size-[18px] shrink-0" />
              Si la cámara lee la patente, el portón se abre solo. El código queda como respaldo.
            </p>
          ) : null}
        </aside>
      ) : null}
    </form>
  )
}
