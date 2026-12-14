import { Outlet } from 'react-router-dom'
import { TextLink } from '@/components/ui/Text'
import { PRIVACY_POLICY_ROUTE } from '@/helpers/privacyPolicy'
import { LEGAL_INDEX_ROUTE, TERMS_ROUTE } from '@/legal/legalVersions'

export function AuthLayout() {
  return (
    <main className="flex min-h-dvh flex-col p-2">
      <div className="flex grow items-center justify-center p-6 lg:rounded-lg lg:bg-white lg:p-10 lg:shadow-xs lg:ring-1 lg:ring-zinc-950/5 dark:lg:bg-zinc-900 dark:lg:ring-white/10">
        <div className="flex w-full max-w-md flex-col items-center gap-8">
          <img
            src="/logo-fondo-oscuro.png"
            alt="Logo"
            className="h-32 w-auto"
          />
          <Outlet />
          {/* Transparencia (Ley 21.719): la política es pública, también antes de iniciar sesión. */}
          <p className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-center text-xs text-zinc-500 dark:text-zinc-400">
            <TextLink to={PRIVACY_POLICY_ROUTE}>Política de privacidad</TextLink>
            <TextLink to={TERMS_ROUTE}>Términos</TextLink>
            <TextLink to={LEGAL_INDEX_ROUTE}>Documentos legales</TextLink>
          </p>
        </div>
      </div>
    </main>
  )
}
