import { CheckIcon, MinusIcon } from '@heroicons/react/16/solid'
import { CheckCircleIcon, ExclamationCircleIcon } from '@heroicons/react/16/solid'
import { useMutation } from '@tanstack/react-query'
import clsx from 'clsx'
import { useEffect, useId, useState, type FormEvent } from 'react'
import { updateCurrentUserPassword } from '@/api/AuthAPI'
import { PasswordField } from '@/components/auth/PasswordField'
import { Button } from '@/components/ui/Button'
import { BRAND_BUTTON_FIT } from '@/components/visits/visitButtonStyles'
import { ApiError } from '@/helpers/httpErrors'
import { friendlyErrorMessage } from '@/helpers/friendlyError'
import { SectionHeader } from './ProfileParts'

const UPDATE_FAILED = 'No pudimos cambiar tu contraseña. Inténtalo de nuevo.'
/** Tope de un `setTimeout` (2^31 - 1 ms). */
const MAX_TIMEOUT_MS = 2_147_483_647

interface Requirement {
  label: string
  isMet: (newPassword: string, confirmation: string) => boolean
}

/** Las mismas reglas que valida el cambio de contraseña, una por una. */
const REQUIREMENTS: ReadonlyArray<Requirement> = [
  { label: 'Al menos 8 caracteres', isMet: (password) => password.length >= 8 },
  { label: 'Una mayúscula y una minúscula', isMet: (password) => /[A-Z]/.test(password) && /[a-z]/.test(password) },
  { label: 'Un número', isMet: (password) => /\d/.test(password) },
  { label: 'Las dos contraseñas coinciden', isMet: (password, confirmation) => password !== '' && password === confirmation },
]

function RequirementList({ password, confirmation }: { password: string; confirmation: string }) {
  return (
    <div className="flex flex-col gap-2">
      <p id="security-requirements-title" className="text-[13px] font-semibold text-fg">
        La contraseña nueva debe tener
      </p>
      <ul aria-labelledby="security-requirements-title" className="flex flex-col gap-2">
        {REQUIREMENTS.map((requirement) => {
          const met = requirement.isMet(password, confirmation)
          return (
            <li key={requirement.label} className={clsx('flex items-center gap-2.5 text-sm', met ? 'text-success' : 'text-fg-muted')}>
              <span
                aria-hidden="true"
                className={clsx('flex size-5 shrink-0 items-center justify-center rounded-full', met ? 'bg-success/14' : 'bg-surface-2')}
              >
                {met ? <CheckIcon className="size-3.5" /> : <MinusIcon className="size-3.5" />}
              </span>
              {requirement.label}
              <span className="sr-only">{met ? ' (cumplido)' : ' (pendiente)'}</span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/** Seguridad: cambiar la contraseña con la actual, con los requisitos marcándose mientras se escribe. */
export function SecuritySection() {
  const idPrefix = useId()
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  // Un 429 con tiempo de espera conocido: el envío se deshabilita hasta que pasa.
  const [blockedUntil, setBlockedUntil] = useState<number | null>(null)

  useEffect(() => {
    if (blockedUntil === null) return
    const timer = window.setTimeout(
      () => {
        setBlockedUntil(null)
        setError(null)
      },
      Math.min(Math.max(0, blockedUntil - Date.now()), MAX_TIMEOUT_MS),
    )
    return () => window.clearTimeout(timer)
  }, [blockedUntil])

  const mutation = useMutation({
    mutationFn: updateCurrentUserPassword,
    onSuccess: () => {
      setCurrent('')
      setNext('')
      setConfirmation('')
      setError(null)
      setBlockedUntil(null)
      setDone(true)
    },
    onError: (failure: Error) => {
      setDone(false)
      setError(friendlyErrorMessage(failure, UPDATE_FAILED))
      if (failure instanceof ApiError && failure.status === 429 && failure.retryAfterSeconds !== null) {
        setBlockedUntil(Date.now() + failure.retryAfterSeconds * 1000)
      }
    },
  })

  const allMet = REQUIREMENTS.every((requirement) => requirement.isMet(next, confirmation))
  const canSubmit = current !== '' && allMet && blockedUntil === null && !mutation.isPending

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!canSubmit) return
    setError(null)
    setDone(false)
    mutation.mutate({ current_password: current, password: next })
  }

  return (
    <div className="flex flex-col gap-6">
      <SectionHeader title="Seguridad" lead="Cambia la contraseña con la que entras a Vigilia." />

      <form onSubmit={submit} noValidate aria-label="Cambiar contraseña" className="flex flex-col gap-5 border-t border-hairline pt-6">
        <h3 className="text-base font-semibold text-fg">Cambiar contraseña</h3>
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,320px)]">
          <div className="flex flex-col gap-4">
            <PasswordField
              id={`${idPrefix}-current`}
              label="Contraseña actual"
              autoComplete="current-password"
              value={current}
              onChange={(event) => setCurrent(event.target.value)}
              readOnly={mutation.isPending}
            />
            <PasswordField
              id={`${idPrefix}-new`}
              label="Contraseña nueva"
              autoComplete="new-password"
              value={next}
              onChange={(event) => setNext(event.target.value)}
              readOnly={mutation.isPending}
            />
            <PasswordField
              id={`${idPrefix}-confirm`}
              label="Confirma la contraseña nueva"
              autoComplete="new-password"
              placeholder="Escríbela otra vez"
              value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)}
              readOnly={mutation.isPending}
            />
          </div>
          <RequirementList password={next} confirmation={confirmation} />
        </div>

        {error ? (
          <p role="alert" className="flex items-start gap-1.5 text-sm text-danger">
            <ExclamationCircleIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            {error}
          </p>
        ) : null}
        <div aria-live="polite">
          {done ? (
            <p role="status" className="flex items-start gap-1.5 text-sm text-success">
              <CheckCircleIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
              Listo, cambiaste tu contraseña.
            </p>
          ) : null}
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <Button type="submit" color="brand" className={clsx(BRAND_BUTTON_FIT, 'w-full sm:w-auto')} disabled={!canSubmit}>
            {mutation.isPending ? 'Cambiando…' : 'Cambiar contraseña'}
          </Button>
          <p className="text-xs text-fg-muted">Al cambiarla se cierran tus sesiones en otros equipos.</p>
        </div>
      </form>
    </div>
  )
}
