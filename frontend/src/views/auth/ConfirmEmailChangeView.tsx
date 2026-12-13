import { CheckCircleIcon, EnvelopeIcon, ExclamationTriangleIcon } from '@heroicons/react/24/outline'
import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { EMAIL_CHANGE_COPY, EMAIL_CHANGE_MESSAGES } from '@/helpers/emailChange'
import { friendlyErrorMessage } from '@/helpers/friendlyError'
import { ApiError } from '@/helpers/httpErrors'
import { PRIVACY_POLICY_ROUTE } from '@/helpers/privacyPolicy'
import { useConfirmEmailChange } from '@/hooks/useEmailChange'
import { useLogout } from '@/hooks/useLogout'
import { useSessionGate } from '@/hooks/useSessionGate'
import type { EmailChangeConfirmed } from '@/types/emailChange'

const PRIMARY_BUTTON =
  'inline-flex min-h-11 w-full items-center justify-center rounded-xl bg-brand px-4 text-sm font-semibold text-brand-fg transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] active:bg-brand-active motion-reduce:transition-none motion-reduce:active:scale-100 pointer-fine:hover:bg-brand-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60 disabled:active:scale-100'
const SECONDARY_BUTTON =
  'inline-flex min-h-11 w-full items-center justify-center rounded-xl border border-border bg-surface px-4 text-sm font-semibold text-fg transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100 pointer-fine:hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60 disabled:active:scale-100'

const PROFILE_PATH = '/my-profile'
const LOGIN_PATH = '/auth/login'

/** Un fallo de red, del servidor o del límite de intentos no gastó el token: tiene sentido volver a intentarlo. */
function isRetryable(error: unknown): boolean {
  return error instanceof ApiError && (error.status === null || error.status === 429 || error.status >= 500)
}

type Outcome = { kind: 'success'; result: EmailChangeConfirmed } | { kind: 'failure'; error: unknown }

/**
 * Página pública a la que lleva el enlace del correo de la dirección nueva (`?token=...`). Puede abrirse en otro
 * equipo o sin sesión.
 *
 * Abrir la página NO confirma nada: un filtro de correo o un antivirus que sigue los enlaces con un navegador real
 * no debe gastar el token. Al cargar se lee el token, se quita de la barra y se espera el clic en "Confirmar este
 * correo"; la petición sale SOLO con ese clic y una vez por clic. El token vive solo en el estado de esta pantalla
 * hasta que se resuelve (con éxito o con un rechazo definitivo); después no queda ni aquí ni en la caché.
 * Un refresco o volver atrás no tiene token: se explica sin llamar al servidor.
 */
export default function ConfirmEmailChangeView() {
  const [searchParams] = useSearchParams()
  const location = useLocation()
  const navigate = useNavigate()
  const urlToken = searchParams.get('token') ?? ''

  const [token, setToken] = useState(urlToken)
  if (urlToken !== '' && urlToken !== token) setToken(urlToken)

  useEffect(() => {
    if (urlToken === '') return
    navigate({ pathname: location.pathname, search: '' }, { replace: true })
  }, [urlToken, location.pathname, navigate])

  const { mutate, reset, isPending } = useConfirmEmailChange()
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  // Un reintento tras un fallo de red: la primera respuesta pudo perderse aunque el cambio sí se aplicara.
  const [retriedAfterNetworkError, setRetriedAfterNetworkError] = useState(false)
  const inFlight = useRef(false)

  const confirm = () => {
    if (inFlight.current || token === '') return
    inFlight.current = true
    if (outcome?.kind === 'failure' && isRetryable(outcome.error)) setRetriedAfterNetworkError(true)
    setOutcome(null)
    mutate(token, {
      onSuccess: (result) => {
        inFlight.current = false
        setOutcome({ kind: 'success', result })
        setToken('')
        reset()
      },
      onError: (error) => {
        inFlight.current = false
        setOutcome({ kind: 'failure', error })
        if (!isRetryable(error)) setToken('')
        reset()
      },
    })
  }

  const gate = useSessionGate()
  const hasSession = gate.status === 'ready'
  const sessionLoading = gate.status === 'loading'
  const logout = useLogout()
  const [loggingOut, setLoggingOut] = useState(false)
  const signOutAndGoToLogin = async () => {
    setLoggingOut(true)
    await logout()
    setLoggingOut(false)
  }

  const success = outcome?.kind === 'success' ? outcome.result : null
  const failure = outcome?.kind === 'failure' ? outcome.error : null
  const phase: 'prompt' | 'success' | 'failure' | 'missing' = success ? 'success' : failure ? 'failure' : token === '' ? 'missing' : 'prompt'
  const sessionKept = success?.sessionKept === true
  const otherAccountOpen = success !== null && !sessionKept && hasSession
  const canRetry = failure !== null && isRetryable(failure) && token !== ''

  const headingRef = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (phase !== 'prompt') headingRef.current?.focus()
  }, [phase])

  const failureMessage = failure !== null ? friendlyErrorMessage(failure, EMAIL_CHANGE_MESSAGES.invalidLink) : ''
  const genericRejection = failure instanceof ApiError && failure.status === 400
  const heading =
    phase === 'success'
      ? 'Correo confirmado'
      : phase === 'failure'
        ? 'No pudimos confirmar el cambio'
        : phase === 'missing'
          ? 'Este enlace no se puede usar'
          : 'Confirma tu correo nuevo'
  const Icon = phase === 'success' ? CheckCircleIcon : phase === 'prompt' ? EnvelopeIcon : ExclamationTriangleIcon
  const problem = phase === 'failure' || phase === 'missing'

  // Sin sesión en este equipo se lleva a iniciar sesión; con ella, a Mi perfil.
  const homeLink = (
    <Link to={hasSession ? PROFILE_PATH : LOGIN_PATH} className={canRetry ? SECONDARY_BUTTON : PRIMARY_BUTTON}>
      {hasSession ? 'Ir a Mi perfil' : 'Iniciar sesión'}
    </Link>
  )

  return (
    <div className="min-h-dvh bg-bg text-fg">
      <div className="mx-auto flex min-h-dvh w-full max-w-md flex-col px-5 pt-[max(1.25rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:justify-center sm:py-10">
        <span className="text-lg font-bold tracking-tight sm:mb-8">
          Vigil<span className="text-brand-light">IA+</span>
        </span>

        <main className="mt-8 flex flex-col gap-6 sm:mt-0 sm:rounded-[22px] sm:bg-surface sm:p-8 sm:shadow-card">
          <div className="flex flex-col gap-3">
            <span
              aria-hidden="true"
              className={`flex size-12 items-center justify-center rounded-2xl ${problem ? 'bg-surface-2 text-danger' : 'bg-selected text-accent'}`}
            >
              <Icon className="size-6" />
            </span>
            <h1
              ref={headingRef}
              tabIndex={-1}
              className="text-[26px] leading-tight font-semibold tracking-[-0.015em] text-balance text-fg focus:outline-none sm:text-3xl"
            >
              {heading}
            </h1>

            {phase === 'prompt' ? (
              <p className="text-[15px] leading-relaxed text-fg-muted">
                Al confirmar, esta dirección pasará a ser el correo de tu cuenta de Vigilia. Si no pediste este cambio, cierra esta página: no pasará
                nada.
              </p>
            ) : null}

            {success ? (
              <div role="status" className="flex flex-col gap-3 text-[15px] leading-relaxed text-fg-muted">
                <p>
                  Tu correo ahora es <strong className="font-semibold whitespace-nowrap text-fg">{success.email}</strong>.
                  {sessionKept ? '' : ' Inicia sesión con la dirección nueva.'}
                </p>
                {success.otherSessionsRevoked ? null : <p>{EMAIL_CHANGE_MESSAGES.sessionsNotClosed}</p>}
                {otherAccountOpen ? <p>{EMAIL_CHANGE_COPY.otherAccountOpen}</p> : null}
              </div>
            ) : null}

            {phase === 'failure' ? (
              <div role="alert" className="flex flex-col gap-3 text-[15px] leading-relaxed text-fg-muted">
                <p>{failureMessage}</p>
                {genericRejection && retriedAfterNetworkError ? <p>{EMAIL_CHANGE_COPY.maybeAlreadyConfirmed}</p> : null}
              </div>
            ) : null}

            {phase === 'missing' ? <p className="text-[15px] leading-relaxed text-fg-muted">{EMAIL_CHANGE_COPY.missingLink}</p> : null}
          </div>

          {phase === 'prompt' ? (
            <div className="flex flex-col gap-2">
              <button type="button" onClick={confirm} disabled={isPending} aria-busy={isPending} className={PRIMARY_BUTTON}>
                {isPending ? 'Confirmando…' : 'Confirmar este correo'}
              </button>
              <Link to={hasSession ? PROFILE_PATH : LOGIN_PATH} className={SECONDARY_BUTTON}>
                No fui yo
              </Link>
            </div>
          ) : null}

          {success ? (
            <div className="flex flex-col gap-2">
              {sessionKept ? (
                <Link to={PROFILE_PATH} className={PRIMARY_BUTTON}>
                  Ir a mi perfil
                </Link>
              ) : sessionLoading ? (
                <div aria-hidden="true" className="h-11 animate-pulse rounded-xl bg-surface-2 motion-reduce:animate-none" />
              ) : otherAccountOpen ? (
                <button type="button" onClick={signOutAndGoToLogin} disabled={loggingOut} aria-busy={loggingOut} className={PRIMARY_BUTTON}>
                  {loggingOut ? 'Cerrando sesión…' : 'Cerrar sesión e iniciar con la dirección nueva'}
                </button>
              ) : (
                <Link to={LOGIN_PATH} className={PRIMARY_BUTTON}>
                  Iniciar sesión
                </Link>
              )}
            </div>
          ) : null}

          {phase === 'failure' || phase === 'missing' ? (
            <div className="flex flex-col gap-2">
              {canRetry ? (
                <button type="button" onClick={confirm} disabled={isPending} aria-busy={isPending} className={PRIMARY_BUTTON}>
                  {isPending ? 'Confirmando…' : 'Intentar de nuevo'}
                </button>
              ) : null}
              {homeLink}
            </div>
          ) : null}
        </main>

        {/* Transparencia (Ley 21.719): la política es pública, también antes de iniciar sesión. */}
        <p className="mt-6 text-center text-xs text-fg-muted">
          <Link to={PRIVACY_POLICY_ROUTE} className="inline-flex min-h-11 items-center rounded underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
            Política de privacidad
          </Link>
        </p>
      </div>
    </div>
  )
}
