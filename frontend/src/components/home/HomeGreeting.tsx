import type { ReactNode } from 'react'
import clsx from 'clsx'
import { Link } from 'react-router-dom'
import { PlusIcon, QrCodeIcon } from '@heroicons/react/24/outline'
import { formatLongDate } from '@/helpers/visitsView'
import { formatUpdated } from '@/helpers/homeFormat'
import { HOME_PRIMARY_LINK, HOME_SECONDARY_LINK } from './homeStyles'

export interface GreetingAction {
  to: string
  label: string
  icon: 'scan' | 'plus'
  primary?: boolean
  /** En celular se omite (la acción ya está a mano en otra parte de la pantalla). */
  hideOnMobile?: boolean
}

interface HomeGreetingProps {
  /** Nombre completo; el saludo usa solo el primero. */
  name: string | null | undefined
  /** Lo que va antes de la fecha ("Casa 22"); sin él, solo la fecha. */
  place?: string | null
  /** Cuándo llegaron los datos (ms); 0 oculta el "Actualizado hace…". */
  updatedAt?: number
  now: Date
  actions: ReadonlyArray<GreetingAction>
  /** Contenido bajo el saludo (la frase resumen del residente). */
  children?: ReactNode
}

function firstName(name: string | null | undefined): string {
  return name?.trim().split(/\s+/)[0] ?? ''
}

/** Saludo, lugar y fecha, "Actualizado hace…" y las acciones frecuentes que la persona puede hacer. */
export function HomeGreeting({ name, place, updatedAt = 0, now, actions, children }: HomeGreetingProps) {
  const first = firstName(name)
  const date = formatLongDate(now)
  const updated = formatUpdated(updatedAt, now)

  return (
    <header className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div className="min-w-0">
          <h1 className="text-[26px] leading-tight font-semibold tracking-[-0.02em] text-fg lg:text-[32px]">
            {first ? `Hola, ${first}` : 'Hola'}
          </h1>
          <p className="mt-1 text-sm text-fg-muted lg:text-base">{place ? `${place} · ${date.charAt(0).toLowerCase()}${date.slice(1)}` : date}</p>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-3 max-sm:w-full">
          {updated ? (
            <p className="inline-flex items-center gap-2 text-sm text-fg-muted max-sm:hidden">
              <span aria-hidden="true" className="size-2 rounded-full bg-success" />
              {updated}
            </p>
          ) : null}
          {actions.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2.5 max-sm:grid max-sm:w-full max-sm:grid-flow-col max-sm:auto-cols-fr">
              {actions.map((action) => (
                <Link
                  key={action.to}
                  to={action.to}
                  className={clsx(action.primary ? HOME_PRIMARY_LINK : HOME_SECONDARY_LINK, action.hideOnMobile && 'max-sm:hidden')}
                >
                  {action.icon === 'scan' ? (
                    <QrCodeIcon aria-hidden="true" className="size-[18px]" />
                  ) : (
                    <PlusIcon aria-hidden="true" className="size-[18px]" />
                  )}
                  {action.label}
                </Link>
              ))}
            </div>
          ) : null}
        </div>
      </div>
      {children}
    </header>
  )
}
