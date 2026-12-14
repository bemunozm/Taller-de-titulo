import { PRIVACY_POLICY_ROUTE } from '@/helpers/privacyPolicy'
import { TERMS_ROUTE } from '@/legal/legalVersions'

const LINK_CLASS =
  'rounded-sm font-semibold text-accent underline decoration-accent/40 underline-offset-4 hover:decoration-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent'

function NewTabLink({ href, children }: { href: string; children: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>
      {children}
    </a>
  )
}

interface LegalAcceptanceLabelProps {
  /** Versión de la política que se acepta. */
  privacyVersion: string
  /**
   * `both`: política y términos de uso (primer ingreso): texto de `06-avisos-y-carteles.md` §F.1. `policy`: solo
   * cambió la política (§F.2). `terms`: solo cambiaron los términos de uso.
   */
  scope: 'both' | 'policy' | 'terms'
}

/** Texto de la casilla de aceptación (06 §F), con los enlaces a la política y a las condiciones de uso. */
export function LegalAcceptanceLabel({ privacyVersion, scope }: LegalAcceptanceLabelProps) {
  if (scope === 'terms') {
    return (
      <>
        He leído y acepto las <NewTabLink href={TERMS_ROUTE}>condiciones de uso</NewTabLink> de la aplicación.
      </>
    )
  }
  if (scope === 'both') {
    return (
      <>
        He leído la <NewTabLink href={PRIVACY_POLICY_ROUTE}>política de privacidad</NewTabLink> (versión {privacyVersion}) y acepto las{' '}
        <NewTabLink href={TERMS_ROUTE}>condiciones de uso</NewTabLink> de la aplicación.
      </>
    )
  }
  return (
    <>
      He leído la <NewTabLink href={PRIVACY_POLICY_ROUTE}>política de privacidad</NewTabLink> versión {privacyVersion}.
    </>
  )
}
