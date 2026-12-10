import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { useId, useState } from 'react'
import { useForm } from 'react-hook-form'
import { inviteFamilyMember } from '@/api/FamilyAPI'
import { SuccessNote } from '@/components/onboarding/OnboardingParts'
import { BottomSheet, BottomSheetBody, BottomSheetFooter, BottomSheetHeader } from '@/components/ui/BottomSheet'
import { Button } from '@/components/ui/Button'
import { FormField } from '@/components/visits/VisitFormFields'
import { BRAND_BUTTON_FIT, SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import { fieldA11y, fieldClasses } from '@/components/visits/visitFieldUtils'
import { EMPTY_INVITE_FORM, inviteMemberSchema, toInvitePayload, type InviteMemberFormValues } from '@/helpers/familyInvite'
import { formatRUT } from '@/helpers/index'
import { ApiError } from '@/helpers/httpErrors'
import { formatPhoneDisplay, normalizePhone } from '@/helpers/userForm'
import { invalidateHousehold } from '@/hooks/householdKeys'
import type { InviteMemberResult } from '@/types/household'

interface InviteMemberSheetProps {
  open: boolean
  onClose: () => void
}

/**
 * El único 409 de la solicitud es por duplicado dentro del propio hogar (una solicitud pendiente o una persona
 * que ya vive ahí): el servidor nunca dice si el dato existe en otro hogar.
 */
const DUPLICATE_MESSAGE: Readonly<Record<'rut' | 'email', string>> = {
  email: 'Ya hay una solicitud o una persona de tu hogar con ese correo.',
  rut: 'Ya hay una solicitud o una persona de tu hogar con ese RUT.',
}

/**
 * "Invitar a un familiar": el titular del hogar envía una SOLICITUD. La administración la revisa y, si la
 * aprueba, a la persona le llega un correo para elegir su contraseña; hasta entonces no existe ninguna cuenta.
 * Celular: pantalla completa con el botón principal siempre visible. Escritorio: diálogo. Cada apertura monta
 * un formulario nuevo.
 */
export function InviteMemberSheet({ open, onClose }: InviteMemberSheetProps) {
  const [session, setSession] = useState(0)
  const [saving, setSaving] = useState(false)

  const handleClose = () => {
    if (saving) return
    onClose()
  }

  return (
    <BottomSheet
      open={open}
      onClose={handleClose}
      dismissible={!saving}
      size="lg"
      desktopSurface="surface"
      spacious
      mobileLayout="fullscreen"
      initialFocus="first-control"
    >
      <InviteBody key={session} onSavingChange={setSaving} onClose={handleClose} onInviteAnother={() => setSession((current) => current + 1)} />
    </BottomSheet>
  )
}

interface InviteBodyProps {
  onSavingChange: (saving: boolean) => void
  onClose: () => void
  onInviteAnother: () => void
}

type InviteStage = { kind: 'form' } | { kind: 'sent'; email: string }

function InviteBody({ onSavingChange, onClose, onInviteAnother }: InviteBodyProps) {
  const idPrefix = useId()
  const fieldId = (name: string) => `${idPrefix}-${name}`
  const queryClient = useQueryClient()
  const [stage, setStage] = useState<InviteStage>({ kind: 'form' })
  const [formError, setFormError] = useState<string | null>(null)

  const {
    register,
    handleSubmit,
    setValue,
    setError,
    clearErrors,
    formState: { errors },
  } = useForm<InviteMemberFormValues>({ resolver: zodResolver(inviteMemberSchema), defaultValues: EMPTY_INVITE_FORM })

  const invite = useMutation<InviteMemberResult, Error, InviteMemberFormValues>({
    mutationFn: (values) => inviteFamilyMember(toInvitePayload(values)),
    onSuccess: (result, values) => {
      setStage({ kind: 'sent', email: result.email ?? values.email.trim() })
    },
    onError: (error) => {
      const duplicate = error instanceof ApiError && error.status === 409 ? error.field : null
      if (duplicate === 'rut' || duplicate === 'email') {
        setError(duplicate, { type: 'duplicate', message: DUPLICATE_MESSAGE[duplicate] })
        return
      }
      // 400 (datos o hogar lleno), 403 (ya no es el titular) o sin conexión: el servidor explica el motivo.
      setFormError(error.message || 'No pudimos enviar la solicitud. Inténtalo de nuevo.')
    },
    onSettled: () => {
      onSavingChange(false)
      // Hubo o no hubo éxito, el hogar cambió (o pudo cambiar): la solicitud, el tope y el contador se releen.
      return invalidateHousehold(queryClient)
    },
  })

  const onValid = (values: InviteMemberFormValues) => {
    if (invite.isPending) return
    setFormError(null)
    onSavingChange(true)
    invite.mutate(values)
  }

  const rutField = register('rut', {
    onChange: (event: { target: { value: string } }) => {
      setValue('rut', formatRUT(event.target.value))
      if (errors.rut?.type === 'duplicate') clearErrors('rut')
    },
  })
  const emailField = register('email', {
    onChange: () => {
      if (errors.email?.type === 'duplicate') clearErrors('email')
    },
  })
  const phoneField = register('phone', {
    onBlur: (event: { target: { value: string } }) => {
      const normalized = normalizePhone(event.target.value)
      if (normalized) setValue('phone', formatPhoneDisplay(normalized))
    },
  })

  if (stage.kind === 'sent') {
    return (
      <>
        <BottomSheetHeader title="Solicitud enviada" />
        <BottomSheetBody className="flex flex-col gap-4 pt-1">
          <SuccessNote title="Listo, la administración la va a revisar">
            Todavía no se crea ninguna cuenta: la administración debe aprobar tu solicitud antes de que llegue el correo de activación a {stage.email}. Te avisaremos cuando la revisen y puedes seguir su estado en la lista de tu hogar.
          </SuccessNote>
        </BottomSheetBody>
        <BottomSheetFooter>
          <div className="flex gap-2.5 lg:justify-end">
            <button type="button" className={clsx(SECONDARY_BUTTON, 'flex-1 lg:flex-none')} onClick={onInviteAnother}>
              Enviar otra solicitud
            </button>
            <Button type="button" color="brand" className={clsx(BRAND_BUTTON_FIT, 'flex-1 lg:flex-none')} onClick={onClose}>
              Listo
            </Button>
          </div>
        </BottomSheetFooter>
      </>
    )
  }

  return (
    <form onSubmit={handleSubmit(onValid)} noValidate aria-label="Invitar a un familiar" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <BottomSheetHeader
        title="Invitar a un familiar"
        description="Envía una solicitud: la administración la revisa y, si la aprueba, a esa persona le llega un correo para activar su cuenta."
      />

      <BottomSheetBody className="flex flex-col gap-5 pt-1">
        {formError ? (
          <p role="alert" className="rounded-xl bg-danger/10 px-3.5 py-3 text-sm font-medium text-danger">
            {formError}
          </p>
        ) : null}

        <FormField id={fieldId('name')} label="Nombre completo" error={errors.name?.message}>
          <input
            id={fieldId('name')}
            type="text"
            autoComplete="off"
            maxLength={100}
            className={fieldClasses(!!errors.name)}
            {...fieldA11y(fieldId('name'), errors.name?.message)}
            {...register('name')}
          />
        </FormField>
        <FormField id={fieldId('rut')} label="RUT" error={errors.rut?.message}>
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
        </FormField>
        <FormField id={fieldId('email')} label="Correo" hint="Aquí le llega el enlace para activar su cuenta, cuando la administración apruebe." error={errors.email?.message}>
          <input
            id={fieldId('email')}
            type="email"
            autoComplete="off"
            className={fieldClasses(!!errors.email)}
            {...fieldA11y(fieldId('email'), errors.email?.message)}
            {...emailField}
          />
        </FormField>
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
          <FormField id={fieldId('phone')} label="Teléfono" hint="Opcional" error={errors.phone?.message}>
            <input
              id={fieldId('phone')}
              type="tel"
              inputMode="tel"
              autoComplete="off"
              maxLength={18}
              placeholder="+56 9"
              className={fieldClasses(!!errors.phone)}
              {...fieldA11y(fieldId('phone'), errors.phone?.message)}
              {...phoneField}
            />
          </FormField>
          <FormField id={fieldId('age')} label="Edad" hint="Opcional" error={errors.age?.message}>
            <input
              id={fieldId('age')}
              type="text"
              inputMode="numeric"
              autoComplete="off"
              maxLength={3}
              className={fieldClasses(!!errors.age)}
              {...fieldA11y(fieldId('age'), errors.age?.message)}
              {...register('age')}
            />
          </FormField>
        </div>
      </BottomSheetBody>

      <BottomSheetFooter>
        <div className="flex gap-2.5 lg:justify-end">
          <button type="button" className={clsx(SECONDARY_BUTTON, 'flex-1 lg:flex-none')} onClick={onClose} disabled={invite.isPending}>
            Cancelar
          </button>
          <Button type="submit" color="brand" disabled={invite.isPending} className={clsx(BRAND_BUTTON_FIT, 'flex-[1.4] lg:flex-none')}>
            {invite.isPending ? 'Enviando…' : 'Enviar solicitud'}
          </Button>
        </div>
      </BottomSheetFooter>
    </form>
  )
}
