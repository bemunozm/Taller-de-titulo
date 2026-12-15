import type { ReactNode } from 'react'
import { VigiliaMark } from '@/components/concierge/VigiliaMark'
import { PRIVACY_POLICY_ROUTE } from '@/helpers/privacyPolicy'
import { VISITOR_TEXT_LINK } from './visitorStyles'

interface VisitorShellProps {
  children: ReactNode
}

/**
 * Marco de la página del visitante: una sola columna centrada, con las zonas seguras del celular
 * (muesca, barra de inicio, horizontal) y `100dvh` para que la barra del navegador no la corte.
 * Sigue el tema claro u oscuro del sistema con los tokens de la app.
 */
export function VisitorShell({ children }: VisitorShellProps) {
  return (
    <div className="relative isolate min-h-dvh overflow-x-clip bg-bg text-fg">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-96 bg-[radial-gradient(70%_100%_at_50%_0%,color-mix(in_srgb,var(--c-brand-light)_18%,transparent),transparent)]"
      />
      <div className="mx-auto flex min-h-dvh w-full max-w-md flex-col pt-[max(1.25rem,env(safe-area-inset-top))] pr-[max(1.25rem,env(safe-area-inset-right))] pb-[calc(max(1rem,env(safe-area-inset-bottom))+var(--visitor-kb,0px))] pl-[max(1.25rem,env(safe-area-inset-left))]">
        <header className="flex items-center gap-2.5 text-fg">
          <VigiliaMark className="h-7 w-auto" />
          <span className="text-sm font-semibold tracking-[0.16em] uppercase">Vigilia</span>
        </header>

        <main className="flex flex-1 flex-col">{children}</main>

        <footer className="mt-8 flex flex-col items-start text-xs text-fg-muted">
          <span>¿Necesitas ayuda? Pide apoyo en portería.</span>
          <a href={PRIVACY_POLICY_ROUTE} target="_blank" rel="noopener noreferrer" className={`-ml-2 ${VISITOR_TEXT_LINK}`}>
            Aviso de privacidad
          </a>
        </footer>
      </div>
    </div>
  )
}
