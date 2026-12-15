import { zodResolver } from '@hookform/resolvers/zod'
import { ClockIcon } from '@heroicons/react/24/outline'
import { ExclamationCircleIcon } from '@heroicons/react/16/solid'
import { useEffect, useId, useRef, useState } from 'react'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import { PasswordField } from '@/components/auth/PasswordField'
import { Button } from '@/components/ui/Button'
import { ConfirmInlineButton } from '@/components/ui/ConfirmInlineButton'
import { FormField } from '@/components/visits/VisitFormFields'
import { BRAND_BUTTON_FIT, SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import { fieldA11y, fieldClasses } from '@/components/visits/visitFieldUtils'
import {
  EMAIL_CHANGE_COPY,
  EMAIL_CHANGE_MESSAGES,
  activePendingEmailChange,
  describeEmailChangeError,
  formatPendingExpiry,
  msUntilExpiry,
} from '@/helpers/emailChange'
import { friendlyErrorMessage } from '@/helpers/friendlyError'
import { userEmailField } from '@/helpers/userForm'
import { useCancelEmailChange, useRequestEmailChange } from '@/hooks/useEmailChange'
import { useNow } from '@/hooks/useNow'
import type { User } from '@/types/index'

const emailChangeSchema = z.object({
  newEmail: userEmailField,
  currentPassword: z.string().min(1, 'Escribe tu contraseña actual.').max(128, 'La contraseña es demasiado larga.'),
})

type EmailChangeValues = z.infer<typeof emailChangeSchema>

const EMPTY_VALUES: EmailChangeValues = { newEmail: '', currentPassword: '' }
const CANCEL_FAILED = 'No pudimos cancelar el cambio de correo. Inténtalo de nuevo.'

/** Tope de un `setTimeout` (2^31 - 1 ms): un número mayor se dispara al instante. */
const MAX_TIMEOUT_MS = 2_147_483_647

/** Aviso breve que reemplaza al de pendiente cuando este desaparece por una razón que la persona debe saber. */
type PendingNotice = 'cancelled' | 'notPending' | 'expired'

const NOTICE_TEXT: Record<PendingNotice, string> = {
  cancelled: EMAIL_CHANGE_COPY.cancelled,
  notPending: EMAIL_CHANGE_COPY.notPending,
  expired: EMAIL_CHANGE_COPY.expired,
}

interface EmailChangeFieldProps {
  user: Pick<User, 'email' | 'pendingEmail' | 'pendingEmailExpiresAt'>
}

/**
 * El correo de la cuenta como dato, con el cambio en el mismo lugar (sin diálogo): correo nuevo y contraseña
 * actual; la dirección nueva recibe un enlace y el correo cambia cuando se abre. Con un cambio pendiente muestra
 * un aviso con "Cancelar cambio" y "Cambiar a otra dirección" (un pedido nuevo reemplaza al anterior).
 *
 * Va FUERA del formulario de datos personales: el correo ya no se edita ahí (el servidor responde 400).
 */
export function EmailChangeField({ user }: EmailChangeFieldProps) {
  const idPrefix = useId()
  const labelId = `${idPrefix}-label`
  const newEmailId = `${idPrefix}-new-email`
  const passwordId = `${idPrefix}-password`

  const now = useNow(30_000)
  // El reloj de `useNow` puede ir hasta 30 s atrás: el vencimiento se marca aparte, en el instante en que ocurre.
  const [expiredAt, setExpiredAt] = useState<string | null>(null)
  const livePending = activePendingEmailChange(user, now)
  const pending = livePending && livePending.expiresAt !== expiredAt ? livePending : null

  const [open, setOpen] = useState(false)
  const [generalError, setGeneralError] = useState<string | null>(null)
  const [notice, setNotice] = useState<PendingNotice | null>(null)
  // Un 429 con tiempo de espera conocido: el envío se deshabilita hasta que pasa.
  const [blockedUntil, setBlockedUntil] = useState<number | null>(null)
  // Qué recibe el foco en el próximo render: el aviso (tras enviar), el botón que abre el bloque (tras cerrar o cancelar).
  const [focusTarget, setFocusTarget] = useState<'notice' | 'opener' | 'openerAfterCancel' | null>(null)

  const noticeRef = useRef<HTMLDivElement>(null)
  const openerRef = useRef<HTMLButtonElement>(null)

  const request = useRequestEmailChange()
  const cancel = useCancelEmailChange()

  const {
    register,
    handleSubmit,
    reset,
    setError,
    clearErrors,
    formState: { errors },
  } = useForm<EmailChangeValues>({ resolver: zodResolver(emailChangeSchema), defaultValues: EMPTY_VALUES })

  useEffect(() => {
    if (focusTarget === 'notice' && pending) noticeRef.current?.focus()
    else if (focusTarget === 'opener' && !open) openerRef.current?.focus()
    // Tras cancelar hay que esperar a que el aviso desaparezca: hasta entonces el botón que existe es otro.
    else if (focusTarget === 'openerAfterCancel' && !pending && !open) openerRef.current?.focus()
    else return
    setFocusTarget(null)
  }, [focusTarget, pending, open])

  useEffect(() => {
    if (open) document.getElementById(newEmailId)?.focus()
  }, [open, newEmailId])

  const liveExpiresAt = livePending?.expiresAt ?? null
  useEffect(() => {
    if (liveExpiresAt === null) return
    const timer = window.setTimeout(() => {
      if (msUntilExpiry(liveExpiresAt, new Date()) > 0) return
      setExpiredAt(liveExpiresAt)
      setNotice('expired')
      // Si el foco estaba en el aviso que desaparece, pasa al botón que lo reemplaza.
      if (noticeRef.current?.contains(document.activeElement)) setFocusTarget('openerAfterCancel')
    }, Math.min(msUntilExpiry(liveExpiresAt, new Date()), MAX_TIMEOUT_MS))
    return () => window.clearTimeout(timer)
  }, [liveExpiresAt])

  useEffect(() => {
    if (blockedUntil === null) return
    const timer = window.setTimeout(
      () => {
        setBlockedUntil(null)
        setGeneralError(null)
      },
      Math.min(Math.max(0, blockedUntil - Date.now()), MAX_TIMEOUT_MS),
    )
    return () => window.clearTimeout(timer)
  }, [blockedUntil])

  const openForm = () => {
    setNotice(null)
    setGeneralError(null)
    setOpen(true)
  }

  const closeForm = () => {
    reset(EMPTY_VALUES)
    setGeneralError(null)
    request.reset()
    setOpen(false)
    setFocusTarget('opener')
  }

  const onSubmit = (values: EmailChangeValues) => {
    setGeneralError(null)
    const newEmail = values.newEmail.trim()
    if (newEmail.toLowerCase() === user.email.trim().toLowerCase()) {
      setError('newEmail', { type: 'same', message: EMAIL_CHANGE_MESSAGES.sameEmail })
      document.getElementById(newEmailId)?.focus()
      return
    }
    request.mutate(
      { newEmail, currentPassword: values.currentPassword },
      {
        onSuccess: () => {
          // La contraseña no queda ni en el formulario ni en las variables de la mutación.
          reset(EMPTY_VALUES)
          request.reset()
          setBlockedUntil(null)
          setNotice(null)
          setOpen(false)
          setFocusTarget('notice')
        },
        onError: (error) => {
          request.reset()
          const view = describeEmailChangeError(error)
          if (view.waitSeconds !== null) setBlockedUntil(Date.now() + view.waitSeconds * 1000)
          if (view.target === 'password') {
            setError('currentPassword', { type: 'server', message: view.message })
            document.getElementById(passwordId)?.focus()
          } else if (view.target === 'email') {
            setError('newEmail', { type: 'server', message: view.message })
            document.getElementById(newEmailId)?.focus()
          } else {
            setGeneralError(view.message)
          }
        },
      },
    )
  }

  const cancelPending = () => {
    setGeneralError(null)
    cancel.mutate(undefined, {
      // Con `cancelled: false` ya no había nada pendiente (venció, lo confirmaron o se canceló desde otro equipo): se dice
      // tal cual y las cachés del usuario ya se refrescaron en el hook.
      onSuccess: (result) => {
        setNotice(result.cancelled ? 'cancelled' : 'notPending')
        setFocusTarget('openerAfterCancel')
      },
      onError: (error) => setGeneralError(friendlyErrorMessage(error, CANCEL_FAILED)),
    })
  }

  const emailRegister = register('newEmail', { onChange: () => clearErrors('newEmail') })
  const passwordRegister = register('currentPassword', { onChange: () => clearErrors('currentPassword') })

  return (
    <section aria-labelledby={labelId} className="flex flex-col gap-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between sm:gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          <span id={labelId} className="text-[13px] font-semibold text-fg">
            Correo
          </span>
          <p className="text-[15px] break-all text-fg">{user.email}</p>
        </div>
        {!open && !pending ? (
          <button ref={openerRef} type="button" onClick={openForm} className={`${SECONDARY_BUTTON} w-full sm:w-auto`}>
            Cambiar correo
          </button>
        ) : null}
      </div>

      {pending ? (
        <div
          ref={noticeRef}
          role="status"
          tabIndex={-1}
          className="flex flex-col gap-3 rounded-xl border border-border bg-surface-2 p-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <p className="flex items-start gap-2.5 text-sm leading-relaxed text-fg">
            <ClockIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-accent" />
            <span>
              Cambio pendiente: si la dirección <strong className="font-semibold whitespace-nowrap">{pending.email}</strong> puede usarse, le llegará un
              enlace. Vence {formatPendingExpiry(pending.expiresAt, now)}. {EMAIL_CHANGE_COPY.pendingHint}
            </span>
          </p>
          {!open ? (
            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
              <ConfirmInlineButton
                confirmLabel="Confirmar cancelación"
                onConfirm={cancelPending}
                busy={cancel.isPending}
                busyLabel="Cancelando…"
                className="w-full sm:w-auto"
              >
                Cancelar cambio
              </ConfirmInlineButton>
              <button ref={openerRef} type="button" onClick={openForm} className={`${SECONDARY_BUTTON} w-full sm:w-auto`}>
                Cambiar a otra dirección
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {notice && !pending && !open ? (
        <p role="status" className="text-sm text-fg-muted">
          {NOTICE_TEXT[notice]}
        </p>
      ) : null}

      {open ? (
        <form
          onSubmit={handleSubmit(onSubmit)}
          noValidate
          aria-label="Cambiar correo"
          className="flex flex-col gap-4 rounded-xl border border-border bg-surface p-4"
        >
          <p className="text-sm leading-relaxed text-fg-muted">
            Si la dirección nueva puede usarse, le llegará un enlace. Tu correo cambia cuando lo confirmes.
            {pending ? ' Un pedido nuevo reemplaza al anterior.' : ''}
          </p>

          <FormField id={newEmailId} label="Correo nuevo" error={errors.newEmail?.message}>
            <input
              {...emailRegister}
              id={newEmailId}
              type="email"
              inputMode="email"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-required="true"
              readOnly={request.isPending}
              className={fieldClasses(!!errors.newEmail)}
              {...fieldA11y(newEmailId, errors.newEmail?.message)}
            />
          </FormField>

          <PasswordField
            id={passwordId}
            label="Tu contraseña actual"
            autoComplete="current-password"
            readOnly={request.isPending}
            error={errors.currentPassword?.message}
            {...passwordRegister}
          />

          {generalError ? (
            <p role="alert" className="flex items-start gap-1.5 text-sm text-danger">
              <ExclamationCircleIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
              {generalError}
            </p>
          ) : null}

          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button type="button" onClick={closeForm} disabled={request.isPending} className={`${SECONDARY_BUTTON} w-full sm:w-auto`}>
              Cancelar
            </button>
            <Button type="submit" color="brand" className={`${BRAND_BUTTON_FIT} w-full sm:w-auto`} disabled={request.isPending || blockedUntil !== null}>
              {request.isPending ? 'Enviando…' : 'Enviar enlace'}
            </Button>
          </div>
        </form>
      ) : null}

      {!open && generalError ? (
        <p role="alert" className="flex items-start gap-1.5 text-sm text-danger">
          <ExclamationCircleIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          {generalError}
        </p>
      ) : null}
    </section>
  )
}
