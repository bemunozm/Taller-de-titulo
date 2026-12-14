import { useEffect, useRef } from 'react'
import { ChevronRightIcon } from '@heroicons/react/20/solid'
import { Link, useLocation } from 'react-router-dom'
import { Wordmark } from '@/components/shell/Wordmark'
import { PolicyToc } from '@/components/privacy/PolicyToc'
import { PrivacyPolicyContent } from '@/components/privacy/PrivacyPolicyContent'
import {
  PRIVACY_POLICY_EFFECTIVE_DATE,
  PRIVACY_POLICY_EFFECTIVE_DATE_LABEL,
  PRIVACY_POLICY_SECTIONS,
  PRIVACY_POLICY_VERSION,
  RETENTION_DAYS,
  formatRetention,
} from '@/helpers/privacyPolicy'

const KEY_FACTS: readonly { value: string; label: string }[] = [
  { value: formatRetention(RETENTION_DAYS.images), label: 'se guardan las imágenes de cámaras y patentes' },
  { value: formatRetention(RETENTION_DAYS.visits), label: 'se guardan los datos de visitas y llamadas' },
  { value: 'Sin audio', label: 'la voz se procesa en vivo y no se graba' },
  { value: 'Rostro: registro opcional', label: 'donde se compara, solo lo ve la administración; tu voz nunca se usa para identificarte' },
]

const KNOWN_SECTION_IDS: ReadonlySet<string> = new Set(PRIVACY_POLICY_SECTIONS.map(({ id }) => id))

/** Id de sección que pide el hash, o `null` si no es una de las conocidas o está mal codificado (p. ej. `#%E0`). */
function sectionIdFromHash(hash: string): string | null {
  let id: string
  try {
    id = decodeURIComponent(hash.slice(1))
  } catch {
    return null
  }
  return KNOWN_SECTION_IDS.has(id) ? id : null
}

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * Lleva al ancla del hash al llegar (p. ej. `/privacy-policy#derechos` desde el perfil) y cuando cambia al usar el
 * índice. Al llegar salta directo; en los cambios posteriores se desplaza suave, salvo con `prefers-reduced-motion`.
 */
function useScrollToHash(hash: string): void {
  const firstRun = useRef(true)

  useEffect(() => {
    const isFirst = firstRun.current
    firstRun.current = false
    const id = sectionIdFromHash(hash)
    if (id === null) {
      return
    }
    const target = document.getElementById(id)
    if (target && typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ behavior: isFirst || prefersReducedMotion() ? 'auto' : 'smooth' })
    }
  }, [hash])
}

/**
 * Política de privacidad pública (art. 14 ter, Ley 21.719): sin sesión ni
 * layout autenticado. Enlazada desde el login y el kiosko. Sus enlaces al inicio van a `/`,
 * que lleva al panel con sesión y al login sin ella.
 */
export function PrivacyPolicyView() {
  const { hash } = useLocation()
  useScrollToHash(hash)

  return (
    <div className="min-h-dvh bg-bg text-fg">
      <title>Política de privacidad · Vigilia</title>

      <a
        href="#contenido"
        className="sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-50 focus:rounded-lg focus:bg-surface focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-fg focus:shadow-card focus:outline-2 focus:outline-accent"
      >
        Saltar al contenido
      </a>

      <header>
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-5 py-4 sm:px-8">
          <Wordmark to="/" />
          <Link
            to="/"
            className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-border bg-surface pr-3 pl-4 text-sm font-semibold text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:bg-surface-2"
          >
            Ir a Vigilia
            <ChevronRightIcon aria-hidden="true" className="size-4" />
          </Link>
        </div>
      </header>

      <main id="contenido">
        <div className="mx-auto max-w-6xl px-5 pt-8 sm:px-8 sm:pt-12">
          <p className="text-xs font-semibold tracking-[0.14em] text-accent uppercase">Ley 21.719 · Transparencia</p>
          <h1 className="mt-3 text-4xl leading-[1.1] font-semibold tracking-[-0.025em] text-balance text-fg sm:text-5xl">
            Política de privacidad
          </h1>
          <p className="mt-5 max-w-[58ch] text-lg/8 text-pretty text-fg-muted">
            Cómo se tratan tus datos en el control de acceso del condominio: la asistente de voz del citófono y del
            kiosko, las cámaras y el lector de patentes.
          </p>
          <p className="mt-4 text-sm text-fg-muted">
            <strong className="font-semibold text-fg">Versión {PRIVACY_POLICY_VERSION}</strong> · vigente desde el{' '}
            <time dateTime={PRIVACY_POLICY_EFFECTIVE_DATE}>{PRIVACY_POLICY_EFFECTIVE_DATE_LABEL}</time>
          </p>

          <section aria-labelledby="en-breve" className="mt-10 border-t border-border/60 pt-8">
            <h2 id="en-breve" className="sr-only">
              En breve
            </h2>
            <ul role="list" className="grid grid-cols-2 gap-x-6 gap-y-7 lg:grid-cols-4">
              {KEY_FACTS.map((fact) => (
                <li key={fact.value} className="border-t-2 border-fg pt-3">
                  <p className="text-xl/7 font-semibold tracking-tight text-balance text-fg">{fact.value}</p>
                  <p className="mt-1.5 text-sm/5 text-fg-muted">{fact.label}</p>
                </li>
              ))}
            </ul>
          </section>
        </div>

        <div className="mx-auto max-w-6xl px-5 pt-10 pb-16 sm:px-8 lg:grid lg:grid-cols-[16rem_minmax(0,1fr)] lg:gap-x-14 lg:pt-14 lg:pb-24">
          <PolicyToc />

          <article className="mt-10 max-w-[48rem] lg:mt-0">
            <PrivacyPolicyContent />
          </article>
        </div>
      </main>

      <footer className="border-t border-border/60">
        <div className="mx-auto flex max-w-6xl flex-col gap-2 px-5 py-8 text-sm text-fg-muted sm:flex-row sm:justify-between sm:px-8">
          <p>Vigilia · Política de privacidad, versión {PRIVACY_POLICY_VERSION}</p>
          <a href="#contenido" className="rounded-md font-medium text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
            Volver arriba
          </a>
        </div>
      </footer>
    </div>
  )
}
