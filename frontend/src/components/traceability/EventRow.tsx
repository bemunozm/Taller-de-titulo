import { ChevronRightIcon, PhotoIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { memo, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Link } from 'react-router-dom'
import { useAuthenticatedImage } from '@/hooks/useAuthenticatedImage'
import { formatClock } from '@/helpers/visitsView'

/**
 * La miniatura se pide cuando la fila entra en pantalla: una lista de 100 filas
 * no baja 100 fotos de golpe. Sin `IntersectionObserver` (pruebas) se pide al montar.
 */
function useIsNearViewport(): [RefObject<HTMLSpanElement | null>, boolean] {
  const ref = useRef<HTMLSpanElement | null>(null)
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined')

  useEffect(() => {
    const node = ref.current
    if (near || !node) return undefined
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNear(true)
          observer.disconnect()
        }
      },
      { rootMargin: '200px' },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [near])

  return [ref, near]
}

function Thumb({ path }: { path: string | null }) {
  const [ref, near] = useIsNearViewport()
  const image = useAuthenticatedImage(near ? path : null)
  const ready = image.status === 'ready' && image.src !== null

  return (
    <span
      ref={ref}
      aria-hidden="true"
      className={clsx(
        'col-start-1 row-span-2 row-start-1 flex h-[54px] w-[72px] items-center justify-center overflow-hidden rounded-lg bg-video text-white/60 @2xl:col-start-2 @2xl:row-span-1 @2xl:h-14 @2xl:w-[84px]',
        path !== null && image.status === 'loading' && 'bg-surface-2 motion-safe:animate-pulse',
      )}
    >
      {ready ? <img src={image.src ?? undefined} alt="" className="size-full object-cover" /> : <PhotoIcon className="size-5" />}
    </span>
  )
}

export interface EventRowProps {
  id: string
  /** Enlace que abre el detalle (conserva pestaña y filtros en la URL). */
  href: string
  /** Momento del registro (ISO). */
  time: string
  /** Foto de evidencia; `null` si el registro no tiene. */
  thumbPath: string | null
  /** Antes del título: la patente dibujada. */
  lead?: ReactNode
  title: string
  subtitle: string
  /** Columna "Entrada / Salida" (solo se ve con ancho suficiente). */
  direction?: ReactNode
  /** Etiquetas del resultado: una o dos. */
  tags: ReactNode
  selected: boolean
  /** Lectura repetida u otra fila secundaria: se ve atenuada. */
  dimmed?: boolean
  onOpen?: (id: string) => void
  /** Reemplaza la entrada del historial (hay otro detalle abierto: no se apilan). */
  replace?: boolean
  /** El detalle queda abierto "desde la lista": cerrarlo vuelve atrás en el historial. */
  fromList?: boolean
}

const WITH_DIRECTION = '@2xl:grid-cols-[56px_84px_minmax(0,1fr)_104px_auto_20px]'
const WITHOUT_DIRECTION = '@2xl:grid-cols-[56px_84px_minmax(0,1fr)_auto_20px]'

/**
 * Una fila para las tres pestañas: hora, miniatura, quién o qué y su subtítulo,
 * dos etiquetas y una flecha. Toda la fila es un enlace; con poco ancho se
 * apila como tarjeta (hora y etiquetas a la derecha).
 */
function EventRowView({ id, href, time, thumbPath, lead, title, subtitle, direction, tags, selected, dimmed = false, onOpen, replace = false, fromList = true }: EventRowProps) {
  const hasDirection = direction !== undefined
  return (
    <Link
      to={href}
      replace={replace}
      state={{ traceOpened: fromList }}
      data-row-id={id}
      aria-current={selected ? 'true' : undefined}
      onClick={() => onOpen?.(id)}
      className={clsx(
        'grid min-h-[72px] grid-cols-[72px_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 rounded-[14px] px-3 py-2.5 @2xl:gap-x-4 @2xl:px-4',
        hasDirection ? WITH_DIRECTION : WITHOUT_DIRECTION,
        'transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.995] motion-reduce:transition-none motion-reduce:active:scale-100',
        'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
        selected ? 'bg-selected' : 'pointer-fine:hover:bg-surface-2/60',
        dimmed && !selected && 'opacity-75',
      )}
    >
      <time
        dateTime={time}
        className="col-start-3 row-start-1 justify-self-end text-sm font-semibold text-fg tabular-nums @2xl:col-start-1 @2xl:justify-self-start @2xl:text-xl @2xl:tracking-[-0.01em]"
      >
        {formatClock(time)}
      </time>
      <Thumb path={thumbPath} />
      <span className="col-start-2 row-span-2 row-start-1 flex min-w-0 flex-col gap-1 @2xl:col-start-3 @2xl:row-span-1">
        <span className="flex min-w-0 items-center gap-2.5">
          {lead}
          <b className="min-w-0 truncate text-[15px] font-semibold text-fg">{title}</b>
        </span>
        <small className="truncate text-xs text-fg-muted">{subtitle}</small>
      </span>
      {hasDirection ? <span className="hidden text-sm text-fg-muted @2xl:flex @2xl:items-center">{direction}</span> : null}
      <span
        className={clsx(
          'col-start-3 row-start-2 flex flex-col items-end gap-1 @2xl:flex-row @2xl:items-center @2xl:gap-2.5',
          hasDirection ? '@2xl:col-start-5' : '@2xl:col-start-4',
          '@2xl:row-start-1',
        )}
      >
        {tags}
      </span>
      <ChevronRightIcon aria-hidden="true" className="hidden size-5 text-fg-muted @2xl:block" />
    </Link>
  )
}

export const EventRow = memo(EventRowView)
