import {
  ArrowTopRightOnSquareIcon,
  BuildingOfficeIcon,
  CheckIcon,
  DocumentTextIcon,
  GlobeAltIcon,
  TableCellsIcon,
  UserGroupIcon,
  ViewfinderCircleIcon,
} from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { useEffect, useId, useRef, useState, type ComponentType, type SVGProps } from 'react'
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom'
import { SessionUnavailable } from '@/components/auth/SessionUnavailable'
import { LegalAcceptanceLabel } from '@/components/privacy/LegalAcceptanceLabel'
import { PrivacySummaryList } from '@/components/privacy/PrivacySummaryList'
import { Button } from '@/components/ui/Button'
import { BRAND_BUTTON_FIT } from '@/components/visits/visitButtonStyles'
import { friendlyErrorMessage } from '@/helpers/friendlyError'
import { homePathFor, needsPolicyAcceptance, policyAcceptanceMode } from '@/helpers/homePath'
import { currentPrivacyVersion, currentTermsVersion, hasAcceptedCurrentPrivacy, hasAcceptedCurrentTerms, termsVersionToAccept } from '@/helpers/onboarding'
import { PRIVACY_POLICY_EFFECTIVE_DATE_LABEL, PRIVACY_POLICY_ROUTE, PRIVACY_POLICY_VERSION, PROFILE_PRIVACY_PATH } from '@/helpers/privacyPolicy'
import { safeReturnPath } from '@/helpers/safeReturnPath'
import { getApiErrorStatus } from '@/helpers/httpErrors'
import { POLICY_CHANGED_MESSAGE, isLegalVersionOutdated, useAcceptPrivacyPolicy } from '@/hooks/useAcceptPrivacyPolicy'
import { useSessionGate } from '@/hooks/useSessionGate'
import { useLogout } from '@/hooks/useLogout'
import { TERMS_ROUTE } from '@/legal/legalVersions'
import type { User } from '@/types/index'

type Icon = ComponentType<SVGProps<SVGSVGElement>>

/** Lo que cambió en esta versión (6.0). Solo se muestra cuando la versión vigente es la que esta aplicación conoce. */
const WHAT_CHANGED: ReadonlyArray<{ icon: Icon; title: string; detail: string }> = [
  {
    icon: DocumentTextIcon,
    title: 'Condiciones de uso',
    detail: 'Ahora hay unas condiciones de uso de la aplicación, aparte de la política. Se aceptan junto con ella.',
  },
  {
    icon: BuildingOfficeIcon,
    title: 'Responsable y encargado',
    detail: 'Se identifica quién decide sobre tus datos (la comunidad) y quién opera la plataforma, con su contacto.',
  },
  {
    icon: TableCellsIcon,
    title: 'Cada tratamiento, con su base legal',
    detail: 'Una tabla dice qué datos se usan, para qué, con qué fundamento y por cuánto tiempo.',
  },
  {
    icon: UserGroupIcon,
    title: 'Menores y cookies',
    detail: 'Cómo se tratan los datos de niños, niñas y adolescentes, y qué guarda la aplicación en tu equipo.',
  },
  {
    icon: GlobeAltIcon,
    title: 'Proveedores y transferencias',
    detail: 'Los proveedores se nombran, y cada traspaso de datos fuera de Chile indica su garantía.',
  },
  {
    icon: ViewfinderCircleIcon,
    title: 'Autorización del rostro, versión 2.0',
    detail: 'El texto que autoriza el registro de tu rostro explica mejor qué se guarda y para qué. Si ya lo habías autorizado, se te pedirá de nuevo en Mi perfil.',
  },
  { icon: CheckIcon, title: 'Lo demás sigue igual', detail: 'Tus datos, vehículos, visitas e imágenes de cámaras se tratan como antes.' },
]

const SESSION_ENDED_MESSAGE = 'Tu sesión terminó. Inicia sesión de nuevo para continuar.'
const ACCEPT_FAILED_MESSAGE = 'No pudimos registrar tu aceptación. Inténtalo de nuevo.'

const LINK_CLASS =
  'inline-flex min-h-11 items-center gap-1.5 self-start rounded-lg text-sm font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:underline'

function Spinner() {
  return (
    <div role="status" className="flex min-h-dvh items-center justify-center bg-bg">
      <div className="h-8 w-8 animate-spin rounded-full border-4 border-solid border-fg-muted border-r-transparent motion-reduce:animate-[spin_1.5s_linear_infinite]" />
      <span className="sr-only">Cargando...</span>
    </div>
  )
}

function readFrom(state: unknown): unknown {
  return typeof state === 'object' && state !== null ? (state as Record<string, unknown>).from : null
}

/**
 * `/policy-update`: la política de privacidad vigente no está aceptada. Fuera del armazón de la app (sin menú):
 * quien llega aquí puede leerla, aceptarla o salir. El residente, que no puede usar la app sin aceptar, además
 * puede ir a ver o descargar sus datos; el personal puede dejarlo para después ("Ahora no"). Sin sesión va al login; si
 * no hace falta aceptar nada va a donde iba (una ruta interna segura) o a su inicio, así la pantalla no se puede
 * revisitar por la URL.
 */
export function PolicyUpdateView() {
  const session = useSessionGate()
  const location = useLocation()

  if (session.status === 'loading') return <Spinner />
  if (session.status === 'rejected') return <Navigate to="/auth/login" replace />
  if (session.status === 'unavailable') return <SessionUnavailable retrying={session.retrying} onRetry={session.retry} />

  const { user } = session
  const destination = safeReturnPath(readFrom(location.state)) ?? homePathFor(user)
  if (!needsPolicyAcceptance(user)) return <Navigate to={destination} replace />

  return <PolicyUpdateScreen user={user} destination={destination} />
}

interface PolicyUpdateScreenProps {
  user: User
  destination: string
}

function PolicyUpdateScreen({ user, destination }: PolicyUpdateScreenProps) {
  const navigate = useNavigate()
  const logout = useLogout()
  const checkboxId = useId()
  const titleRef = useRef<HTMLHeadingElement>(null)
  const version = currentPrivacyVersion(user)
  const termsVersion = currentTermsVersion(user)
  const termsPending = !hasAcceptedCurrentTerms(user)
  // Solo cambiaron los términos de uso: la política ya está al día y no se la presenta como cambiada.
  const policyPending = !hasAcceptedCurrentPrivacy(user)
  const scope = policyPending && termsPending ? 'both' : termsPending ? 'terms' : 'policy'
  const firstTime = user.privacyPolicyAcceptedVersion == null
  const optional = policyAcceptanceMode(user) === 'notice'
  const [checked, setChecked] = useState(false)
  const [loggingOut, setLoggingOut] = useState(false)
  // Si la versión vigente cambia mientras la persona está aquí (se relee la sesión), el visto bueno ya no vale.
  const versionsKey = `${version}|${termsVersion}`
  const [seenVersion, setSeenVersion] = useState(versionsKey)
  if (seenVersion !== versionsKey) {
    setSeenVersion(versionsKey)
    setChecked(false)
  }

  useEffect(() => {
    titleRef.current?.focus()
  }, [])

  const accept = useAcceptPrivacyPolicy({ privacy: version, terms: termsVersionToAccept(user) }, {
    onAccepted: () => navigate(destination, { replace: true }),
    onVersionChanged: () => setChecked(false),
  })

  const known = version === PRIVACY_POLICY_VERSION
  const versionLine = known ? `Versión ${version}, vigente desde el ${PRIVACY_POLICY_EFFECTIVE_DATE_LABEL}.` : `Versión ${version}.`
  const busy = accept.isPending || loggingOut
  const sessionEnded = accept.isError && getApiErrorStatus(accept.error) === 401

  const submit = () => {
    if (!checked || busy) return
    accept.mutate()
  }
  const leave = async () => {
    setLoggingOut(true)
    try {
      await logout()
    } finally {
      setLoggingOut(false)
    }
  }

  let errorText: string | null = null
  if (accept.isError) {
    if (sessionEnded) errorText = SESSION_ENDED_MESSAGE
    else if (isLegalVersionOutdated(accept.error)) errorText = POLICY_CHANGED_MESSAGE
    else errorText = friendlyErrorMessage(accept.error, ACCEPT_FAILED_MESSAGE)
  }

  return (
    <main className="flex h-dvh flex-col items-center bg-bg md:h-auto md:min-h-dvh md:justify-center md:gap-6 md:p-8">
      <p aria-hidden="true" className="hidden text-lg font-bold tracking-tight text-fg md:block">
        Vigil<span className="text-brand-light">IA+</span>
      </p>

      <div className="flex min-h-0 w-full max-w-[560px] flex-1 flex-col md:max-h-[calc(100dvh-9rem)] md:flex-none md:overflow-hidden md:rounded-[22px] md:border md:border-hairline md:bg-surface md:shadow-card">
        {/* `relative`: el texto solo para lectores (sr-only, absoluto) no debe escaparse del área con scroll. */}
        <div className="relative flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-5 pt-6 pb-6 md:px-9 md:pt-8 md:pb-6">
          <p aria-hidden="true" className="text-lg font-bold tracking-tight text-fg md:hidden">
            Vigil<span className="text-brand-light">IA+</span>
          </p>

          <div className="flex flex-col gap-2">
            <h1 ref={titleRef} tabIndex={-1} className="text-2xl leading-tight font-semibold tracking-[-0.02em] text-balance text-fg outline-none md:text-[28px]">
              {scope === 'terms'
                ? 'Actualizamos las condiciones de uso'
                : `${firstTime ? 'Antes de seguir, revisa la política de privacidad' : 'Actualizamos la política de privacidad'}${termsPending ? ' y las condiciones de uso' : ''}`}
            </h1>
            <p className="text-[15px] leading-relaxed text-fg-muted">
              {scope === 'terms'
                ? 'Las condiciones de uso de la aplicación cambiaron o aún no las aceptas. Léelas antes de continuar.'
                : `${firstTime ? 'Es un resumen: la política completa está disponible.' : 'Antes de seguir, revisa lo que cambió.'} ${versionLine}`}
            </p>
          </div>

          <div className="-mt-1 flex flex-col">
            {policyPending ? (
              <a href={PRIVACY_POLICY_ROUTE} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>
                Leer la política completa
                <ArrowTopRightOnSquareIcon aria-hidden="true" className="size-4" />
                <span className="sr-only">(se abre en una pestaña nueva)</span>
              </a>
            ) : null}
            {termsPending ? (
              <a href={TERMS_ROUTE} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>
                Leer las condiciones de uso
                <ArrowTopRightOnSquareIcon aria-hidden="true" className="size-4" />
                <span className="sr-only">(se abre en una pestaña nueva)</span>
              </a>
            ) : null}
            {optional ? null : (
              <Link to={PROFILE_PRIVACY_PATH} className={LINK_CLASS}>
                No acepto: ver o descargar mis datos
              </Link>
            )}
          </div>

          {policyPending ? (
            <p className="text-xs leading-relaxed text-fg-muted">El registro de tu rostro es opcional y se autoriza aparte, más adelante. Aceptar esta política no lo autoriza.</p>
          ) : null}

          {!policyPending ? (
            <p className="text-[15px] leading-relaxed text-fg-muted">La política de privacidad no cambió: solo hay que aceptar las condiciones de uso.</p>
          ) : firstTime ? (
            <PrivacySummaryList />
          ) : known ? (
            <section aria-labelledby={`${checkboxId}-changed`} className="rounded-2xl bg-bg px-5 pt-2 pb-3">
              <h2 id={`${checkboxId}-changed`} className="pt-3 pb-1 text-xs font-semibold tracking-wider text-fg-muted uppercase">
                Qué cambió
              </h2>
              <ul className="flex flex-col divide-y divide-hairline">
                {WHAT_CHANGED.map(({ icon: ChangeIcon, title, detail }) => (
                  <li key={title} className="flex items-start gap-3.5 py-3.5">
                    <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-fg-muted">
                      <ChangeIcon className="size-[18px]" />
                    </span>
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <b className="text-[15px] font-semibold text-fg">{title}</b>
                      <span className="text-sm leading-relaxed text-fg-muted">{detail}</span>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ) : (
            <p className="text-[15px] leading-relaxed text-fg-muted">La política o las condiciones de uso cambiaron desde la última vez que las aceptaste. Léelas completas antes de continuar.</p>
          )}
        </div>

        <div className="flex shrink-0 flex-col gap-3 border-t border-hairline bg-surface px-5 pt-3.5 pb-[max(1rem,env(safe-area-inset-bottom))] md:px-9 md:pb-5">
          <label htmlFor={checkboxId} className="flex min-h-11 cursor-pointer items-center gap-3">
            <input
              id={checkboxId}
              type="checkbox"
              checked={checked}
              disabled={busy}
              onChange={(event) => setChecked(event.target.checked)}
              className="size-5 shrink-0 accent-(--color-brand)"
            />
            <span className="text-[15px] leading-snug font-medium text-fg">
              <LegalAcceptanceLabel privacyVersion={version} scope={scope} />
            </span>
          </label>

          <div role="status" className="flex flex-wrap items-center gap-x-3 text-sm font-medium text-danger empty:hidden">
            {errorText ? <p>{errorText}</p> : null}
            {sessionEnded ? (
              <button
                type="button"
                onClick={() => navigate('/auth/login', { replace: true })}
                className="inline-flex min-h-11 items-center rounded-lg px-1 font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                Iniciar sesión
              </button>
            ) : null}
          </div>

          <div className="flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={optional ? () => navigate(destination, { replace: true }) : () => void leave()}
              disabled={busy}
              className={clsx(
                'inline-flex min-h-11 items-center rounded-xl px-2 text-sm font-semibold text-accent',
                'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50',
                'pointer-fine:hover:bg-surface-2',
              )}
            >
              {optional ? 'Ahora no' : 'Cerrar sesión'}
            </button>
            <Button type="button" color="brand" className={clsx(BRAND_BUTTON_FIT, 'min-w-[200px] max-sm:flex-1')} disabled={!checked || busy} onClick={submit}>
              {accept.isPending ? 'Registrando…' : 'Aceptar y continuar'}
            </Button>
          </div>
        </div>
      </div>
    </main>
  )
}
