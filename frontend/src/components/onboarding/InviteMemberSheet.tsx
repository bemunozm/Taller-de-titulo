import { CheckIcon } from '@heroicons/react/16/solid'
import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { useEffect, useId, useRef, useState } from 'react'
import { useForm } from 'react-hook-form'
import { inviteFamilyMember } from '@/api/FamilyAPI'
import { BottomSheet, BottomSheetBody, BottomSheetFooter, BottomSheetHeader } from '@/components/ui/BottomSheet'
import { Button } from '@/components/ui/Button'
import { FormField } from '@/components/visits/VisitFormFields'
import { BRAND_BUTTON_FIT, SECONDARY_BUTTON, TEXT_BUTTON } from '@/components/visits/visitButtonStyles'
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
  /** La solicitud ya se envió; recibe el nombre de la persona (el asistente lo confirma en su lista). */
  onSent?: (name: string) => void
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
export function InviteMemberSheet({ open, onClose, onSent }: InviteMemberSheetProps) {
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
      <InviteBody key={session} onSavingChange={setSaving} onClose={handleClose} onSent={onSent} onInviteAnother={() => setSession((current) => current + 1)} />
    </BottomSheet>
  )
}

interface InviteBodyProps {
  onSent?: (name: string) => void
  onSavingChange: (saving: boolean) => void
  onClose: () => void
  onInviteAnother: () => void
}

type InviteStage = { kind: 'form' } | { kind: 'sent'; email: string; name: string }

function InviteBody({ onSent, onSavingChange, onClose, onInviteAnother }: InviteBodyProps) {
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
      const name = values.name.trim()
      setStage({ kind: 'sent', email: result.email ?? values.email.trim(), name })
      onSent?.(name)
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
    return <SentView email={stage.email} name={stage.name} onClose={onClose} onInviteAnother={onInviteAnother} />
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
        <div className="grid grid-cols-2 gap-3">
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

// ---------------------------------------------------------------------------------------------
// "Solicitud enviada"
// ---------------------------------------------------------------------------------------------

/** "Hoy, 9 de diciembre", en hora de Chile. */
function formatToday(): string {
  const label = new Intl.DateTimeFormat('es-CL', { day: 'numeric', month: 'long', timeZone: 'America/Santiago' }).format(new Date())
  return `Hoy, ${label}`
}

/** Entrada escalonada de un bloque de texto: sube 8 px y aparece (con movimiento reducido, sin efecto). */
const RISE = 'motion-safe:animate-confirm-rise'
const stagger = (delayMs: number) => ({ animationDelay: `${delayMs}ms` })

interface SentViewProps {
  email: string
  name: string
  onClose: () => void
  onInviteAnother: () => void
}

function SentView({ email, name, onClose, onInviteAnother }: SentViewProps) {
  const firstName = name.split(/\s+/)[0] ?? name
  const steps: ReadonlyArray<{ title: string; detail: string; state: 'done' | 'current' | 'next' }> = [
    { title: 'Enviaste la solicitud', detail: formatToday(), state: 'done' },
    { title: 'La administración la revisa', detail: 'Te avisamos cuando respondan.', state: 'current' },
    { title: `${firstName} activa su cuenta`, detail: 'Cuando la aprueben, le llega un correo con el enlace.', state: 'next' },
  ]

  // Al llegar, el foco va al título (solo para lectores de pantalla): se anuncia sin saltos visuales.
  const titleRef = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    titleRef.current?.focus({ preventScroll: true })
  }, [])

  return (
    <>
      {/* El título del diálogo queda para lectores de pantalla; el visible va centrado bajo el visto. */}
      <BottomSheetHeader title="Solicitud enviada" hideTitle titleRef={titleRef} />
      <BottomSheetBody className="flex flex-col items-center gap-5 pt-2">
        <div className="flex flex-col items-center gap-4 text-center">
          <span aria-hidden="true" className="flex size-28 items-center justify-center rounded-full bg-success/10 motion-safe:animate-confirm-circle">
            <span className="flex size-20 items-center justify-center rounded-full bg-success/15 text-success">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="size-10">
                <path d="M5 12.5l4.5 4.5L19 7.5" pathLength={1} strokeDasharray={1} className="motion-safe:animate-confirm-check" />
              </svg>
            </span>
          </span>
          <p aria-hidden="true" className={clsx('text-[22px] font-semibold tracking-[-0.01em] text-fg', RISE)} style={stagger(200)}>
            Solicitud enviada
          </p>
          <p className={clsx('text-[15px] text-fg-muted', RISE)} style={stagger(260)}>
            Pediste sumar a <span className="font-semibold text-fg">{name}</span> a tu hogar.
          </p>
        </div>

        <div role="status" className="flex w-full flex-col gap-4 rounded-2xl border border-hairline bg-surface p-4 shadow-card">
          <ol className="flex flex-col gap-4">
            {steps.map((step, position) => (
              <li key={step.title} className={clsx('relative flex items-start gap-3.5', RISE)} style={stagger(320 + position * 60)}>
                {/* La línea que une un paso con el siguiente (verde si el paso ya está hecho). */}
                {position < steps.length - 1 ? (
                  <span
                    aria-hidden="true"
                    className={clsx('absolute top-9 -bottom-3 left-4 w-0.5 -translate-x-1/2 rounded-full', step.state === 'done' ? 'bg-success/30' : 'bg-border')}
                  />
                ) : null}
                <span
                  aria-hidden="true"
                  className={clsx(
                    'flex size-8 shrink-0 items-center justify-center rounded-full text-[13px] font-semibold',
                    step.state === 'done' && 'bg-success/15 text-success',
                    step.state === 'current' && 'bg-brand text-brand-fg',
                    step.state === 'next' && 'bg-surface-2 text-fg-muted',
                  )}
                >
                  {step.state === 'done' ? <CheckIcon className="size-4" /> : position + 1}
                </span>
                <div className="flex min-w-0 flex-col gap-0.5">
                  <p className="text-[15px] font-semibold text-fg">{step.title}</p>
                  <p className="text-sm leading-snug text-fg-muted">{step.detail}</p>
                </div>
              </li>
            ))}
          </ol>
          <p className={clsx('border-t border-hairline pt-3 text-[13px] leading-snug text-fg-muted', RISE)} style={stagger(500)}>
            Todavía no se crea ninguna cuenta: la administración debe aprobar tu solicitud antes de que llegue el correo de activación a {email}. Te avisaremos cuando la revisen y puedes seguir su estado en la lista de tu hogar.
          </p>
        </div>
      </BottomSheetBody>
      <BottomSheetFooter>
        <div className="flex flex-col gap-1 lg:items-stretch">
          <Button type="button" color="brand" className={clsx(BRAND_BUTTON_FIT, 'w-full')} onClick={onClose}>
            Listo
          </Button>
          <button type="button" className={clsx(TEXT_BUTTON, 'w-full')} onClick={onInviteAnother}>
            Enviar otra solicitud
          </button>
        </div>
      </BottomSheetFooter>
    </>
  )
}
