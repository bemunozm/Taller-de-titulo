import { CheckIcon } from '@heroicons/react/16/solid'
import type { SaveState } from '@/hooks/useNotificationPreferences'

/**
 * Indicador discreto de guardado: "Guardando…" y "Guardado" se anuncian con cortesía
 * (`role="status"`). Mantiene su altura para que la pantalla no salte al aparecer.
 */
export function SaveStatus({ state }: { state: SaveState }) {
  return (
    <p role="status" className="flex h-5 items-center gap-1.5 text-[13px] font-medium text-fg-muted">
      {state.status === 'saving' ? 'Guardando…' : null}
      {state.status === 'saved' ? (
        <>
          <CheckIcon aria-hidden="true" className="size-3.5 text-success" />
          Guardado
        </>
      ) : null}
    </p>
  )
}

/** Un cambio que no se pudo guardar: aviso visible y persistente hasta el próximo cambio. */
export function SaveError({ state }: { state: SaveState }) {
  if (state.status !== 'error' || !state.message) return null
  return (
    <p role="alert" className="rounded-xl border border-danger/40 bg-surface px-3.5 py-2.5 text-sm font-medium text-danger">
      {state.message}
    </p>
  )
}
