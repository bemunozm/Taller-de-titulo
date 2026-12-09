import clsx from 'clsx'
import {
  ArrowPathIcon,
  ArrowUpIcon,
  CheckIcon,
  ExclamationCircleIcon,
  MagnifyingGlassIcon,
  SignalSlashIcon,
} from '@heroicons/react/24/outline'
import { SECONDARY_BUTTON } from '@/components/traceability/traceButtons'
import { StateBox } from '@/components/traceability/TracePageStates'
import { describeNewCount } from '@/helpers/notifications'
import type { TransientNotice } from '@/hooks/useTransientNotice'

/** Siluetas con la forma de las filas: mientras carga no se dice "estás al día". */
export function NotificationsSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div role="status" aria-busy="true" className="flex flex-col gap-1 p-2">
      <span className="sr-only">Cargando avisos</span>
      {Array.from({ length: rows }, (_, slot) => (
        <div key={slot} aria-hidden="true" className="flex items-center gap-3 px-3 py-2.5">
          <div className="size-10 shrink-0 animate-pulse rounded-full bg-surface-2 motion-reduce:animate-none" />
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <div className="h-4 w-3/5 animate-pulse rounded bg-surface-2 motion-reduce:animate-none" />
            <div className="h-3 w-4/5 animate-pulse rounded bg-surface-2 motion-reduce:animate-none" />
          </div>
          <div className="h-3 w-10 animate-pulse rounded bg-surface-2 motion-reduce:animate-none" />
        </div>
      ))}
    </div>
  )
}

export function NotificationsEmpty({ title = 'Estás al día.', description }: { title?: string; description?: string }) {
  return (
    <StateBox
      icon={CheckIcon}
      iconClassName="text-success"
      title={title}
      description={description ?? 'No tienes avisos nuevos. Cuando pase algo en el condominio, lo verás aquí.'}
    />
  )
}

export function NotificationsNoResults({ onClear }: { onClear: () => void }) {
  return (
    <StateBox
      icon={MagnifyingGlassIcon}
      title="No hay avisos con este filtro"
      description="Prueba con otro tema o quita el filtro."
      action={
        <button type="button" className={SECONDARY_BUTTON} onClick={onClear}>
          Quitar filtros
        </button>
      }
    />
  )
}

export function NotificationsLoadError({ onRetry }: { onRetry: () => void }) {
  return (
    <StateBox
      icon={ExclamationCircleIcon}
      iconClassName="text-danger"
      role="alert"
      title="No pudimos cargar tus avisos"
      description="Revisa tu conexión e inténtalo de nuevo. Lo que espera respuesta sigue en el portón."
      action={
        <button type="button" className={SECONDARY_BUTTON} onClick={onRetry}>
          <ArrowPathIcon aria-hidden="true" className="size-[18px]" />
          Reintentar
        </button>
      }
    />
  )
}

export function NotificationNotFound({ onBack }: { onBack: () => void }) {
  return (
    <StateBox
      icon={ExclamationCircleIcon}
      iconClassName="text-warning"
      role="alert"
      title="No encontramos ese aviso"
      description="Ya no existe o no es tuyo. Los avisos se guardan 90 días."
      action={
        <button type="button" className={SECONDARY_BUTTON} onClick={onBack}>
          Ver todos los avisos
        </button>
      }
    />
  )
}

/** Sin señal en vivo: la lista se actualiza sola cada minuto y se dice. */
export function OfflineBanner({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="status" className="flex items-start gap-2.5 rounded-xl bg-warning/16 px-3.5 py-2.5 text-sm text-fg">
      <SignalSlashIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-warning" />
      <p className="min-w-0 flex-1">
        <span className="font-semibold text-warning">Sin conexión en vivo.</span> Los avisos nuevos pueden tardar hasta 1
        minuto en aparecer.{' '}
        <button
          type="button"
          onClick={onRetry}
          className="min-h-11 rounded-md font-semibold text-accent underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-fine:hover:underline"
        >
          Reintentar
        </button>
      </p>
    </div>
  )
}

/** "1 aviso nuevo": no empuja la lista; al tocarlo se muestran. La región en vivo anuncia la llegada. */
export function NewNotificationsButton({ count, onClick }: { count: number; onClick: () => void }) {
  return (
    <div aria-live="polite" className="sticky top-1 z-10 flex min-h-0 justify-center">
      {count > 0 ? (
        <button
          type="button"
          onClick={onClick}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-full bg-brand px-4 text-sm font-semibold text-brand-fg shadow-card transition-[background-color,scale] duration-150 ease-(--ease-out) active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none motion-reduce:active:scale-100 pointer-fine:hover:bg-brand-hover"
        >
          <ArrowUpIcon aria-hidden="true" className="size-4" />
          {describeNewCount(count)}
        </button>
      ) : null}
    </div>
  )
}

/** Barra oscura con el resultado de una acción y, si se puede, su "Deshacer". */
export function NoticeBar({ notice, className }: { notice: TransientNotice | null; className?: string }) {
  return (
    <div role="status" aria-live="polite" className={className}>
      {notice ? (
        <div
          key={notice.id}
          className={clsx(
            'flex min-h-12 items-center justify-between gap-3 rounded-2xl bg-pass px-4 py-2 text-sm font-semibold text-white shadow-card',
            'animate-camera-fade motion-reduce:animate-none',
          )}
        >
          <span className="min-w-0">{notice.text}</span>
          {notice.actionLabel && notice.onAction ? (
            <button
              type="button"
              onClick={notice.onAction}
              className="min-h-11 shrink-0 rounded-lg px-2 font-semibold text-pass-tone-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            >
              {notice.actionLabel}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
