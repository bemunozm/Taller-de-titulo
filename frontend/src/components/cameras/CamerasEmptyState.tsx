import type { ComponentType, ReactNode, SVGProps } from 'react'
import clsx from 'clsx'
import { ExclamationCircleIcon, MagnifyingGlassIcon, VideoCameraIcon } from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/Button'
import type { CamerasViewMode } from '@/helpers/camerasPreferences'

export type CamerasEmptyStateProps =
  | { kind: 'loading'; mode: CamerasViewMode }
  | { kind: 'error'; onRetry: () => void }
  | { kind: 'empty'; canManageCameras: boolean }
  | { kind: 'no-results'; query: string; onClear: () => void }

interface MessageProps {
  icon: ComponentType<SVGProps<SVGSVGElement>>
  iconClassName?: string
  title: string
  description: string
  children?: ReactNode
}

function Message({ icon: Icon, iconClassName, title, description, children }: MessageProps) {
  return (
    <div className="flex min-h-[300px] flex-col items-center justify-center gap-2.5 rounded-[14px] border border-dashed border-border px-6 py-10 text-center">
      <Icon aria-hidden="true" className={clsx('size-9 text-fg-muted', iconClassName)} strokeWidth={1.6} />
      <h2 className="text-[17px] font-semibold text-fg">{title}</h2>
      <p className="max-w-sm text-sm/6 text-fg-muted">{description}</p>
      {children}
    </div>
  )
}

const SECONDARY_ACTION_CLASS = clsx(
  'mt-1.5 inline-flex h-11 items-center justify-center rounded-[10px] border border-border bg-surface px-[18px] text-sm font-semibold text-fg',
  'transition-[scale,background-color] duration-150 ease-(--ease-out) active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100',
  'pointer-fine:hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
)

const SKELETON_CLASS = 'rounded-[10px] bg-surface-2 animate-pulse motion-reduce:animate-none'

function LoadingSkeleton({ mode }: { mode: CamerasViewMode }) {
  return (
    <div role="status" aria-busy="true" className="w-full">
      <span className="sr-only">Cargando cámaras…</span>
      {mode === 'mosaic' ? (
        <div aria-hidden="true" className="grid grid-cols-2 gap-2 lg:grid-cols-3 lg:gap-3 xl:grid-cols-4">
          {Array.from({ length: 8 }, (_, index) => (
            <div key={index} className={clsx(SKELETON_CLASS, 'aspect-[4/3] lg:aspect-video')} />
          ))}
        </div>
      ) : (
        <div aria-hidden="true" className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className={clsx(SKELETON_CLASS, '-mx-4 aspect-video rounded-none lg:mx-0 lg:rounded-[14px]')} />
          <div className="flex flex-col gap-2">
            {Array.from({ length: 5 }, (_, index) => (
              <div key={index} className={clsx(SKELETON_CLASS, 'h-14')} />
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

/** Todo lo que la vista de cámaras muestra cuando no hay video que mostrar. */
export function CamerasEmptyState(props: CamerasEmptyStateProps) {
  switch (props.kind) {
    case 'loading':
      return <LoadingSkeleton mode={props.mode} />

    case 'error':
      return (
        <Message
          icon={ExclamationCircleIcon}
          iconClassName="text-danger"
          title="No pudimos cargar las cámaras"
          description="Revisa tu conexión a internet e inténtalo de nuevo."
        >
          <button type="button" onClick={props.onRetry} className={SECONDARY_ACTION_CLASS}>
            Reintentar
          </button>
        </Message>
      )

    case 'empty':
      return props.canManageCameras ? (
        <Message
          icon={VideoCameraIcon}
          title="Aún no hay cámaras"
          description="Cuando agregues una cámara aparecerá aquí con su imagen en vivo."
        >
          <Button color="brand" href="/settings/cameras" className="mt-1.5 min-h-11 px-[18px]">
            Agregar cámara
          </Button>
        </Message>
      ) : (
        <Message
          icon={VideoCameraIcon}
          title="Aún no hay cámaras"
          description="La administración aún no ha habilitado cámaras."
        />
      )

    case 'no-results':
      return (
        <Message
          icon={MagnifyingGlassIcon}
          title={`Ninguna cámara coincide con "${props.query}"`}
          description='Prueba con otro nombre o con la ubicación, por ejemplo "estacionamiento".'
        >
          <button type="button" onClick={props.onClear} className={SECONDARY_ACTION_CLASS}>
            Limpiar búsqueda
          </button>
        </Message>
      )
  }
}
