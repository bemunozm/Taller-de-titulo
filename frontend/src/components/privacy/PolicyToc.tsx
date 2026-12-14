import { useEffect, useState, type MouseEvent } from 'react'
import { ChevronDownIcon } from '@heroicons/react/20/solid'
import clsx from 'clsx'
import { useNavigate } from 'react-router-dom'
import { PRIVACY_POLICY_SECTIONS, getPrivacySection, type PrivacySectionId } from '@/helpers/privacyPolicy'

const SECTION_IDS: readonly PrivacySectionId[] = PRIVACY_POLICY_SECTIONS.map(({ id }) => id)

/**
 * Sección que se está leyendo: la primera (en orden del documento) que cruza una franja alta de la pantalla.
 * Sin `IntersectionObserver` (p. ej. jsdom) no hay resaltado dinámico y queda la primera.
 */
function useActiveSection(): PrivacySectionId {
  const [active, setActive] = useState<PrivacySectionId>(SECTION_IDS[0])

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') {
      return
    }
    const visible = new Set<string>()
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            visible.add(entry.target.id)
          } else {
            visible.delete(entry.target.id)
          }
        }
        const first = SECTION_IDS.find((id) => visible.has(id))
        if (first) {
          setActive(first)
        }
      },
      { rootMargin: '-12% 0px -70% 0px' },
    )
    for (const id of SECTION_IDS) {
      const element = document.getElementById(id)
      if (element) {
        observer.observe(element)
      }
    }
    return () => observer.disconnect()
  }, [])

  return active
}

/**
 * Índice de la política. En escritorio es una columna fija con la sección actual resaltada; en celular, un bloque
 * plegable "Contenido". Los enlaces son anclas normales (`#id`); el clic navega por el router para que el
 * desplazamiento respete `prefers-reduced-motion` (lo hace la vista).
 */
export function PolicyToc() {
  const active = useActiveSection()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)

  function handleClick(event: MouseEvent<HTMLAnchorElement>, id: PrivacySectionId): void {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return
    }
    event.preventDefault()
    setOpen(false)
    navigate({ hash: id })
    // El enlace pulsado queda en una lista que se pliega: el foco pasa al encabezado de la sección elegida.
    document.getElementById(`${id}-titulo`)?.focus({ preventScroll: true })
  }

  return (
    <nav aria-label="Índice de la política" className="lg:sticky lg:top-6 lg:self-start">
      <button
        type="button"
        aria-expanded={open}
        aria-controls="policy-toc-list"
        onClick={() => setOpen((current) => !current)}
        className="flex min-h-12 w-full items-center justify-between gap-3 rounded-xl border border-border bg-surface px-4 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent lg:hidden"
      >
        <span className="text-[15px] font-semibold text-fg">
          Contenido <span className="font-normal text-fg-muted">· {SECTION_IDS.length} secciones</span>
        </span>
        <ChevronDownIcon aria-hidden="true" className={clsx('size-5 text-fg-muted transition-transform duration-200', open && 'rotate-180')} />
      </button>

      <p className="mb-2 hidden px-3 text-xs font-semibold tracking-wider text-fg-muted uppercase lg:block">Contenido</p>

      <ol
        id="policy-toc-list"
        className={clsx(
          'mt-2 flex-col gap-0.5 rounded-xl border border-border bg-surface p-1.5',
          'lg:mt-0 lg:flex lg:max-h-[calc(100dvh-7rem)] lg:overflow-y-auto lg:rounded-none lg:border-0 lg:bg-transparent lg:p-0',
          open ? 'flex' : 'hidden',
        )}
      >
        {SECTION_IDS.map((id) => {
          const { number, title } = getPrivacySection(id)
          const isActive = id === active
          return (
            <li key={id}>
              <a
                href={`#${id}`}
                aria-current={isActive ? 'location' : undefined}
                onClick={(event) => handleClick(event, id)}
                className={clsx(
                  'flex min-h-11 items-start gap-3 rounded-lg px-3 py-2 text-sm/5 lg:min-h-0 lg:py-2',
                  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
                  isActive ? 'bg-selected font-semibold text-fg' : 'text-fg-muted pointer-fine:hover:bg-surface-2 pointer-fine:hover:text-fg',
                )}
              >
                <span aria-hidden="true" className={clsx('font-mono text-xs/5 tabular-nums', isActive ? 'text-accent' : 'text-fg-muted')}>
                  {number}
                </span>
                {title}
              </a>
            </li>
          )
        })}
      </ol>
    </nav>
  )
}
