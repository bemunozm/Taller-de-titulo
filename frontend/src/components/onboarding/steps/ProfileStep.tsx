import { zodResolver } from '@hookform/resolvers/zod'
import { UserCircleIcon } from '@heroicons/react/24/outline'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useId, useMemo } from 'react'
import { useForm } from 'react-hook-form'
import { toast } from 'react-toastify'
import { z } from 'zod'
import { updateProfile } from '@/api/AuthAPI'
import { StepScaffold } from '@/components/onboarding/OnboardingFrame'
import type { OnboardingStepScreenProps } from '@/components/onboarding/onboardingStepProps'
import { ProfilePhotoField } from '@/components/profile/ProfilePhotoField'
import { FormField } from '@/components/visits/VisitFormFields'
import { fieldA11y, fieldClasses } from '@/components/visits/visitFieldUtils'
import { getDuplicateUserFieldsFromError } from '@/helpers/userDisplay'
import { PHONE_ERROR, formatPhoneDisplay, normalizePhone, userNameField } from '@/helpers/userForm'

/** El servidor no permite quitar un teléfono ya guardado (un vacío se ignora): no se aparenta que se pudo. */
export const PHONE_CANNOT_BE_REMOVED = 'No se puede quitar tu teléfono desde aquí. Puedes cambiarlo por otro.'

function buildProfileStepSchema(hasPhone: boolean) {
  return z
    .object({ name: userNameField, phone: z.string().trim() })
    .superRefine((values, context) => {
      if (values.phone === '' && hasPhone) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ['phone'], message: PHONE_CANNOT_BE_REMOVED })
      } else if (values.phone !== '' && normalizePhone(values.phone) === null) {
        context.addIssue({ code: z.ZodIssueCode.custom, path: ['phone'], message: PHONE_ERROR })
      }
    })
}

type ProfileStepValues = z.infer<ReturnType<typeof buildProfileStepSchema>>

export function ProfileStep({ user, onNext, onBack, onSkip }: OnboardingStepScreenProps) {
  const queryClient = useQueryClient()
  const idPrefix = useId()
  const nameId = `${idPrefix}-name`
  const phoneId = `${idPrefix}-phone`
  const hadPhone = typeof user.phone === 'string' && user.phone.trim() !== ''
  const profileStepSchema = useMemo(() => buildProfileStepSchema(hadPhone), [hadPhone])

  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isDirty },
  } = useForm<ProfileStepValues>({
    resolver: zodResolver(profileStepSchema),
    defaultValues: { name: user.name, phone: formatPhoneDisplay(user.phone) },
  })

  const save = useMutation({
    mutationFn: updateProfile,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['user'] })
      void queryClient.invalidateQueries({ queryKey: ['currentUser'] })
      onNext()
    },
    onError: (error: Error) => {
      if (getDuplicateUserFieldsFromError(error).includes('phone')) {
        setError('phone', { type: 'duplicate', message: 'Ese teléfono ya lo usa otra cuenta.' })
        return
      }
      toast.error(error.message || 'No pudimos guardar tus datos. Inténtalo de nuevo.')
    },
  })

  const submit = handleSubmit((values) => {
    if (!isDirty) {
      onNext()
      return
    }
    const phone = normalizePhone(values.phone)
    save.mutate({
      name: values.name.trim(),
      ...(phone ? { phone } : {}),
      ...(typeof user.age === 'number' ? { age: user.age } : {}),
    })
  })

  return (
    <StepScaffold
      icon={UserCircleIcon}
      title="Confirma tus datos"
      lead="Así te verán las personas de tu hogar y la conserjería. La foto es opcional."
      primary={{ label: 'Continuar', onClick: () => void submit(), pending: save.isPending }}
      onBack={onBack}
      onSkip={onSkip}
    >
      <ProfilePhotoField user={user} layout="centered" inputId="onboarding-profile-picture-input" />

      <form onSubmit={(event) => void submit(event)} noValidate aria-label="Tus datos" className="flex flex-col gap-5">
        <FormField id={nameId} label="Nombre completo" error={errors.name?.message}>
          <input
            id={nameId}
            type="text"
            autoComplete="name"
            maxLength={100}
            className={fieldClasses(!!errors.name)}
            {...fieldA11y(nameId, errors.name?.message)}
            {...register('name')}
          />
        </FormField>
        <FormField id={phoneId} label="Teléfono" hint="Es tu teléfono de contacto en el condominio." error={errors.phone?.message}>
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
        {/* Enter en un campo envía el formulario; el botón visible es el de la barra inferior. */}
        <button type="submit" className="sr-only" tabIndex={-1}>
          Guardar
        </button>
      </form>
    </StepScaffold>
  )
}
