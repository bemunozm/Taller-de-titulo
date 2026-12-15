import type { ReactNode } from 'react'
import clsx from 'clsx'
import { ArrowPathIcon, ExclamationCircleIcon, SignalSlashIcon } from '@heroicons/react/24/outline'
import { SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'
import { formatChileClock } from '@/helpers/chileTime'
import type { HomeSection } from '@/types/home'

interface HomeSectionErrorProps {
  onRetry: () => void
  className?: string
}

/** Una parte de Inicio que falló sola: el resto de la página sigue sirviendo. */
export function HomeSectionError({ onRetry, className }: HomeSectionErrorProps) {
  return (
    <div role="alert" className={clsx('flex items-start gap-3', className)}>
      <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-warning/16 text-warning">
        <ExclamationCircleIcon aria-hidden="true" className="size-5" />
      </span>
      <div className="flex min-w-0 flex-col items-start gap-2">
        <div>
          <p className="text-base font-semibold text-fg">No pudimos cargar esta parte</p>
          <p className="text-sm text-fg-muted">
            Revisa tu conexión y vuelve a intentarlo. El resto de Inicio sigue funcionando.
          </p>
        </div>
        <button type="button" className={SECONDARY_BUTTON} onClick={onRetry}>
          <ArrowPathIcon aria-hidden="true" className="size-[18px]" />
          Reintentar
        </button>
      </div>
    </div>
  )
}

interface HomeSkeletonProps {
  /** Cuántas filas de silueta se dibujan. */
  rows?: number
  /** Lo que se está cargando, para lectores de pantalla. */
  label: string
}

/** Siluetas con la forma de lo que viene (ícono, dos líneas, etiqueta): sin ceros de mentira mientras llega el dato. */
export function HomeSkeleton({ rows = 3, label }: HomeSkeletonProps) {
  return (
    <div role="status" aria-busy="true" className="flex flex-col gap-3">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, slot) => slot).map((slot) => (
        <div key={slot} aria-hidden="true" className="flex items-center gap-3">
          <span className="size-10 shrink-0 animate-pulse rounded-xl bg-surface-2 motion-reduce:animate-none" />
          <span className="flex flex-1 flex-col gap-2">
            <span className="h-3.5 w-2/5 animate-pulse rounded bg-surface-2 motion-reduce:animate-none" />
            <span className="h-3 w-3/4 animate-pulse rounded bg-surface-2 motion-reduce:animate-none" />
          </span>
          <span className="h-7 w-20 animate-pulse rounded-full bg-surface-2 motion-reduce:animate-none" />
        </div>
      ))}
    </div>
  )
}

interface OfflineNoticeProps {
  /** Cuándo llegaron los datos que se ven (ms desde 1970). */
  updatedAt: number
}

/** Aviso de que lo que se ve son datos guardados; dice de qué hora son y que se actualiza solo. */
export function OfflineNotice({ updatedAt }: OfflineNoticeProps) {
  const clock = updatedAt > 0 ? formatChileClock(new Date(updatedAt).toISOString()) : ''
  return (
    <p role="status" className="flex items-start gap-2.5 rounded-[14px] bg-surface-2 px-4 py-3 text-sm text-fg-muted">
      <SignalSlashIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <span>
        Sin conexión.{clock ? ` Lo que ves es de las ${clock} y` : ' Lo que ves son datos guardados y'} se actualizará solo
        cuando vuelva la señal.
      </span>
    </p>
  )
}

interface HomePageErrorProps {
  onRetry: () => void
}

/** La solicitud entera falló y no hay nada guardado: se dice y se ofrece reintentar, sin cifras en cero. */
export function HomePageError({ onRetry }: HomePageErrorProps) {
  return (
    <div className="rounded-[22px] border border-hairline bg-surface p-5 shadow-card sm:p-[22px]">
      <HomeSectionError onRetry={onRetry} />
    </div>
  )
}

interface SectionStateProps<T> {
  /** `undefined` mientras no llega nada. */
  section: HomeSection<T> | undefined
  loading: boolean
  /** Siluetas con la forma del contenido. */
  skeleton: ReactNode
  onRetry: () => void
  children: (data: T) => ReactNode
}

/** El cuerpo de una tarjeta según el estado de su sección: cargando, fallida o con datos. */
export function SectionState<T>({ section, loading, skeleton, onRetry, children }: SectionStateProps<T>) {
  if (loading || !section) return <>{skeleton}</>
  if (!section.ok) return <HomeSectionError onRetry={onRetry} />
  return <>{children(section.data)}</>
}
