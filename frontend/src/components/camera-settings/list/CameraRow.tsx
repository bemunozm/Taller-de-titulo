import { ChevronRightIcon } from '@heroicons/react/24/outline'
import { ShieldCheckIcon, TruckIcon, UsersIcon } from '@heroicons/react/16/solid'
import clsx from 'clsx'
import { memo, type ComponentType, type SVGProps } from 'react'
import { Link } from 'react-router-dom'
import type { CameraStatusInfo } from '@/helpers/cameraStatus'
import { summarizeWhatItDoes } from '@/helpers/cameraSummary'
import type { Camera } from '@/types/index'
import { StatusLabel } from './StatusTone'

/*
 * La fila responde al ancho de su contenedor (`@container` en la lista): con el panel abierto la lista queda
 * angosta aunque la pantalla sea ancha. Desde 640 px es una línea de cuatro columnas; debajo, una tarjeta
 * apilada (nombre y estado arriba, qué hace debajo). Las clases van completas para que Tailwind las encuentre.
 */

export interface CameraRowProps {
  camera: Camera
  status: CameraStatusInfo
  /** Enlace que abre el detalle (conserva la búsqueda en la URL). */
  href: string
  selected: boolean
  /** Ya hay un detalle abierto: se reemplaza la entrada del historial en vez de apilarla. */
  replace: boolean
  /** Super administrador: junto al lugar va el condominio. */
  showOrganization: boolean
}

type Icon = ComponentType<SVGProps<SVGSVGElement>>

const TAG_ICONS: Record<string, Icon> = {
  'Registra patentes': TruckIcon,
  'Protege el portón': ShieldCheckIcon,
  'Cuenta personas': UsersIcon,
}

function tagIcon(tag: string): Icon | null {
  if (tag.includes('zona')) return ShieldCheckIcon
  return TAG_ICONS[tag] ?? null
}

function CameraRowView({ camera, status, href, selected, replace, showOrganization }: CameraRowProps) {
  const inactive = camera.active === false
  const does = summarizeWhatItDoes(camera)
  const place = [camera.location, showOrganization ? camera.organizationName : null].filter(Boolean).join(' · ')

  return (
    <Link
      to={href}
      replace={replace}
      data-row-id={camera.id}
      aria-current={selected ? 'true' : undefined}
      className={clsx(
        'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 rounded-[14px] px-3 py-3',
        '@[640px]:grid-cols-[minmax(0,1.1fr)_minmax(0,1.3fr)_150px_16px] @[640px]:gap-y-0 @[640px]:px-4 @[640px]:py-3.5',
        'transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.99] motion-reduce:transition-none motion-reduce:active:scale-100',
        'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
        selected ? 'bg-selected' : 'pointer-fine:hover:bg-surface-2/60',
      )}
    >
      <span className={clsx('col-start-1 row-start-1 flex min-w-0 flex-col gap-0.5', inactive && !selected && 'opacity-60')}>
        <b className="truncate text-[15px] font-semibold text-fg">{camera.name || 'Sin nombre'}</b>
        {place ? <small className="truncate text-xs text-fg-muted">{place}</small> : null}
      </span>

      <span
        className={clsx(
          'col-span-2 col-start-1 row-start-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5',
          '@[640px]:col-span-1 @[640px]:col-start-2 @[640px]:row-start-1',
          inactive && !selected && 'opacity-60',
        )}
      >
        {does.opensGate ? (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-selected px-2.5 py-0.5 text-xs font-semibold text-accent">
            <span aria-hidden="true" className="size-1.5 rounded-full bg-accent" />
            Abre el portón
          </span>
        ) : null}
        {does.tags.map((tag) => {
          const TagIcon = tagIcon(tag)
          return (
            <span key={tag} className="inline-flex items-center gap-1.5 text-[13px] text-fg-muted">
              {TagIcon ? <TagIcon aria-hidden="true" className="size-3.5 shrink-0" /> : null}
              {tag}
            </span>
          )
        })}
      </span>

      <span className="col-start-2 row-start-1 justify-self-end @[640px]:col-start-3 @[640px]:justify-self-start">
        <StatusLabel tone={status.tone} label={status.label} />
      </span>

      <ChevronRightIcon
        aria-hidden="true"
        className="hidden size-4 text-fg-muted @[640px]:col-start-4 @[640px]:row-start-1 @[640px]:block"
      />
    </Link>
  )
}

export const CameraRow = memo(CameraRowView)
