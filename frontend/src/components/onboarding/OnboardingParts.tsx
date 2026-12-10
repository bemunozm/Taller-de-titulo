import { CheckCircleIcon, ExclamationTriangleIcon } from '@heroicons/react/24/outline'
import clsx from 'clsx'
import type { ComponentType, ReactNode, SVGProps } from 'react'
import { SECONDARY_BUTTON } from '@/components/visits/visitButtonStyles'

type Icon = ComponentType<SVGProps<SVGSVGElement>>

/** Esqueleto de una lista que carga; anuncia el estado a quien usa lector de pantalla. */
export function ListSkeleton({ label, rows = 2 }: { label: string; rows?: number }) {
  return (
    <div role="status" aria-busy="true" className="flex flex-col gap-2.5 motion-safe:animate-pulse">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_unused, slot) => (
        <span key={slot} aria-hidden="true" className="h-[68px] rounded-2xl bg-surface-2" />
      ))}
    </div>
  )
}

/** Error de carga con reintento. */
export function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-start gap-3 rounded-2xl bg-warning/10 p-4">
      <div className="flex items-start gap-3">
        <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-full bg-warning/18 text-warning">
          <ExclamationTriangleIcon className="size-[18px]" />
        </span>
        <p className="pt-1.5 text-sm leading-snug text-fg">{message}</p>
      </div>
      <button type="button" onClick={onRetry} className={clsx(SECONDARY_BUTTON, 'w-full sm:w-auto')}>
        Reintentar
      </button>
    </div>
  )
}

/** Estado vacío de una lista: icono, qué falta y por qué conviene. */
export function EmptyState({ icon: EmptyIcon, title, children }: { icon: Icon; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-border px-5 py-8 text-center">
      <span aria-hidden="true" className="flex size-12 items-center justify-center rounded-full bg-surface-2 text-fg-muted">
        <EmptyIcon className="size-6" />
      </span>
      <p className="text-[15px] font-semibold text-fg">{title}</p>
      {children ? <div className="max-w-sm text-sm leading-snug text-fg-muted">{children}</div> : null}
    </div>
  )
}

/** Confirmación breve tras una acción lograda. */
export function SuccessNote({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div role="status" className="flex items-start gap-3 rounded-2xl bg-success/10 p-3.5">
      <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-full bg-success/14 text-success">
        <CheckCircleIcon className="size-5" />
      </span>
      <div className="flex min-w-0 flex-col gap-0.5">
        <p className="text-[15px] font-semibold text-fg">{title}</p>
        {children ? <p className="text-sm leading-snug text-fg-muted">{children}</p> : null}
      </div>
    </div>
  )
}
