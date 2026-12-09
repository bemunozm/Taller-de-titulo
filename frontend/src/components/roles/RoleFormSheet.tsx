import { zodResolver } from '@hookform/resolvers/zod'
import { ArrowPathIcon, ExclamationCircleIcon } from '@heroicons/react/24/outline'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { useId, useMemo, useRef, useState, type MutableRefObject } from 'react'
import { useForm } from 'react-hook-form'
import { toast } from 'react-toastify'
import { createRole, updateRole } from '@/api/RoleAPI'
import { useSheetExit, type SheetExit } from '@/components/camera-settings/sheets/useSheetExit'
import { UnsavedChangesOverlay, useReportDirty } from '@/components/household/UnsavedChangesGuard'
import { BottomSheet, BottomSheetBody, BottomSheetFooter, BottomSheetHeader } from '@/components/ui/BottomSheet'
import { Button } from '@/components/ui/Button'
import { FormField } from '@/components/visits/VisitFormFields'
import { BRAND_BUTTON_FIT, SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import { fieldA11y, fieldClasses } from '@/components/visits/visitFieldUtils'
import { ApiError } from '@/helpers/httpErrors'
import { groupPermissions, type PermissionAreaId } from '@/helpers/permissionCatalog'
import {
  baseRoleToFormValues,
  DUPLICATE_NAME_MESSAGE,
  emptyRoleForm,
  isDuplicateNameError,
  offerableIdsOf,
  ROLE_LIMITS,
  roleFormSchema,
  roleToFormValues,
  sortIds,
  toRolePayload,
  type RoleFormValues,
} from '@/helpers/roleForm'
import { invalidateRoles, upsertActiveRole, useAvailablePermissions } from '@/hooks/useRoles'
import { useIsDesktop } from '@/hooks/useMediaQuery'
import type { RoleView } from '@/types/roles'
import { PermissionPicker } from './PermissionPicker'

export type RoleFormMode = 'create' | 'edit'
export type RoleFormTarget = { mode: 'create'; base?: RoleView } | { mode: 'edit'; role: RoleView }

interface RoleFormSheetProps {
  /**
   * Qué abrir; `null` cierra. Debe tener identidad estable mientras esté abierto (un estado o un `useMemo`):
   * al cambiar, el formulario se reinicia.
   */
  target: RoleFormTarget | null
  /** Roles activos: las opciones de "Partir de". */
  roles: ReadonlyArray<RoleView>
  onClose: () => void
  /** Se llama con el rol ya guardado. El formulario no se cierra solo: lo decide quien lo abre. */
  onSaved: (role: RoleView, mode: RoleFormMode) => void
}

const TITLES: Record<RoleFormMode, string> = { create: 'Nuevo rol', edit: 'Editar rol' }
const NO_PERMISSIONS_MESSAGE = 'No pudimos cargar los permisos'

/** Crear, duplicar o editar un rol, con sus permisos, en una sola hoja y una sola llamada. */
export function RoleFormSheet({ target, roles, onClose, onSaved }: RoleFormSheetProps) {
  // El último destino se conserva mientras la hoja se cierra; cada apertura monta un formulario nuevo.
  const [shown, setShown] = useState<{ target: RoleFormTarget; key: number } | null>(null)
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
      size="xl"
      desktopSurface="surface"
      spacious
      mobileLayout="fullscreen"
    >
      {shown ? (
        <RoleFormBody
          key={shown.key}
          target={shown.target}
          roles={roles}
          exit={exit}
          savingRef={savingRef}
          onSavingChange={setSaving}
          onSaved={onSaved}
        />
      ) : null}
    </BottomSheet>
  )
}

interface RoleFormBodyProps {
  target: RoleFormTarget
  roles: ReadonlyArray<RoleView>
  exit: SheetExit
  savingRef: MutableRefObject<boolean>
  onSavingChange: (saving: boolean) => void
  onSaved: (role: RoleView, mode: RoleFormMode) => void
}

function initialValues(target: RoleFormTarget): RoleFormValues {
  if (target.mode === 'edit') return roleToFormValues(target.role)
  return target.base ? baseRoleToFormValues(target.base) : emptyRoleForm()
}

function RoleFormBody({ target, roles, exit, savingRef, onSavingChange, onSaved }: RoleFormBodyProps) {
  const idPrefix = useId()
  const fieldId = (name: string) => `${idPrefix}-${name}`
  const queryClient = useQueryClient()
  const isDesktop = useIsDesktop()
  const mode = target.mode
  const isEditing = mode === 'edit'
  const editedRole = target.mode === 'edit' ? target.role : undefined
  const [formError, setFormError] = useState<ApiError | null>(null)

  const defaults = useMemo(() => initialValues(target), [target])
  const {
    register,
    handleSubmit,
    watch,
    setValue,
    setError,
    formState: { errors, isDirty },
  } = useForm<RoleFormValues>({ resolver: zodResolver(roleFormSchema), defaultValues: defaults })

  const permissionIds = watch('permissionIds')
  const selected = useMemo(() => new Set(permissionIds), [permissionIds])
  const available = useAvailablePermissions(true)
  const groups = useMemo(() => (available.permissions ? groupPermissions(available.permissions, { offerableOnly: true }) : []), [available.permissions])

  const mutation = useMutation({
    mutationFn: (values: RoleFormValues) =>
      editedRole
        ? updateRole(editedRole.id, toRolePayload(values, defaults))
        : createRole(toRolePayload(values, null)),
    onSuccess: (role) => {
      upsertActiveRole(queryClient, role)
      exit.setGuard({ dirty: false, busy: false })
      toast.success(isEditing ? 'Rol guardado. Los cambios valen en todos los condominios.' : 'Rol creado. Existe en todos los condominios.')
      onSaved(role, mode)
    },
    onError: (error) => {
      if (isDuplicateNameError(error)) {
        setError('name', { type: 'server', message: DUPLICATE_NAME_MESSAGE })
        return
      }
      setFormError(error instanceof ApiError ? error : new ApiError(error.message, null))
    },
    // También tras un error: un 404 significa que la lista quedó vieja.
    onSettled: () => {
      savingRef.current = false
      onSavingChange(false)
      return invalidateRoles(queryClient)
    },
  })

  const onValid = (values: RoleFormValues) => {
    // La ref responde al instante; `isPending` llega con el siguiente render, tarde para un doble toque.
    if (savingRef.current || mutation.isPending) return
    setFormError(null)
    savingRef.current = true
    onSavingChange(true)
    mutation.mutate(values)
  }

  const handleCancel = () => {
    if (!savingRef.current) exit.attemptClose()
  }
  useReportDirty(exit, isDirty)

  const setSelection = (next: Set<string>) => setValue('permissionIds', sortIds(Array.from(next)), { shouldDirty: true })

  const handleToggle = (id: string, checked: boolean) => {
    const next = new Set(selected)
    if (checked) next.add(id)
    else next.delete(id)
    setSelection(next)
  }

  const handleToggleArea = (areaId: PermissionAreaId, checked: boolean) => {
    const group = groups.find((entry) => entry.area.id === areaId)
    if (!group) return
    const next = new Set(selected)
    for (const item of group.items) {
      if (checked) next.add(item.id)
      else next.delete(item.id)
    }
    setSelection(next)
  }

  const handleBaseChange = (baseId: string) => {
    const base = roles.find((role) => role.id === baseId)
    setValue('baseRoleId', baseId, { shouldDirty: true })
    setValue('permissionIds', base ? offerableIdsOf(base) : [], { shouldDirty: true })
  }

  const count = permissionIds.length
  const countLabel = count === 1 ? '1 permiso elegido' : `${count} permisos elegidos`
  // Crear sin ver los permisos dejaría un rol vacío sin que se note; editar solo el nombre sí se puede.
  const canSubmit = !mutation.isPending && (isEditing || available.permissions !== undefined)

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <form onSubmit={handleSubmit(onValid)} noValidate aria-label={TITLES[mode]} className="flex min-h-0 min-w-0 flex-1 flex-col">
        <BottomSheetHeader title={TITLES[mode]} />

        <BottomSheetBody className="flex flex-col gap-5 pt-1">
          <div className="grid gap-x-4 gap-y-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]">
            <FormField id={fieldId('name')} label="Nombre" error={errors.name?.message}>
              <input
                id={fieldId('name')}
                type="text"
                autoComplete="off"
                maxLength={ROLE_LIMITS.name + 20}
                className={fieldClasses(Boolean(errors.name))}
                {...fieldA11y(fieldId('name'), errors.name?.message)}
                {...register('name')}
              />
            </FormField>
            <FormField id={fieldId('description')} label="Descripción" error={errors.description?.message}>
              <input
                id={fieldId('description')}
                type="text"
                autoComplete="off"
                maxLength={ROLE_LIMITS.description + 40}
                placeholder="Para qué sirve este rol"
                className={fieldClasses(Boolean(errors.description))}
                {...fieldA11y(fieldId('description'), errors.description?.message)}
                {...register('description')}
              />
            </FormField>
          </div>

          {!isEditing ? (
            <FormField
              id={fieldId('base')}
              label="Partir de"
              hint="Parte con los mismos permisos y los cambias a gusto. Solo al crear un rol."
            >
              <select
                id={fieldId('base')}
                value={watch('baseRoleId')}
                onChange={(event) => handleBaseChange(event.target.value)}
                className={clsx(fieldClasses(false), 'lg:max-w-sm')}
              >
                <option value="">En blanco</option>
                {roles.map((role) => (
                  <option key={role.id} value={role.id}>
                    {role.name}
                  </option>
                ))}
              </select>
            </FormField>
          ) : null}

          {available.isLoading ? (
            <div role="status" aria-busy="true" className="flex h-[260px] flex-col gap-3 rounded-2xl border border-hairline bg-bg p-4 motion-safe:animate-pulse">
              <span className="sr-only">Cargando los permisos</span>
              {[0, 1, 2, 3, 4].map((slot) => (
                <span key={slot} aria-hidden="true" className="h-4 rounded bg-surface-2" style={{ width: `${70 - slot * 8}%` }} />
              ))}
            </div>
          ) : available.isError || groups.length === 0 ? (
            <div role="alert" className="flex flex-col items-center gap-2.5 rounded-2xl border border-dashed border-border p-6 text-center">
              <ExclamationCircleIcon aria-hidden="true" className="size-8 text-danger" />
              <h3 className="text-base font-semibold text-fg">{NO_PERMISSIONS_MESSAGE}</h3>
              <p className="text-sm text-fg-muted">Revisa tu conexión e inténtalo de nuevo.</p>
              <button type="button" className={SECONDARY_BUTTON} onClick={available.refetch}>
                <ArrowPathIcon aria-hidden="true" className="size-[18px]" />
                Reintentar
              </button>
            </div>
          ) : (
            <PermissionPicker groups={groups} selected={selected} onToggle={handleToggle} onToggleArea={handleToggleArea} isDesktop={isDesktop} />
          )}
        </BottomSheetBody>

        <BottomSheetFooter className="lg:border-t lg:border-hairline lg:pt-4 lg:pb-5">
          {formError ? (
            <div role="alert" className="mb-3 flex items-start gap-3 rounded-2xl bg-danger/10 p-3.5">
              <ExclamationCircleIcon aria-hidden="true" className="mt-px size-5 shrink-0 text-danger" />
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <p className="text-[15px] font-semibold text-fg">No pudimos guardar el rol</p>
                <p className="text-sm leading-snug text-fg-muted">
                  Tus cambios siguen en el formulario. {formError.status !== null ? `${formError.message} ` : ''}{formError.status === 403 ? '' : 'Inténtalo de nuevo.'}
                </p>
              </div>
            </div>
          ) : null}
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
              <span className="font-semibold text-fg tabular-nums" aria-live="polite">
                {countLabel}
              </span>
              {isDirty ? (
                <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-warning">
                  <span aria-hidden="true" className="size-2 rounded-full bg-warning" />
                  Cambios sin guardar
                </span>
              ) : null}
            </p>
            <div className="flex gap-2.5 lg:justify-end">
              <button type="button" className={clsx(SECONDARY_BUTTON, 'flex-1 lg:flex-none')} onClick={handleCancel}>
                Cancelar
              </button>
              <Button type="submit" color="brand" disabled={!canSubmit} className={clsx(BRAND_BUTTON_FIT, 'flex-[1.4] lg:flex-none')}>
                {mutation.isPending ? 'Guardando…' : isEditing ? 'Guardar cambios' : 'Crear rol'}
              </Button>
            </div>
          </div>
        </BottomSheetFooter>
      </form>
      <UnsavedChangesOverlay
        exit={exit}
        description={
          isEditing ? `Hay cambios sin guardar en ${editedRole?.name ?? 'el rol'}. Si sales ahora, se pierden.` : 'El rol todavía no se creó. Si sales, se pierde lo que elegiste.'
        }
      />
    </div>
  )
}
