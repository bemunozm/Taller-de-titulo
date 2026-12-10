import { useMutation } from '@tanstack/react-query'
import { useId } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { useNavigate } from 'react-router-dom'
import { toast } from 'react-toastify'
import { updatePasswordWithToken } from '@/api/AuthAPI'
import { PasswordField } from '@/components/auth/PasswordField'
import { PasswordRequirements } from '@/components/auth/PasswordRequirements'
import { Button } from '@/components/ui/Button'
import { BRAND_BUTTON_FIT } from '@/components/visits/visitButtonStyles'
import type { ConfirmToken, NewPasswordForm as NewPasswordFormValues } from '@/types/index'

/** Qué se está haciendo con el enlace: activar una cuenta nueva o restablecer una contraseña olvidada. */
export type NewPasswordIntent = 'activate' | 'reset'

interface NewPasswordFormProps {
  token: ConfirmToken['token']
  intent: NewPasswordIntent
}

/** Dónde se va tras guardar. La respuesta del servidor es solo un texto: no deja una sesión iniciada. */
const ACTIVATED_MESSAGE = 'Tu cuenta quedó activa. Inicia sesión para continuar.'

const SPECIAL = /[!@#$%^&*()_+\-=[\]{};':"\\|,.<>?]/

export default function NewPasswordForm({ token, intent }: NewPasswordFormProps) {
  const navigate = useNavigate()
  const idPrefix = useId()
  const passwordId = `${idPrefix}-password`
  const confirmationId = `${idPrefix}-confirmation`
  const activating = intent === 'activate'

  const {
    handleSubmit,
    watch,
    control,
    formState: { errors },
    reset,
  } = useForm<NewPasswordFormValues>()

  const password = watch('password') ?? ''
  const confirmation = watch('password_confirmation') ?? ''

  const { mutate, isPending } = useMutation({
    mutationFn: updatePasswordWithToken,
    onSuccess: (data) => {
      toast.success(activating ? ACTIVATED_MESSAGE : data)
      reset()
      navigate('/auth/login')
    },
    onError: (error) => {
      toast.error(error.message || 'Error al actualizar la contraseña')
    },
  })

  const onSubmit = (data: NewPasswordFormValues) => {
    mutate({ formData: data, token })
  }

  return (
    <form onSubmit={handleSubmit(onSubmit)} noValidate aria-label="Formulario de nueva contraseña" className="flex flex-col gap-5">
      <div className="flex flex-col gap-3">
        <Controller
          name="password"
          control={control}
          rules={{
            required: 'La contraseña es requerida',
            minLength: { value: 8, message: 'La contraseña debe tener al menos 8 caracteres' },
            validate: {
              hasUppercase: (value) => /[A-Z]/.test(value) || 'Debe tener al menos una letra mayúscula',
              hasLowercase: (value) => /[a-z]/.test(value) || 'Debe tener al menos una letra minúscula',
              hasNumber: (value) => /\d/.test(value) || 'Debe tener al menos un número',
              hasSpecial: (value) => SPECIAL.test(value) || 'Debe tener al menos un carácter especial',
              noSpaces: (value) => !/\s/.test(value) || 'No debe contener espacios',
            },
          }}
          render={({ field }) => (
            <PasswordField
              id={passwordId}
              label={activating ? 'Contraseña' : 'Nueva contraseña'}
              name={field.name}
              value={field.value ?? ''}
              onChange={field.onChange}
              onBlur={field.onBlur}
              disabled={isPending}
              autoComplete="new-password"
              error={errors.password?.message}
            />
          )}
        />
        <PasswordRequirements password={password} />
      </div>

      <Controller
        name="password_confirmation"
        control={control}
        rules={{
          required: 'La confirmación de contraseña es requerida',
          validate: (value) => value === password || 'Las contraseñas no coinciden',
        }}
        render={({ field }) => (
          <PasswordField
            id={confirmationId}
            label={activating ? 'Repite la contraseña' : 'Confirmar contraseña'}
            name={field.name}
            value={field.value ?? ''}
            onChange={field.onChange}
            onBlur={field.onBlur}
            disabled={isPending}
            autoComplete="new-password"
            placeholder="Escríbela otra vez"
            error={errors.password_confirmation?.message}
          />
        )}
      />

      <Button type="submit" color="brand" className={`${BRAND_BUTTON_FIT} w-full`} disabled={isPending || password === '' || confirmation === ''}>
        {isPending ? 'Guardando…' : activating ? 'Crear contraseña y continuar' : 'Actualizar contraseña'}
      </Button>
    </form>
  )
}
