import { ArrowPathIcon, ClockIcon, ExclamationCircleIcon, MagnifyingGlassIcon, ShieldCheckIcon, UserIcon } from '@heroicons/react/24/outline'
import type { ComponentType, ReactNode, SVGProps } from 'react'
import { Link } from 'react-router-dom'
import type { TraceTab } from '@/helpers/traceUrl'
import { SECONDARY_BUTTON } from './traceButtons'

export interface StateBoxProps {
  icon: ComponentType<SVGProps<SVGSVGElement>>
  iconClassName?: string
  title: string
  description: string
  action?: ReactNode
  role?: 'alert'
}

export function StateBox({ icon: Icon, iconClassName = 'text-fg-muted', title, description, action, role }: StateBoxProps) {
  return (
    <div
      role={role}
      className="flex min-h-[260px] flex-col items-center justify-center gap-2.5 rounded-[18px] border border-dashed border-border p-6 text-center"
    >
      <Icon aria-hidden="true" className={`size-8 ${iconClassName}`} />
      <h2 className="text-base font-semibold text-fg">{title}</h2>
      <p className="max-w-sm text-sm text-fg-muted">{description}</p>
      {action}
    </div>
  )
}

interface TraceEmptyProps {
  tab: TraceTab
  /** ¿El rango es solo "hoy"? Cambia el texto ("Sin movimientos hoy"). */
  isToday: boolean
}

/** Todavía no hay registros en el rango. */
export function TraceEmpty({ tab, isToday }: TraceEmptyProps) {
  if (tab === 'alerts') {
    return (
      <StateBox
        icon={ShieldCheckIcon}
        title={isToday ? 'Sin alertas hoy' : 'Sin alertas en este rango'}
        description="Cuando el Guardián vea algo raro, aparecerá aquí."
      />
    )
  }
  return (
    <StateBox
      icon={ClockIcon}
      title={isToday ? 'Sin movimientos hoy' : 'Sin movimientos en este rango'}
      description={
        tab === 'vehicles'
          ? 'Cuando pase un vehículo aparecerá aquí al instante.'
          : 'Cuando alguien cruce la línea de paso aparecerá aquí.'
      }
    />
  )
}

/** Hay registros, pero ninguno coincide con los filtros o la búsqueda. */
export function TraceNoResults({ onClear }: { onClear: () => void }) {
  return (
    <StateBox
      icon={MagnifyingGlassIcon}
      title="Nada coincide con los filtros"
      description="Prueba con otro día o cámara."
      action={
        <button type="button" className={SECONDARY_BUTTON} onClick={onClear}>
          Limpiar filtros
        </button>
      }
    />
  )
}

/** El rango de fechas elegido no sirve (invertido o de más de 90 días): se dice cuál es el problema. */
export function TraceRangeError({ message }: { message: string }) {
  return <StateBox icon={ExclamationCircleIcon} iconClassName="text-warning" title="Revisa las fechas" description={message} role="alert" />
}

const LOAD_ERROR_TITLE: Record<TraceTab, string> = {
  vehicles: 'No pudimos cargar los registros',
  alerts: 'No pudimos cargar las alertas',
  people: 'No pudimos cargar el registro de personas',
}

/** Error al cargar la lista: no se confunde con "no hay registros". */
export function TraceLoadError({ tab, message, onRetry }: { tab: TraceTab; message?: string; onRetry: () => void }) {
  return (
    <StateBox
      icon={ExclamationCircleIcon}
      iconClassName="text-danger"
      title={LOAD_ERROR_TITLE[tab]}
      description={message || 'Revisa tu conexión e inténtalo de nuevo.'}
      role="alert"
      action={
        <button type="button" className={SECONDARY_BUTTON} onClick={onRetry}>
          <ArrowPathIcon aria-hidden="true" className="size-[18px]" />
          Reintentar
        </button>
      }
    />
  )
}

/**
 * Personas sin registros ni filtros: puede que falte la línea de paso. Solo quien
 * puede entrar a la configuración de cámaras ve el botón; el resto, a quién pedirlo.
 */
export function PeopleNotConfigured({ canConfigure }: { canConfigure: boolean }) {
  return (
    <StateBox
      icon={UserIcon}
      title="Aún no se cuentan personas"
      description="Falta dibujar la línea de paso en una cámara, o nadie ha cruzado en este rango."
      action={
        canConfigure ? (
          <Link to="/settings/cameras" className={SECONDARY_BUTTON}>
            Configurar cámara
          </Link>
        ) : (
          <p className="text-sm text-fg-muted">Pídeselo a la administración.</p>
        )
      }
    />
  )
}

/** Siluetas con el mismo tamaño que las filas. */
export function TraceListSkeleton() {
  return (
    <div role="status" aria-busy="true" className="flex flex-col gap-1 p-2">
      <span className="sr-only">Cargando registros</span>
      {[0, 1, 2, 3, 4].map((slot) => (
        <div key={slot} aria-hidden="true" className="flex items-center gap-4 px-3 py-2.5">
          <div className="h-5 w-12 animate-pulse rounded bg-surface-2 motion-reduce:animate-none" />
          <div className="h-14 w-[84px] animate-pulse rounded-lg bg-surface-2 motion-reduce:animate-none" />
          <div className="flex flex-1 flex-col gap-2">
            <div className="h-4 w-2/5 animate-pulse rounded bg-surface-2 motion-reduce:animate-none" />
            <div className="h-3 w-3/5 animate-pulse rounded bg-surface-2 motion-reduce:animate-none" />
          </div>
          <div className="h-6 w-24 animate-pulse rounded-full bg-surface-2 motion-reduce:animate-none" />
        </div>
      ))}
    </div>
  )
}
