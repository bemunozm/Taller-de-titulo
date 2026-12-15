import { zodResolver } from '@hookform/resolvers/zod'
import { ExclamationCircleIcon } from '@heroicons/react/16/solid'
import { LockClosedIcon, PencilIcon } from '@heroicons/react/24/outline'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useForm } from 'react-hook-form'
import { toast } from 'react-toastify'
import { z } from 'zod'
import { updateProfile } from '@/api/AuthAPI'
import { Button } from '@/components/ui/Button'
import { EmailChangeField } from '@/components/profile/EmailChangeField'
import { ProfilePhotoField } from '@/components/profile/ProfilePhotoField'
import { FormField } from '@/components/visits/VisitFormFields'
import { BRAND_BUTTON_FIT, SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import { fieldA11y, fieldClasses } from '@/components/visits/visitFieldUtils'
import { getDuplicateUserFieldsFromError } from '@/helpers/userDisplay'
import { friendlyErrorMessage } from '@/helpers/friendlyError'
import { checkPhoneAndAge, formatPhoneDisplay, normalizePhone, userNameField } from '@/helpers/userForm'
import type { User } from '@/types/index'
import { AccountSummary } from './AccountSummary'
import { Block, DataList, DataRow, SectionHeader } from './ProfileParts'

/** El servidor ignora un teléfono o una edad vacíos: no se aparenta que se pudieron quitar. */
const PHONE_CANNOT_BE_REMOVED = 'No se puede quitar tu teléfono desde aquí. Puedes cambiarlo por otro.'
const AGE_CANNOT_BE_REMOVED = 'No se puede quitar tu edad desde aquí. Puedes cambiarla por otra.'
const SAVE_FAILED = 'No pudimos guardar tus datos. Inténtalo de nuevo.'

function buildSchema(hadPhone: boolean, hadAge: boolean) {
  return z
    .object({
      name: userNameField.min(2, 'El nombre debe tener al menos 2 caracteres.'),
      phone: z.string().trim(),
      age: z.string().trim(),
    })
    .superRefine((values, context) => {
      if (values.phone === '' && hadPhone) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ['phone'], message: PHONE_CANNOT_BE_REMOVED })
      }
      if (values.age === '' && hadAge) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ['age'], message: AGE_CANNOT_BE_REMOVED })
      }
      checkPhoneAndAge(values, context)
    })
}

type PersonalValues = z.infer<ReturnType<typeof buildSchema>>

function valuesOf(user: User): PersonalValues {
  return {
    name: user.name,
    phone: formatPhoneDisplay(user.phone),
    age: typeof user.age === 'number' ? String(user.age) : '',
  }
}

interface PersonalInfoSectionProps {
  user: User
}

/**
 * "Tus datos": foto, información personal (se edita en el mismo lugar), RUT y correo, y el resumen de la cuenta.
 * El correo no va en el formulario: se cambia con contraseña y confirmación en `EmailChangeField`.
 */
export function PersonalInfoSection({ user }: PersonalInfoSectionProps) {
  const queryClient = useQueryClient()
  const idPrefix = useId()
  const nameId = `${idPrefix}-name`
  const phoneId = `${idPrefix}-phone`
  const ageId = `${idPrefix}-age`
  const [editing, setEditing] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const openerRef = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)

  const hadPhone = typeof user.phone === 'string' && user.phone.trim() !== ''
  const hadAge = typeof user.age === 'number'
  const schema = useMemo(() => buildSchema(hadPhone, hadAge), [hadPhone, hadAge])

  const {
    register,
    handleSubmit,
    reset,
    setError,
    setFocus,
    formState: { errors },
  } = useForm<PersonalValues>({ resolver: zodResolver(schema), defaultValues: valuesOf(user) })

  useEffect(() => {
    if (editing) setFocus('name')
    else if (restoreFocus.current) {
      restoreFocus.current = false
      openerRef.current?.focus()
    }
  }, [editing, setFocus])

  const mutation = useMutation({
    mutationFn: updateProfile,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['currentUser'] })
      void queryClient.invalidateQueries({ queryKey: ['user'] })
      toast.success('Perfil actualizado exitosamente')
      restoreFocus.current = true
      setEditing(false)
    },
    onError: (error: Error) => {
      // 409: el teléfono ya lo usa otra cuenta (el único campo único que se edita aquí).
      if (getDuplicateUserFieldsFromError(error).includes('phone')) {
        setError('phone', { type: 'duplicate', message: error.message })
        setFocus('phone')
        return
      }
      setSaveError(friendlyErrorMessage(error, SAVE_FAILED))
    },
  })

  const startEditing = () => {
    reset(valuesOf(user))
    setSaveError(null)
    mutation.reset()
    setEditing(true)
  }

  const cancelEditing = () => {
    restoreFocus.current = true
    setEditing(false)
  }

  const onSubmit = (values: PersonalValues) => {
    setSaveError(null)
    const phone = normalizePhone(values.phone)
    mutation.mutate({
      name: values.name.trim(),
      ...(phone ? { phone } : {}),
      ...(values.age !== '' ? { age: Number(values.age) } : {}),
    })
  }

  return (
    <div className="flex flex-col">
      <SectionHeader title="Tus datos" lead="Tu información personal en Vigilia." className="pb-6" />

      <Block id="foto" className="py-5">
        <ProfilePhotoField user={user} />
      </Block>

      <Block
        title="Información personal"
        id="personal"
        action={
          editing ? null : (
            <button ref={openerRef} type="button" onClick={startEditing} className={clsx(SECONDARY_BUTTON, 'px-3.5')}>
              <PencilIcon aria-hidden="true" className="size-4" />
              Editar
            </button>
          )
        }
      >
        {editing ? (
          <form onSubmit={handleSubmit(onSubmit)} noValidate aria-label="Editar información personal" className="flex flex-col gap-4 pt-2">
            <FormField id={nameId} label="Nombre completo" error={errors.name?.message}>
              <input
                id={nameId}
                type="text"
                autoComplete="name"
                maxLength={100}
                aria-required="true"
                className={fieldClasses(!!errors.name)}
                {...fieldA11y(nameId, errors.name?.message)}
                {...register('name')}
              />
            </FormField>
            <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_160px]">
              <FormField id={phoneId} label="Teléfono" error={errors.phone?.message}>
                <input
                  id={phoneId}
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  maxLength={18}
                  placeholder="+56 9 1234 5678"
                  className={fieldClasses(!!errors.phone)}
                  {...fieldA11y(phoneId, errors.phone?.message)}
                  {...register('phone')}
                />
              </FormField>
              <FormField id={ageId} label="Edad" error={errors.age?.message}>
                <input
                  id={ageId}
                  type="text"
                  inputMode="numeric"
                  maxLength={3}
                  className={fieldClasses(!!errors.age)}
                  {...fieldA11y(ageId, errors.age?.message)}
                  {...register('age')}
                />
              </FormField>
            </div>
            {saveError ? (
              <p role="alert" className="flex items-start gap-1.5 text-sm text-danger">
                <ExclamationCircleIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                {saveError}
              </p>
            ) : null}
            <div className="flex flex-col-reverse gap-2 sm:flex-row">
              <Button type="submit" color="brand" className={clsx(BRAND_BUTTON_FIT, 'w-full sm:w-auto')} disabled={mutation.isPending}>
                {mutation.isPending ? 'Guardando…' : 'Guardar'}
              </Button>
              <button type="button" onClick={cancelEditing} disabled={mutation.isPending} className={clsx(SECONDARY_BUTTON, 'w-full sm:w-auto')}>
                Cancelar
              </button>
            </div>
          </form>
        ) : (
          <DataList>
            <DataRow label="Nombre completo">{user.name}</DataRow>
            <DataRow label="Teléfono">{hadPhone ? formatPhoneDisplay(user.phone) : <span className="text-fg-muted">Sin teléfono</span>}</DataRow>
            <DataRow label="Edad">{hadAge ? `${user.age} años` : <span className="text-fg-muted">Sin edad</span>}</DataRow>
          </DataList>
        )}
      </Block>

      <Block id="acceso">
        <DataList>
          <DataRow
            label="RUT"
            trailing={
              <span className="inline-flex items-center gap-1.5">
                <LockClosedIcon aria-hidden="true" className="size-4" />
                No se puede cambiar
              </span>
            }
          >
            {user.rut ?? ''}
          </DataRow>
        </DataList>
        {/* Fuera del formulario de arriba: el correo se cambia con contraseña y confirmación. */}
        <div className="pt-3">
          <EmailChangeField user={user} />
        </div>
      </Block>

      <AccountSummary user={user} />
    </div>
  )
}
