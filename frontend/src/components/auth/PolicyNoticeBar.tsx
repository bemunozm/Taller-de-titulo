import { Link, useLocation } from 'react-router-dom'
import { PageContainer } from '@/components/shell/PageContainer'
import { POLICY_UPDATE_PATH, policyAcceptanceMode } from '@/helpers/homePath'
import { hasAcceptedCurrentPrivacy } from '@/helpers/onboarding'
import { useAuth } from '@/hooks/useAuth'

/**
 * Franja del personal (administrador, conserje, seguridad…) cuando la política vigente no está aceptada: no
 * bloquea ni redirige a nadie. Una sola línea en escritorio y dos como máximo en celular, sin modal; no se puede
 * descartar para siempre y lleva a `/policy-update`, donde puede aceptar y volver a donde estaba. Se monta dentro
 * del armazón de la app, sobre el contenido.
 */
export function PolicyNoticeBar() {
  const { data: user } = useAuth()
  const location = useLocation()

  if (policyAcceptanceMode(user) !== 'notice') return null

  const firstTime = user?.privacyPolicyAcceptedVersion == null
  // La política está al día: lo pendiente son las condiciones de uso.
  const onlyTerms = hasAcceptedCurrentPrivacy(user)
  const from = `${location.pathname}${location.search}${location.hash}`

  return (
    <aside aria-label="Política de privacidad" className="border-b border-hairline bg-surface-2">
      <PageContainer className="flex items-center justify-between gap-3 py-0">
        <p className="min-w-0 text-sm leading-snug text-fg">{firstTime ? 'Revisa la política de privacidad.' : onlyTerms ? 'Actualizamos las condiciones de uso.' : 'Actualizamos la política de privacidad.'}</p>
        <Link
          to={POLICY_UPDATE_PATH}
          state={{ from }}
          className="inline-flex min-h-11 shrink-0 items-center rounded-lg px-2 text-sm font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:underline"
        >
          Revisar
        </Link>
      </PageContainer>
    </aside>
  )
}
