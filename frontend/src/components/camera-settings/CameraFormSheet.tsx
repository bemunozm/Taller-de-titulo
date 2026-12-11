import { zodResolver } from '@hookform/resolvers/zod'
import { CheckCircleIcon, EyeIcon, EyeSlashIcon, InformationCircleIcon, XCircleIcon } from '@heroicons/react/24/outline'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { useCallback, useEffect, useId, useMemo, useState } from 'react'
import { useForm } from 'react-hook-form'
import { toast } from 'react-toastify'
import { createCamera, getCameraHasSource, getCameraSourceUrl, updateCamera } from '@/api/CameraAPI'
import { listRoles } from '@/api/RoleAPI'
import { CondominiumSelect } from '@/components/condominiums/CondominiumSelect'
import { CameraPlayer, type CameraPlayerStatus } from '@/components/CameraPlayer'
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '@/components/traceability/traceButtons'
import { BottomSheet, BottomSheetBody, BottomSheetFooter, BottomSheetHeader } from '@/components/ui/BottomSheet'
import { Button } from '@/components/ui/Button'
import { FormField } from '@/components/visits/VisitFormFields'
import { BRAND_BUTTON_FIT } from '@/components/visits/visitButtonStyles'
import { fieldA11y, fieldClasses } from '@/components/visits/visitFieldUtils'
import {
  SOURCE_MASK,
  SOURCE_MASK_CHAR,
  buildCameraFormSchema,
  isCameraFormDirty,
  routeServerError,
  toCameraFormValues,
  toCreatePayload,
  toEditPayload,
  type CameraFormMode,
  type CameraFormValues,
} from '@/helpers/cameraForm'
import { getCameraMount } from '@/helpers/cameras'
import { getApiErrorStatus } from '@/helpers/httpErrors'
import { useCameraPermissions } from '@/hooks/useCameraPermissions'
import { useCondominiumScope } from '@/hooks/useCondominiumScope'
import { CAMERAS_KEY } from '@/hooks/useCamerasStatus'
import type { Camera, Role } from '@/types/index'
import { ConfirmOverlay } from './sheets/SheetLayout'
import { useSheetExit, type SheetExit } from './sheets/useSheetExit'

export type CameraFormTarget = { mode: 'create' } | { mode: 'edit'; camera: Camera }

interface CameraFormSheetProps {
  /**
   * Qué abrir; `null` cierra. Debe tener identidad estable mientras esté abierto (un estado o un
   * `useMemo`): al cambiar, el formulario se reinicia.
   */
  target: CameraFormTarget | null
  onClose: () => void
  /** Se guardaron los cambios de una cámara. */
  onSaved: (camera: Camera) => void
  /** La cámara nueva quedó agregada y la persona terminó con la comprobación del video. */
  onFinishCreate: (camera: Camera) => void
  /** "Corregir la dirección": pasa a editar la cámara recién agregada. */
  onFixSource: (camera: Camera) => void
}

/** Tiempo que se espera a que llegue video tras agregar una cámara. */
export const VIDEO_CHECK_TIMEOUT_MS = 15_000

const TITLES: Record<CameraFormMode, string> = { create: 'Agregar cámara', edit: 'Editar cámara' }
const SOURCE_PLACEHOLDER = 'rtsp://usuario:clave@192.168.1.20:554/canal1'
const SOURCE_CREATE_HINT = 'Es la dirección que entrega el grabador o la cámara. Empieza con rtsp://'
const SOURCE_KEEP_HINT = 'Guardada y oculta. Escribe una dirección para reemplazarla.'
const SOURCE_SHOWN_HINT = 'Esta es la dirección guardada. Edítala para reemplazarla.'
const SOURCE_EMPTIED_HINT = 'El campo está vacío: se conservará la dirección actual. Una cámara no puede quedar sin dirección.'
const SOURCE_EMPTIED_TOAST = 'La dirección quedó vacía: se conserva la actual.'

/**
 * Agregar o editar una cámara. Celular: hoja inferior con los botones fijos abajo. PC: diálogo. Tras agregar
 * con éxito, la misma hoja pasa a "Comprobando el video".
 */
export function CameraFormSheet({ target, onClose, onSaved, onFinishCreate, onFixSource }: CameraFormSheetProps) {
  // El último destino se conserva mientras la hoja se cierra; cada apertura monta un formulario nuevo.
  const [shown, setShown] = useState<{ target: CameraFormTarget; key: number } | null>(null)
  if (target && target !== shown?.target) {
    setShown({ target, key: (shown?.key ?? 0) + 1 })
  }

  const exit = useSheetExit(target !== null, onClose)

  return (
    <BottomSheet
      open={target !== null}
      onClose={onClose}
      dismissible={!exit.guard.busy}
      onCloseAttempt={exit.guard.dirty ? exit.attemptClose : undefined}
      size="lg"
      desktopSurface="surface"
      spacious
    >
      {shown ? (
        <FormBody
          key={shown.key}
          target={shown.target}
          exit={exit}
          onSaved={onSaved}
          onFinishCreate={onFinishCreate}
          onFixSource={onFixSource}
        />
      ) : null}
    </BottomSheet>
  )
}

interface FormBodyProps {
  target: CameraFormTarget
  exit: SheetExit
  onSaved: (camera: Camera) => void
  onFinishCreate: (camera: Camera) => void
  onFixSource: (camera: Camera) => void
}

function FormBody({ target, exit, onSaved, onFinishCreate, onFixSource }: FormBodyProps) {
  const [created, setCreated] = useState<Camera | null>(null)
  const { setGuard } = exit

  useEffect(() => {
    if (created) setGuard({ dirty: false, busy: false })
  }, [created, setGuard])

  if (created) {
    return (
      <VideoCheckStep
        camera={created}
        onDone={() => onFinishCreate(created)}
        onFix={() => onFixSource(created)}
      />
    )
  }

  return <CameraFormFields target={target} exit={exit} onCreated={setCreated} onSaved={onSaved} />
}

// ---------------------------------------------------------------------------------------------
// Formulario
// ---------------------------------------------------------------------------------------------

interface FieldsProps {
  target: CameraFormTarget
  exit: SheetExit
  onCreated: (camera: Camera) => void
  onSaved: (camera: Camera) => void
}

function CameraFormFields({ target, exit, onCreated, onSaved }: FieldsProps) {
  const idPrefix = useId()
  const fieldId = (name: string) => `${idPrefix}-${name}`
  const queryClient = useQueryClient()
  const mode = target.mode
  const isEdit = target.mode === 'edit'
  const editedCamera = target.mode === 'edit' ? target.camera : null
  const { chooseCondominium } = useCondominiumScope(isEdit)
  const { canUpdate } = useCameraPermissions()
  const { setGuard } = exit

  const initial = useMemo(() => toCameraFormValues(editedCamera), [editedCamera])
  const schema = useMemo(() => buildCameraFormSchema({ mode, requireCondominium: chooseCondominium }), [mode, chooseCondominium])
  const {
    register,
    handleSubmit,
    watch,
    setValue,
    setError,
    clearErrors,
    formState: { errors },
  } = useForm<CameraFormValues>({ resolver: zodResolver(schema), defaultValues: initial })
  register('roleIds')

  const values = watch()
  const [formError, setFormError] = useState<string | null>(null)

  // --- Dirección de video (con máscara al editar) ---
  const [loadingSource, setLoadingSource] = useState(false)
  // La dirección original, traída del servidor al revelar (para saber si la persona la cambió).
  const [originalSource, setOriginalSource] = useState<string | null>(null)
  const [sourceVisible, setSourceVisible] = useState(false)
  // La persona escribió en el campo: lo tecleado manda sobre la máscara y la dirección revelada.
  const [sourceTouched, setSourceTouched] = useState(false)
  // La persona pulsó "Ocultar": la dirección se enmascara siempre, también si la editó (el valor se conserva).
  const [sourceHidden, setSourceHidden] = useState(false)

  const hasSourceQuery = useQuery({
    queryKey: ['camera-has-source', editedCamera?.id],
    queryFn: () => getCameraHasSource(editedCamera?.id ?? ''),
    enabled: isEdit,
    retry: false,
    gcTime: 0,
  })
  const hasSource = isEdit && hasSourceQuery.data?.hasSource === true
  // Revelar la dirección (una credencial) exige cameras.update.
  const canReveal = isEdit && canUpdate

  const currentSource = values.sourceUrl ?? ''
  const sourceEdited = sourceTouched && (originalSource === null || currentSource !== originalSource)
  const sourceEmptied = sourceEdited && currentSource.trim() === ''
  const showSourceMask = isEdit && hasSource && !sourceVisible && (!sourceEdited || sourceHidden)

  const handleReveal = async () => {
    if (!editedCamera) return
    // Ocultar: vuelve la máscara (si no se editó) sin perder lo que haya en el formulario.
    if (sourceVisible) {
      setSourceVisible(false)
      setSourceHidden(true)
      return
    }
    // Ya revelada antes: no se pide de nuevo ni se pisa lo editado.
    if (originalSource !== null) {
      setSourceVisible(true)
      setSourceHidden(false)
      return
    }
    setLoadingSource(true)
    try {
      const response = await getCameraSourceUrl(editedCamera.id)
      if (response && typeof response.sourceUrl === 'string' && response.sourceUrl) {
        setOriginalSource(response.sourceUrl)
        setSourceVisible(true)
        setSourceHidden(false)
        // Si la persona ya escribió una dirección nueva mientras cargaba, no se la pisa.
        if (!sourceTouched) setValue('sourceUrl', response.sourceUrl)
      } else {
        toast.info('Esta cámara no tiene una dirección guardada.')
      }
    } catch (error) {
      toast.error(error instanceof Error && error.message ? error.message : 'No pudimos obtener la dirección de video.')
    } finally {
      setLoadingSource(false)
    }
  }

  // --- Roles ---
  const rolesQuery = useQuery<Role[], Error>({ queryKey: ['roles'], queryFn: () => listRoles() })
  const roleOptions = useMemo(() => {
    const known = rolesQuery.data ?? []
    const knownIds = new Set(known.map((role) => role.id))
    // Un rol de la cámara que la lista no trae (sin `roles.read`) igual se ve y se puede quitar.
    const extra = (editedCamera?.roles ?? []).filter((role) => !knownIds.has(role.id))
    return [...known, ...extra]
  }, [rolesQuery.data, editedCamera])

  const toggleRole = (id: string) => {
    const chosen = new Set(values.roleIds)
    if (chosen.has(id)) chosen.delete(id)
    else chosen.add(id)
    setValue('roleIds', [...chosen], { shouldDirty: true, shouldValidate: errors.roleIds !== undefined })
  }

  // --- Guardado ---
  const mutation = useMutation<{ camera: Camera; mode: CameraFormMode }, Error, CameraFormValues>({
    mutationFn: async (formValues) => {
      if (editedCamera) {
        const payload = toEditPayload(formValues, { revealedSource: originalSource })
        return { camera: await updateCamera(editedCamera.id, payload), mode: 'edit' }
      }
      return { camera: await createCamera(toCreatePayload(formValues, chooseCondominium)), mode: 'create' }
    },
    onSuccess: ({ camera, mode: savedMode }) => {
      void queryClient.invalidateQueries({ queryKey: CAMERAS_KEY })
      if (savedMode === 'create') {
        onCreated(camera)
      } else {
        toast.success('Cambios guardados.')
        onSaved(camera)
      }
    },
    onError: (error) => {
      const field = routeServerError(error.message, getApiErrorStatus(error))
      if (field) setError(field, { type: 'server', message: error.message })
      else setFormError(error.message || 'No pudimos guardar la cámara. Inténtalo de nuevo.')
    },
  })

  const onValid = (formValues: CameraFormValues) => {
    if (mutation.isPending) return
    setFormError(null)
    if (isEdit && sourceTouched && formValues.sourceUrl.trim() === '' && hasSource) toast.warning(SOURCE_EMPTIED_TOAST)
    mutation.mutate(formValues)
  }

  const dirty = isCameraFormDirty(values, initial, sourceEdited)
  useEffect(() => setGuard({ dirty, busy: mutation.isPending }), [dirty, mutation.isPending, setGuard])

  const sourceError = errors.sourceUrl?.message
  const nameError = errors.name?.message
  const roleError = errors.roleIds?.message
  const submitLabel = mutation.isPending ? (isEdit ? 'Guardando…' : 'Agregando…') : isEdit ? 'Guardar cambios' : 'Agregar cámara'

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <form onSubmit={handleSubmit(onValid)} noValidate aria-label={TITLES[mode]} className="flex min-h-0 min-w-0 flex-1 flex-col">
        <BottomSheetHeader title={TITLES[mode]} />

        <BottomSheetBody className="flex flex-col gap-5 pt-1">
          {chooseCondominium ? (
            <CondominiumSelect
              {...register('organizationId')}
              label="Condominio"
              errorMessage={errors.organizationId?.message}
              description="La cámara queda registrada en este condominio."
            />
          ) : null}

          <FormField id={fieldId('name')} label="Nombre" error={nameError}>
            <input
              id={fieldId('name')}
              type="text"
              autoComplete="off"
              autoFocus={!isEdit}
              placeholder="Portón principal"
              className={fieldClasses(Boolean(nameError))}
              {...fieldA11y(fieldId('name'), nameError)}
              {...register('name', { onChange: () => clearErrors('name') })}
            />
          </FormField>

          <FormField id={fieldId('location')} label="Lugar" error={errors.location?.message}>
            <input
              id={fieldId('location')}
              type="text"
              autoComplete="off"
              placeholder="Dónde está instalada"
              className={fieldClasses(Boolean(errors.location))}
              {...register('location')}
            />
          </FormField>

          <FormField
            id={fieldId('source')}
            label="Dirección de video"
            error={sourceError}
            hint={isEdit ? undefined : SOURCE_CREATE_HINT}
          >
            <div className="relative">
              <input
                id={fieldId('source')}
                type="text"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                placeholder={SOURCE_PLACEHOLDER}
                value={showSourceMask ? SOURCE_MASK : currentSource}
                onChange={(event) => {
                  // Escribir sobre la máscara la reemplaza: se descartan sus puntos.
                  const typed = showSourceMask ? event.target.value.split(SOURCE_MASK_CHAR).join('') : event.target.value
                  setSourceTouched(true)
                  setSourceHidden(false)
                  setValue('sourceUrl', typed, { shouldDirty: true, shouldValidate: errors.sourceUrl !== undefined })
                }}
                className={clsx(fieldClasses(Boolean(sourceError)), 'font-mono text-[13px]!', canReveal && 'pr-12')}
                {...fieldA11y(fieldId('source'), sourceError)}
              />
              {canReveal ? (
                <button
                  type="button"
                  onClick={() => void handleReveal()}
                  disabled={loadingSource}
                  aria-label={loadingSource ? 'Cargando la dirección' : sourceVisible ? 'Ocultar la dirección' : 'Mostrar la dirección'}
                  className="absolute inset-y-0 right-0 flex w-12 items-center justify-center rounded-r-xl text-fg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent disabled:opacity-50 pointer-fine:hover:text-fg"
                >
                  {sourceVisible ? <EyeSlashIcon aria-hidden="true" className="size-5" /> : <EyeIcon aria-hidden="true" className="size-5" />}
                </button>
              ) : null}
            </div>
            {isEdit && hasSource ? (
              <p id={fieldId('source-help')} role="status" className={clsx('text-xs', sourceEmptied ? 'text-warning' : 'text-fg-muted')}>
                {sourceEmptied ? SOURCE_EMPTIED_HINT : sourceVisible ? SOURCE_SHOWN_HINT : SOURCE_KEEP_HINT}
              </p>
            ) : null}
          </FormField>

          <RoleChips
            options={roleOptions}
            selected={values.roleIds}
            onToggle={toggleRole}
            error={roleError}
            loading={rolesQuery.isLoading}
            failed={rolesQuery.isError && roleOptions.length === 0}
            onRetry={() => void rolesQuery.refetch()}
          />

          {isEdit ? null : (
            <p className="flex items-start gap-2.5 rounded-[14px] bg-surface-2 p-3.5 text-sm text-fg-muted">
              <InformationCircleIcon aria-hidden="true" className="mt-px size-[18px] shrink-0" />
              Se agrega como solo video. Después eliges si lee patentes, da alertas o cuenta personas.
            </p>
          )}

          {formError ? (
            <p role="alert" className="rounded-xl bg-danger/10 px-3.5 py-3 text-[13px] leading-snug font-medium text-danger">
              {formError}
            </p>
          ) : null}
        </BottomSheetBody>

        <BottomSheetFooter>
          <div className="flex gap-2.5 lg:justify-end">
            <button type="button" className={clsx(SECONDARY_BUTTON, 'flex-1 lg:flex-none')} disabled={mutation.isPending} onClick={exit.attemptClose}>
              Cancelar
            </button>
            <Button type="submit" color="brand" disabled={mutation.isPending} className={clsx(BRAND_BUTTON_FIT, 'flex-[1.4] lg:flex-none')}>
              {submitLabel}
            </Button>
          </div>
        </BottomSheetFooter>
      </form>

      {exit.confirming ? (
        <ConfirmOverlay
          title="¿Salir sin guardar?"
          description={isEdit ? 'Hay cambios sin guardar. Si sales, se pierden.' : 'La cámara todavía no se agregó. Si sales, se pierde lo que escribiste.'}
          confirmLabel="Salir sin guardar"
          cancelLabel="Seguir editando"
          onConfirm={exit.leave}
          onCancel={exit.keepEditing}
        />
      ) : null}
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// Roles: chips seleccionables
// ---------------------------------------------------------------------------------------------

interface RoleChipsProps {
  options: ReadonlyArray<Role>
  selected: ReadonlyArray<string>
  onToggle: (id: string) => void
  error?: string
  loading: boolean
  failed: boolean
  onRetry: () => void
}

function RoleChips({ options, selected, onToggle, error, loading, failed, onRetry }: RoleChipsProps) {
  const errorId = useId()
  return (
    <fieldset aria-describedby={error ? errorId : undefined} className="flex min-w-0 flex-col gap-2">
      <legend className="mb-1 text-[13px] font-semibold text-fg">¿Quién puede verla?</legend>
      {loading ? (
        <p className="text-sm text-fg-muted">Cargando roles…</p>
      ) : failed ? (
        <p role="alert" className="flex flex-wrap items-center gap-x-3 text-sm text-fg-muted">
          No pudimos cargar los roles.
          <button type="button" onClick={onRetry} className="min-h-11 rounded-lg font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
            Reintentar
          </button>
        </p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {options.map((role) => {
            const isSelected = selected.includes(role.id)
            return (
              <button
                key={role.id}
                type="button"
                aria-pressed={isSelected}
                onClick={() => onToggle(role.id)}
                className={clsx(
                  'min-h-11 rounded-full border px-3.5 text-sm whitespace-nowrap transition-[background-color,border-color,color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] lg:min-h-10',
                  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none motion-reduce:active:scale-100',
                  isSelected
                    ? 'border-accent bg-selected font-semibold text-accent'
                    : 'border-border bg-surface font-medium text-fg pointer-fine:hover:bg-surface-2',
                )}
              >
                {role.name}
              </button>
            )
          })}
        </div>
      )}
      {error ? (
        <p id={errorId} className="text-xs text-danger">
          {error}
        </p>
      ) : (
        <p className="text-xs text-fg-muted">Elige al menos un rol. Una cámara sin roles no la ve nadie.</p>
      )}
    </fieldset>
  )
}

// ---------------------------------------------------------------------------------------------
// Paso "Comprobando el video"
// ---------------------------------------------------------------------------------------------

type VideoCheckResult = 'checking' | 'ok' | 'failed'

interface VideoCheckStepProps {
  camera: Camera
  onDone: () => void
  onFix: () => void
}

function VideoCheckStep({ camera, onDone, onFix }: VideoCheckStepProps) {
  const [result, setResult] = useState<VideoCheckResult>('checking')

  const handleStatus = useCallback((status: CameraPlayerStatus) => {
    if (status === 'live') setResult('ok')
    else if (status === 'failed' || status === 'unavailable') setResult((current) => (current === 'checking' ? 'failed' : current))
  }, [])

  useEffect(() => {
    if (result !== 'checking') return
    const timer = window.setTimeout(() => setResult((current) => (current === 'checking' ? 'failed' : current)), VIDEO_CHECK_TIMEOUT_MS)
    return () => window.clearTimeout(timer)
  }, [result])

  return (
    <>
      <BottomSheetHeader title="Comprobando el video" description={camera.name} />
      <BottomSheetBody className="flex flex-col gap-4 pt-1">
        <div className="relative aspect-video w-full overflow-hidden rounded-[14px] bg-black">
          <CameraPlayer
            cameraId={getCameraMount(camera)}
            name={camera.name}
            variant="minimal"
            quality="main"
            objectFit="contain"
            onStatusChange={handleStatus}
            className="size-full"
          />
        </div>

        <div aria-live="polite" className="flex flex-col gap-1.5">
          {result === 'checking' ? (
            <p className="text-sm font-semibold text-fg">Buscando la imagen… Puede tardar hasta 15 segundos.</p>
          ) : result === 'ok' ? (
            <p className="flex items-center gap-2 text-sm font-semibold text-success">
              <CheckCircleIcon aria-hidden="true" className="size-5 shrink-0" />
              Llega video
            </p>
          ) : (
            <p className="flex items-start gap-2 text-sm font-semibold text-danger">
              <XCircleIcon aria-hidden="true" className="mt-px size-5 shrink-0" />
              No llegó video. Revisa la dirección, el usuario y la clave.
            </p>
          )}
          <p className="text-sm text-fg-muted">
            {result === 'failed'
              ? 'La cámara ya quedó agregada. Puedes corregir la dirección o dejarla así y revisarla después.'
              : 'La cámara ya quedó agregada.'}
          </p>
        </div>
      </BottomSheetBody>
      <BottomSheetFooter>
        <div className="flex gap-2.5 lg:justify-end">
          {result === 'failed' ? (
            <>
              <button type="button" className={clsx(SECONDARY_BUTTON, 'flex-1 lg:flex-none')} onClick={onDone}>
                Dejarla así
              </button>
              <button type="button" className={clsx(PRIMARY_BUTTON, 'flex-1 lg:flex-none')} onClick={onFix}>
                Corregir la dirección
              </button>
            </>
          ) : result === 'ok' ? (
            <button type="button" className={clsx(PRIMARY_BUTTON, 'flex-1 lg:flex-none')} onClick={onDone}>
              Listo
            </button>
          ) : (
            <button type="button" className={clsx(SECONDARY_BUTTON, 'flex-1 lg:flex-none')} onClick={onDone}>
              Dejarla así
            </button>
          )}
        </div>
      </BottomSheetFooter>
    </>
  )
}
