import { useEffect, useState, type MouseEvent } from 'react'
import { ChevronDownIcon } from '@heroicons/react/20/solid'
import clsx from 'clsx'
import { useNavigate } from 'react-router-dom'

export interface TocSection {
  id: string
  title: string
  /** "1", "A"… numeración del título, o `null` si no la tiene. */
  number: string | null
}

/**
 * Sección que se está leyendo: la primera (en orden del documento) que cruza una franja alta de la pantalla.
 * Sin `IntersectionObserver` (p. ej. jsdom) no hay resaltado dinámico y queda la primera.
 */
function useActiveSection(ids: readonly string[]): string | undefined {
  const [active, setActive] = useState<string | undefined>(ids[0])
  const idsKey = ids.join('|')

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
        const first = ids.find((id) => visible.has(id))
        if (first) {
          setActive(first)
        }
      },
      { rootMargin: '-12% 0px -70% 0px' },
    )
    for (const id of ids) {
      const element = document.getElementById(id)
      if (element) {
        observer.observe(element)
      }
    }
    return () => observer.disconnect()
    // `ids` se compara por contenido (`idsKey`): la lista se vuelve a armar en cada render con los mismos valores.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idsKey])

  return active
}

interface PolicyTocProps {
  sections: readonly TocSection[]
  /** Nombre accesible del índice, p. ej. "Índice de la política". */
  label?: string
}

/**
 * Índice del documento. En escritorio es una columna fija con la sección actual resaltada; en celular, un bloque
 * plegable "Contenido". Los enlaces son anclas normales (`#id`); el clic navega por el router para que el
 * desplazamiento respete `prefers-reduced-motion` (lo hace la vista).
 */
export function PolicyToc({ sections, label = 'Índice del documento' }: PolicyTocProps) {
  const ids = sections.map(({ id }) => id)
  const active = useActiveSection(ids)
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)

  function handleClick(event: MouseEvent<HTMLAnchorElement>, id: string): void {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return
    }
    event.preventDefault()
    setOpen(false)
    navigate({ hash: id })
    // El enlace pulsado queda en una lista que se pliega: el foco pasa al encabezado de la sección elegida.
    document.getElementById(id)?.focus({ preventScroll: true })
  }

  if (sections.length === 0) {
    return null
  }

  return (
    <nav aria-label={label} className="lg:sticky lg:top-6 lg:self-start print:hidden">
      <button
        type="button"
        aria-expanded={open}
        aria-controls="policy-toc-list"
        onClick={() => setOpen((current) => !current)}
        className="flex min-h-12 w-full items-center justify-between gap-3 rounded-xl border border-border bg-surface px-4 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent lg:hidden"
      >
        <span className="text-[15px] font-semibold text-fg">
          Contenido <span className="font-normal text-fg-muted">· {sections.length} secciones</span>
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
        {sections.map(({ id, number, title }) => {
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
                {number !== null && (
                  <span aria-hidden="true" className={clsx('min-w-5 font-mono text-xs/5 tabular-nums', isActive ? 'text-accent' : 'text-fg-muted')}>
                    {number.padStart(2, '0')}
                  </span>
                )}
                {title}
              </a>
            </li>
          )
        })}
      </ol>
    </nav>
  )
}
