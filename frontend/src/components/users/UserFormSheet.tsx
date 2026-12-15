import { zodResolver } from '@hookform/resolvers/zod'
import { CheckIcon, EnvelopeIcon, LockClosedIcon } from '@heroicons/react/24/outline'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { useEffect, useId, useRef, useState, type MutableRefObject, type ReactNode } from 'react'
import { useForm } from 'react-hook-form'
import { toast } from 'react-toastify'
import { createUser, getFamilyOptions, getUsers, resendActivation, updateUser } from '@/api/UserAPI'
import { useSheetExit, type SheetExit } from '@/components/camera-settings/sheets/useSheetExit'
import { UnsavedChangesOverlay, useReportDirty } from '@/components/household/UnsavedChangesGuard'
import { BottomSheet, BottomSheetBody, BottomSheetFooter, BottomSheetHeader } from '@/components/ui/BottomSheet'
import { Button } from '@/components/ui/Button'
import { FieldError } from '@/components/visits/VisitFormFields'
import { BRAND_BUTTON_FIT, SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import { fieldA11y, fieldClasses, fieldErrorId } from '@/components/visits/visitFieldUtils'
import { formatRUT } from '@/helpers/index'
import { getApiErrorStatus } from '@/helpers/httpErrors'
import { getAssignableRoles, includesSuperAdminRole, isResidentRoleSelection } from '@/helpers/roles'
import { type DuplicateUserField, getDuplicateUserFieldsFromError, visibleUserEmail } from '@/helpers/userDisplay'
import {
  EMPTY_USER_FORM,
  formatPhoneDisplay,
  normalizePhone,
  toCreatePayload,
  toUpdatePayload,
  toUserFormValues,
  userFormSchema,
  type UserFormValues,
} from '@/helpers/userForm'
import { invalidateHousehold } from '@/hooks/householdKeys'
import { useCondominiums } from '@/hooks/useCondominiums'
import { useUserPermissions } from '@/hooks/useUserPermissions'
import { USERS_KEY } from '@/hooks/useUserList'
import type { FamilyOption, UserListItem } from '@/types/userAdmin'

export type UserFormMode = 'create' | 'edit'
export type UserFormTarget = { mode: 'create' } | { mode: 'edit'; user: UserListItem }

interface UserFormSheetProps {
  /**
   * Qué abrir; `null` cierra. Debe tener identidad estable mientras esté abierto (un estado o un `useMemo`): al
   * cambiar, el formulario se reinicia.
   */
  target: UserFormTarget | null
  onClose: () => void
  /** La cuenta ya se guardó. El formulario no se cierra solo: lo decide quien lo abre. */
  onSaved: (userId: string, mode: UserFormMode) => void
  /** "Ver esa cuenta" en el aviso de correo, RUT o teléfono repetido. */
  onViewExisting?: (userId: string) => void
}

const TITLES: Record<UserFormMode, string> = { create: 'Nuevo usuario', edit: 'Editar usuario' }

const DUPLICATE_MESSAGE: Record<DuplicateUserField, string> = {
  email: 'Ya existe una cuenta con ese correo.',
  rut: 'Ya existe una cuenta con ese RUT.',
  phone: 'Ya existe una cuenta con ese teléfono.',
}

const EMAIL_LOCKED_HINT = 'Solo el super administrador puede cambiar el correo de otra persona.'
const OWN_EMAIL_HINT = 'Tu propio correo se cambia desde Mi perfil.'
const OWN_ROLES_HINT = 'No puedes cambiar tus propios roles. Pídeselo a otro administrador.'
const ROLES_HINT = 'Solo aparecen los roles que tú puedes asignar.'
const NO_HOUSEHOLD_HINT = 'Sin un hogar asignado, esta persona no verá su casa, sus vehículos ni las invitaciones del asistente.'
const NEW_ACCOUNT_NOTE = 'La cuenta se crea sin contraseña. La persona la elige desde el correo que le enviamos.'

/**
 * Crear o editar una cuenta. Celular: pantalla completa con el botón principal siempre visible. Escritorio:
 * diálogo. Es la misma hoja para las dos cosas.
 */
export function UserFormSheet({ target, onClose, onSaved, onViewExisting }: UserFormSheetProps) {
  // El último destino se conserva mientras la hoja se cierra; cada apertura monta un formulario nuevo.
  const [shown, setShown] = useState<{ target: UserFormTarget; key: number } | null>(null)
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
      initialFocus="first-control"
    >
      {shown ? (
        <UserFormBody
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

// ---------------------------------------------------------------------------------------------
// Campo: etiqueta, control, pista y error (con acción opcional junto al error)
// ---------------------------------------------------------------------------------------------

interface FieldProps {
  id: string
  label: string
  hint?: string
  error?: string
  /** Junto al error: "Ver esa cuenta". */
  action?: ReactNode
  /** Etiqueta corta junto al nombre del campo ("Recomendado"). Fuera del `<label>`: no cambia su nombre accesible. */
  badge?: string
  className?: string
  children: ReactNode
}

function Field({ id, label, hint, error, action, badge, className, children }: FieldProps) {
  return (
    <div className={clsx('flex min-w-0 flex-col gap-1.5', className)}>
      <div className="flex items-center gap-2">
        <label htmlFor={id} className="text-[13px] font-semibold text-fg">
          {label}
        </label>
        {badge ? <span className="rounded-full bg-selected px-2 py-0.5 text-[11px] font-semibold text-accent">{badge}</span> : null}
      </div>
      {children}
      {error ? (
        <div className="flex flex-col items-start gap-1">
          <FieldError id={fieldErrorId(id)} message={error} />
          {action}
        </div>
      ) : hint ? (
        <p id={`${id}-hint`} className="text-xs text-fg-muted">
          {hint}
        </p>
      ) : null}
    </div>
  )
}

const LINK_BUTTON =
  'inline-flex min-h-11 items-center gap-0.5 rounded-lg text-[13px] font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent'

const CHIP =
  'min-h-11 rounded-full border px-4 text-sm whitespace-nowrap transition-[background-color,border-color,color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none motion-reduce:active:scale-100 disabled:opacity-60 disabled:active:scale-100'

// ---------------------------------------------------------------------------------------------
// Cuerpo
// ---------------------------------------------------------------------------------------------

interface UserFormBodyProps {
  target: UserFormTarget
  exit: SheetExit
  savingRef: MutableRefObject<boolean>
  onSavingChange: (saving: boolean) => void
  onSaved: (userId: string, mode: UserFormMode) => void
  onViewExisting?: (userId: string) => void
}

type SaveInput = { mode: 'create'; values: UserFormValues } | { mode: 'edit'; values: UserFormValues; user: UserListItem }

type SaveResult = { mode: 'create'; user: UserListItem; activationEmailSent: boolean } | { mode: 'edit'; userId: string; changed: boolean }

function normalizeRut(value: string): string {
  return value.replace(/[^0-9kK]/g, '').toUpperCase()
}

/** ¿Ese elemento de la lista es la cuenta que choca en el campo? */
function matchesField(field: DuplicateUserField, value: string, item: UserListItem): boolean {
  if (field === 'email') return item.email.trim().toLowerCase() === value.trim().toLowerCase()
  if (field === 'rut') return normalizeRut(item.rut ?? '') === normalizeRut(value)
  const wanted = normalizePhone(value)
  return wanted !== null && normalizePhone(item.phone ?? '') === wanted
}

function UserFormBody({ target, exit, savingRef, onSavingChange, onSaved, onViewExisting }: UserFormBodyProps) {
  const idPrefix = useId()
  const fieldId = (name: string) => `${idPrefix}-${name}`
  const queryClient = useQueryClient()
  const { isSuperAdmin, viewerId, roles, permissions } = useUserPermissions()

  const mode = target.mode
  const editedUser = target.mode === 'edit' ? target.user : undefined
  const isEditing = mode === 'edit'
  // Solo el super administrador elige el condominio, y solo al crear (a otro actor el servidor le responde 403).
  const chooseCondominium = isSuperAdmin && !isEditing

  // Nadie, fuera del super administrador, edita sus propios roles (403). El correo de otra persona, tampoco.
  const editingOwnRoles = isEditing && !isSuperAdmin && viewerId !== null && viewerId === editedUser?.id
  // Ni el super administrador cambia su PROPIO correo desde aquí (el servidor responde 400): va por "Mi perfil".
  const editingOwnAccount = isEditing && viewerId !== null && viewerId === editedUser?.id
  const emailLocked = isEditing && (!isSuperAdmin || editingOwnAccount)

  const [created, setCreated] = useState<{ user: UserListItem } | null>(null)
  const [accounts, setAccounts] = useState<Partial<Record<DuplicateUserField, string>>>({})

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    setError,
    clearErrors,
    formState: { errors, isSubmitted, isDirty },
  } = useForm<UserFormValues>({
    resolver: zodResolver(userFormSchema),
    defaultValues: editedUser ? toUserFormValues(editedUser) : EMPTY_USER_FORM,
  })
  register('roleIds')

  const roleIds = watch('roleIds')
  const selectedOrganizationId = watch('organizationId')
  const familyId = watch('familyId')

  // Roles: solo los que el actor puede asignar; al editar se conservan visibles los que la cuenta ya tiene.
  const initialRoleIds = editedUser?.roles.map((role) => role.id) ?? []
  const assignable = getAssignableRoles(roles, { isSuperAdmin, permissions })
  const roleChoices = [
    ...assignable,
    ...roles.filter((role) => initialRoleIds.includes(role.id) && !assignable.some((candidate) => candidate.id === role.id)),
  ]
  const assignsSuperAdmin = includesSuperAdminRole(roles, roleIds ?? [])
  const condominiumRequired = chooseCondominium && !assignsSuperAdmin

  // Familias: las del condominio elegido (super administrador) o las de su alcance; siempre con la actual al editar.
  const familiesQuery = useQuery({ queryKey: ['families', 'options'], queryFn: getFamilyOptions })
  const scopedFamilies = (familiesQuery.data ?? []).filter((family) =>
    chooseCondominium ? !!selectedOrganizationId && family.organizationId === selectedOrganizationId : true,
  )
  const familyChoices: FamilyOption[] =
    editedUser?.family && !scopedFamilies.some((family) => family.id === editedUser.family?.id)
      ? [{ id: editedUser.family.id, organizationId: null, name: editedUser.family.name, active: true, unit: editedUser.family.unit ?? null }, ...scopedFamilies]
      : scopedFamilies

  const condominiums = useCondominiums(chooseCondominium)

  // Residente = sin `condominium.view-all` (mismo criterio que `homePath`). Sin familia no ve su casa ni las invitaciones.
  const needsHousehold = !familyId && isResidentRoleSelection(roles, roleIds ?? [])
  const [askNoHousehold, setAskNoHousehold] = useState(false)
  const promptRef = useRef<HTMLDivElement>(null)
  const promptVisible = askNoHousehold && !isEditing && needsHousehold
  useEffect(() => {
    if (!promptVisible) return
    promptRef.current?.scrollIntoView?.({ block: 'nearest' })
    promptRef.current?.focus()
  }, [promptVisible])

  const rememberExisting = async (field: DuplicateUserField, value: string) => {
    try {
      // El servidor guarda el teléfono normalizado (`+569…`): se busca con ese formato, no con el escrito en el campo.
      const term = field === 'phone' ? (normalizePhone(value) ?? value.trim()) : value.trim()
      const page = await getUsers({ search: term, status: 'all', limit: 10 })
      const match = page.items.find((item) => item.id !== editedUser?.id && matchesField(field, value, item))
      if (match) setAccounts((current) => ({ ...current, [field]: match.id }))
    } catch {
      // Sin la cuenta encontrada el error se queda sin el enlace; el mensaje ya explica qué pasó.
    }
  }

  const mutation = useMutation<SaveResult, Error, SaveInput>({
    mutationFn: async (input) => {
      if (input.mode === 'create') {
        const result = await createUser(
          toCreatePayload(input.values, { sendOrganization: chooseCondominium }),
        )
        return { mode: 'create', user: result.user, activationEmailSent: result.activationEmailSent }
      }
      const payload = toUpdatePayload(input.values, input.user, { canChangeEmail: isSuperAdmin && !editingOwnAccount, canChangeRoles: !editingOwnRoles })
      if (Object.keys(payload).length === 0) return { mode: 'edit', userId: input.user.id, changed: false }
      await updateUser({ id: input.user.id, formData: payload })
      return { mode: 'edit', userId: input.user.id, changed: true }
    },
    onSuccess: (result) => {
      // Ya se guardó: cerrar la hoja no debe preguntar por cambios sin guardar.
      exit.setGuard({ dirty: false, busy: false })
      if (result.mode === 'create') {
        if (!result.activationEmailSent) {
          setCreated({ user: result.user })
          return
        }
        toast.success('Cuenta creada. Le enviamos el correo para que cree su contraseña.')
        onSaved(result.user.id, 'create')
        return
      }
      if (result.changed) toast.success('Cambios guardados')
      onSaved(result.userId, 'edit')
    },
    onError: (error, input) => {
      if (getApiErrorStatus(error) === 409) {
        const fields = getDuplicateUserFieldsFromError(error)
        if (fields.length > 0) {
          for (const field of fields) {
            setError(field, { type: 'duplicate', message: DUPLICATE_MESSAGE[field] })
            void rememberExisting(field, input.values[field])
          }
          return
        }
      }
      toast.error(error.message || 'No pudimos guardar la cuenta. Inténtalo de nuevo.')
    },
    // También tras un error: un 403 o 404 significa que la lista quedó vieja.
    onSettled: () => {
      savingRef.current = false
      onSavingChange(false)
      // Cambiar la familia de alguien cambia también las unidades (sus personas), los conteos y la portada.
      return invalidateHousehold(queryClient)
    },
  })

  /** `false` si falta el condominio (el error ya queda en su campo). */
  const hasRequiredCondominium = (values: UserFormValues) => {
    if (condominiumRequired && !values.organizationId) {
      setError('organizationId', { type: 'required', message: 'Elige el condominio de la cuenta.' })
      return false
    }
    return true
  }

  const save = (values: UserFormValues) => {
    // La ref responde al instante; `isPending` llega con el siguiente render, tarde para un doble toque.
    if (savingRef.current || mutation.isPending) return
    if (!hasRequiredCondominium(values)) return
    savingRef.current = true
    onSavingChange(true)
    mutation.mutate(editedUser ? { mode: 'edit', values, user: editedUser } : { mode: 'create', values })
  }

  const onValid = (values: UserFormValues) => {
    if (savingRef.current || mutation.isPending) return
    // Solo al crear: un residente sin hogar no ve su casa ni las invitaciones. No se bloquea (hay casos
    // legítimos), pero se pregunta antes de crear, en el lugar y después de los errores que sí impiden guardar.
    if (!isEditing && needsHousehold) {
      if (hasRequiredCondominium(values)) setAskNoHousehold(true)
      return
    }
    save(values)
  }

  const chooseHousehold = () => {
    setAskNoHousehold(false)
    document.getElementById(fieldId('family'))?.focus()
  }

  const toggleRole = (id: string) => {
    const current = roleIds ?? []
    const next = current.includes(id) ? current.filter((roleId) => roleId !== id) : [...current, id]
    setValue('roleIds', next, { shouldDirty: true, shouldValidate: isSubmitted })
  }

  const clearDuplicate = (field: DuplicateUserField) => {
    if (accounts[field]) setAccounts((current) => ({ ...current, [field]: undefined }))
    if (errors[field]?.type === 'duplicate') clearErrors(field)
  }

  const handleCancel = () => {
    if (!savingRef.current) exit.attemptClose()
  }

  // La cuenta ya se creó (solo falta reenviar el correo): no queda nada por guardar.
  useReportDirty(exit, isDirty && !created)

  if (created) {
    return <CreatedWithoutEmail user={created.user} onDone={() => onSaved(created.user.id, 'create')} />
  }

  const viewAccount = (field: DuplicateUserField) =>
    accounts[field] && onViewExisting ? (
      <button type="button" className={LINK_BUTTON} onClick={() => onViewExisting(accounts[field] as string)}>
        Ver esa cuenta
      </button>
    ) : undefined

  const rutField = register('rut', {
    onChange: (event: { target: { value: string } }) => {
      setValue('rut', formatRUT(event.target.value), { shouldDirty: true })
      clearDuplicate('rut')
    },
  })
  const phoneField = register('phone', {
    onChange: () => clearDuplicate('phone'),
    onBlur: (event: { target: { value: string } }) => {
      const normalized = normalizePhone(event.target.value)
      if (normalized) setValue('phone', formatPhoneDisplay(normalized), { shouldDirty: true })
    },
  })
  const emailField = register('email', { onChange: () => clearDuplicate('email') })

  const rolesError = errors.roleIds?.message
  const rolesDescribedBy = clsx(rolesError ? fieldErrorId(fieldId('roles')) : `${fieldId('roles')}-hint`)
  const noFamilyLabel = chooseCondominium && !selectedOrganizationId ? 'Elige primero un condominio' : 'Sin familia'

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <form onSubmit={handleSubmit(onValid)} noValidate aria-label={TITLES[mode]} className="flex min-h-0 min-w-0 flex-1 flex-col">
        <BottomSheetHeader title={TITLES[mode]} />

        <BottomSheetBody className="flex flex-col gap-5 pt-1">
          {chooseCondominium ? (
            <Field
              id={fieldId('organization')}
              label={condominiumRequired ? 'Condominio' : 'Condominio (opcional)'}
              hint={
                assignsSuperAdmin
                  ? 'Una cuenta de super administrador es de plataforma: el condominio es opcional.'
                  : 'La persona queda como miembro de este condominio.'
              }
              error={errors.organizationId?.message}
            >
              <select
                id={fieldId('organization')}
                className={fieldClasses(!!errors.organizationId)}
                {...fieldA11y(fieldId('organization'), errors.organizationId?.message)}
                {...register('organizationId', { onChange: () => setValue('familyId', '') })}
              >
                <option value="">{condominiums.isLoading ? 'Cargando condominios…' : 'Selecciona un condominio'}</option>
                {(condominiums.data ?? []).map((condominium) => (
                  <option key={condominium.id} value={condominium.id}>
                    {condominium.name}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}

          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
            <Field id={fieldId('name')} label="Nombre completo" error={errors.name?.message}>
              <input
                id={fieldId('name')}
                type="text"
                autoComplete="off"
                maxLength={100}
                className={fieldClasses(!!errors.name)}
                {...fieldA11y(fieldId('name'), errors.name?.message)}
                {...register('name')}
              />
            </Field>
            <Field id={fieldId('rut')} label="RUT" error={errors.rut?.message} action={viewAccount('rut')}>
              <input
                id={fieldId('rut')}
                type="text"
                autoComplete="off"
                inputMode="text"
                placeholder="12.345.678-5"
                className={fieldClasses(!!errors.rut)}
                {...fieldA11y(fieldId('rut'), errors.rut?.message)}
                {...rutField}
              />
            </Field>
          </div>

          <Field
            id={fieldId('email')}
            label="Correo"
            hint={editingOwnAccount ? OWN_EMAIL_HINT : emailLocked ? EMAIL_LOCKED_HINT : isEditing ? undefined : 'Aquí le llega el enlace para crear su contraseña.'}
            error={errors.email?.message}
            action={viewAccount('email')}
          >
            <div className="relative">
              <input
                id={fieldId('email')}
                type="email"
                autoComplete="off"
                readOnly={emailLocked}
                aria-readonly={emailLocked || undefined}
                className={clsx(fieldClasses(!!errors.email), emailLocked && 'pr-10 text-fg-muted')}
                aria-invalid={errors.email ? true : undefined}
                aria-describedby={errors.email ? fieldErrorId(fieldId('email')) : `${fieldId('email')}-hint`}
                {...emailField}
              />
              {emailLocked ? <LockClosedIcon aria-hidden="true" className="pointer-events-none absolute top-1/2 right-3.5 size-4 -translate-y-1/2 text-fg-muted" /> : null}
            </div>
          </Field>

          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
            <Field id={fieldId('phone')} label="Teléfono" hint="Opcional" error={errors.phone?.message} action={viewAccount('phone')}>
              <input
                id={fieldId('phone')}
                type="tel"
                inputMode="tel"
                autoComplete="off"
                maxLength={18}
                placeholder="+56 9"
                className={fieldClasses(!!errors.phone)}
                aria-invalid={errors.phone ? true : undefined}
                aria-describedby={errors.phone ? fieldErrorId(fieldId('phone')) : `${fieldId('phone')}-hint`}
                {...phoneField}
              />
            </Field>
            <Field id={fieldId('age')} label="Edad" hint="Opcional" error={errors.age?.message}>
              <input
                id={fieldId('age')}
                type="text"
                inputMode="numeric"
                autoComplete="off"
                maxLength={3}
                placeholder="Opcional"
                className={fieldClasses(!!errors.age)}
                aria-invalid={errors.age ? true : undefined}
                aria-describedby={errors.age ? fieldErrorId(fieldId('age')) : `${fieldId('age')}-hint`}
                {...register('age')}
              />
            </Field>
          </div>

          <fieldset className="flex min-w-0 flex-col gap-2" aria-describedby={rolesDescribedBy}>
            <legend className="mb-2 text-[13px] font-semibold text-fg">Roles</legend>
            <div className="flex flex-wrap gap-2">
              {(editingOwnRoles ? (editedUser?.roles ?? []) : roleChoices).map((role) => {
                const selected = (roleIds ?? []).includes(role.id)
                return (
                  <button
                    key={role.id}
                    type="button"
                    aria-pressed={selected}
                    disabled={editingOwnRoles}
                    onClick={() => toggleRole(role.id)}
                    className={clsx(
                      CHIP,
                      selected ? 'border-accent bg-selected font-semibold text-accent' : 'border-border bg-surface font-medium text-fg pointer-fine:hover:bg-surface-2',
                    )}
                  >
                    {role.name}
                  </button>
                )
              })}
            </div>
            {rolesError ? (
              <FieldError id={fieldErrorId(fieldId('roles'))} message={rolesError} />
            ) : (
              <p id={`${fieldId('roles')}-hint`} className="text-xs text-fg-muted">
                {editingOwnRoles ? OWN_ROLES_HINT : roleChoices.length === 0 ? 'No hay roles disponibles para asignar.' : ROLES_HINT}
              </p>
            )}
          </fieldset>

          <Field
            id={fieldId('family')}
            label="Familia"
            badge={needsHousehold ? 'Recomendado' : undefined}
            hint={needsHousehold ? NO_HOUSEHOLD_HINT : 'Opcional. Define en qué casa vive.'}
            error={errors.familyId?.message}
          >
            <select
              id={fieldId('family')}
              className={fieldClasses(!!errors.familyId)}
              aria-describedby={`${fieldId('family')}-hint`}
              {...register('familyId')}
              value={familyId}
            >
              <option value="">{noFamilyLabel}</option>
              {familyChoices.map((family) => (
                <option key={family.id} value={family.id}>
                  {[family.name, family.unit?.identifier].filter(Boolean).join(' · ')}
                  {family.active ? '' : ' (inactiva)'}
                </option>
              ))}
            </select>
          </Field>

          {promptVisible ? (
            <div
              ref={promptRef}
              role="group"
              tabIndex={-1}
              aria-labelledby={fieldId('no-household-title')}
              className="flex flex-col gap-3 rounded-2xl bg-warning/10 p-3.5 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              <div className="flex flex-col gap-0.5">
                <p id={fieldId('no-household-title')} className="text-[15px] font-semibold text-fg">
                  ¿Crear la cuenta sin hogar?
                </p>
                <p className="text-sm text-fg-muted">Podrás asignarle uno después desde su ficha.</p>
              </div>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Button type="button" color="brand" className={clsx(BRAND_BUTTON_FIT, 'sm:flex-1')} disabled={mutation.isPending} onClick={chooseHousehold}>
                  Elegir hogar
                </Button>
                <button
                  type="button"
                  className={clsx(SECONDARY_BUTTON, 'sm:flex-1')}
                  disabled={mutation.isPending}
                  onClick={() => void handleSubmit(save)()}
                >
                  Crear sin hogar
                </button>
              </div>
            </div>
          ) : null}

          {/* Solo al crear: el servidor fija el titular con `isHouseholdHead` y exige que haya familia. */}
          {!isEditing && familyId ? (
            <label htmlFor={fieldId('head')} className="flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border border-border bg-surface p-3.5">
              <input
                id={fieldId('head')}
                type="checkbox"
                aria-describedby={`${fieldId('head')}-hint`}
                className="mt-0.5 size-5 shrink-0 accent-(--color-brand)"
                {...register('isHouseholdHead')}
              />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-sm font-semibold text-fg">Es el titular de este hogar</span>
                <span id={`${fieldId('head')}-hint`} className="text-xs leading-snug text-fg-muted">
                  Podrá invitar a los demás miembros de su hogar.
                </span>
              </span>
            </label>
          ) : null}

          {isEditing ? null : (
            <div className="flex items-start gap-2.5 rounded-xl bg-selected p-3.5 text-sm text-fg-muted">
              <EnvelopeIcon aria-hidden="true" className="mt-px size-[18px] shrink-0" />
              <p>{NEW_ACCOUNT_NOTE}</p>
            </div>
          )}
        </BottomSheetBody>

        <BottomSheetFooter>
          <div className="flex gap-2.5 lg:justify-end">
            <button type="button" className={clsx(SECONDARY_BUTTON, 'flex-1 lg:flex-none')} onClick={handleCancel}>
              Cancelar
            </button>
            <Button type="submit" color="brand" disabled={mutation.isPending} className={clsx(BRAND_BUTTON_FIT, 'flex-[1.4] lg:flex-none')}>
              {mutation.isPending ? 'Guardando…' : isEditing ? 'Guardar cambios' : 'Crear y enviar el correo'}
            </Button>
          </div>
        </BottomSheetFooter>
      </form>
      <UnsavedChangesOverlay
        exit={exit}
        description={isEditing ? 'Hay cambios sin guardar. Si sales, se pierden.' : 'La cuenta todavía no se creó. Si sales, se pierde lo que escribiste.'}
      />
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// La cuenta se creó pero el correo no salió
// ---------------------------------------------------------------------------------------------

function CreatedWithoutEmail({ user, onDone }: { user: UserListItem; onDone: () => void }) {
  const queryClient = useQueryClient()
  const resend = useMutation({
    mutationFn: () => resendActivation(user.id),
    onSettled: () => queryClient.invalidateQueries({ queryKey: USERS_KEY }),
  })
  const email = visibleUserEmail(user.email) ?? 'su correo'

  return (
    <>
      <BottomSheetHeader title="Cuenta creada" />
      <BottomSheetBody className="flex flex-col gap-4 pt-1">
        {resend.isSuccess ? (
          <div role="status" className="flex items-start gap-3 rounded-2xl bg-success/10 p-3.5">
            <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-full bg-success/14 text-success">
              <CheckIcon className="size-[18px]" />
            </span>
            <div className="flex min-w-0 flex-col gap-0.5">
              <p className="text-[15px] font-semibold text-fg">Correo enviado</p>
              <p className="text-sm text-fg-muted">Le llegará en unos minutos a {email}.</p>
            </div>
          </div>
        ) : (
          <div role="alert" className="flex flex-col gap-3 rounded-2xl bg-warning/10 p-3.5">
            <div className="flex items-start gap-3">
              <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-full bg-warning/18 text-warning">
                <EnvelopeIcon className="size-[18px]" />
              </span>
              <div className="flex min-w-0 flex-col gap-0.5">
                <p className="text-[15px] font-semibold text-fg">La cuenta se creó, pero no pudimos enviar el correo</p>
                <p className="text-sm text-fg-muted">Reenvíalo desde aquí o más tarde desde el detalle de la persona.</p>
              </div>
            </div>
            {resend.isError ? <p className="text-sm font-medium text-danger">{resend.error.message}</p> : null}
            <button type="button" className={clsx(SECONDARY_BUTTON, 'w-full')} disabled={resend.isPending} onClick={() => resend.mutate()}>
              {resend.isPending ? 'Reenviando…' : 'Reenviar el correo'}
            </button>
          </div>
        )}
      </BottomSheetBody>
      <BottomSheetFooter>
        <div className="flex lg:justify-end">
          <Button type="button" color="brand" className={clsx(BRAND_BUTTON_FIT, 'flex-1 lg:flex-none')} onClick={onDone}>
            Ver la cuenta
          </Button>
        </div>
      </BottomSheetFooter>
    </>
  )
}
