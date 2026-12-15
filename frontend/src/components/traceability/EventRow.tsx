import { ChevronRightIcon, PhotoIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import { memo, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Link } from 'react-router-dom'
import { useAuthenticatedImage } from '@/hooks/useAuthenticatedImage'
import { formatClock } from '@/helpers/visitsView'

/**
 * La miniatura se pide cuando la fila entra en pantalla: una lista de 100 filas
 * no baja 100 fotos de golpe. Sin `IntersectionObserver` (pruebas) se pide al montar.
 *
 * La raíz es el viewport (no un contenedor con scroll propio): la lista hace scroll
 * con la página, así que sirve en celular. El resultado no depende de la ruta de la
 * foto: si `path` pasa de `null` a un valor tras un refetch, la fila ya está "cerca"
 * y la imagen se pide en ese render.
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
        'col-start-1 row-start-1 flex h-[54px] w-[72px] items-center justify-center self-start overflow-hidden rounded-lg bg-video text-white/60 @2xl:col-start-2 @2xl:h-14 @2xl:w-[84px] @2xl:self-center',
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
  /** Antes del título: la patente dibujada (con poco ancho va en su propia línea). */
  lead?: ReactNode
  title: string
  subtitle: string
  /** "Entrada / Salida": columna propia con ancho suficiente; con poco ancho va junto a las etiquetas. */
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
 * dirección, etiquetas y una flecha. Toda la fila es un enlace.
 *
 * Con poco ancho (< `@2xl`, celular en vertical) es una tarjeta apilada de dos
 * columnas `[72px | 1fr]`: miniatura a la izquierda; a la derecha, cada dato en su
 * propia línea (patente sola, título, subtítulo) y debajo una línea con la dirección
 * y las etiquetas, que puede partirse. La hora va en la columna de la miniatura, bajo
 * ella y a la altura de las etiquetas: así no le resta ancho a ninguna línea de texto.
 *
 * Ancho mínimo (viewport 320px): 320 - 32 (gutter de página) - 16 (p-2 de la lista)
 * - 24 (px-3 de la fila) = 248px; menos 72px de miniatura y 12px de gap quedan 164px
 * para el texto. La única celda de ancho fijo es la miniatura; la otra columna es
 * `minmax(0,1fr)`, los textos llevan `min-w-0` + `truncate` y la línea de etiquetas
 * `flex-wrap`. La hora (≈40px) cabe en los 72px de su columna.
 * En escritorio (`@2xl`) la fila vuelve a la rejilla de seis columnas sin cambios;
 * la línea de etiquetas pasa a `contents` para que dirección y etiquetas ocupen sus
 * propias columnas.
 */
function EventRowView({ id, href, time, thumbPath, lead, title, subtitle, direction, tags, selected, dimmed = false, onOpen, replace = false, fromList = true }: EventRowProps) {
  const hasDirection = direction !== undefined
  const hasLead = lead !== undefined && lead !== null
  return (
    <Link
      to={href}
      replace={replace}
      state={{ traceOpened: fromList }}
      data-row-id={id}
      aria-current={selected ? 'true' : undefined}
      onClick={() => onOpen?.(id)}
      className={clsx(
        'grid min-h-[72px] grid-cols-[72px_minmax(0,1fr)] items-start gap-x-3 gap-y-2 rounded-[14px] px-3 py-3 @2xl:items-center @2xl:gap-x-4 @2xl:gap-y-1 @2xl:px-4 @2xl:py-2.5',
        hasDirection ? WITH_DIRECTION : WITHOUT_DIRECTION,
        'transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.995] motion-reduce:transition-none motion-reduce:active:scale-100',
        'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
        selected ? 'bg-selected' : 'pointer-fine:hover:bg-surface-2/60',
        dimmed && !selected && 'opacity-75',
      )}
    >
      <time
        dateTime={time}
        className="col-start-1 row-start-2 text-sm leading-6 font-semibold text-fg tabular-nums @2xl:row-start-1 @2xl:text-xl @2xl:leading-normal @2xl:tracking-[-0.01em]"
      >
        {formatClock(time)}
      </time>
      <Thumb path={thumbPath} />
      <span className="col-start-2 row-start-1 flex min-w-0 flex-col gap-1 @2xl:col-start-3">
        <span className="flex min-w-0 flex-col gap-1.5 @2xl:flex-row @2xl:items-center @2xl:gap-2.5">
          {hasLead ? <span className="flex shrink-0">{lead}</span> : null}
          <b className="min-w-0 truncate text-[15px] font-semibold text-fg">{title}</b>
        </span>
        <small className="truncate text-xs text-fg-muted">{subtitle}</small>
      </span>
      <span className="col-start-2 row-start-2 flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1.5 @2xl:contents">
        {hasDirection ? (
          <span className="text-xs text-fg-muted @2xl:col-start-4 @2xl:row-start-1 @2xl:flex @2xl:items-center @2xl:text-sm">{direction}</span>
        ) : null}
        <span
          className={clsx(
            'flex min-w-0 flex-wrap items-center gap-1.5 @2xl:flex-nowrap @2xl:gap-2.5',
            hasDirection ? '@2xl:col-start-5' : '@2xl:col-start-4',
            '@2xl:row-start-1',
          )}
        >
          {tags}
        </span>
      </span>
      <ChevronRightIcon aria-hidden="true" className="hidden size-5 text-fg-muted @2xl:block" />
    </Link>
  )
}

export const EventRow = memo(EventRowView)
