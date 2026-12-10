import { KeyIcon } from '@heroicons/react/24/outline'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { validateToken } from '@/api/AuthAPI'
import NewPasswordForm, { type NewPasswordIntent } from '@/components/auth/NewPasswordForm'
import { RATE_LIMIT_MESSAGE } from '@/helpers/httpErrors'
import { PRIVACY_POLICY_ROUTE } from '@/helpers/privacyPolicy'

const ACCENT_LINK =
  'inline-flex min-h-11 items-center rounded-lg text-sm font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent'

/** Enlace de activación inválido o vencido: es una cuenta nueva, no hay "recuperación" que pedir. */
const ACTIVATION_INVALID = 'Tu enlace de activación no es válido o ya venció.'
const ACTIVATION_HELP = 'Pídele a la administración que te lo reenvíe.'

/**
 * Tarea #20: el token de recuperación ahora es opaco (better-auth) y llega como query param en el link del
 * email (`/auth/new-password?token=...`), ya no es un código de 6 dígitos que el usuario ingresaba a mano. Se
 * valida el token contra el backend antes de mostrar el formulario de nueva contraseña.
 *
 * El token se guarda solo en memoria y se quita de la barra de direcciones apenas se lee (queda `?intent=activate`
 * cuando corresponde): no se filtra por el historial ni por un pantallazo. Un refresco muestra "sin token".
 *
 * El enlace de una cuenta nueva trae además `intent=activate`: solo cambia los textos ("Crea tu contraseña") y a
 * dónde se sigue después. Con o sin él, el servidor valida lo mismo.
 */
export default function NewPasswordView() {
  const [searchParams] = useSearchParams()
  const location = useLocation()
  const navigate = useNavigate()
  const urlToken = searchParams.get('token') ?? ''
  const intent: NewPasswordIntent = searchParams.get('intent') === 'activate' ? 'activate' : 'reset'
  const activating = intent === 'activate'

  // Un token nuevo en la URL reemplaza al anterior; mientras no llegue otro, el de memoria sigue valiendo.
  const [token, setToken] = useState(urlToken)
  if (urlToken !== '' && urlToken !== token) setToken(urlToken)

  useEffect(() => {
    if (urlToken === '') return
    navigate({ pathname: location.pathname, search: activating ? '?intent=activate' : '' }, { replace: true })
  }, [urlToken, activating, location.pathname, navigate])

  // Consulta con clave por token y sin reintentos: tolera el doble montaje de StrictMode (una sola petición).
  const check = useQuery({
    queryKey: ['new-password-token', token],
    queryFn: async () => {
      await validateToken({ token })
      return true
    },
    enabled: token !== '',
    retry: false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  })

  const checking = token !== '' && check.isPending
  const isError = token !== '' && check.isError
  const isSuccess = token !== '' && check.isSuccess
  const rateLimited = isError && check.error.message === RATE_LIMIT_MESSAGE
  const activationInvalid = isError && activating && !rateLimited

  const showRetryHelp = !token || (isError && !activationInvalid)

  return (
    <div className="min-h-dvh bg-bg text-fg">
      <div className="mx-auto flex min-h-dvh w-full max-w-md flex-col px-5 pt-[max(1.25rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:justify-center sm:py-10">
        <span className="text-lg font-bold tracking-tight sm:mb-8">
          Vigil<span className="text-brand-light">IA+</span>
        </span>

        <main className="mt-8 flex flex-col gap-6 sm:mt-0 sm:rounded-[22px] sm:bg-surface sm:p-8 sm:shadow-card">
          <div className="flex flex-col gap-3">
            <span aria-hidden="true" className="flex size-12 items-center justify-center rounded-2xl bg-selected text-accent">
              <KeyIcon className="size-6" />
            </span>
            <h1 className="text-[26px] leading-tight font-semibold tracking-[-0.015em] text-balance text-fg sm:text-3xl">
              {activating ? 'Crea tu contraseña' : 'Restablecer contraseña'}
            </h1>
            <p className="text-[15px] leading-relaxed text-fg-muted">
              {!token && 'Este enlace no incluye un token de recuperación válido.'}
              {checking && 'Verificando tu enlace de recuperación...'}
              {isError && (activationInvalid ? ACTIVATION_INVALID : check.error.message || 'El enlace de recuperación es inválido o expiró.')}
              {isSuccess && (activating ? 'Es el último paso para activar tu cuenta. Después te ayudamos a dejarla lista.' : 'Ingresa tu nueva contraseña.')}
            </p>
            {activationInvalid ? <p className="text-[15px] leading-relaxed text-fg-muted">{ACTIVATION_HELP}</p> : null}
          </div>

          {checking && (
            <div className="flex items-center gap-3 text-sm text-fg-muted" role="status" aria-live="polite">
              <div className="size-5 animate-spin rounded-full border-2 border-brand border-t-transparent motion-reduce:animate-none" />
              <span className="sr-only">Verificando enlace, por favor espere</span>
            </div>
          )}

          {isSuccess && <NewPasswordForm token={token} intent={intent} />}

          {showRetryHelp && (
            <Link to="/auth/forgot-password" className={ACCENT_LINK}>
              Solicitar un nuevo enlace de recuperación
            </Link>
          )}
        </main>

        {/* Transparencia (Ley 21.719): la política es pública, también antes de iniciar sesión. */}
        <p className="mt-6 text-center text-xs text-fg-muted">
          <Link to={PRIVACY_POLICY_ROUTE} className="rounded underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
            Política de privacidad
          </Link>
        </p>
      </div>
    </div>
  )
}
